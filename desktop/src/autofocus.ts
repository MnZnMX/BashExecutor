import type { ObjectDirective } from "vue";
export const vAutoSelect: ObjectDirective<HTMLInputElement> = {
  mounted(el, binding) {
    const select = () => {
      if (el.isConnected) {
        el.focus();
        if (binding.modifiers.path && el.value.endsWith("/"))
          el.setSelectionRange(el.value.length, el.value.length);
        else el.select();
      }
    };
    select();
    requestAnimationFrame(() => {
      if (document.activeElement !== el) select();
    });
  },
};
