"""Bash integration and independent per-PTY execution queue."""
import os
import re
import shlex
import time
from collections import deque

if "validate" not in globals():
    from pathlib import Path
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    from group_model import check_control, sensitive, enabled_group, validate, parameter_names, VAR, RISK, PREFIX

# Only trigger the fixed launcher if Readline reports a blank line.
# Never paste command text into keyboard input.
WAKE = b"\x1b[99;5~"
# An invisible, per-session OSC orders the log boundary with PTY output.
# The separate status socket can be read after Bash has already printed PS1.
BOUNDARY = "\x1b]9999;BE-" + os.urandom(16).hex() + "\x07"
HOOK = r"""
__be_prompt() {
    local rc=$?
    builtin printf '%s' '__BE_BOUNDARY__' >&2
    builtin printf 'P%s:%s\0' "$rc" "$PWD" >&71
    return "$rc"
}
__be_check() {
    if [[ -z $READLINE_LINE && $BASHPID == $$ ]]; then
        READLINE_LINE=' __be_launch'
        READLINE_POINT=12
        builtin printf 'A\0' >&71
    else
        builtin printf 'D\0' >&71
    fi
}
__be_launch() {
    local __be_payload __be_empty
    builtin printf 'L\0' >&71
    IFS= builtin read -r -t 5 -d '' -u 71 __be_payload || return 125
    builtin eval "$__be_payload" || return $?
    IFS= builtin read -r -d '' -u 71 __be_payload || return 125
    builtin eval "$__be_payload"
}
bind -x '"\e[99;5~":__be_check'
PROMPT_COMMAND=(__be_prompt "${PROMPT_COMMAND[@]}")
""".replace("__BE_BOUNDARY__", BOUNDARY)


PRIVATE = re.compile(r"password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|密码|密钥|口令", re.I)
ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|.)")


