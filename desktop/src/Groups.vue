<script setup lang="ts">
import { computed, ref, nextTick } from "vue";
import Preferences from "./Preferences.vue";
import { prefs } from "./preferences";
import { Settings } from "lucide-vue-next";
import HistoryPage from "./HistoryPage.vue";
import Editor from "./Editor.vue";
import Preview from "./Preview.vue";
import { clone, enabled } from "./groups";
import { invoke } from "@tauri-apps/api/core";
import {
  Plus,
  History,
  ListOrdered,
  Search,
  ArrowUp,
  ArrowDown,
  Play,
  Copy,
  Pencil,
  Trash2,
  RefreshCw,
  Upload,
  Download,
  X,
} from "lucide-vue-next";
import {
  blank,
  examples,
  move,
  parse,
  unique,
  validate,
  type Group,
  type Job,
  type Status,
} from "./groups";
const props = defineProps<{
  targets: {
    id: number;
    title: string;
    path: string;
    distro: string;
    done: boolean;
    status: Status;
  }[];
  active?: number;
}>();
const emit = defineEmits<{
  launch: [job: Job, target: number, queue: boolean];
}>();
const groups = ref<Group[]>([]),
  selected = ref<string[]>([]),
  query = ref(""),
  notice = ref(""),
  error = ref("");
const busy = ref(false),
  loaded = ref(false);
let revision = "";
const filtered = computed(() =>
  groups.value.filter((g) =>
    [g.name, g.cwd, ...g.commands]
      .join(" ")
      .toLowerCase()
      .includes(query.value.toLowerCase()),
  ),
);
const chosen = computed(() =>
  selected.value
    .map((n) => groups.value.find((g) => g.name === n)!)
    .filter(Boolean),
);
const modal = ref<"import" | "delete" | "export" | "">("");
const original = ref("");
type Page = {
  id: number;
  title: string;
  source?: Group;
  groups: Group[];
  preview: boolean;
  dirty: boolean;
  trial: boolean;
  bindings?: Job["bindings"];
  parent?: string;
  record?: boolean;
  origin: number;
};
const pages = ref<Page[]>([]),
  activePage = ref(0);
const optionsOpen = ref(false),
  optionsView = ref<InstanceType<typeof Preferences>>();
function options() {
  optionsOpen.value = true;
  activate(-2);
}
function closeOptions() {
  if (optionsView.value?.count && !confirm("放弃未应用的设置？")) return;
  optionsOpen.value = false;
  if (activePage.value === -2) terminal();
}
const dirty = computed(
  () => !!optionsView.value?.count || pages.value.some((p) => p.dirty),
);
const historyOpen = ref(false);
function history() {
  historyOpen.value = true;
  activate(-1);
}
function closeHistory() {
  historyOpen.value = false;
  if (activePage.value === -1) terminal();
}
let counter = 0;
function terminal() {
  activePage.value = 0;
}
function review(job: Job) {
  open(job.groups, true);
  Object.assign(pages.value.at(-1)!, {
    bindings: job.bindings,
    parent: job.parent,
    record: job.record,
  });
}
defineExpose({ options, activePage, dirty, terminal, review });
function activate(id: number) {
  activePage.value = id;
  nextTick(() =>
    document
      .getElementById("page-" + id)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" }),
  );
}
function closePage(id: number) {
  const origin = pages.value.find((p) => p.id === id)?.origin;
  pages.value = pages.value.filter((p) => p.id !== id);
  if (id === activePage.value) {
    if (
      origin &&
      ((origin === -1 && historyOpen.value) ||
        pages.value.some((p) => p.id === origin))
    )
      activate(origin);
    else terminal();
  }
}
const closing = ref(0);
function requestClose(p: Page) {
  if (p.dirty) {
    activate(p.id);
    closing.value = p.id;
  } else closePage(p.id);
}
const file = ref<HTMLInputElement>();
const imported = ref<Group[]>([]),
  include = ref<number[]>([]);
