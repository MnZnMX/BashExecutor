"""WSL 执行层。子进程直接使用终端，自动步骤的输出同步转发到终端和日志。"""
import os
import re
import signal
import socket
import select
import tty
from contextlib import ExitStack, contextmanager
import subprocess
import time
import termios
from pathlib import Path
from terminal_ui import CYAN, GREEN, RED, YELLOW, ask, say, PURPLE, BASH_PROMPT, enabled

ROOT = Path(__file__).resolve().parent
RISK = re.compile(
    r"(?<![\w-])(?:rm|rmdir|unlink|shred|dd|mkfs\w*|wipefs|fdisk|parted|"
    r"sudo|su|doas|chmod|chown|truncate|shutdown|reboot|poweroff|halt|"
    r"kill\w*|pkill|cp|tee|install|mv|rsync|eval|exec|source|bash|sh|zsh|python\d*|"
    r"powershell|pwsh|cmd|wsl|del|format|diskpart|systemctl|xargs)(?![\w-])"
    r"|git\s+.*(?:reset|clean|restore|checkout|push.*-f|branch.*-D)"
    r"|(?:docker|podman|kubectl|apt\w*|pip\d*)\s+.*(?:delete|prune|remove|purge|uninstall|down)"
    r"|sed\s+.*-\w*i|\|\s*(?:ba)?sh\b|-delete\b|\b(?:drop|truncate)\s+(?:database|table)|>|:\(\)|\$\(|`", re.I)
VAR = re.compile(r"\$(?:\{[!#]?)?([A-Za-z_][A-Za-z_0-9]*)")


def confirm(prompt):
    return ask(prompt + " [y/N] ", YELLOW).strip().lower() == "y"


PREFIX = "BE_PARAM_"


def parameter_names(commands):
    return list(dict.fromkeys(
        key[len(PREFIX):] for cmd in commands for key in VAR.findall(cmd)
        if key.startswith(PREFIX) and key != PREFIX
    ))


ASSIGNMENT = re.compile(
    r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)=(?:"?)(?:\$BE_PARAM_([0-9]+)|\$\{BE_PARAM_([0-9]+)\})"?\s*$'
)


def parameter_labels(commands):
    labels = {n: PREFIX + n if n.isdecimal() else n for n in parameter_names(commands)}
    aliases = {}
    for command in commands:
        match = ASSIGNMENT.fullmatch(command)
        if match:
            alias, plain, braced = match.groups()
            aliases.setdefault(plain or braced, {})[alias] = None
    for key, names in aliases.items():
        labels[key] = " / ".join(names) + f" ({PREFIX}{key})"
    return labels


def prepare(groups, env):
    labels = parameter_labels([cmd for g in groups for cmd in g["commands"]])
    defaults = {}
    for group in groups:
        for key, value in group.get("params", {}).items():
            if defaults.setdefault(key, value) != value:
                say(YELLOW, f"{labels[key]} 默认值不一致，采用首个已设置值 {defaults[key]!r}")
    if labels:
        say(CYAN, "整批参数 · 回车使用默认值 · Ctrl+C 取消")
    for name, label in labels.items():
        default = defaults.get(name)
        hint = "必填" if default is None else f"默认 {default!r}"
        while True:
            value = ask(f"  {label} [{hint}]：")
            if value == "" and default is not None:
                value = default
            if value.strip() and value.isprintable():
                env[PREFIX + name] = value
                break
            say(RED, "请输入非空、可打印的单行文本。")


def approve(command, session):
    names = sorted(set(VAR.findall(command)))
    if len(command) > 50 and len(names) >= 2:
        empty = session.empty_names(names)
        if empty and not confirm("未设置或为空：" + ", ".join(empty) + "。继续？"):
            return False
    if RISK.search(command):
        return ask("⚠ 可能修改数据或系统，输入 RUN 二次确认：", RED).strip() == "RUN"
    return True


def stop_group(proc):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            break
        if sig == signal.SIGTERM:
            time.sleep(0.25)
    proc.wait()



# 控制通道与终端分离。每条请求以 NUL 结束，回复只含状态，不传变量值。
SHELL = r"""
__be_step() {
    builtin trap '__be_timeout=1; return 0' TERM
    builtin eval "$__be_command"
}
while :; do
    IFS= builtin read -r -d '' -u @FD@ __be_command || exit 0
    if [[ -z $__be_command ]]; then
        break
    fi
    __be_timeout=0
    set -eo pipefail
    __be_step @REDIRECT@
    __be_status=$?
    builtin trap - TERM
    if (( __be_timeout )); then
        builtin printf T >&@FD@
    elif (( __be_status )); then
        exit "$__be_status"
    else
        builtin printf K >&@FD@
    fi
done
@HANDOFF@
"""


