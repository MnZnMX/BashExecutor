"""One process per WSL terminal. JSON lines travel over stdio, never the PTY."""
import socket
if "Scheduler" not in globals():
    from session import Scheduler, HOOK
import codecs
import errno
import fcntl
import json
import os
import pty
import pwd
import select
import signal
import struct
import sys
import termios

# Only the built-in examples can run on startup. No scripts from the webview.
EXAMPLES = {
    "system": ["pwd", "whoami", "uname -sr"],
    "disk": ["df -h /", "free -h"],
    "tools": ["bash --version", "python3 --version"],
}


def emit(kind, value):
    print(json.dumps({"kind": kind, "value": value}), flush=True)


def resize(fd, cols, rows):
    size = struct.pack("HHHH", max(2, min(rows, 1000)), max(2, min(cols, 1000)), 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, size)


def shell(control, example, clean, cwd):
    if not cwd.startswith(("/", "~/")) and cwd != "~":
        raise ValueError("无效起始目录")
    os.chdir(os.path.expanduser(cwd))
    os.environ.update(TERM="xterm-256color", COLORTERM="truecolor")
    os.dup2(control, 71, inheritable=True)
    rc = os.memfd_create("bashexecutor")
    os.set_inheritable(rc, True)
    lines = [f"exec {rc}<&-"]
    if not clean:
        lines.append('if [[ -r ~/.bashrc ]]; then source ~/.bashrc; fi')
    lines.extend([
        r"""PS1='\[\e[32m\]\u@\h\[\e[0m\]:\[\e[94m\]\w\[\e[0m\]\$ \[\e]133;B\a\]'""",
        "HISTFILE=/dev/null",
        HOOK,
    ])
    if example:
        for step in EXAMPLES[example]:
            lines.append(f"printf '\\033[36m$ {step}\\033[0m\\n' && {step} || return")
    os.write(rc, ("\n".join(lines) + "\n").encode())
    os.lseek(rc, 0, 0)
    os.execv("/bin/bash", ["bash", "--noprofile", "--rcfile", f"/dev/fd/{rc}", "-i"])


def run():
    # Avoid buffering the first resize/input message before select takes over.
    init = json.loads(sys.stdin.buffer.raw.readline())
    example = init.get("example")
    if example and example not in EXAMPLES:
        raise ValueError("未知示例")
    control, child = socket.socketpair()
    read_fd = control.fileno()
    pid, master = pty.fork()
    if not pid:
        control.close()
        resize(0, init["cols"], init["rows"])
        shell(child.fileno(), example, init.get("clean", False), init.get("cwd") or "~")
        os._exit(1)
    child.close()
    scheduler = Scheduler(pid, master, control, emit)
    decode = codecs.getincrementaldecoder("utf-8")("replace")
    emit("distro", os.environ.get("WSL_DISTRO_NAME", "Linux"))
    try:
        emit("identity", dict(user=pwd.getpwuid(os.getuid()).pw_name,
                              distro=os.environ.get("WSL_DISTRO_NAME", "")))
    except KeyError:
        pass
    buffer = status = b""
    outstanding = 0
    os.set_blocking(master, False)
    try:
        while True:
            scheduler.tick()
            reads = [0]
            if read_fd >= 0 and outstanding < 32:
                reads.append(read_fd)
            if outstanding < 32:
                reads.append(master)
            ready, writable, _ = select.select(reads, [master] if scheduler.keys else [], [], 0.1)
            if master in ready:
                try:
                    data = os.read(master, 16384)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        return
                    raise
                if not data:
                    return
                text = decode.decode(data)
                if scheduler.recording:
                    scheduler.recording.append(text)
                emit("output", text)
                outstanding += 1
            # PTY output and prompt notifications have separate queues. Drain
            # earlier output first, including when waiting for renderer ACKs.
            if read_fd in ready and outstanding < 32 and not select.select([master], [], [], 0)[0]:
                chunk = os.read(read_fd, 8192)
                if not chunk:
                    scheduler.disconnected()
                    control.close()
                    read_fd = -1
                else:
                    status += chunk
                    while b"\0" in status:
                        path, status = status.split(b"\0", 1)
                        scheduler.packet(path.decode("utf8","replace"))
            if 0 in ready:
                chunk = os.read(0, 65536)
                if not chunk:
                    return
                buffer += chunk
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    event = json.loads(line)
                    kind = event["kind"]
                    if kind == "close":
                        return
                    if kind == "resize":
                        resize(master, event["cols"], event["rows"])
                    elif kind == "ack":
                        count = event.get("count", 1)
                        if type(count) is int and 1 <= count <= 32:
                            outstanding = max(0, outstanding - count)
                    else:
                        scheduler.event(event)
            if writable and scheduler.keys:
                scheduler.keys = scheduler.keys[os.write(master, scheduler.keys):]
    finally:
        scheduler.archive("已断开", "终端会话结束")
        os.close(master)
        if read_fd >= 0:
            control.close()
        try:
            os.kill(pid, signal.SIGHUP)
        except ProcessLookupError:
            pass


if __name__ == "__main__":
    run()
