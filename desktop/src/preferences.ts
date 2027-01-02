import { validConfig } from "./profiles";
import { keyDefaults, keyProblem } from "./shortcuts";
import { reactive, watchEffect } from "vue";
export const defaults = {
  ...keyDefaults,
  searchV2: true,
  wsl: "{}",
  auto: true,
  restoreSpaces: false,
  cleanup: false,
  keepCount: 50,
  keepDays: 30,
  cwd: "~",
  contrast: false,
  font: 15,
  blink: true,
  scroll: 10000,
  timeout: 60,
  expanded: false,
  record: true,
  autoArchive: false,
  autoCleanLogs: false,
  archiveDays: 7,
  logDays: 90,
  logMiB: 512,
  settings: true,
  bottom: true,
};
export type Prefs = typeof defaults;
export function valid(p: Prefs) {
  const range = (v: number, a: number, b: number) =>
    Number.isInteger(v) && v >= a && v <= b;
  return (
    Object.keys(defaults).every(
      (k) => typeof p[k as keyof Prefs] === typeof defaults[k as keyof Prefs],
    ) &&
    /^(~$|~?\/)/.test(p.cwd) &&
    !/[\p{C}]/u.test(p.cwd) &&
    validConfig(p.wsl) &&
    !keyProblem(p) &&
    range(p.archiveDays, 1, 3650) &&
    range(p.logDays, 1, 3650) &&
    range(p.logMiB, 1, 102400) &&
    range(p.keepCount, 1, 1000) &&
    range(p.keepDays, 1, 3650) &&
    range(p.font, 10, 30) &&
    range(p.scroll, 100, 50000) &&
    range(p.timeout, 1, 86400)
  );
}
const key = "bashexecutor.settings.v1";
export function read() {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "{}");
    const value = {
      ...defaults,
      auto: localStorage.getItem("auto") !== "false",
      ...data,
    };
    if (
      !data.searchV2 &&
      data.findGroup === "Ctrl+Shift+F" &&
      (data.searchTerminal === undefined ||
        data.searchTerminal === "Ctrl+Shift+G")
    ) {
      value.findGroup = defaults.findGroup;
      value.searchTerminal = defaults.searchTerminal;
      if (
        Object.entries(data).some(
          ([k, v]) => k !== "searchTerminal" && v === defaults.findGroup,
        )
      )
        value.findGroup = "";
    } else
      for (const k of ["findGroup", "searchTerminal"] as const) {
        if (data[k] === undefined && Object.values(data).includes(defaults[k]))
          value[k] = "";
      }
    value.searchV2 = true;
    if (valid(value)) return value;
  } catch {}
  return { ...defaults };
}
export const prefs = reactive<Prefs>(read());
export function apply(p: Prefs) {
  if (keyProblem(p)) throw Error(keyProblem(p));
  if (!valid(p))
    throw Error("请检查 WSL 配置、目录、字号、回滚、超时、日志和备份范围");
  localStorage.setItem(key, JSON.stringify(p));
  Object.assign(prefs, p);
}
watchEffect(() =>
  document.documentElement.classList.toggle("contrast", prefs.contrast),
);