class Session:
    def __init__(self, proc, channel, fd):
        self.proc, self.channel, self.fd = proc, channel, fd

    output = None
    log = None

    def record(self, data):
        if self.log:
            try:
                self.log.write(data)
            except OSError as err:
                self.log = None
                say(RED, "详细日志写入失败", err)

    def forward(self):
        data = os.read(self.output, 65536)
        self.record(data)
        while data:
            data = data[os.write(1, data):]

    def drain(self):
        if self.output is not None:
            # 后台进程持续输出时也必须能返回菜单。
            deadline = time.monotonic() + 0.25
            while time.monotonic() < deadline and select.select([self.output], [], [], 0)[0]:
                self.forward()

    def receive(self, seconds):
        deadline = time.monotonic() + seconds
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise TimeoutError
            readers = [self.channel]
            if self.output is not None:
                readers.append(self.output)
            ready = select.select(readers, [], [], min(0.1, left))[0]
            if self.output in ready:
                self.forward()
            if self.channel in ready:
                return self.channel.recv(1)
            if self.proc.poll() is not None:
                return b""

    def send(self, command):
        self.channel.settimeout(5)
        self.channel.sendall(command.encode() + b"\0")

    def empty_names(self, names):
        # names 仅来自 VAR 匹配的合法标识符，在当前 Bash 内判断。
        self.send(" ".join(
            f'if [[ -n "${{{name}:-}}" ]]; then builtin printf Y >&{self.fd}; '
            f'else builtin printf N >&{self.fd}; fi;' for name in names))
        empty = []
        for name in names:
            flag = self.receive(5)
            if flag == b"N":
                empty.append(name)
            elif flag != b"Y":
                raise RuntimeError("变量检查失败，会话已中断")
        if self.receive(5) != b"K":
            raise RuntimeError("变量检查未完成")
        return empty

    def interrupt(self):
        os.killpg(self.proc.pid, signal.SIGTERM)
        try:
            reply = self.receive(0.25)
        except TimeoutError:
            reply = None
        # 保留会话本身，清理同组中未响应 TERM 的外部进程。
        for path in Path("/proc").glob("[0-9]*"):
            pid = int(path.name)
            try:
                if pid != self.proc.pid and os.getpgid(pid) == self.proc.pid:
                    os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if reply is None:
            reply = self.receive(2)
        if reply not in (b"T", b"K"):
            raise RuntimeError("无法恢复原 Bash 会话，已停止")

    def attempt(self, command, seconds):
        self.send(command)
        try:
            result = self.receive(seconds)
        except TimeoutError:
            self.interrupt()
            return None
        if result == b"K":
            return 0
        if not result:
            return self.proc.wait(timeout=1)
        raise RuntimeError("Bash 会话意外中断")


@contextmanager
def open_session(directory, env, keep=False, detailed=False):
    with ExitStack() as stack:
        channel, child = socket.socketpair()
        stack.enter_context(channel)
        stack.enter_context(child)
        fd = child.fileno()
        passed = [fd]
        redirect = close_output = ""
        log = output = None
        if detailed:
            try:
                (ROOT / "logs").mkdir(exist_ok=True)
                log = stack.enter_context((ROOT / "logs/output.log").open("ab", buffering=0))
            except OSError as err:
                say(CYAN, "无法打开详细日志", err)
        if log:
            output, slave = os.openpty()
            stack.callback(os.close, output)
            stack.callback(os.close, slave)
            tty.setraw(slave)
            if os.isatty(0):
                import fcntl
                size = fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8))
                fcntl.ioctl(slave, termios.TIOCSWINSZ, size)
            passed.append(slave)
            redirect = f">&{slave} 2>&1"
            close_output = f"exec {slave}>&-"
        script = SHELL.replace("@FD@", str(fd)).replace("@REDIRECT@", redirect)
        if keep:
            env = dict(env, HISTFILE="/dev/null")
            # 将自动步骤作为交互 Bash 的启动脚本，完成后直接回到原生提示符。
            rc = os.memfd_create("bash-executer-init")
            stack.callback(os.close, rc)
            passed.append(rc)
            handoff = f"""
set +e +o pipefail
set -m -H
be_menu() {{ exit 0; }}
unset -f __be_step
unset __be_status __be_command __be_timeout
exec {fd}>&- {rc}>&-
{close_output}
HISTFILE=/dev/null
set -o history
"""
            if enabled():
                script = BASH_PROMPT + "\n" + script
            init = "set +m +H +o history\nHISTFILE=/dev/null\n" + script.replace("@HANDOFF@", handoff)
            os.write(rc, init.encode())
            os.lseek(rc, 0, 0)
            # 等父进程交出终端后再初始化 Bash 作业控制。
            script = (f"read -r -u {fd} || exit 125; "
                      f"exec /bin/bash --noprofile --rcfile /dev/fd/{rc} -i")
        else:
            script = script.replace("@HANDOFF@", "exit")
        proc = subprocess.Popen(
            ["/bin/bash", "--noprofile", "--norc", "-c", script],
            cwd=directory, env=env, pass_fds=passed, preexec_fn=os.setpgrp)
        child.close()
        session = Session(proc, channel, fd)
        session.log, session.output = log, output
        try:
            if keep:
                with foreground(proc):
                    channel.sendall(b"go\n")
                    session.send(":")
                    if session.receive(5) != b"K":
                        raise RuntimeError("交互 Bash 初始化失败")
            yield session
        finally:
            channel.close()
            try:
                proc.wait(timeout=0.3)
            except subprocess.TimeoutExpired:
                stop_group(proc)


