"""终端配色仅用于菜单和运行提示。"""
import os
import sys

CYAN = "96"
YELLOW = "1;93"
GREEN = "92"
RED = "1;91"
PURPLE = "95"


def enabled():
    return sys.stdout.isatty() and os.getenv("TERM") != "dumb" and not os.getenv("NO_COLOR")


def color(text, code):
    return f"\033[{code}m{text}\033[0m" if enabled() else text


def say(code, *items, flush=False):
    print(color(" ".join(map(str, items)), code), flush=flush)


def ask(prompt, code=CYAN):
    return input(color(prompt, code))


def menu_keys(line):
    return " | ".join(color(key, PURPLE) + " " + label
                      for key, label in (item.split(" ", 1) for item in line.split(" | ")))


# 在激活虚拟环境前设置，让激活脚本可以保留自己的前缀。
BASH_PROMPT = r"PS1='\[\e[01;32m\]\u@\h\[\e[00m\]:\[\e[01;34m\]\w\[\e[00m\]\$ '"
