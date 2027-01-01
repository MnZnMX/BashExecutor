<script setup lang="ts">
import { ref, nextTick, onBeforeUnmount } from "vue";
const popup = ref<{ x: number; y: number; items: [string, () => void][] }>();
const menuEl = ref<HTMLElement>();
function navigate(e: KeyboardEvent) {
  const items = Array.from(menuEl.value?.querySelectorAll("button") ?? []);
  if (!items.length) return;
  const index = items.indexOf(e.target as HTMLButtonElement);
  const end = items.length - 1;
  const next: Record<string, number> = {
    Home: 0,
    End: end,
    ArrowUp: index > 0 ? index - 1 : end,
    ArrowDown: index < end ? index + 1 : 0,
  };
  if (e.key === "Tab") {
    e.preventDefault();
    dismiss();
    return;
  }
  if (Object.hasOwn(next, e.key)) {
    e.preventDefault();
    items[next[e.key]].focus();
  }
}
let previous: HTMLElement | null = null;
function dismiss() {
  if (popup.value) previous?.focus?.({ preventScroll: true });
  popup.value = undefined;
}
function show(e: MouseEvent, actions: [string, () => void][]) {
  e.preventDefault();
  e.stopPropagation();
  previous = document.activeElement as HTMLElement | null;
  popup.value = { x: e.clientX, y: e.clientY, items: actions };
  nextTick(() => {
    const el = menuEl.value,
      p = popup.value;
    if (!el || !p) return;
    p.x = Math.max(4, Math.min(p.x, window.innerWidth - el.offsetWidth - 6));
    p.y = Math.max(4, Math.min(p.y, window.innerHeight - el.offsetHeight - 6));
    el.querySelector("button")?.focus({ preventScroll: true });
  });
}
window.addEventListener("blur", dismiss);
onBeforeUnmount(() => window.removeEventListener("blur", dismiss));
defineExpose({ show });
</script>
<template>
  <Teleport to="body">
    <div
      v-if="popup"
      class="menu-back"
      @pointerdown.self="dismiss"
      @contextmenu.prevent="dismiss"
      @keydown.esc="dismiss"
    >
      <div
        ref="menuEl"
        class="context-list"
        role="menu"
        @keydown="navigate"
        :style="{ left: popup.x + 'px', top: popup.y + 'px' }"
      >
        <button
          v-for="[label, act] in popup.items"
          role="menuitem"
          tabindex="-1"
          :key="label"
          :class="{ bad: /^(删除|关闭|取消排队)/.test(label) }"
          @click="
            dismiss();
            act();
          "
        >
          {{ label }}
        </button>
      </div>
    </div>
  </Teleport>
</template>
