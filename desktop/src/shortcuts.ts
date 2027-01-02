export const shortcuts = {
  newSpace: ["新建工作区", "Ctrl+Shift+T"],
  splitRight: ["向右分屏", "Ctrl+Shift+R"],
  splitDown: ["向下分屏", "Ctrl+Shift+D"],
  maximizePane: ["最大化或还原终端", "Ctrl+Shift+M"],
  searchTerminal: ["搜索终端内容", "Ctrl+Shift+F"],
  findGroup: ["搜索命令组", "Ctrl+Shift+G"],
  previewGroups: ["预览所选命令组", "Ctrl+Shift+P"],
  showPlans: ["打开方案列表", "Ctrl+Shift+B"],
  showHistory: ["打开执行历史", "Ctrl+Shift+H"],
  showSettings: ["打开软件设置", "Ctrl+Shift+S"],
} as const;
export type Action = keyof typeof shortcuts;
export const actions = Object.keys(shortcuts) as Action[];
export const keyDefaults = Object.fromEntries(
  actions.map((k) => [k, shortcuts[k][1]]),
) as Record<Action, string>;
export function chord(e: KeyboardEvent) {
  if (
    !e.ctrlKey ||
    e.metaKey ||
    e.shiftKey === e.altKey ||
    e.isComposing ||
    e.getModifierState("AltGraph")
  )
    return "";
  const key = e.code.replace(/^(Key|Digit)/, "");
  if (!/^[A-Z0-9]$/.test(key)) return "";
  return "Ctrl+" + (e.shiftKey ? "Shift" : "Alt") + "+" + key;
}
export function keyProblem(p: Record<Action, string>) {
  const seen = new Map<string, string>();
  for (const k of actions) {
    const v = p[k];
    if (v === "") continue;
    if (
      !/^Ctrl\+(Shift|Alt)\+[A-Z0-9]$/.test(v) ||
      ["Ctrl+Shift+C", "Ctrl+Shift+V", "Ctrl+Shift+X", "Ctrl+Shift+Z"].includes(
        v,
      )
    )
      return shortcuts[k][0] + " 的组合无效或已保留";
    if (seen.has(v))
      return v + " 冲突：" + seen.get(v) + "、" + shortcuts[k][0];
    seen.set(v, shortcuts[k][0]);
  }
  return "";
}
