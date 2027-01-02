import { ref, computed, watch, nextTick, type Ref } from "vue";

type Row = { text: string; on: boolean };
type Hit = { row: number; start: number; end: number };
export function editFind(rows: Ref<Row[]>, list: Ref<HTMLElement | undefined>) {
  const finding = ref(false),
    replacing = ref(false),
    query = ref(""),
    replacement = ref(""),
    exact = ref(false),
    enabledOnly = ref(false),
    index = ref(0),
    search = ref<HTMLInputElement>(),
    message = ref("");
  const pattern = computed(
    () =>
      new RegExp(
        query.value.replace(/[.*+?^$()|[\]\\]/g, "\\$&"),
        exact.value ? "gu" : "giu",
      ),
  );
  const results = computed(() => {
    const hits: Hit[] = [],
      byRow = new Map<number, Hit[]>();
    let overflow = false;
    if (finding.value && query.value)
      rows.value.forEach((r, row) => {
        if (overflow || (enabledOnly.value && !r.on)) return;
        const matches: Hit[] = [];
        for (const m of r.text.matchAll(pattern.value)) {
          if (hits.length >= 100000) {
            overflow = true;
            break;
          }
          const hit = { row, start: m.index!, end: m.index! + m[0].length };
          matches.push(hit);
          hits.push(hit);
        }
        if (matches.length) byRow.set(row, matches);
      });
    if (overflow) {
      hits.length = 0;
      byRow.clear();
    }
    return { hits, byRow, overflow };
  });
  const hits = computed(() => results.value.hits);
  const current = computed(() => hits.value[index.value]);
  function scroll() {
    nextTick(() => {
      const h = current.value;
      if (h)
        list.value
          ?.querySelectorAll(".line")
          [h.row]?.querySelector("mark.selected")
          ?.scrollIntoView?.({ block: "nearest" });
    });
  }
  watch([query, exact, enabledOnly], () => {
    index.value = 0;
    message.value = "";
    scroll();
  });
  watch(hits, (h) => {
    if (index.value >= h.length) index.value = 0;
  });
  function open(replace = false) {
    const field = document.activeElement;
    if (field instanceof HTMLTextAreaElement && list.value?.contains(field)) {
      const selection = field.value.slice(
        field.selectionStart,
        field.selectionEnd,
      );
      if (selection) query.value = selection;
    }
    finding.value = true;
    replacing.value = replace;
    message.value = "";
    nextTick(() => {
      search.value?.focus();
      search.value?.select();
      scroll();
    });
  }
  function close() {
    const h = current.value;
    finding.value = false;
    message.value = "";
    if (h) {
      const field = list.value?.querySelectorAll("textarea")[h.row];
      field?.focus();
      field?.setSelectionRange(h.start, h.end);
    }
  }
  function step(delta: number) {
    if (!hits.value.length) return;
    index.value = (index.value + delta + hits.value.length) % hits.value.length;
    scroll();
  }
  function substitute(all = false) {
    const h = current.value;
    if (!h) return;
    const text = replacement.value,
      n = all ? hits.value.length : 1;
    if (
      rows.value.reduce((sum, r) => sum + r.text.length, 0) +
        n * (text.length - query.value.length) >
      4_000_000
    ) {
      message.value = "替换后文本过大";
      return;
    }
    if (all) {
      for (const i of results.value.byRow.keys()) {
        const r = rows.value[i];
        r.text = r.text.replace(pattern.value, () => text);
      }
      index.value = 0;
    } else {
      const r = rows.value[h.row];
      r.text = r.text.slice(0, h.start) + text + r.text.slice(h.end);
      index.value = Math.max(
        0,
        hits.value.findIndex(
          (m) =>
            m.row > h.row ||
            (m.row === h.row && m.start >= h.start + text.length),
        ),
      );
    }
    message.value = "已替换 " + n + " 处";
    scroll();
  }
  function parts(row: number) {
    const text = rows.value[row].text,
      items = results.value.byRow.get(row);
    if (!items) return [];
    const pieces: { text: string; kind: string }[] = [];
    let start = 0;
    const active = current.value;
    for (const h of hits.value.length > 3000
      ? active?.row === row
        ? [active]
        : []
      : items) {
      pieces.push(
        { text: text.slice(start, h.start), kind: "" },
        {
          text: text.slice(h.start, h.end),
          kind: h === current.value ? "selected" : "match",
        },
      );
      start = h.end;
    }
    pieces.push({ text: text.slice(start), kind: "" });
    return pieces;
  }
  return {
    finding,
    replacing,
    query,
    replacement,
    exact,
    enabledOnly,
    index,
    search,
    message,
    hits,
    current,
    results,
    parts,
    open,
    close,
    step,
    substitute,
  };
}
