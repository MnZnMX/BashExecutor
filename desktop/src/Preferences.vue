<script setup lang="ts">
import { ref, computed, reactive } from "vue";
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
const tabs = ["常规与启动", "外观与主题", "终端", "命令与参数", "历史与日志"];
const icons = [SlidersHorizontal, Palette, SquareTerminal, Play, History];
const fields: {
  key: keyof Prefs;
  tab: number;
  name: string;
  help: string;
  min?: number;
  max?: number;
}[] = [
  {
    key: "auto",
    tab: 0,
    name: "启动时自动创建终端",
    help: "下次启动时连接默认 WSL 发行版",
  },
  {
    key: "cwd",
    tab: 0,
    name: "新终端起始目录",
    help: "手动新建工作区或分屏时使用，如 ~ 或 /mnt/c。自动执行按命令组策略启动。",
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
defineExpose({ count });
function reset() {
  for (const f of visible.value)
    Object.assign(draft, { [f.key]: defaults[f.key] });
  note.value = "";
}
function save() {
  try {
    apply(draft);
    note.value = "设置已应用";
  } catch (e) {
    note.value = String(e);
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
      <small v-if="!visible.length">没有匹配项</small>
      <label v-for="f in visible" :key="f.key" class="row pref">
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
        <input v-else v-model="draft.cwd" :aria-label="f.name" />
      </label>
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
