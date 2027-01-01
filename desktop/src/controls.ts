import type { Group } from "./groups";
export const labels = {
  text: "文本",
  int: "整数",
  decimal: "小数",
  bool: "布尔",
  choice: "枚举",
  file: "文件",
  dir: "目录",
  secret: "敏感",
};
export type Kind = keyof typeof labels;
export type Rule = {
  kind: Kind;
  min?: number;
  max?: number;
  options?: string[];
};
export function rule(g: Group, k: string): Rule {
  return g.controls && Object.hasOwn(g.controls, k)
    ? g.controls[k]
    : { kind: g.integers?.includes(k) ? "int" : "text" };
}
export const options = (r: Rule) =>
  r.kind === "bool" ? ["true", "false"] : (r.options ?? []);
export function check(r: Rule, v: string) {
  if (!v.trim()) return "必填";
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(v)) return "含不可打印字符";
  if (r.kind === "int" && !/^[+-]?[0-9]+$/.test(v)) return "请输入整数";
  if (
    r.kind === "decimal" &&
    !/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(v)
  )
    return "请输入小数";
  if (["int", "decimal"].includes(r.kind)) {
    if (!Number.isFinite(Number(v))) return "数值超出范围";
    if (r.min !== undefined && Number(v) < r.min) return "最小值 " + r.min;
    if (r.max !== undefined && Number(v) > r.max) return "最大值 " + r.max;
  }
  if (["choice", "bool"].includes(r.kind) && !options(r).includes(v))
    return "请从选项中选择";
  if (["file", "dir"].includes(r.kind) && !v.startsWith("/"))
    return "请使用 WSL 绝对路径";
  return "";
}
export function validateControls(g: Group, keys: string[]) {
  if (g.controls === undefined) return;
  if (
    !g.controls ||
    typeof g.controls !== "object" ||
    Array.isArray(g.controls)
  )
    throw Error("参数控件格式错误");
  for (const [k, r] of Object.entries(g.controls)) {
    if (
      !keys.includes(k) ||
      !r ||
      typeof r.kind !== "string" ||
      !Object.hasOwn(labels, r.kind) ||
      g.integers?.includes(k)
    )
      throw Error(k + " 参数类型无效");
    const numeric = ["int", "decimal"].includes(r.kind);
    const allowed = [
      "kind",
      ...(numeric ? ["min", "max"] : r.kind === "choice" ? ["options"] : []),
    ];
    if (Object.keys(r).some((key) => !allowed.includes(key)))
      throw Error(k + " 控件设置无效");
    if (
      numeric &&
      ([r.min, r.max].some(
        (n) =>
          n !== undefined &&
          (!Number.isFinite(n) ||
            (r.kind === "int" && !Number.isSafeInteger(n))),
      ) ||
        (r.min !== undefined && r.max !== undefined && r.min > r.max))
    )
      throw Error(k + " 参数范围无效");
    if (
      r.kind === "choice" &&
      (!Array.isArray(r.options) ||
        !r.options.length ||
        r.options.some(
          (o) =>
            typeof o !== "string" || !o.trim() || check({ kind: "text" }, o),
        ) ||
        new Set(r.options).size !== r.options.length)
    )
      throw Error(k + " 请提供非空、不重复的选项");
    if (g.params && Object.hasOwn(g.params, k)) {
      if (r.kind === "secret") throw Error(k + " 敏感参数禁止保存默认值");
      const reason = check(r, g.params[k]);
      if (reason) throw Error(k + " 默认值：" + reason);
    }
  }
}
