import { ref, watch, type ComputedRef } from "vue";

// Vue batches synchronous mutations (including drag moves and replace-all).
export function editHistory(
  state: ComputedRef<string>,
  restore: (value: string) => void,
) {
  const back = ref<string[]>([]),
    forward = ref<string[]>([]);
  let restoring: string | undefined,
    last: EventTarget | null = null,
    typing: EventTarget | null = null,
    stamp = 0;
  function input(e: Event) {
    const ev = e as InputEvent;
    typing = null;
    if (
      ["insertText", "deleteContentBackward", "deleteContentForward"].includes(
        ev.inputType,
      )
    ) {
      typing = e.target;
      // Capture runs before Vue updates the model. Clear stale events after this task.
      const field = typing;
      setTimeout(() => {
        if (typing === field) typing = null;
      }, 0);
    }
  }
  function boundary() {
    last = null;
    typing = null;
  }
  watch(state, (value, old) => {
    if (restoring === value) {
      restoring = undefined;
      return;
    }
    restoring = undefined;
    forward.value = [];
    const now = Date.now();
    if (!typing || last !== typing || now - stamp > 650) {
      back.value.push(old);
      let size = 0;
      for (let i = back.value.length - 1; i >= 0; i--) {
        size += back.value[i].length;
        if (back.value.length - i > 100 || size > 8_000_000) {
          back.value.splice(0, i + 1);
          break;
        }
      }
    }
    last = typing;
    stamp = now;
    typing = null;
  });
  function travel(redo = false) {
    const value = (redo ? forward : back).value.pop();
    if (value === undefined) return;
    boundary();
    (redo ? back : forward).value.push(state.value);
    restoring = value;
    restore(value);
  }
  return { back, forward, travel, input, boundary };
}
