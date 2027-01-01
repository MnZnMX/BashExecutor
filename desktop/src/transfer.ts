import {
  validate,
  unique,
  clone,
  folders,
  checkFolder,
  type Scheme,
  type Group,
} from "./groups";
export type Action = "skip" | "copy" | "replace" | "add";
export function unpack(raw: string) {
  const data = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (!Array.isArray(data) && data?.version !== 2)
    throw Error("无法识别的文件版本");
  if (data.folders !== undefined) {
    if (!Array.isArray(data.folders)) throw Error("文件夹列表无效");
    data.folders.forEach(checkFolder);
  }
  const list = Array.isArray(data) ? data : data.groups;
  if (!Array.isArray(list)) throw Error("缺少命令组数组");
  list.forEach((g, i) => {
    try {
      validate([g]);
    } catch (e) {
      throw Error("第 " + (i + 1) + " 组：" + e);
    }
  });
  return validate(list);
}
export function same(a: Group, b: Group) {
  const stable = ({ id, ...rest }: Group) =>
    JSON.stringify(rest, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    );
  return stable(a) === stable(b);
}
export function plan(local: Group[], incoming: Group[], target = "") {
  if (target) checkFolder(target);
  const reserved = [...local, ...incoming];
  return incoming.map((source) => {
    const g = clone(source);
    if (target) g.folder = target + (g.folder ? "/" + g.folder : "");
    const byId = g.id ? local.find((x) => x.id === g.id) : undefined;
    const byName = local.find((x) => x.name === g.name);
    const old = byId ?? byName;
    const equal = old && same(old, g);
    const name = old ? unique(g.name, reserved) : g.name;
    reserved.push({ ...g, name });
    const action: Action = !old ? "add" : equal ? "skip" : "copy";
    return {
      g,
      old,
      name,
      action: action as Action,
      reason: equal ? "内容相同" : byId ? "同 ID" : byName ? "同名" : "新增",
    };
  });
}
export type Row = ReturnType<typeof plan>[number];
export function merge(local: Group[], rows: Row[]) {
  const next = local.slice();
  const replaced = new Set<number>();
  for (const row of rows) {
    const { g, old, action } = row;
    if (action === "skip") continue;
    if (action === "replace") {
      const i = local.findIndex((x) => x.name === old?.name);
      if (i < 0 || replaced.has(i))
        throw Error("替换目标无效或重复，请重新检查");
      replaced.add(i);
      next[i] = { ...g, id: local[i].id || crypto.randomUUID() };
    } else
      next.push({
        ...g,
        name: row.name.trim(),
        id:
          action === "copy" ? crypto.randomUUID() : g.id || crypto.randomUUID(),
      });
  }
  return validate(next);
}
export function pack(
  list: Group[],
  personal: boolean,
  structure: boolean,
  notes: boolean,
  legacy: boolean,
  paths: string[] = [],
  schemes: Scheme[] = [],
) {
  const groups = clone(list);
  for (const g of groups) {
    if (!personal || legacy) delete g.favorite;
    if (!personal) delete g.params;
    else if (g.params)
      for (const k of Object.keys(g.params))
        if (
          /password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|密码|密钥|口令/i.test(
            k,
          ) ||
          g.commands.some((c) =>
            /password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|密码|密钥|口令/i.test(
              c,
            ),
          )
        )
          delete g.params[k];
    if (!structure) delete g.folder;
    if (!notes) delete g.notes;
    if (legacy) {
      if (
        g.disabled?.length ||
        g.integers?.length ||
        g.controls ||
        g.mode === "always" ||
        (g.mode === "inherit" && g.cwd !== "~")
      )
        throw Error(
          g.name + " 含 v1 无法表达的禁用项、参数控件或目录策略，请使用 v2",
        );
      delete g.id;
      delete g.folder;
      delete g.mode;
      delete g.notes;
      delete g.disabled;
      delete g.integers;
    }
  }
  const ids = new Set(groups.map((g) => g.id));
  const portable = personal
    ? schemes.filter((s) => s.steps.every((x) => ids.has(x.id)))
    : [];
  return legacy
    ? groups
    : {
        version: 2,
        groups,
        ...(portable.length ? { schemes: portable } : {}),
        folders: structure ? folders(groups, paths) : [],
      };
}

// Map each incoming ID to the actual destination chosen in the conflict dialog.
export function importSchemes(
  local: Scheme[],
  incoming: Scheme[],
  rows: Row[],
  next: Group[],
) {
  const mapped = new Map<string, string>();
  for (const r of rows) {
    if (!r.g.id) continue;
    const dest =
      r.action === "skip"
        ? r.old
        : next.find(
            (g) =>
              g.name === (r.action === "replace" ? r.g.name : r.name.trim()),
          );
    if (!dest?.id) continue;
    if (
      r.action === "skip" &&
      (!same(dest, r.g) || !next.some((g) => g.id === dest.id && same(g, dest)))
    )
      continue;
    mapped.set(r.g.id, dest.id);
  }
  const all = local.slice();
  for (const s of incoming) {
    if (!s.steps.every((x) => mapped.has(x.id))) continue;
    const steps = s.steps.map((x) => ({ ...x, id: mapped.get(x.id)! }));
    if (
      all.some(
        (x) =>
          x.name === s.name &&
          JSON.stringify(x.steps) === JSON.stringify(steps),
      )
    )
      continue;
    let name = s.name;
    for (let i = 2; all.some((x) => x.name === name); i++) {
      const suffix = " (" + i + ")";
      name = s.name.slice(0, 60 - suffix.length).trimEnd() + suffix;
    }
    all.push({ name, steps });
  }
  return all;
}