@contextmanager
def foreground(proc):
    if not os.isatty(0) or os.tcgetpgrp(0) != os.getpgrp():
        yield
        return
    settings = termios.tcgetattr(0)
    old = signal.signal(signal.SIGTTOU, signal.SIG_IGN)
    try:
        os.tcsetpgrp(0, proc.pid)
        yield
    finally:
        os.tcsetpgrp(0, os.getpgrp())
        termios.tcsetattr(0, termios.TCSANOW, settings)
        signal.signal(signal.SIGTTOU, old)


def execute(group, logging=True):
    return execute_batch([group], logging)


def execute_batch(groups, logging=True):
    directory = Path(groups[0]["cwd"]).expanduser().resolve(strict=True)
    if not directory.is_dir():
        raise ValueError("工作目录无效")
    env = os.environ.copy()
    for key in ("BASH_ENV", "ENV", "HISTFILE", "SHELLOPTS", "BASHOPTS"):
        env.pop(key, None)
    env["PWD"] = str(directory)
    if len(groups) > 1:
        say(YELLOW, "共享 Bash · 只使用首组起始目录 · 手动模式在全部成功后开启")
    say(CYAN, f"\nWSL {env.get('WSL_DISTRO_NAME', 'Linux')} 已运行 · 用户 {os.geteuid()} · 起始目录 {str(directory)!r}")
    for pos, group in enumerate(groups, 1):
        say(YELLOW, f"[{pos}/{len(groups)}] {group['name']!r} · 每次限时 {group['timeout']} 秒 · 超时重试一次")
        for i, cmd in enumerate(group["commands"], 1):
            flag = "  [需 RUN 确认]" if RISK.search(cmd) else ""
            say(RED if flag else CYAN, f"  {i}. {cmd}{flag}")
    if logging:
        say(YELLOW, "注意：自动执行的命令及输出将明文写入 logs/output.log。")
    prepare(groups, env)
    mode = ask("确认执行整批？[y 全部完成后关闭 Bash / k 全部成功后留在 Bash / 回车取消] ").strip().lower()
    if mode not in ("y", "k"):
        return False
    keep = mode == "k"
    if keep and not os.isatty(0):
        say(RED, "保留 Bash 需要交互终端，请从终端启动。")
        return False
    with open_session(directory, env, keep, logging) as session:
        for pos, group in enumerate(groups, 1):
            if session.proc.poll() is not None:
                say(RED, "上一组已退出 Bash，无法继承环境。")
                return False
            cwd = os.readlink(f"/proc/{session.proc.pid}/cwd")
            say(YELLOW, f"执行 [{pos}/{len(groups)}] {group['name']} · 当前目录 {cwd!r}")
            if not run_steps(session, group["commands"], group["timeout"], logging):
                return False
        if keep and session.proc.poll() is None:
            say(CYAN, "已进入手动模式，输入 be_menu、exit 或按 Ctrl+D 返回菜单继续选组。手动操作不写入程序日志。", flush=True)
            with foreground(session.proc):
                session.send("")
                session.proc.wait()
        return True


def run_steps(session, steps, seconds, logging):
    for i, cmd in enumerate(steps, 1):
        for n in (1, 2):
            say(PURPLE, f"\n[{i}/{len(steps)}] 第 {n} 次  $ {cmd}", flush=True)
            if not approve(cmd, session):
                say(YELLOW, "已取消，停止执行。")
                return False
            session.record(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] {i}.{n} $ {cmd}\n".encode())
            start = time.monotonic()
            with foreground(session.proc):
                try:
                    rc = session.attempt(cmd, seconds)
                finally:
                    session.drain()
            state = "timeout" if rc is None else f"exit={rc}"
            elapsed = time.monotonic() - start
            say(GREEN if rc == 0 else RED, f"\n{state}  {elapsed:.2f}s")
            session.record(f"\n[{state} {elapsed:.2f}s]\n".encode())
            if logging:
                try:
                    (ROOT / "logs").mkdir(exist_ok=True)
                    with (ROOT / "logs/run.log").open("a", encoding="utf8") as log:
                        print(time.strftime("%Y-%m-%dT%H:%M:%S%z"), i, n, state, f"{elapsed:.2f}s", file=log)
                except OSError as err:
                    say(RED, "日志写入失败", err)
            if rc == 0:
                if session.proc.returncode is not None and i < len(steps):
                    say(RED, "Bash 已提前退出，剩余步骤未执行。")
                    return False
                break
            if rc is not None or n == 2:
                say(RED, "执行中断。")
                return False
            say(YELLOW, "超时，将重试本条。")
    say(GREEN, "本组执行成功。")
    return True
