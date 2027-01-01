<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { FolderOpen, ArrowRightLeft, ArchiveRestore } from "lucide-vue-next";
import {
  type Scheme,
  decodeLibrary,
  type Group,
  folders,
  inside,
  modes,
} from "./groups";
import {
  importSchemes,
  plan,
  merge,
  unpack,
  pack,
  same,
  type Row,
} from "./transfer";
const props = defineProps<{
  schemes: Scheme[];
  groups: Group[];
  dirs: string[];
  chosen: Group[];
  mode: string;
  busy: boolean;
  error: string;
  loaded: boolean;
}>();
const emit = defineEmits<{
  save: [list: Group[], restore: boolean, paths: string[], schemes: Scheme[]];
  cancel: [];
  switch: [mode: string];
}>();
const modesList = ["导入", "导出", "备份恢复"];
const input = ref<HTMLInputElement>(),
  filename = ref(""),
  issue = ref(""),
  target = ref(""),
  incoming = ref<Group[]>([]),
  rows = ref<Row[]>([]),
  index = ref(0),
  only = ref(false);
const selected = ref(
  (props.chosen.length ? props.chosen : props.groups).map((g) => g.name),
);
const emptyLeaves = props.dirs.filter(
  (d) =>
    !props.groups.some((g) => g.folder === d) &&
    !props.dirs.some((child) => child.startsWith(d + "/")),
);
const chosenDirs = ref<string[]>(props.chosen.length ? [] : [...emptyLeaves]);
const restored = ref<Scheme[]>([]);
const sourceDirs = ref<string[]>([]);
const importedDirs = computed(() =>
  sourceDirs.value.map((d) => (target.value ? target.value + "/" + d : d)),
);
const preserve = computed(() => structure.value && !legacy.value);
const allSelected = computed(
  () =>
    selected.value.length === props.groups.length &&
    (!preserve.value || chosenDirs.value.length === emptyLeaves.length),
);
const personal = ref(false),
  structure = ref(true),
  notes = ref(true),
  legacy = ref(false),
  query = ref("");
const keys = ref<string[]>([]),
  key = ref(""),
  ready = ref(false);
const restore = computed(() => props.mode === "备份恢复");
const row = computed(() => rows.value[index.value]);
const count = (action: string) =>
  rows.value.filter((r) => r.action === action).length;
