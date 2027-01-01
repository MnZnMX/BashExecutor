"""Shared CLI and desktop group validation, parameter detection and safety policy."""
import re

RISK = re.compile(
    r"(?<![\w-])(?:rm|rmdir|unlink|shred|dd|mkfs\w*|wipefs|fdisk|parted|"
    r"sudo|su|doas|chmod|chown|truncate|shutdown|reboot|poweroff|halt|"
    r"kill\w*|pkill|cp|tee|install|mv|rsync|eval|exec|source|bash|sh|zsh|python\d*|"
    r"powershell|pwsh|cmd|wsl|del|format|diskpart|systemctl|xargs)(?![\w-])"
    r"|git\s+.*(?:reset|clean|restore|checkout|push.*-f|branch.*-D)"
    r"|(?:docker|podman|kubectl|apt\w*|pip\d*)\s+.*(?:delete|prune|remove|purge|uninstall|down)"
    r"|sed\s+.*-\w*i|\|\s*(?:ba)?sh\b|-delete\b|\b(?:drop|truncate)\s+(?:database|table)|>|:\(\)|\$\(|`", re.I)
VAR = re.compile(r"\$(?:\{[!#]?)?([A-Za-z_][A-Za-z_0-9]*)")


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


def validate(groups):
    if not isinstance(groups, list):
        raise ValueError("顶层必须为数组")
    ids = set()
    names = set()
    for g in groups:
        if not isinstance(g, dict) or set(g) - {"params","mode","disabled","notes","integers","id","folder","favorite"} != {"name", "commands", "cwd", "timeout"}:
            raise ValueError("命令组字段错误，参见 README")
        if not isinstance(g["commands"], list) or not g["commands"]:
            raise ValueError("至少需要一条命令")
        for s in [g["name"], g["cwd"], *g["commands"]]:
            if not isinstance(s, str) or not s.strip() or not s.isprintable():
                raise ValueError("请使用非空、可打印的单行文本")
        if g.get("mode","new") not in ("inherit","new","always"):
            raise ValueError("工作目录策略无效")
        disabled = g.get("disabled", [])
        if not isinstance(disabled,list) or any(type(i) != int or not 0 <= i < len(g["commands"]) for i in disabled):
            raise ValueError("禁用序号无效")
        notes = g.get("notes", [""] * len(g["commands"]))
        if not isinstance(notes,list) or len(notes) != len(g["commands"]) or any(not isinstance(n,str) or not n.isprintable() for n in notes):
            raise ValueError("命令注释无效")
        integers = g.get("integers", [])
        if not isinstance(integers,list) or any(k not in parameter_names(g["commands"]) for k in integers):
            raise ValueError("参数类型无效")
        if "favorite" in g and not isinstance(g["favorite"], bool):
            raise ValueError("收藏标记无效")
        if "id" in g:
            uid = g["id"]
            if not isinstance(uid,str) or not re.fullmatch("[A-Za-z0-9_-]{1,80}",uid) or uid in ids:
                raise ValueError("命令组 ID 无效或重复")
            ids.add(uid)
        if "folder" in g:
            path = g["folder"]
            if not isinstance(path,str) or not path.isprintable() or "\\" in path or any(p in ("",".","..") or p.strip()!=p for p in path.split("/")):
                raise ValueError("文件夹路径无效")
        params = g.get("params", {})
        if not isinstance(params, dict) or not set(params).issubset(parameter_names(g["commands"])):
            raise ValueError("params 必须是对象，键应对应命令中的 $BE_PARAM_参数名")
        for key in integers:
            if key in params and not re.fullmatch(r"[+-]?[0-9]+", str(params[key])):
                raise ValueError("整数默认值无效")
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


def enabled_group(group):
    commands = [c for i,c in enumerate(group["commands"]) if i not in group.get("disabled", [])]
    if not commands:
        raise ValueError(group["name"] + " 没有启用的命令")
    keys = parameter_names(commands)
    return dict(group, commands=commands, disabled=[], notes=[""]*len(commands),
                integers=[k for k in group.get("integers",[]) if k in keys],
                params={k:v for k,v in group.get("params",{}).items() if k in keys})
