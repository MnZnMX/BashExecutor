import json
import os
import tempfile
from pathlib import Path
from terminal_ui import CYAN, GREEN, RED, YELLOW, ask, say, menu_keys
from runner import ROOT, confirm, execute_batch, parameter_names, parameter_labels

DB = ROOT / "commands/groups.json"


def validate(groups):
    if not isinstance(groups, list):
        raise ValueError("顶层必须为数组")
    names = set()
    for g in groups:
        if not isinstance(g, dict) or set(g) - {"params"} != {"name", "commands", "cwd", "timeout"}:
            raise ValueError("命令组字段错误，参见 README")
        if not isinstance(g["commands"], list) or not g["commands"]:
            raise ValueError("至少需要一条命令")
        for s in [g["name"], g["cwd"], *g["commands"]]:
            if not isinstance(s, str) or not s.strip() or not s.isprintable():
                raise ValueError("请使用非空、可打印的单行文本")
        params = g.get("params", {})
        if not isinstance(params, dict) or not set(params).issubset(parameter_names(g["commands"])):
            raise ValueError("params 必须是对象，键应对应命令中的 $BE_PARAM_参数名")
        for value in params.values():
            if not isinstance(value, str) or not value.strip() or not value.isprintable():
                raise ValueError("参数默认值必须是非空的单行字符串")
        if not g["cwd"].startswith(("/", "~/")) and g["cwd"] != "~":
            raise ValueError("请输入绝对路径或 ~/ 路径")
        if type(g["timeout"]) is not int or not 1 <= g["timeout"] <= 86400:
            raise ValueError("超时应为 1 到 86400 秒")
        if g["name"] in names:
            raise ValueError("重名：" + g["name"])
        names.add(g["name"])
    return groups


def load(path):
    return validate(json.loads(path.read_text(encoding="utf-8-sig")))


def save(groups):
    data = json.dumps(validate(groups), ensure_ascii=False, indent=2)
    DB.parent.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=DB.parent, delete=False) as f:
        tmp = Path(f.name)
    try:
        tmp.write_text(data + "\n", encoding="utf8")
        os.replace(tmp, DB)
    finally:
        tmp.unlink(missing_ok=True)


def index(items, prompt="编号："):
    n = int(ask(prompt))
    if not 1 <= n <= len(items):
        raise ValueError("编号越界")
    return n - 1


def edit(old=None):
    old = old or dict(name="", cwd="~", timeout=60, commands=[])
    def field(label, key):
        return ask(f"{label} [{old[key]}]：").strip() or old[key]
    result = dict(name=field("名称", "name"), cwd=field("工作目录", "cwd"),
                  timeout=int(field("每条超时秒数", "timeout")))
    cmds = old["commands"].copy()
    defaults = old.get("params", {}).copy()
    while True:
        for i, c in enumerate(cmds, 1):
            say(CYAN, i, c)
        names = parameter_labels(cmds)
        if names:
            say(YELLOW, "参数：", "  ".join(
                f"{names[n]}={defaults[n]!r}" if n in defaults else f"{names[n]}（必填）" for n in names))
        else:
            say(CYAN, '参数写法示例：echo "$BE_PARAM_name"')
        action = ask("命令编辑 [回车追加 / e 修改 / d 删除 / m 移动 / p 参数默认值 / s 保存 / q 放弃] ").strip().lower()
        if action == "q":
            return None
        if action == "p":
            if not names:
                say(YELLOW, "请先在命令中加入 $BE_PARAM_名称。")
            for name in names:
                value = ask(f"{names[name]} 默认值（回车保留，- 清除并设为必填）：")
                if value == "-":
                    defaults.pop(name, None)
                elif value.strip() and value.isprintable():
                    defaults[name] = value
            continue
        if action == "s":
            used = {n: defaults[n] for n in names if n in defaults}
            if used:
                result["params"] = used
            result["commands"] = cmds
            return validate([result])[0]
        if not action:
            while True:
                line = ask("命令（空行结束追加）$ ")
                if not line.strip():
                    break
                cmds.append(line)
        elif action in ("e", "d", "m"):
            i = index(cmds)
            if action == "e":
                cmds[i] = ask("新命令 $ ") or cmds[i]
            elif action == "d":
                cmds.pop(i)
            else:
                j = index(cmds, "目标位置：")
                cmds.insert(j, cmds.pop(i))


