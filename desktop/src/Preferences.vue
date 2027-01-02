<script setup lang="ts">
import Profiles from "./Profiles.vue";
import { policy, manageLogs, type Candidate } from "./logPolicy";
import { invoke } from "@tauri-apps/api/core";
import {
  actions,
  shortcuts,
  chord,
  keyProblem,
  type Action,
} from "./shortcuts";
import { ArchiveRestore, Keyboard } from "lucide-vue-next";
import { ref, computed, reactive, watch } from "vue";
import {
  Search,
  Settings,
  SlidersHorizontal,
  Palette,
  SquareTerminal,
  Play,
  History,
} from "lucide-vue-next";
import { prefs, defaults, apply, type Prefs } from "./preferences";
const tabs = [
  "常规与启动",
  "外观与主题",
  "终端",
  "命令与参数",
  "历史与日志",
  "数据与备份",
  "快捷键",
  "WSL 发行版",
];
const icons = [
  SlidersHorizontal,
  Palette,
  SquareTerminal,
  Play,
  History,
  ArchiveRestore,
  Keyboard,
  SquareTerminal,
];
const fields: {
  key: keyof Prefs;
  tab: number;
  name: string;
  help: string;
  min?: number;
  max?: number;
}[] = [
  {
    key: "wsl",
    tab: 7,
    name: "终端启动配置",
    help: "按发行版保存用户和起始目录。未配置时沿用常规起始目录。设为默认只影响本程序的新会话。",
  },
  ...actions.map((key) => ({
    key,
    tab: 6,
    name: shortcuts[key][0],
    help: [
      "splitRight",
      "splitDown",
      "maximizePane",
      "searchTerminal",
    ].includes(key)
      ? "终端工作区"
      : "全局",
  })),
  {
    key: "auto",
    tab: 0,
    name: "启动时自动创建终端",
    help: "没有可恢复的工作区时，新建一个默认终端。",
  },
  {
    key: "restoreSpaces",
    tab: 0,
    name: "启动时恢复上次工作区",
    help: "布局变化后暂存标签顺序、分屏、焦点、名称和启动配置。正常退出时保存，异常退出后询问是否恢复。下次打开优先创建这些新会话，可能启动多个 WSL 发行版。不会恢复运行中的任务或命令。关闭此项会清除自动快照。",
  },
  {
    key: "cwd",
    tab: 0,
    name: "新终端起始目录",
    help: "未单独配置的发行版使用此目录，如 ~ 或 /mnt/c。",
  },
  {
    key: "contrast",
    tab: 1,
    name: "高对比度",
    help: "关闭使用柔和深色主题，应用后同步更新已打开的终端",
  },
  {
    key: "settings",
    tab: 1,
    name: "展开右侧执行设置",
    help: "打开新的命令组编辑页时生效",
  },
  {
    key: "bottom",
    tab: 1,
    name: "展开底部参数栏",
    help: "打开新的命令组编辑页时生效",
  },
  {
    key: "font",
    tab: 2,
    name: "终端字号",
    help: "10–30 像素",
    min: 10,
    max: 30,
  },
  { key: "blink", tab: 2, name: "光标闪烁", help: "同时应用至所有分屏" },
  {
    key: "scroll",
    tab: 2,
    name: "终端回滚行数",
    help: "终端滚动后，向上翻看时最多保留多少行旧输出。设为 10000 就能回看最近 10000 行。范围 100–50000，仅对新终端生效，不影响日志。",
    min: 100,
    max: 50000,
  },
  {
    key: "timeout",
    tab: 3,
    name: "新命令组单条超时",
    help: "1–86400 秒，超时重试一次。已有组保持原设置。",
    min: 1,
    max: 86400,
  },
  {
    key: "expanded",
    tab: 3,
    name: "默认展开参数",
    help: "新预览页直接展示参数替换效果",
  },
  {
    key: "record",
    tab: 4,
    name: "默认保存执行历史与日志",
    help: "新批次预览中仍可单独切换。命令、参数、输出以明文保存到 logs/desktop，已确认的队列不受影响。",
  },
  {
    key: "autoArchive",
    tab: 4,
    name: "自动压缩归档",
    help: "保存新历史后，按批次开始时间压缩旧输出，历史页可直接读取。",
  },
  {
    key: "archiveDays",
    tab: 4,
    name: "归档前保留天数",
    help: "1–3650 天。压缩不会加密日志。",
    min: 1,
    max: 3650,
  },
  {
    key: "autoCleanLogs",
    tab: 4,
    name: "自动清理日志输出",
    help: "超过天数或总容量时清理旧输出，包括压缩包，保留最新一份输出和所有历史快照。",
  },
  {
    key: "logDays",
    tab: 4,
    name: "输出保留天数",
    help: "1–3650 天。清理优先于归档。",
    min: 1,
    max: 3650,
  },
  {
    key: "logMiB",
    tab: 4,
    name: "输出容量上限（MiB）",
    help: "1–102400 MiB，按磁盘文件大小统计，不含 CLI 日志。",
    min: 1,
    max: 102400,
  },
  {
    key: "cleanup",
    tab: 5,
    name: "自动清理旧备份",
    help: "桌面版成功覆盖命令库后检查。超出数量或超过天数即清理，始终保留最新一份。不会清理日志和 .bak。",
  },
  {
    key: "keepCount",
    tab: 5,
    name: "最多保留份数",
    help: "保留最近的 1–1000 份，仍受天数限制",
    min: 1,
    max: 1000,
  },
  {
    key: "keepDays",
    tab: 5,
    name: "保留天数",
    help: "1–3650 天，按备份生成时间计算",
    min: 1,
    max: 3650,
  },
];
const draft = reactive({ ...prefs }),
  page = ref(0),
  query = ref(""),
  note = ref("");
