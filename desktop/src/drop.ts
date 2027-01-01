import { ref } from "vue";

// A gap is indexed before removing the dragged row. This keeps upward and
// downward drops symmetric, including the spaces above and below the list.
export function useDrop(
  ids: () => number[],
  apply: (from: number, to: number) => void,
) {
  const line = ref<number | null>(null);
  let source = -1,
    order: number[] = [];
  function end() {
    source = -1;
    line.value = null;
  }
  function start(e: DragEvent, index: number) {
    order = ids();
    source = index;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(
        "application/x-bashexecutor",
        String(order[index]),
      );
    }
  }
  function over(e: DragEvent) {
    if (source < 0) return;
    const box = e.currentTarget as HTMLElement;
    const rects = Array.from(box.querySelectorAll(":scope > .drop-row"), (r) =>
      r.getBoundingClientRect(),
    );
    if (!rects.length || order.join() !== ids().join()) {
      end();
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    let gap = rects.findIndex((r) => e.clientY < r.top + r.height / 2);
    if (gap < 0) gap = rects.length;
    const y =
      gap === 0
        ? rects[0].top
        : gap === rects.length
          ? rects[gap - 1].bottom
          : (rects[gap - 1].bottom + rects[gap].top) / 2;
    line.value = Math.max(
      1,
      Math.min(
        box.scrollHeight - 2,
        y - box.getBoundingClientRect().top + box.scrollTop,
      ),
    );
    return gap > source ? gap - 1 : gap;
  }
  function drop(e: DragEvent) {
    const dest = over(e),
      i = source;
    end();
    if (dest !== undefined && i !== dest) apply(i, dest);
  }
  function leave(e: DragEvent) {
    if (
      !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)
    )
      line.value = null;
  }
  return {
    line,
    start,
    end,
    events: { dragover: over, drop, dragleave: leave },
  };
}
