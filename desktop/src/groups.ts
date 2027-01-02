import { type Rule, validateControls } from "./controls";
export type Group = {
  favorite?: boolean;
  id?: string;
  folder?: string;
  mode?: "inherit" | "new" | "always";
  disabled?: number[];
  notes?: string[];
  controls?: Record<string, Rule>;
  integers?: string[];
  name: string;
  cwd: string;
  timeout: number;
  commands: string[];
  params?: Record<string, string>;
};
import type { Profile } from "./profiles";
export type Job = {
  profile?: Profile;
  record?: boolean;
  parent?: string;
  groups: Group[];
  bindings: Record<string, string>[];
};
export type Batch = {
  id: number;
  groups: { name: string; count: number }[];
  total: number;
};
export type Progress = Batch & {
  index: number;
  done: number;
  elapsed: number;
  stepElapsed: number;
  attempt: number;
};
export type Status = {
  busySeconds: number;
  task?: Progress;
  queue: Batch[];
  recent?: Progress & { failed: boolean; message: string };
  phase: string;
  waiting: number;
  progress: string;
  paused: boolean;
};
export const labels: Record<string, string> = {
  starting: "连接中",
  ready: "空闲",
  editing: "编辑中",
  busy: "忙碌",
  checking: "检查中",
  accepted: "已接收",
  preparing: "准备中",
  confirm: "等待确认",
  running: "执行中",
  stopping: "正在停止",
  interrupting: "中断中",
  unknown: "状态未知",
  closed: "已断开",
};
export const fresh = (): Status => ({
  phase: "starting",
  busySeconds: 0,
  queue: [],
  waiting: 0,
  progress: "",
  paused: false,
});
export const blank = (): Group => ({
  name: "",
  cwd: "~",
  timeout: 60,
  commands: [""],
});
export const examples: Group[] = [
  { ...blank(), name: "环境检查", commands: ["pwd", "whoami", "uname -sr"] },
  { ...blank(), name: "磁盘与内存", commands: ["df -h /", "free -h"] },
  {
    ...blank(),
    name: "工具版本",
    commands: ["bash --version", "python3 --version"],
  },
];
export function parameters(groups: Group[]) {
  const found = new Map<
    string,
    { key: string; label: string; defaults: Set<string> }
  >();
  for (const group of groups)
    for (const cmd of group.commands) {
      for (const match of cmd.matchAll(
        /\$(?:\{[!#]?)?BE_PARAM_([a-zA-Z0-9_]+)/g,
      )) {
        const key = match[1];
        if (!found.has(key))
          found.set(key, {
            key,
            label: /^\d+$/.test(key) ? "BE_PARAM_" + key : key,
            defaults: new Set(),
          });
        const entry = found.get(key)!;
        const alias = cmd.match(
          /^\s*(?:export\s+)?(\w+)="?\$\{?BE_PARAM_\d+\}?"?\s*$/,
        );
        if (alias) entry.label = alias[1] + " (BE_PARAM_" + key + ")";
        const val = group.params?.[key];
        if (typeof val === "string") entry.defaults.add(val);
      }
    }
  return [...found.values()];
}
const printable = (s: unknown) =>
  typeof s === "string" && s.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s);
export function validate(list: Group[]) {
  if (!Array.isArray(list)) throw Error("JSON 顶层必须是数组");
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const g of list) {
    if (
      !g ||
      !printable(g.name) ||
      Object.keys(g).some(
        (k) =>
          ![
            "name",
            "id",
            "folder",
            "favorite",
            "cwd",
            "timeout",
            "commands",
            "params",
            "mode",
            "notes",
            "disabled",
            "integers",
            "controls",
          ].includes(k),
      )
    )
      throw Error("请填写有效名称并使用 CLI v1 格式");
    if (g.favorite !== undefined && typeof g.favorite !== "boolean")
      throw Error("收藏标记无效");
    if (g.folder !== undefined) checkFolder(g.folder);
    if (g.id !== undefined) {
      if (
        typeof g.id !== "string" ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(g.id) ||
        ids.has(g.id)
      )
        throw Error("无效或重复的命令组 ID");
      ids.add(g.id);
    }
    if (names.has(g.name)) throw Error("名称重复：" + g.name);
    names.add(g.name);
    if (!printable(g.cwd) || !/^(\/|~\/|~$)/.test(g.cwd))
      throw Error("请输入 WSL 绝对路径或 ~/ 路径");
    if (!Number.isInteger(g.timeout) || g.timeout < 1 || g.timeout > 86400)
      throw Error("超时须为 1 至 86400 秒");
    if (
      !Array.isArray(g.commands) ||
      !g.commands.length ||
      !g.commands.every(printable)
    )
      throw Error("请填写命令，每行一条，不能有空行或控制字符");
    const keys = parameters([g]).map((p) => p.key);
    if (g.mode !== undefined && !["new", "inherit", "always"].includes(g.mode))
      throw Error("工作目录策略无效");
    if (
      g.disabled !== undefined &&
      (!Array.isArray(g.disabled) ||
        g.disabled.some(
          (i) => !Number.isInteger(i) || i < 0 || i >= g.commands.length,
        ))
    )
      throw Error("禁用序号无效");
    if (
      g.notes !== undefined &&
      (!Array.isArray(g.notes) ||
        g.notes.length !== g.commands.length ||
        g.notes.some((n) => n !== "" && !printable(n)))
    )
      throw Error("注释无效");
    if (
      g.integers !== undefined &&
      (!Array.isArray(g.integers) ||
        g.integers.some(
          (k) =>
            !keys.includes(k) ||
            (g.params?.[k] !== undefined && !integer.test(g.params[k])),
        ))
    )
      throw Error("整数参数或默认值无效");
    if (
      g.params !== undefined &&
      (!g.params ||
        typeof g.params !== "object" ||
        Array.isArray(g.params) ||
        Object.entries(g.params).some(
          ([k, v]) => !keys.includes(k) || !printable(v),
        ))
    )
      throw Error("参数默认值须为命令中引用的非空字符串");
    validateControls(g, keys);
  }
  return list;
}
export const parse = (s: string) => decodeLibrary(s).groups;
export type Scheme = { name: string; steps: { id: string; split: string[] }[] };
export type DraftStep = { group: Group; split: string[] };
export function schemesOf(value: unknown): Scheme[] {
  if (value === undefined) return [];
  const seen = new Set<string>();
  if (!Array.isArray(value)) throw Error("执行方案列表无效");
  return value.map((s) => {
    if (
      typeof s?.name !== "string" ||
      !s.name.trim() ||
      s.name.trim() !== s.name ||
      s.name.length > 60 ||
      !printable(s.name) ||
      seen.has(s.name) ||
      !Array.isArray(s.steps) ||
      !s.steps.length
    )
      throw Error("执行方案名称或步骤无效");
    seen.add(s.name);
    return {
      name: s.name,
      steps: s.steps.map((a: any) => {
        if (
          typeof a?.id !== "string" ||
          !/^[A-Za-z0-9_-]{1,80}$/.test(a.id) ||
          !Array.isArray(a.split) ||
          a.split.some(
            (k: unknown) => typeof k !== "string" || !/^\w+$/.test(k),
          )
        )
          throw Error("方案引用或参数绑定无效");
        return { id: a.id, split: [...a.split] };
      }),
    };
  });
}
export function decodeLibrary(s: string) {
  const data = JSON.parse(s.replace(/^\uFEFF/, ""));
  const old = Array.isArray(data);
  if (!old && data?.version !== 2) throw Error("无法识别的文件版本");
  const paths = old ? [] : (data.folders ?? []);
  if (!Array.isArray(paths)) throw Error("文件夹格式无效");
  paths.forEach(checkFolder);
  const groups = validate(old ? data : data.groups);
  return {
    groups,
    paths: folders(groups, paths),
    old,
    schemes: schemesOf(data.schemes),
  };
}
export function libraryData(
  list: Group[],
  paths: string[],
  schemes: Scheme[] = [],
) {
  const dirs = folders(list, paths);
  dirs.forEach(checkFolder);
  validate(list);
  if (schemes.length)
    return {
      version: 2,
      groups: list,
      folders: dirs,
      schemes: schemesOf(schemes),
    };
  return dirs.length ? { version: 2, groups: list, folders: dirs } : list;
}
export function unique(name: string, list: Group[]) {
  let n = 2,
    candidate = name;
  while (list.some((g) => g.name === candidate))
    candidate = name + " (" + n++ + ")";
  return candidate;
}
export function move<T>(items: T[], i: number, delta: number) {
  if (i < 0 || i + delta < 0 || i + delta >= items.length) return;
  items.splice(i + delta, 0, items.splice(i, 1)[0]);
}

export const integer = /^[+-]?[0-9]+$/;
export const modes = {
  inherit: "继承当前终端目录",
  new: "仅新建终端时指定目录",
  always: "每次执行前切换目录",
};
export const startPath = (g: Group, cwd = "~") =>
  g.mode === "inherit" ? cwd : g.cwd;
export const enabled = (g: Group) =>
  g.commands.filter((_, i) => !g.disabled?.includes(i));
export type Target = {
  profile?: Profile;
  id: number;
  title: string;
  path: string;
  distro: string;
  done: boolean;
  status: Status;
};
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
// Preview mirror of group_model.RISK. Bash always checks again.
export const risk = new RegExp(
  "(?<![\\w-])(?:rm|rmdir|unlink|shred|dd|mkfs\\w*|wipefs|fdisk|parted|sudo|su|doas|chmod|chown|truncate|shutdown|reboot|poweroff|halt|kill\\w*|pkill|cp|tee|install|mv|rsync|eval|exec|source|bash|sh|zsh|python\\d*|powershell|pwsh|cmd|wsl|del|format|diskpart|systemctl|xargs)(?![\\w-])|git\\s+.*(?:reset|clean|restore|checkout|push.*-f|branch.*-D)|(?:docker|podman|kubectl|apt\\w*|pip\\d*)\\s+.*(?:delete|prune|remove|purge|uninstall|down)|sed\\s+.*-\\w*i|\\|\\s*(?:ba)?sh\\b|-delete\\b|\\b(?:drop|truncate)\\s+(?:database|table)|>|:\\(\\)|\\$\\(|`",
  "i",
);

export function duration(seconds: number) {
  const part = (n: number) => String(n).padStart(2, "0");
  return part(Math.floor(seconds / 60)) + ":" + part(seconds % 60);
}
export function describe(s: Status) {
  if (s.paused && s.phase === "ready") return "已暂停";
  return labels[s.phase];
}

export function checkFolder(path: string) {
  if (
    !printable(path) ||
    path.includes("\\") ||
    path
      .split("/")
      .some((p) => !p.trim() || p.trim() !== p || p === "." || p === "..")
  )
    throw Error("文件夹请使用非空名称，多级用 / 分隔");
}
export function folders(list: Group[], extra: string[] = []) {
  const dirs = new Set<string>();
  for (const path of [...extra, ...list.map((g) => g.folder || "")]) {
    if (!path) continue;
    const parts = path.split("/");
    parts.forEach((_, i) => dirs.add(parts.slice(0, i + 1).join("/")));
  }
  return [...dirs].sort((a, b) => a.localeCompare(b, "zh-CN"));
}
export const inside = (s: string, path: string) =>
  s === path || s.startsWith(path + "/");