def show(groups, query=""):
    for i, g in enumerate(groups, 1):
        if query.casefold() in " ".join([g["name"], g["cwd"], *g["commands"]]).casefold():
            say(YELLOW, f"{i:3}  {g['name']}  · {len(g['commands'])} 条 · {g['timeout']}s · {g['cwd']}")


def transfer_path():
    value = ask("WSL JSON 文件路径（绝对路径或 ~/）：").strip()
    p = Path(value).expanduser()
    if not p.is_absolute() or p.suffix.lower() != ".json":
        raise ValueError("需要绝对路径和 .json 扩展名")
    return p


def menu():
    groups = load(DB) if DB.exists() else []
    say(CYAN, "\n━━ Bash 命令组 ━━", os.environ.get("WSL_DISTRO_NAME", "Linux"), "· 当前目录", Path.cwd())
    show(groups)
    print(menu_keys("数字 执行（多个编号用空格分隔） | v 查看 | a 新增 | e 修改 | d 删除 | c 复制 | m 移动 | o 按名称排序"))
    key = input(menu_keys("f 搜索 | i 导入 | x 导出 | q 退出") + " > ").strip().lower()
    if key == "q":
        return False
    ids = key.split()
    if ids and all(v.isdecimal() for v in ids):
        if any(not 1 <= int(v) <= len(groups) for v in ids):
            say(RED, "编号越界")
            return
        if not execute_batch([groups[int(number)-1] for number in ids]) and len(ids) > 1:
            say(YELLOW, "已停止，剩余命令组未执行。")
        say(CYAN, "可继续输入命令组编号，或输入 q 退出。")
        return
    if key == "f":
        show(groups, ask("关键词："))
        ask("按回车返回（执行时使用原编号）")
        return
    if key == "x":
        ids = ask("导出编号（空格分隔，留空全部）：").split()
        if any(not v.isdecimal() or not 1 <= int(v) <= len(groups) for v in ids):
            raise ValueError("编号越界")
        selected = validate([groups[int(v)-1] for v in ids] if ids else groups)
        with transfer_path().open("x", encoding="utf8") as f:
            json.dump(selected, f, ensure_ascii=False, indent=2)
        say(GREEN, "导出成功")
        return
    if key == "i":
        incoming = load(transfer_path())
        show(incoming)
        for g in incoming:
            while any(item["name"] == g["name"] for item in groups):
                g["name"] = ask(f"{g['name']} 已存在，新名称（留空跳过）：").strip()
                if not g["name"]:
                    break
            if g["name"]:
                groups.append(g)
        if not confirm("保存导入结果？"):
            return
    elif key == "a":
        new = edit()
        if not new:
            return
        groups.append(new)
    elif key == "o":
        groups.sort(key=lambda g: g["name"].casefold())
    elif key in ("v", "e", "d", "c", "m"):
        i = index(groups)
        g = groups[i]
        if key == "v":
            say(CYAN, json.dumps(g, ensure_ascii=False, indent=2))
            return
        if key == "d":
            if not confirm("删除 " + g["name"] + "？"):
                return
            groups.pop(i)
        if key == "c":
            groups.append(dict(g, name=ask("副本名称：").strip()))
        if key == "m":
            j = index(groups, "目标位置：")
            groups.insert(j, groups.pop(i))
        if key == "e":
            new = edit(g)
            if not new:
                return
            groups[i] = new
    else:
        return
    save(groups)
    say(GREEN, "已保存")


def run_menu():
    while True:
        try:
            if menu() is False:
                break
        except KeyboardInterrupt:
            say(YELLOW, "\n已中断")
        except EOFError:
            break
        except (OSError, ValueError, RuntimeError) as exc:
            say(RED, "操作失败：", exc)
            try:
                load(DB) if DB.exists() else None
            except (OSError, ValueError):
                say(RED, "请先修复 commands/groups.json，原文件已保留。")
                break


if __name__ == "__main__":
    run_menu()