const visible = computed(() =>
  fields.filter((f) =>
    query.value.trim()
      ? (tabs[f.tab] + f.name + f.help)
          .toLowerCase()
          .includes(query.value.trim().toLowerCase())
      : f.tab === page.value,
  ),
);
const count = computed(
  () => fields.filter((f) => draft[f.key] !== prefs[f.key]).length,
);
defineExpose({
  count,
  keys: () => {
    page.value = 6;
    query.value = "";
  },
});
function reset() {
  for (const f of visible.value)
    Object.assign(draft, { [f.key]: defaults[f.key] });
  note.value = "";
}
function recordKey(e: KeyboardEvent, k: Action) {
  if (e.key === "Tab") return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") {
    (e.target as HTMLElement).blur();
    return;
  }
  if (["Backspace", "Delete"].includes(e.key)) draft[k] = "";
  else if (chord(e)) draft[k] = chord(e);
  else if (!["Control", "Alt", "Shift"].includes(e.key)) {
    note.value = "请按 Ctrl + Shift 或 Ctrl + Alt 加字母或数字";
    return;
  }
  note.value = keyProblem(draft);
}
function save() {
  try {
    apply(draft);
    note.value = "设置已应用";
  } catch (e) {
    note.value = String(e);
  }
}
const logList = ref<Candidate[]>(),
  logBusy = ref(false);
watch(
  () => policy(draft),
  () => (logList.value = undefined),
);
async function logs(execute = false) {
  const expected = logList.value,
    snapshot = JSON.stringify(policy(draft));
  if (
    execute &&
    (!expected?.length ||
      !confirm(
        "按预览归档或清理 " +
          expected.length +
          " 份输出？清理不可撤销，历史快照仍保留。",
      ))
  )
    return;
  logBusy.value = true;
  try {
    const rows = await manageLogs(draft, execute, execute ? expected : null);
    if (snapshot === JSON.stringify(policy(draft)))
      logList.value = execute ? undefined : rows;
    note.value = execute
      ? "已处理 " + rows.length + " 份输出"
      : "预览按当前表单计算，尚未修改日志";
    if (execute) window.dispatchEvent(new Event("history-updated"));
  } catch (e) {
    note.value = String(e);
    logList.value = undefined;
  } finally {
    logBusy.value = false;
  }
}
const candidates = ref<string[]>(),
  working = ref(false);