const removed = computed(() =>
  props.groups.filter((g) => !incoming.value.some((x) => x.name === g.name)),
);
const pending = computed(
  () => rows.value.filter((r) => r.action !== "skip").length,
);
const scopes = computed(() =>
  ["", ...props.dirs]
    .map((path) => ({
      path,
      items: props.groups.filter(
        (g) =>
          (g.folder || "") === path &&
          [g.name, path, ...g.commands]
            .join(" ")
            .toLowerCase()
            .includes(query.value.toLowerCase()),
      ),
    }))
    .filter(
      (x) =>
        x.items.length ||
        (x.path && x.path.toLowerCase().includes(query.value.toLowerCase())),
    ),
);
function members(path: string) {
  return props.groups.filter((g) => !path || inside(g.folder || "", path));
}
function marks(path: string) {
  const states = members(path).map((g) => selected.value.includes(g.name));
  if (preserve.value)
    for (const d of emptyLeaves)
      if (inside(d, path)) states.push(chosenDirs.value.includes(d));
  return {
    all: !!states.length && states.every(Boolean),
    some: states.some(Boolean),
    disabled: !states.length,
  };
}
function toggle(list: Group[], on: boolean, path = "") {
  const paths = emptyLeaves.filter((d) => !path || inside(d, path));
  chosenDirs.value = on
    ? [...new Set([...chosenDirs.value, ...paths])]
    : chosenDirs.value.filter((d) => !paths.includes(d));
  const names = new Set(list.map((g) => g.name));
  selected.value = on
    ? [...new Set([...selected.value, ...names])]
    : selected.value.filter((n) => !names.has(n));
}
const exportData = computed(() => {
  try {
    return {
      text: JSON.stringify(
        pack(
          props.groups.filter((g) => selected.value.includes(g.name)),
          personal.value,
          structure.value,
          notes.value,
          legacy.value,
          chosenDirs.value,
          props.schemes,
        ),
        null,
        2,
      ),
    };
  } catch (e) {
    return { error: String(e) };
  }
});
const saved = ref("");
async function download() {
  const text = exportData.value.text;
  if (!text) return;
  const name =
    "BashExecutor-" + (personal.value ? "migration" : "share") + ".json";
  type Picker = (opts: { suggestedName: string }) => Promise<{
    name: string;
    createWritable: () => Promise<{
      write: (data: string) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
  const picker = (window as Window & { showSaveFilePicker?: Picker })
    .showSaveFilePicker;
  saved.value = "";
  issue.value = "";
  if (picker) {
    try {
      const handle = await picker.call(window, { suggestedName: name });
      if (!handle.name.toLowerCase().endsWith(".json"))
        throw Error("请选择 .json 文件");
      const stream = await handle.createWritable();
      await stream.write(text);
      await stream.close();
      saved.value = "已保存 " + handle.name;
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      if (!(
        e instanceof DOMException &&
        ["NotSupportedError", "SecurityError"].includes(e.name)
      )) {
        issue.value = String(e);
        return;
      }
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  saved.value = "已请求下载 " + name + "，请查看下载目录";
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
let ticket = 0;
function compare() {
  rows.value = plan(props.groups, incoming.value, target.value);
  if (restore.value)
    for (const r of rows.value)
      r.action = r.old ? (same(r.g, r.old) ? "skip" : "replace") : "add";
  index.value = 0;
}
async function loadFile() {
  const f = input.value?.files?.[0];
  if (!f) return;
  input.value!.value = "";
  ready.value = false;
  issue.value = "";
  filename.value = f.name;
  const request = ++ticket;
  try {
    const data = await f.text();
    if (request !== ticket) return;
    incoming.value = unpack(data);
    const lib = decodeLibrary(data);
    restored.value = lib.schemes;
    sourceDirs.value = lib.paths.filter(
      (d) => !incoming.value.some((g) => inside(g.folder || "", d)),
    );
    if (!incoming.value.length && !sourceDirs.value.length)
      throw Error("空文件");
    compare();
    ready.value = true;
  } catch (e) {
    issue.value = String(e);
  }
}
async function readVersion() {
  const id = key.value;
  ready.value = false;
  issue.value = "";
  if (!id) return;
  try {
    const raw = await invoke<string>("read_backup", { key: id });
    if (id !== key.value) return;
    incoming.value = unpack(raw);
    const lib = decodeLibrary(raw);
    sourceDirs.value = lib.paths;
    restored.value = lib.schemes;
    compare();
    ready.value = true;
  } catch (e) {
    if (id === key.value) issue.value = String(e);
  }
}
watch(
  () => props.mode,
  async () => {
    issue.value = "";
    ready.value = false;
    const request = ++ticket;
    saved.value = "";
    target.value = "";
    filename.value = "";
    key.value = "";
    if (restore.value)
      try {
        const options = await invoke<string[]>("list_backups");
        if (request !== ticket) return;
        keys.value = options;
        key.value = keys.value[0] || "";
        await readVersion();
      } catch (e) {
        issue.value = String(e);
      }
  },
  { immediate: true },
);
const addedPlans = computed(() => {
  if (!ready.value || props.mode !== "导入" || !restored.value.length)
    return [];
  try {
    return importSchemes(
      props.schemes,
      restored.value,
      rows.value,
      merge(props.groups, rows.value),
    ).slice(props.schemes.length);
  } catch {
    return [];
  }
});
function apply() {
  try {
    const next = restore.value
      ? incoming.value
      : merge(props.groups, rows.value);
    if (
      (restore.value || count("replace")) &&
      !confirm(
        restore.value
          ? "用备份中的 " +
              next.length +
              " 组完整替换当前库？当前文件会先备份。"
          : "确认替换 " + count("replace") + " 个本地组？",
      )
    )
      return;
    issue.value = "";
    emit(
      "save",
      next,
      restore.value,
      importedDirs.value,
      restore.value
        ? restored.value
        : importSchemes(props.schemes, restored.value, rows.value, next),
    );
  } catch (e) {
    issue.value = String(e);
  }
}
function describe(g: Group) {
  return {
    名称: g.name,
    文件夹: g.folder || "根目录",
    工作目录: modes[g.mode || "new"] + " · " + g.cwd,
    单条超时: g.timeout + " 秒",
    超时重试: "1 次",
    参数默认值: JSON.stringify(g.params || {}),
    整数参数: g.integers?.join(", ") || "无",
    命令: g.commands
      .map(
        (c, i) =>
          (g.disabled?.includes(i) ? "[禁用] " : "") +
          c +
          (g.notes?.[i] ? "  # " + g.notes[i] : ""),
      )
      .join("\n"),
  };
}
const diff = computed(() => {
  const x = row.value;
  if (!x) return [];
  const a = x.old ? describe(x.old) : null,
    b = describe(x.g);
  return (Object.keys(b) as (keyof typeof b)[])
    .map((k) => ({ key: k, a: a?.[k], b: b[k] }))
    .filter((d) => !only.value || d.a !== d.b);
});
</script>
<template>
  <section class="studio transfer">
    <div class="row page-head">
      <ArrowRightLeft /><b class="spacer">命令组迁移</b
      ><button
        v-for="m in modesList"
        :class="{ chosen: mode === m }"
        :disabled="busy || (!loaded && m !== '备份恢复')"
        @click="emit('switch', m)"
      >
        {{ m }}
      </button>
    </div>
    <small v-if="mode === '导出' && saved" class="mint">{{ saved }}</small>
    <small v-if="restore" class="warn"
      >恢复会覆盖当前命令组、收藏、执行方案和目录归属，不影响终端、历史和软件设置。保存前会备份已有文件。</small
    >
    <template v-if="mode === '导出'">
      <div class="studio-body">
        <div class="stack">
          <h3>
            选择命令组
            <button @click="toggle(groups, !allSelected)">
              {{ allSelected ? "全不选" : "全选" }}
            </button>
          </h3>
          <input placeholder="搜索名称、命令或文件夹" v-model="query" />
          <div class="scroll">
            <div v-for="scope in scopes" :key="scope.path">
              <label class="option strip" v-if="scope.path"
                ><input
                  type="checkbox"
                  :checked="marks(scope.path).all"
                  :disabled="marks(scope.path).disabled"
                  :indeterminate="
                    marks(scope.path).some && !marks(scope.path).all
                  "
                  @change="
                    toggle(
                      members(scope.path),
                      ($event.target as HTMLInputElement).checked,
                      scope.path,
                    )
                  "
                />{{ scope.path }}（含子目录）</label
              >
              <label class="option" v-for="g in scope.items"
                ><input type="checkbox" :value="g.name" v-model="selected" />{{
                  g.name
                }}</label
              >
            </div>
          </div>
        </div>
        <div class="stack scroll">
          <h3>导出设置</h3>
          <select v-model="legacy">
            <option :value="false">BashExecutor JSON · v2</option>
            <option :value="true">CLI v1 数组</option>
          </select>
          <div class="row">
            <button :class="{ chosen: !personal }" @click="personal = false">
              分享给他人</button
            ><button :class="{ chosen: personal }" @click="personal = true">
              个人迁移
            </button>
          </div>
          <label class="option"
            ><input
              type="checkbox"
              v-model="structure"
              :disabled="legacy"
            />保留文件夹结构</label
          >
          <label class="option"
            ><input
              type="checkbox"
              v-model="notes"
              :disabled="legacy"
            />包含命令注释</label
          >
          <small v-if="legacy" class="warn">v1 会去掉文件夹、注释和 ID。</small>
          <small
            >{{
              personal
                ? legacy
                  ? "仅包含普通参数默认值"
                  : "包含收藏、引用完整的方案和普通参数默认值"
                : "不含参数默认值"
            }}
            · 不含历史与日志</small
          >
          <p class="warn">
            请检查命令、路径和注释中的敏感信息。仅按常见字段名过滤默认值。
          </p>
          <small class="bad" v-if="exportData.error">{{
            exportData.error
          }}</small>
          <pre v-else>{{ exportData.text }}</pre>
        </div>
      </div></template
    >
    <template v-else>
      <div class="row strip" v-if="restore">
        <ArchiveRestore />选择备份<select
          class="spacer"
          v-model="key"
          @change="readVersion"
        >
          <option v-for="id in keys" :value="id">
            {{
              id === "legacy"
                ? "上次保存前的 .bak"
                : new Date(Number(id) / 1e6).toLocaleString("zh-CN") +
                  " · " +
                  id.slice(-6)
            }}
          </option></select
        ><small v-if="!keys.length">暂无备份</small>
      </div>
      <div class="row strip" v-else>
        <input
          type="file"
          accept=".json"
          hidden
          ref="input"
          @change="loadFile"
        />
        <button @click="input?.click()"><FolderOpen />选择文件</button
        ><small class="ellipsis spacer">{{ filename }}</small
        >导入到<select v-model="target" @change="compare">
          <option value="">根目录</option>
          <option v-for="dir in dirs">{{ dir }}</option>
        </select>
      </div>
      <small v-if="!ready">{{
        restore
          ? "每次覆盖配置前自动备份，恢复会替换整份命令组库。"
          : "支持 v1 数组和 v2 JSON。仅导入配置，不执行命令。更换目标目录会重新计算冲突。"
      }}</small>
      <div class="studio-body" v-else>
        <div class="stack">
          <h3>{{ restore ? "备份内容" : "导入清单" }} · {{ rows.length }}</h3>
          <div class="scroll">
            <div
              class="row choice"
              v-for="(r, i) in rows"
              :class="{ chosen: index === i }"
              @click="index = i"
            >
              <button class="spacer ellipsis" :title="r.g.name">
                {{ r.g.name }}</button><small :class="{ warn: r.old }">{{
                r.reason
              }}</small>
              <select
                v-if="!restore"
                v-model="r.action"
                :aria-label="r.g.name + ' 冲突处理'"
              >
                <option v-if="!r.old" value="add">新增</option>
                <option v-if="r.old" value="copy">保留两份</option>
                <option v-if="r.old" value="replace">替换本地</option>
                <option value="skip">跳过</option>
              </select>
            </div>
            <p class="bad" v-if="restore && removed.length">
              恢复后不再保留的名称：{{ removed.map((g) => g.name).join("、") }}
            </p>
          </div>
          <label v-if="row && !restore && ['copy', 'add'].includes(row.action)"
            >{{ row.old ? "副本名称" : "导入名称" }}<input v-model="row.name"
          /></label>
        </div>
        <div class="stack scroll" v-if="row">
          <h3>
            差异对照<label class="option"
              ><input type="checkbox" v-model="only" />仅显示差异</label
            >
          </h3>
          <small v-if="!diff.length">配置一致</small>
          <div class="difference" v-for="d in diff">
            <small>{{ d.key }}</small>
            <pre v-if="row.old" :class="{ bad: d.a !== d.b }">
本地　{{ d.a }}</pre>
            <pre :class="{ mint: d.a !== d.b }"
              >{{ restore ? "备份" : "导入" }}　{{ d.b }}</pre>
          </div>
        </div>
      </div>
    </template>
    <small
      v-if="ready && mode !== '导出' && importedDirs.length"
      class="dir-summary"
      >{{ restore ? "恢复目录" : "同时导入空目录" }} ·
      {{ importedDirs.join("、") }}</small
    >
    <small
      v-if="ready && restore && dirs.some((d) => !importedDirs.includes(d))"
      class="warn dir-summary"
      >恢复后移除目录 ·
      {{ dirs.filter((d) => !importedDirs.includes(d)).join("、") }}</small
    >
    <small
      v-if="ready && mode === '导入' && restored.length"
      class="dir-summary"
      >导入方案 {{ addedPlans.length }} / {{ restored.length }} ·
      {{
        addedPlans.map((s) => s.name).join("、")
      }}（跳过重复方案及缺少引用的方案）</small
    >
    <div v-if="issue || error" class="bad">{{ issue || error }}</div>
    <div class="row actions">
      <small class="spacer">{{
        mode === "导出"
          ? "已选 " +
            selected.length +
            " 组" +
            (preserve && chosenDirs.length
              ? " · 空目录 " + chosenDirs.length + " 个"
              : "")
          : ready
            ? restore
              ? "完整恢复 " +
                restored.length +
                " 个方案 · " +
                incoming.length +
                " 组 · 将先备份当前文件"
              : "新增 " +
                count("add") +
                " · 副本 " +
                count("copy") +
                " · 替换 " +
                count("replace") +
                " · 跳过 " +
                count("skip")
            : ""
      }}</small><button :disabled="busy" @click="emit('cancel')">关闭</button>
      <button
        v-if="mode === '导出'"
        class="primary"
        :disabled="
          (!selected.length && (!preserve || !chosenDirs.length)) ||
          !!exportData.error
        "
        @click="download"
      >
        保存 JSON
      </button>
      <button
        v-else
        class="primary"
        :disabled="
          !ready ||
          busy ||
          (!restore && !pending && !importedDirs.length && !addedPlans.length)
        "
        @click="apply"
      >
        {{ restore ? "恢复此备份" : "确认导入" }}
      </button>
    </div>
  </section>
</template>