function fail(e: unknown) {
  error.value = String(e);
}
async function reload() {
  try {
    error.value = "";
    busy.value = true;
    const raw = await invoke<string>("read_groups");
    groups.value = raw ? parse(raw) : examples;
    revision = raw;
    selected.value = [];
    loaded.value = true;
    notice.value = raw ? "" : "未找到个人配置，显示示例。首次保存将创建文件。";
  } catch (e) {
    loaded.value = false;
    fail(e);
  } finally {
    busy.value = false;
  }
}
void reload();
async function save(next: Group[]) {
  if (busy.value || !loaded.value) return;
  try {
    busy.value = true;
    const previous = revision;
    revision = await invoke<string>("save_groups", {
      previous,
      groups: validate(next),
    });
    groups.value = parse(revision);
    selected.value = selected.value.filter((n) =>
      next.some((g) => g.name === n),
    );
    modal.value = "";
    notice.value = "已保存到 commands/groups.json";
    error.value = "";
    return true;
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
function open(items: Group[], preview: boolean, source?: Group, trial = false) {
  const id = ++counter;
  pages.value.push({
    id,
    groups: clone(items),
    source: source && clone(source),
    title: items[0].name,
    dirty: !preview && !source,
    preview,
    trial,
    origin: activePage.value,
  });
  activate(id);
}
function edit(g?: Group, copy = false) {
  if (!loaded.value) return;
  const existing =
    g && !copy && pages.value.find((p) => p.source?.name === g.name);
  if (existing) return activate(existing.id);
  const draft = g
    ? clone(g)
    : { ...blank(), timeout: prefs.timeout, mode: "inherit" as const };
  if (copy) draft.name = unique(draft.name, groups.value);
  open([draft], false, copy ? undefined : g);
}
async function commit(p: Page, g: Group, exit: boolean) {
  const next = groups.value.slice();
  if (p.source) {
    const index = next.findIndex((x) => x.name === p.source!.name);
    const stable = (g: Group) =>
      JSON.stringify(g, (_, x) =>
        x && typeof x === "object" && !Array.isArray(x)
          ? Object.fromEntries(
              Object.keys(x)
                .sort()
                .map((k) => [k, x[k]]),
            )
          : x,
      );
    if (index < 0 || stable(next[index]) !== stable(p.source)) {
      error.value = "原组已删除或发生变化，请核对后重新编辑";
      return;
    }
    next[index] = g;
  } else next.push(g);
  if (await save(next)) {
    p.source = clone(groups.value.find((x) => x.name === g.name)!);
    p.dirty = false;
    p.title = g.name;
    if (exit) closePage(p.id);
  }
}
function reorder(g: Group, d: number) {
  const next = groups.value.slice();
  move(next, next.indexOf(g), d);
  void save(next);
}
function showPreview(items: Group[], trial = false) {
  if (items.some((g) => !enabled(g).length)) {
    error.value = "所选组包含全部禁用的命令，请先启用";
    return;
  }
  error.value = "";
  open(items, true, undefined, trial);
}
function launch(p: Page, job: Job, target: number, queue: boolean) {
  terminal();
  emit("launch", job, target, queue);
  closePage(p.id);
  selected.value = [];
}
async function chooseFile() {
  const input = file.value!;
  const f = input.files?.[0];
  if (!f) return;
  input.value = "";
  try {
    const list = parse(await f.text());
    if (!list.length) throw Error("文件不包含命令组");
    const all = groups.value.slice();
    imported.value = list.map((g) => {
      const copy = { ...g, name: unique(g.name, all) };
      all.push(copy);
      return copy;
    });
    include.value = list.map((_, i) => i);
    error.value = "";
    modal.value = "import";
  } catch (e) {
    fail(e);
  }
}
function download() {
  const data = new Blob(
    [
      JSON.stringify(
        chosen.value.length ? chosen.value : groups.value,
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = "BashExecutor-groups.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  modal.value = "";
}
</script>

<template>
  <div class="row">
    <b>命令组 · {{ groups.length }}</b
    ><span class="spacer"></span>
    <button
      title="按名称排序并保存"
      :disabled="busy || !loaded"
      @click="
        save([...groups].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')))
      "
    >
      A↓
    </button>
    <button title="刷新文件" :disabled="busy" @click="reload">
      <RefreshCw />
    </button>
    <button title="新增" :disabled="!loaded || busy" @click="edit()">
      <Plus />
    </button>
  </div>
  <label class="search"
    ><Search /><input v-model="query" placeholder="搜索名称、目录或命令"
  /></label>
  <div class="library">
    <div
      v-for="g in filtered"
      :key="g.name"
      class="entry"
      :class="{ chosen: selected.includes(g.name) }"
    >
      <div class="row">
        <label
          class="pick"
          :title="
            selected.includes(g.name)
              ? '执行顺序 ' + (selected.indexOf(g.name) + 1)
              : '选择命令组'
          "
          ><input
            type="checkbox"
            :value="g.name"
            v-model="selected"
            :aria-label="g.name"
          /><span aria-hidden="true">{{
            selected.indexOf(g.name) + 1 || ""
          }}</span></label
        >
        <button :title="g.name" class="name" @click="edit(g)">
          {{ g.name }}
        </button>
        <button title="预览并运行" @click="showPreview([g])"><Play /></button>
      </div>
      <div class="row tools">
        <small>{{ enabled(g).length }}/{{ g.commands.length }} 条</small
        ><span class="spacer"></span>
        <button title="上移" @click="reorder(g, -1)"><ArrowUp /></button>
        <button title="下移" @click="reorder(g, 1)"><ArrowDown /></button>
        <button title="编辑" @click="edit(g)"><Pencil /></button>
        <button title="复制" @click="edit(g, true)"><Copy /></button>
        <button
          title="删除"
          @click="
            original = g.name;
            modal = 'delete';
            error = '';
          "
        >
          <Trash2 />
        </button>
      </div>
    </div>
    <small v-if="!filtered.length">没有匹配的命令组</small>
  </div>
  <small v-if="!modal" :class="{ bad: error }">{{ error || notice }}</small>
  <input type="file" hidden accept=".json" ref="file" @change="chooseFile" />
  <div class="row">
    <button :disabled="!loaded" @click="file?.click()"><Upload />导入</button>
    <button :disabled="!groups.length" @click="modal = 'export'">
      <Download />导出{{ chosen.length ? "所选" : "全部" }}
    </button>
  </div>
  <button
    class="primary"
    :disabled="!chosen.length"
    @click="showPreview(chosen)"
  >
    <Play />预览并执行 {{ chosen.length || "" }}
  </button>
  <button @click="history"><History /> 执行历史与日志</button>
  <Teleport defer to="#edit-tabs">
    <div
      v-if="optionsOpen"
      id="page--2"
      class="row page-tab"
      :class="{ active: activePage === -2 }"
    >
      <button @click="options">
        <Settings />设置 {{ optionsView?.count ? "●" : "" }}</button
      ><button title="关闭设置" @click="closeOptions"><X /></button>
    </div>
    <div
      v-if="historyOpen"
      class="row page-tab"
      id="page--1"
      :class="{ active: activePage === -1 }"
    >
      <button @click="history"><History />执行历史</button
      ><button title="关闭历史" @click="closeHistory"><X /></button>
    </div>
    <div
      class="row page-tab"
      v-for="p in pages"
      :key="p.id"
      :id="'page-' + p.id"
      :class="{ active: activePage === p.id }"
    >
      <button @click="activate(p.id)">
        <ListOrdered v-if="p.preview" /><Pencil v-else /><span>{{
          p.preview ? "批量执行预览" : p.title || "新命令组"
        }}</span
        >{{ p.dirty ? "●" : "" }}
      </button>
      <button title="关闭标签" @click="requestClose(p)"><X /></button>
    </div>
  </Teleport>
  <Teleport defer to="#pages">
    <Preferences
      ref="optionsView"
      v-if="optionsOpen"
      v-show="activePage === -2"
    />
    <HistoryPage
      v-if="historyOpen"
      v-show="activePage === -1"
      :active="activePage === -1"
      @review="review"
      @back="terminal"
    />
    <template v-for="p in pages" :key="p.id">
      <Preview
        v-if="p.preview"
        v-show="activePage === p.id"
        :groups="p.groups"
        :targets="targets"
        :active="active"
        :trial="p.trial"
        :bindings="p.bindings"
        :parent="p.parent"
        :recording="p.record"
        @cancel="closePage(p.id)"
        @launch="(job, target, queue) => launch(p, job, target, queue)"
      />
      <Editor
        v-else
        v-show="activePage === p.id"
        :group="p.groups[0]"
        :source="p.source"
        :busy="busy"
        :error="error"
        :closing="closing === p.id"
        :path="targets.find((t) => t.id === active)?.path"
        @dismiss="closing = 0"
        @discard="closePage(p.id)"
        @change="
          (name, value) => {
            p.title = name;
            p.dirty = value;
          }
        "
        @save="(g, exit) => commit(p, g, exit)"
        @trial="showPreview([$event], true)"
      />
    </template>
  </Teleport>
  <Teleport to="body">
    <div class="shade" v-if="modal">
      <section class="card">
        <div class="row">
          <h3>
            {{
              {
                import: "导入预览",
                export: "导出 JSON",

                delete: "删除命令组",
              }[modal]
            }}
          </h3>
          <span class="spacer"></span
          ><button
            :disabled="busy"
            @click="
              modal = '';
              error = '';
            "
          >
            <X />
          </button>
        </div>
        <div class="scroll">
          <template v-if="modal === 'import'"
            ><p>
              旧版目录仅用于新建终端。同名组将以副本导入。未选中的组会跳过，导入不会执行任何命令。
            </p>
            <article v-for="(g, i) in imported" :key="i">
              <label class="row"
                ><input type="checkbox" :value="i" v-model="include" />
                {{ g.name }}</label
              >
              <pre>{{ g.commands.join("\n") }}</pre>
            </article></template
          >
          <p v-if="modal === 'delete'">
            将从 CLI 和桌面共用的配置中删除「{{ original }}」。
          </p>
          <template v-if="modal === 'export'"
            ><p class="warn">
              JSON 包含命令原文、目录和参数默认值。分享前请检查敏感信息。
            </p>
            <pre>{{
              JSON.stringify(chosen.length ? chosen : groups, null, 2)
            }}</pre>
          </template>
        </div>
        <p class="bad" v-if="error">{{ error }}</p>
        <div class="row actions">
          <span class="spacer"></span
          ><button
            :disabled="busy"
            @click="
              modal = '';
              error = '';
            "
          >
            取消
          </button>
          <button
            class="primary"
            v-if="modal === 'import'"
            :disabled="!include.length || busy"
            @click="
              save([
                ...groups,
                ...imported.filter((_, i) => include.includes(i)),
              ])
            "
          >
            导入 {{ include.length }} 组
          </button>
          <button class="primary" v-if="modal === 'export'" @click="download">
            下载 JSON
          </button>
          <button
            class="bad"
            v-if="modal === 'delete'"
            :disabled="busy"
            @click="save(groups.filter((g) => g.name !== original))"
          >
            确认删除
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>