watch(
  () => [draft.keepCount, draft.keepDays],
  () => (candidates.value = undefined),
);
async function cleanup(execute = false) {
  const expected = candidates.value;
  if (
    execute &&
    (!expected?.length ||
      !confirm(
        "永久删除预览中的 " + expected.length + " 份备份？此操作无法撤销。",
      ))
  )
    return;
  working.value = true;
  const limit = draft.keepCount,
    days = draft.keepDays;
  try {
    const result = await invoke<string[]>("backup_cleanup", {
      limit,
      days,
      execute,
      expected: execute ? expected : null,
    });
    if (limit === draft.keepCount && days === draft.keepDays)
      candidates.value = execute ? undefined : result;
    note.value = execute
      ? "已清理 " + result.length + " 份备份"
      : "预览使用当前表单中的限制";
  } catch (e) {
    note.value = String(e);
    candidates.value = undefined;
  } finally {
    working.value = false;
  }
}
</script>
<template>
  <section class="studio options" @input="note = ''">
    <Teleport to="#prefs">
      <h3><Settings />软件设置</h3>
      <label class="search"
        ><Search /><input placeholder="搜索设置" v-model="query"
      /></label>
      <button
        v-for="(label, i) in tabs"
        :key="label"
        :class="{ chosen: !query && page === i }"
        @click="
          page = i;
          query = '';
        "
      >
        <component :is="icons[i]" />{{ label }}
      </button>
    </Teleport>
    <div class="row page-head">
      <b class="spacer">{{ query ? "搜索结果" : tabs[page] }}</b><button
        class="outline"
        @click="reset"
      >
        {{ query ? "恢复匹配项默认值" : "恢复本页默认值" }}
      </button>
    </div>
    <div class="pref-list">
      <p v-if="visible.some((f) => f.tab === 6)">
        点选右侧再按 Ctrl + Shift 或 Ctrl + Alt 加字母或数字。Delete 清空，Esc
        结束。终端复制粘贴保留。编辑器内 Ctrl+S 保存。
      </p>
      <small v-if="!visible.length">没有匹配项</small>
      <template v-for="f in visible" :key="f.key"
        ><div v-if="f.key === 'wsl'">
          {{ f.name }}<br /><small>{{ f.help }}</small
          ><Profiles v-model="draft.wsl" :cwd="draft.cwd" />
        </div>
        <label v-else class="row pref">
          <div class="spacer">
            {{ f.name }}<br /><small>{{ f.help }}</small>
          </div>
          <input
            v-if="typeof defaults[f.key] === 'boolean'"
            type="checkbox"
            role="switch"
            :aria-label="f.name"
            v-model="draft[f.key]"
          />
          <input
            v-else-if="f.min"
            type="number"
            :min="f.min"
            :max="f.max"
            :aria-label="f.name"
            v-model.number="draft[f.key]"
          />
          <input
            v-else-if="f.tab === 6"
            class="shortcut"
            readonly
            :aria-label="f.name"
            :value="draft[f.key] || '未绑定'"
            @keydown="recordKey($event, f.key as Action)"
          />
          <input v-else v-model="draft.cwd" :aria-label="f.name" /> </label
      ></template>
      <div v-if="visible.some((f) => f.tab === 4)" class="cleanup">
        <p>
          勾选上方策略后可先预览，立即执行只处理本次列表。应用更改后，新历史保存时自动执行。
        </p>
        <button
          class="outline"
          :disabled="logBusy || (!draft.autoArchive && !draft.autoCleanLogs)"
          @click="logs()"
        >
          预览日志处理范围
        </button>
        <template v-if="logList"
          ><p>
            归档 {{ logList.filter((x) => x.action === "归档").length }} 份 ·
            清理 {{ logList.filter((x) => x.action === "清理").length }} 份
          </p>
          <button
            class="bad"
            v-if="logList.length"
            :disabled="logBusy"
            @click="logs(true)"
          >
            立即处理这些输出
          </button>
          <div v-for="row in logList" :key="row.id">
            <small
              >{{ row.action }} ·
              {{ new Date(row.start).toLocaleString("zh-CN") }} ·
              {{ row.id }}.out{{ row.packed ? ".gz" : "" }} ·
              {{ row.bytes }} B</small
            >
          </div>
        </template>
      </div>
      <div v-if="visible.some((f) => f.tab === 5)" class="cleanup">
        <button class="outline" :disabled="working" @click="cleanup(false)">
          预览清理范围
        </button>
        <template v-if="candidates"
          ><p>预计删除 {{ candidates.length }} 份 · commands/backups/</p>
          <button
            v-if="candidates.length"
            class="bad"
            :disabled="working"
            @click="cleanup(true)"
          >
            立即清理这些备份
          </button>
          <div v-for="id in candidates" :key="id">
            <small
              >{{ new Date(Number(id) / 1e6).toLocaleString("zh-CN") }} ·
              {{ id }}.json</small
            >
          </div></template
        >
      </div>
    </div>
    <div class="row actions">
      <span class="warn spacer">{{
        note || (count ? count + " 项未保存" : "已保存")
      }}</span><button
        class="outline"
        @click="
          Object.assign(draft, prefs);
          note = '';
        "
      >
        放弃更改</button
      ><button class="primary" :disabled="!count" @click="save">
        应用更改
      </button>
    </div>
  </section>
</template>
