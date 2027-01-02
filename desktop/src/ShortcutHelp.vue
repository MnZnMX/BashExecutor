<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { CircleHelp, X } from "lucide-vue-next";
import { actions, shortcuts, type Action } from "./shortcuts";
import { prefs } from "./preferences";
const props = defineProps<{ page: string }>();
const emit = defineEmits<{ settings: [] }>();
type Pair = [string, string];
const terminal: Action[] = [
  "searchTerminal",
  "splitRight",
  "splitDown",
  "maximizePane",
];
const local: Record<string, Pair[]> = {
  终端工作区: [
    ["Ctrl+Shift+C", "复制终端选区"],
    ["Ctrl+Shift+V / Shift+Insert", "粘贴，多行需确认"],
    ["Ctrl+Shift+End", "滚动到最新输出"],
    ["Ctrl+C / Ctrl+D", "发送中断 / EOF 给前台程序"],
    ["Tab / ↑ ↓", "Bash 补全 / 命令历史"],
    ["Enter / Shift+Enter", "终端搜索下一处 / 上一处"],
    ["Esc", "关闭终端搜索"],
    ["方向键 / Home", "分隔线聚焦时调整比例 / 等分"],
  ],
  命令组编辑器: [
    ["Ctrl+S", "保存草稿到命令库"],
    ["Enter / Esc", "路径选择器打开目录 / 关闭"],
    ["F7", "检查 Bash 语法"],
    ["Ctrl+F / Ctrl+H", "查找 / 替换"],
    ["Enter / Shift+Enter", "查找框下一处 / 上一处"],
    ["F3 / Shift+F3", "查找时下一处 / 上一处"],
    ["Enter / Esc", "替换框替换当前 / 关闭查找"],
    ["Ctrl+Z", "撤销"],
    ["Ctrl+Y / Ctrl+Shift+Z", "重做"],
    ["Enter / Ctrl+D", "在命令下插入 / 复制当前行"],
    ["Alt+↑ / ↓", "上移 / 下移命令"],
    ["Ctrl+Enter", "仅预览当前启用行"],
    ["Ctrl+Shift+Enter", "从当前启用行开始预览"],
  ],
  批量执行预览: [
    ["Enter", "完成当前参数输入，不运行"],
    ["Enter / Esc", "路径选择器打开目录 / 关闭"],
  ],
  软件设置: [
    ["Ctrl+F", "搜索设置"],
    ["Ctrl+Shift / Ctrl+Alt + 字母或数字", "在录入框中设置快捷键"],
    ["Delete / Backspace", "清除录入框绑定"],
    ["Esc", "结束快捷键录入"],
  ],
  执行历史与日志: [
    ["Ctrl+F", "搜索历史任务"],
    ["Esc", "收起重新执行菜单"],
  ],
  导入与导出: [
    ["Ctrl+F", "导出页搜索命令组"],
    ["Space", "切换聚焦的勾选项"],
  ],
};
const binding = (key: Action): Pair => [
  prefs[key] || "未绑定",
  shortcuts[key][0],
];
const sections = computed(() => [
  {
    title: props.page,
    rows: [
      ...(props.page === "终端工作区" ? terminal.map(binding) : []),
      ...(local[props.page] ?? []),
    ],
  },
  {
    title: "全局操作",
    rows: actions.filter((k) => !terminal.includes(k)).map(binding),
  },
  {
    title: "标签与菜单",
    rows: [
      ["F1", "打开或关闭本页快捷键"],
      ["Ctrl+C / X / V / A", "文本框复制 / 剪切 / 粘贴 / 全选"],
      ["Alt+← / →", "聚焦工作区标签时移动"],
      ["Tab / Shift+Tab", "切换焦点"],
      ["↑ ↓ / Home / End", "右键菜单移动 / 首尾"],
      ["Enter / Esc", "确认菜单选项 / 关闭菜单"],
    ],
  },
]);
const settingsButton = ref<HTMLButtonElement>();
const visible = ref(false),
  closeButton = ref<HTMLButtonElement>();
let previous: HTMLElement | null = null;
function toggle() {
  if (visible.value) {
    visible.value = false;
    previous?.focus({ preventScroll: true });
    return;
  }
  previous = document.activeElement as HTMLElement | null;
  visible.value = true;
  nextTick(() => closeButton.value?.focus());
}
defineExpose({ toggle, visible });
</script>
<template>
  <button
    class="help-icon"
    title="当前页快捷键 (F1)"
    aria-label="当前页快捷键"
    :aria-expanded="visible"
    @mousedown.prevent
    @click="toggle"
  >
    <CircleHelp />
  </button>
  <Teleport to="body"
    ><div
      class="shade key-help"
      v-if="visible"
      @pointerdown.self="toggle"
      @keydown.esc.stop.prevent="toggle"
      @keydown.tab.prevent="
        ($event.target === closeButton ? settingsButton : closeButton)?.focus()
      "
    >
      <section
        class="card"
        role="dialog"
        aria-modal="true"
        aria-label="当前页快捷键"
      >
        <div class="row">
          <CircleHelp /><b class="spacer">快捷键 · {{ page }}</b
          ><button ref="closeButton" aria-label="关闭快捷键" @click="toggle">
            <X />
          </button>
        </div>
        <div class="scroll">
          <section v-for="group in sections" :key="group.title">
            <h4>{{ group.title }}</h4>
            <div
              class="shortcut-item"
              v-for="([key, label], i) in group.rows"
              :key="i"
            >
              <span>{{ label }}</span><kbd>{{ key }}</kbd>
            </div>
          </section>
        </div>
        <div class="row">
          <small class="spacer"
            >显示已应用的绑定。编辑框内保留文本复制、剪切和粘贴。</small
          ><button
            ref="settingsButton"
            class="outline"
            @click="
              toggle();
              emit('settings');
            "
          >
            修改快捷键
          </button>
        </div>
      </section>
    </div></Teleport
  >
</template>
<style scoped>
.help-icon svg {
  width: 19px;
  height: 19px;
  color: var(--mint);
}
.key-help {
  z-index: 100;
}
.key-help .card {
  width: min(580px, 92vw);
}
.key-help h4 {
  margin: 10px 0 5px;
  color: var(--mint);
}
.shortcut-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 5px 0;
  border-bottom: 1px solid var(--line);
}
kbd {
  padding: 3px 8px;
  background: #182027;
  border: 1px solid #4c5b64;
  border-radius: 5px;
  color: #dce6ea;
  font:
    13px Consolas,
    monospace;
  text-align: right;
}
</style>