class Recording:
    """Keep a bounded tail per attempt, never the interactive terminal stream."""
    def __init__(self, job, path):
        self.record = dict(start=int(time.time()*1000), cwd=path, distro=os.getenv("WSL_DISTRO_NAME","WSL"),
                           job=job, attempts=[], output=[])
        self.begin = time.monotonic()
        self.current = None
        self.limit = max(256, min(65536, 524288 // sum(len(g["commands"]) for g in job["groups"])))

    def start(self, ordinal, attempt, path):
        self.current = dict(step=ordinal, number=attempt, path=path, truncated=False)
        self.since = time.monotonic()
        self.text = ""
        self.sealed = False

    def append(self, data):
        if self.current is None or self.sealed:
            return
        offset = max(0,len(self.text)-len(BOUNDARY)+1)
        self.text += data
        pos = self.text.find(BOUNDARY,offset)
        if pos >= 0:
            self.text = self.text[:pos]
            self.sealed = True
        cap = self.limit + len(BOUNDARY)
        if len(self.text)>cap:
            self.text = self.text[-cap:]
            self.current["truncated"] = True

    def end(self, result, code=None):
        if self.current is None:
            return
        if len(self.text)>self.limit:
            self.text=self.text[-self.limit:]
            self.current["truncated"]=True
        self.current.update(result=result, code=code, ms=round((time.monotonic()-self.since)*1000))
        self.record["attempts"].append(self.current)
        self.record["output"].append(ANSI.sub("",self.text).replace("\r\n","\n"))
        self.current = None

    def finish(self, result, message, done):
        self.end(result)
        self.record.update(result=result, message=message, done=done, ms=round((time.monotonic()-self.begin)*1000))
        return self.record


class Scheduler:
    def __init__(self, pid, master, control, emit):
        self.pid, self.master, self.control, self.emit = pid, master, control, emit
        self.phase = "starting"
        self.path = ""
        self.steps = deque()
        self.waiting = deque()
        self.keys = b""
        self.deadline = None
        self.attempt = 1
        self.last = None
        self.counter = 0
        self.blocked = False
        self.serial = 0
        self.active = self.recent = None
        self.started = self.step_started = None
        self.busy_since = None
        self.recording = None

    def progress(self):
        if not self.active:
            return None
        now = time.monotonic()
        total = self.active["total"]
        return dict(**self.active, done=total-len(self.steps), attempt=self.attempt,
                    index=self.steps[0]["index"] if self.steps else len(self.active["groups"])-1,
                    elapsed=int(now-self.started),
                    stepElapsed=int(now-self.step_started) if self.step_started else 0)

    def foreground(self):
        return os.tcgetpgrp(self.master) == self.pid

    def report(self):
        phase = self.phase
        if phase in ("ready", "editing", "busy") and not self.foreground():
            phase = "busy"
        if phase == "busy":
            self.busy_since = self.busy_since or time.monotonic()
        else:
            self.busy_since = None
        state = dict(phase=phase, waiting=len(self.waiting), paused=self.blocked,
                     busySeconds=int(time.monotonic()-self.busy_since) if self.busy_since else 0,
                     task=self.progress(), recent=self.recent,
                     queue=[b["info"] for b in self.waiting],
                     progress=self.steps[0]["label"] if self.steps else "")
        if state != self.last:
            self.emit("state", state)
            self.last = state

    def send(self, text):
        self.control.sendall(text.encode() + b"\0")

    def archive(self, result, message):
        if self.recording:
            data = self.recording.finish(result, message, self.active["total"]-len(self.steps))
            self.recording = None
            self.emit("history", data)

    def finish(self, message, failed=True, result="失败"):
        self.archive(result if failed else "成功", message)
        self.emit("result", dict(error=failed, message=message))
        if self.active:
            self.recent = dict(**self.progress(), failed=failed, message=message)
        self.active = self.step_started = None
        self.steps.clear()
        self.deadline = None
        self.attempt = 1
        self.blocked = (self.blocked or failed) and bool(self.waiting)

    def submit(self, event):
        try:
            if self.phase == "unknown":
                raise ValueError("未知会话，无法自动下发命令")
            groups = event["groups"]
            if not groups or len(self.waiting) >= 20:
                raise ValueError("空批次或等待队列已满")
            values = event.get("bindings", [event.get("params",{})]*len(groups))
            if not isinstance(values,list) or len(values) != len(groups):
                raise ValueError("参数组数量不匹配")
            steps = []
            summary = []
            for index, (group, params) in enumerate(zip(groups, values)):
                validate([group])
                group = enabled_group(group)
                summary.append(dict(name=group["name"], count=len(group["commands"])))
                setup = []
                if group.get("mode") == "always":
                    setup.append("builtin cd -- " + shlex.quote(os.path.expanduser(group["cwd"])))
                for key in parameter_names(group["commands"]):
                    value = params[key]
                    if not isinstance(value, str) or not value.isprintable() or not value.strip():
                        raise ValueError("参数不能为空")
                    if key in group["integers"] and not re.fullmatch(r"[+-]?[0-9]+", value):
                        raise ValueError(key+" 必须为整数")
                    if key in group["controls"]:
                        check_control(group["controls"][key], value)
                    setup.append("builtin export " + PREFIX + key + "=" + shlex.quote(value))
                for i, cmd in enumerate(group["commands"], 1):
                    if len(cmd.encode()) > 32768:
                        raise ValueError("单条命令超过 32 KiB")
                    steps.append(dict(index=index, cmd=cmd, timeout=group["timeout"],
                                      setup=" && ".join(setup) if i == 1 and setup else ":",
                                      label=f"{group['name']} · {i}/{len(group['commands'])}"))
            if len(str(steps).encode()) > 131072:
                raise ValueError("批次超过 128 KiB")
            if (self.phase != "ready" or self.blocked or not self.foreground()) and not event.get("queue"):
                raise ValueError("终端状态已变化，请重新选择目标或排队")
            self.serial += 1
            # Do not archive disabled commands, unused defaults, or comments.
            snapshot = [enabled_group(g) for g in groups]
            capture = event.get("record") is True and not any(map(sensitive, snapshot)) and not any(
                PRIVATE.search(c) for g in snapshot for c in g["commands"])
            job = dict(groups=snapshot,bindings=[{k:v[k] for k in parameter_names(g["commands"])}
                                                  for g,v in zip(snapshot,values)],
                       record=capture, parent=event.get("parent"))
            self.waiting.append(dict(info=dict(id=self.serial, groups=summary, total=len(steps)),
                                     steps=steps, job=job))
        except (TypeError, ValueError, KeyError) as exc:
            self.emit("result", dict(error=True, message=f"未提交：{exc}"))

    def tick(self):
        if self.deadline and time.monotonic() >= self.deadline:
            self.deadline = None
            if self.phase == "running":
                self.keys += b"\x03"
                self.phase = "interrupting"
                self.deadline = time.monotonic() + 3
            else:
                self.finish("未收到 Bash 就绪确认，已停止自动执行")
                self.phase = "unknown"
        if self.phase == "ready" and not self.keys and self.foreground() and not self.blocked:
            if not self.steps and self.waiting:
                batch = self.waiting.popleft()
                self.active = batch["info"]
                self.started = time.monotonic()
                self.recent = None
                self.steps.extend(batch["steps"])
                if batch["job"]["record"]:
                    self.recording = Recording(batch["job"],self.path)
            if self.steps:
                self.phase = "checking"
                self.keys = WAKE
                self.deadline = time.monotonic() + 3
        self.report()

    def disconnected(self):
        self.finish("Bash 控制通道已关闭，停止调度")
        self.waiting.clear()
        self.phase = "unknown"

    def event(self, event):
        kind = event["kind"]
        if kind == "input":
            if self.phase in ("checking", "accepted", "preparing", "confirm", "interrupting", "stopping"):
                return
            data = event["data"]
            if self.phase in ("ready", "editing", "busy"):
                self.phase = "busy" if any(k in data for k in "\r\n\x03") else "editing"
            self.keys += data.encode()
        elif kind == "submit":
            self.submit(event)
        elif kind == "answer" and self.phase == "confirm" and event.get("token") == self.counter:
            if event.get("answer") == self.answer:
                self.execute()
            else:
                self.send("return 125")
                self.finish("已取消本批次", result="已取消")
                self.phase = "busy"
        elif kind in ("cancel", "take", "inspect", "reorder", "clear"):
            ids = [b["info"]["id"] for b in self.waiting]
            if kind == "reorder":
                order = event.get("order", [])
                if sorted(order) == sorted(ids):
                    self.waiting = deque(self.waiting[ids.index(i)] for i in order)
                else:
                    self.emit("result", dict(error=True, message="队列已变化，请重新排序"))
            elif kind == "clear":
                targets = event.get("ids", ids)
                self.waiting = deque(b for b in self.waiting if b["info"]["id"] not in targets)
            elif event.get("id") in ids:
                batch = self.waiting[ids.index(event["id"])]
                if kind == "inspect":
                    self.emit("details", dict(id=event["id"], commands=[s["cmd"] for s in batch["steps"]]))
                else:
                    self.waiting.remove(batch)
                    if kind == "take":
                        self.emit("review", batch["job"])
            else:
                self.emit("result", dict(error=True, message="该批次已不在等待队列中"))
            if not self.steps and not self.waiting:
                self.blocked = False
        elif kind in ("pause", "resume", "stop"):
            if "id" in event and event["id"] != (self.active or {}).get("id"):
                return
            if kind != "stop":
                self.blocked = kind == "pause" and bool(self.steps or self.waiting)
            elif self.steps and self.phase != "stopping":
                if self.phase == "confirm":
                    self.send("return 125")
                elif self.phase in ("checking", "accepted", "preparing", "running", "interrupting"):
                    self.keys = b"\x03"
                else:
                    self.finish("已停止本批次", result="已停止")
                    return
                self.phase = "stopping"
                self.deadline = time.monotonic() + 3

    def packet(self, data):
        if data.startswith("P"):
            status, _, self.path = data[1:].partition(":")
            self.emit("prompt", self.path)
            # A paused batch can coexist with manual commands. Their prompt
            # must never count as completion of the pending automatic step.
            if self.steps and self.phase not in ("editing","busy","ready"):
                self.step_started = None
                if self.recording:
                    outcome = {"stopping":"已停止","interrupting":"超时"}.get(
                        self.phase, "成功" if status=="0" else "失败")
                    self.recording.end(outcome, int(status) if status.isdigit() else None)
                if self.phase == "stopping":
                    self.finish("已停止本批次", result="已停止")
                elif self.phase == "interrupting" and self.attempt == 1:
                    self.attempt = 2
                    self.emit("result", dict(error=True, message="超时，原会话重试一次"))
                elif self.phase == "running" and status == "0":
                    self.steps.popleft()
                    self.attempt = 1
                    if not self.steps:
                        self.finish("批次执行成功", False)
                else:
                    if self.phase == "interrupting":
                        self.finish("超时重试失败", result="超时")
                    else:
                        self.finish(f"批次停止 · exit={status}")
            self.phase = "ready"
            self.deadline = None
        elif data == "D" and self.phase == "checking":
            self.phase = "editing"
            self.deadline = None
            self.finish("检测到未提交的输入，已保留原文并取消执行")
        elif data == "A" and self.phase == "checking" and self.foreground():
            self.phase = "accepted"
            self.keys = b"\r"
        elif data == "L" and self.phase == "accepted":
            step = self.steps[0]
            cmd = step["cmd"]
            names = sorted(set(VAR.findall(cmd)))
            chunks = [step["setup"], "__be_empty=''"]
            if len(cmd) > 50 and len(names) >= 2:
                for key in names:
                    chunks.append('[[ -n "${' + key + ':-}" ]] || __be_empty+=" ' + key + '"')
            chunks.append(r"""builtin printf 'V%s:%s\0' "$__be_empty" "$PWD" >&71""")
            self.phase = "preparing"
            self.send(" && ".join("{ " + c + "; }" for c in chunks))
        elif data.startswith("V") and self.phase == "preparing":
            cmd = self.steps[0]["cmd"]
            empty, _, self.path = data[1:].partition(":")
            risk = bool(RISK.search(cmd))
            if risk or empty:
                self.phase = "confirm"
                self.deadline = None
                self.counter += 1
                self.answer = "RUN" if risk else "y"
                self.emit("confirm", dict(token=self.counter, command=cmd, path=self.path, label=self.steps[0]["label"],
                                          risk=risk, empty=empty.strip(), attempt=self.attempt))
            else:
                self.execute()

    def execute(self):
        step = self.steps[0]
        if self.recording:
            self.recording.start(self.active["total"]-len(self.steps), self.attempt, self.path)
        self.emit("step", step["cmd"])
        self.phase = "running"
        self.step_started = time.monotonic()
        self.deadline = time.monotonic() + step["timeout"]
        self.send("set -o pipefail; " + step["cmd"])
