import { clone, enabled, parameters, type Group, type Job } from "./groups";
import { rule } from "./controls";
export function subset(
  job: Job,
  index: number,
  offset: number,
  only: boolean,
  parent: string,
): Job {
  const list = clone(job.groups.slice(index, only ? index + 1 : undefined));
  const g = list[0];
  g.commands = g.commands.slice(offset, only ? offset + 1 : undefined);
  delete g.notes;
  delete g.disabled;
  const keys = new Set(parameters([g]).map((p) => p.key));
  if (g.params)
    g.params = Object.fromEntries(
      Object.entries(g.params).filter(([k]) => keys.has(k)),
    );
  if (g.controls)
    g.controls = Object.fromEntries(
      Object.entries(g.controls).filter(([k]) => keys.has(k)),
    );
  if (g.integers) g.integers = g.integers.filter((k) => keys.has(k));
  const bindings = list.map((item, i) =>
    Object.fromEntries(
      parameters([item]).map((p) => [
        p.key,
        job.bindings[index + i][p.key] ?? "",
      ]),
    ),
  );
  return { groups: list, bindings, parent, record: job.record };
}
export function latestGroups(job: Job, library: Group[]) {
  return job.groups.map((g) =>
    library.find((x) => (g.id ? x.id === g.id : x.name === g.name)),
  );
}
type Row = { left?: string; right?: string };
export function diffLines(a: string[], b: string[]): Row[] {
  // Bound work when comparing unusually large batches.
  const m = a.length,
    n = b.length;
  if (m * n > 250000 || Math.max(m, n) > 2000)
    return Array.from({ length: Math.max(m, n) }, (_, i) => ({
      left: a[i],
      right: b[i],
    }));
  const lengths = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      lengths[i][j] =
        a[i] === b[j]
          ? 1 + lengths[i + 1][j + 1]
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
  let i = 0,
    j = 0;
  const rows: Row[] = [];
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) {
      rows.push({ left: a[i++], right: b[j++] });
      continue;
    }
    const old: string[] = [],
      next: string[] = [];
    while ((i < m || j < n) && a[i] !== b[j]) {
      if (j === n || (i < m && lengths[i + 1][j] >= lengths[i][j + 1]))
        old.push(a[i++]);
      else next.push(b[j++]);
    }
    for (let k = 0; k < Math.max(old.length, next.length); k++)
      rows.push({ left: old[k], right: next[k] });
  }
  return rows;
}
export function describeGroup(g?: Group, binding?: Record<string, string>) {
  if (!g) return [];
  const commands = enabled(g);
  const fields = parameters([{ ...g, commands }]).map(({ key }) => {
    const r = rule(g, key);
    const value =
      r.kind === "secret" ? "••••" : ((binding ?? g.params)?.[key] ?? "未填写");
    return key + " = " + value + " · " + JSON.stringify(r);
  });
  return [
    "组名 · " + g.name,
    "目录 · " + (g.mode ?? "new") + " · " + g.cwd,
    "超时 · " + g.timeout + " s",
    ...fields,
    ...commands.map((c) => "$ " + c),
  ];
}
