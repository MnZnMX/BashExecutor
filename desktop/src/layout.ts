import { type Profile, validProfile } from "./profiles";
export type Branch = { axis: "x" | "y"; a: Tree; b: Tree; ratio: number };
export type Tree = number | Branch;
export type Workspace = {
  id: number;
  name?: string;
  root: Tree;
  focus: number;
  zoom: boolean;
};
export const layoutKey = "be.layout.v1";
export function leaves(t: Tree): number[] {
  return typeof t === "number" ? [t] : [...leaves(t.a), ...leaves(t.b)];
}
export function readLayout(raw: string) {
  const data = JSON.parse(raw);
  const ids = new Set<number>();
  const invalid = () => {
    throw Error("保存的布局无效，请重新保存");
  };
  function name(v: unknown) {
    if (v === undefined) return "";
    if (typeof v !== "string" || v.length > 40 || /[\p{C}]/u.test(v))
      throw Error("布局名称无效");
    return v.trim();
  }
  function parse(t: any, depth = 0): Tree {
    if (depth > 3) invalid();
    if (typeof t === "number") {
      if (!Number.isSafeInteger(t) || t <= 0 || ids.has(t) || ids.size >= 4)
        invalid();
      ids.add(t);
      return t;
    }
    if (
      !t ||
      !["x", "y"].includes(t.axis) ||
      !Number.isFinite(t.ratio) ||
      t.ratio < 0.15 ||
      t.ratio > 0.85
    )
      invalid();
    return {
      axis: t.axis,
      ratio: t.ratio,
      a: parse(t.a, depth + 1),
      b: parse(t.b, depth + 1),
    };
  }
  const root = parse(data?.root);
  if (!ids.has(data.focus)) invalid();
  const titles = new Map([...ids].map((id) => [id, name(data.titles?.[id])]));
  const profiles = new Map<number, Profile>();
  for (const id of ids) {
    const p = data.profiles?.[id];
    if (p !== undefined) {
      if (!validProfile(p)) invalid();
      profiles.set(id, p);
    }
  }
  return {
    root,
    profiles,
    titles,
    name: name(data.name),
    focus: Number(data.focus),
  };
}
export function arrange(root?: Tree) {
  const panels: Record<number, Record<string, string>> = {};
  const bars: {
    node: Branch;
    start: number;
    size: number;
    style: Record<string, string>;
  }[] = [];
  function place(t: Tree, x: number, y: number, w: number, h: number) {
    if (typeof t === "number") {
      panels[t] = {
        left: x + "%",
        top: y + "%",
        width: w + "%",
        height: h + "%",
      };
      return;
    }
    const horizontal = t.axis === "x",
      dx = horizontal ? w * t.ratio : 0,
      dy = horizontal ? 0 : h * t.ratio;
    bars.push({
      node: t,
      start: horizontal ? x : y,
      size: horizontal ? w : h,
      style: {
        left: x + dx + "%",
        top: y + dy + "%",
        width: horizontal ? "6px" : w + "%",
        height: horizontal ? h + "%" : "6px",
      },
    });
    place(t.a, x, y, horizontal ? dx : w, horizontal ? h : dy);
    place(t.b, x + dx, y + dy, w - dx, h - dy);
  }
  if (root !== undefined) place(root, 0, 0, 100, 100);
  return { panels, bars };
}
