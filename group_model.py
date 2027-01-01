"""Shared CLI and desktop group validation, parameter detection and safety policy."""
import math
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


def check_control(rule, value=None):
    if not isinstance(rule, dict):
        raise ValueError("参数控件无效")
    kind = rule.get("kind")
    if kind not in ("text","int","decimal","choice","bool","file","dir","secret"):
        raise ValueError("参数类型无效")
    numeric = kind in ("int","decimal")
    allowed = {"kind"} | ({"min","max"} if numeric else {"options"} if kind == "choice" else set())
    if set(rule) - allowed:
        raise ValueError("控件设置无效")
    lo, hi = rule.get("min"), rule.get("max")
    for field in ("min","max"):
        if field in rule:
            n = rule[field]
            if type(n) not in (float,int) or not -1.7976931348623157e308 <= n <= 1.7976931348623157e308 or (
                    kind=="int" and (n != int(n) or abs(n)>9007199254740991)):
                raise ValueError("数值范围无效")
    if lo is not None and hi is not None and lo > hi:
        raise ValueError("最小值不能大于最大值")
    choices = rule.get("options") if kind=="choice" else ["true","false"]
    if not isinstance(choices,list) or not choices or any(
            not isinstance(x,str) or not x.strip() or not x.isprintable() for x in choices) or len(choices)!=len(set(choices)):
        raise ValueError("选项无效")
    if value is None:
        return
    if kind in ("bool","choice") and value not in choices:
        raise ValueError("请从指定选项中选择")
    if kind in ("file","dir") and not value.startswith("/"):
        raise ValueError("请输入 WSL 绝对路径")
    if numeric:
        pattern = r"[+-]?[0-9]+" if kind=="int" else r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)"
        if not re.fullmatch(pattern,value):
            raise ValueError("数值格式无效")
        x = float(value)
        if not math.isfinite(x) or (lo is not None and x < lo) or (hi is not None and x > hi):
            raise ValueError("数值超出范围")


def sensitive(group):
    return any(r["kind"]=="secret" for r in group.get("controls",{}).values())


def validate(groups):
    if not isinstance(groups, list):
        raise ValueError("顶层必须为数组")
    ids = set()
    names = set()
    for g in groups:
        if not isinstance(g, dict) or set(g) - {"params","mode","disabled","notes","integers","id","folder","favorite","controls"} != {"name", "commands", "cwd", "timeout"}:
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
        controls = g.get("controls", {})
        if not isinstance(controls,dict) or set(controls) - set(parameter_names(g["commands"])) or set(controls).intersection(integers):
            raise ValueError("参数控件引用无效")
        for key, rule in controls.items():
            check_control(rule, params.get(key))
            if rule["kind"]=="secret" and key in params:
                raise ValueError("敏感参数禁止保存默认值")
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
                controls={k:r for k,r in group.get("controls",{}).items() if k in keys},
                integers=[k for k in group.get("integers",[]) if k in keys],
                params={k:v for k,v in group.get("params",{}).items() if k in keys})
