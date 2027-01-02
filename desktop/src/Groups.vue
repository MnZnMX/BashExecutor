<script setup lang="ts">
import { vAutoSelect } from "./autofocus";
import ContextMenu from "./ContextMenu.vue";
import { computed, ref, nextTick } from "vue";
import SchemeManager from "./SchemeManager.vue";
import Transfer from "./Transfer.vue";
import { folders, checkFolder, inside } from "./groups";
import {
  Star,
  Bookmark,
  Folder,
  FolderPlus,
  FolderInput,
  ArchiveRestore,
  ArrowRightLeft,
} from "lucide-vue-next";
import Preferences from "./Preferences.vue";
import { decodeLibrary, libraryData } from "./groups";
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
  type Scheme,
  type DraftStep,
  type Job,
  type Status,
} from "./groups";
const menu = ref<InstanceType<typeof ContextMenu>>();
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
  drag: [names: string[]];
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
const starred = ref(false),
  schemes = ref<Scheme[]>([]),
  shelf = ref(false);
const filtered = computed(() =>
  groups.value.filter(
    (g) =>
      (!starred.value || g.favorite) &&
      [g.name, g.folder || "", g.cwd, ...g.commands]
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
const modal = ref<"delete" | "folder" | "">("");
const extra = ref<string[]>([]);
function legacyFolders(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem("be.folders") || "[]");
    stored.forEach(checkFolder);
    return stored;
  } catch {
    return [];
  }
}
const dirs = computed(() => folders(groups.value, extra.value));
const collapsed = ref(new Set<string>());
const tree = computed(() =>
  ["", ...dirs.value]
    .filter((path) => {
      if (starred.value)
        return (
          !path || filtered.value.some((g) => inside(g.folder || "", path))
        );
      if (query.value)
        return (
          !path ||
          path.toLowerCase().includes(query.value.toLowerCase()) ||
          filtered.value.some((g) => inside(g.folder || "", path))
        );
      return ![...collapsed.value].some((c) => path.startsWith(c + "/"));
    })
    .map((path) => ({
      path,
      items: filtered.value.filter((g) => (g.folder || "") === path),
    })),
);
const folderOp = ref(""),
  folderValue = ref(""),
  moving = ref<string[]>([]);
function folderDialog(op: string, path = "", names: string[] = []) {
  folderOp.value = op;
  original.value = path;
  folderValue.value = path;
  moving.value = names;
  modal.value = "folder";
  error.value = "";
}
async function updateFolder() {
  try {
    const old = original.value,
      op = folderOp.value;
    const path =
      op === "删除文件夹"
        ? old.split("/").slice(0, -1).join("/")
        : folderValue.value.trim();
    if (path || op === "新建文件夹" || op === "重命名文件夹") checkFolder(path);
    if (
      (op === "新建文件夹" || op === "重命名文件夹") &&
      dirs.value.includes(path)
    )
      throw Error("文件夹已存在");
    if (op === "重命名文件夹" && path.startsWith(old + "/"))
      throw Error("不能移动到自身子目录");
    const rewrite = (x: string) =>
      inside(x, old)
        ? [path, x.slice(old.length + 1)].filter(Boolean).join("/")
        : x;
    const previousDirs = dirs.value.slice();
    const next = groups.value.map((g) => {
      const folder =
        op === "移动命令组"
          ? moving.value.includes(g.name)
            ? path
            : g.folder
          : old
            ? rewrite(g.folder || "")
            : g.folder;
      if ((g.folder || "") === (folder || "")) return g;
      const copy = { ...g };
      if (folder) copy.folder = folder;
      else delete copy.folder;
      return copy;
    });
    if (
      pages.value.some(
        (p) =>
          p.dirty &&
          p.source &&
          next.some(
            (g, i) => g !== groups.value[i] && g.name === p.source!.name,
          ),
      )
    )
      throw Error("请先保存或关闭待移动组的编辑草稿");

    const retained =
      op === "移动命令组"
        ? previousDirs
        : old
          ? previousDirs.map(rewrite)
          : previousDirs;
    if (
      !(await save(next, false, [
        ...new Set([...retained, path].filter(Boolean)),
      ]))
    )
      return;
    collapsed.value.clear();
    modal.value = "";
  } catch (e) {
    fail(e);
  }
}
const mode = ref(""),
  generation = ref(0);
function transfer(m: string) {
  mode.value = m;
  error.value = "";
  activate(-3);
}
function closeTransfer() {
  mode.value = "";
  if (activePage.value === -3) terminal();
}
async function applyTransfer(
  next: Group[],
  restore: boolean,
  paths: string[],
  restored: Scheme[],
) {
  if (
    pages.value.some(
      (p) =>
        p.dirty &&
        p.source &&
        !next.some(
          (g) =>
            g.name === p.source!.name &&
            JSON.stringify(g) === JSON.stringify(p.source),
        ),
    )
  ) {
    error.value = "正在编辑即将被替换的命令组，请先保存或关闭该草稿";
    return;
  }
  if (
    await save(
      next,
      restore,
      restore ? paths : [...dirs.value, ...paths],
      restored,
    )
  ) {
    closeTransfer();
    selected.value = [];
    collapsed.value.clear();
    query.value = "";
  }
}
const original = ref("");
type Page = {
  id: number;
  title: string;
  source?: Group;
  groups: Group[];
  preview: boolean;
  dirty: boolean;
  trial: boolean;
  scope?: string;
  scheme?: string;
  separations?: string[][];
  target?: number;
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
  () =>
    !!manager.value ||
    !!optionsView.value?.count ||
    pages.value.some((p) => p.dirty),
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
function latest(list: Group[], parent: string) {
  if (!list.length || list.some((g) => !enabled(g).length)) return;
  open(list, true);
  pages.value.at(-1)!.parent = parent;
}
function review(job: Job) {
  open(job.groups, true);
  Object.assign(pages.value.at(-1)!, {
    bindings: job.bindings,
    parent: job.parent,
    record: job.record,
  });
}
const searchInput = ref<HTMLInputElement>();
function quick(action: string) {
  if (action === "showHistory") history();
  if (action === "showSettings") options();
  if (action === "findGroup" || action === "showPlans") {
    if ([-1, -2].includes(activePage.value)) terminal();
    if (action === "findGroup")
      nextTick(() => {
        searchInput.value?.focus();
        searchInput.value?.select();
      });
    else shelf.value = true;
  }
  if (action === "previewGroups") {
    if (!chosen.value.length) {
      notice.value = "请先勾选命令组";
      return;
    }
    showPreview(chosen.value);
  }
}
const pageName = computed(() =>
  activePage.value === -3
    ? "导入与导出"
    : activePage.value === -2
      ? "软件设置"
      : activePage.value === -1
        ? "执行历史与日志"
        : !activePage.value
          ? "终端工作区"
          : pages.value.find((p) => p.id === activePage.value)?.preview
            ? "批量执行预览"
            : "命令组编辑器",
);
defineExpose({
  pageName,
  keys: () => {
    options();
    nextTick(() => optionsView.value?.keys());
  },
  quick,
  dropGroups,
  options,
  activePage,
  dirty,
  terminal,
  review,
});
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
function fail(e: unknown) {
  error.value = String(e);
}
async function reload() {
  try {
    error.value = "";
    busy.value = true;
    revision = "";
    const raw = await invoke<string>("read_groups");
    revision = raw;
    generation.value++;
    const data = raw
      ? decodeLibrary(raw)
      : { groups: examples, paths: [], old: true, schemes: [] };
    schemes.value = data.schemes;
    groups.value = data.groups;
    extra.value = [...new Set([...legacyFolders(), ...data.paths])];
    selected.value = [];
    loaded.value = true;
    notice.value = raw ? "" : "未找到个人配置，显示示例。首次保存将创建文件。";
  } catch (e) {
    groups.value = [];
    selected.value = [];
    schemes.value = [];
    extra.value = [];
    notice.value = "";
    loaded.value = false;
    fail(e);
  } finally {
    busy.value = false;
  }
}
void reload();
async function save(
  next: Group[],
  restore = false,
  paths = dirs.value,
  plans = schemes.value,
) {
  if (busy.value || (!loaded.value && !restore)) return;
  try {
    busy.value = true;
    const previous = revision;
    revision = await invoke<string>("save_groups", {
      previous,
      groups: libraryData(next, paths, plans),
    });
    const data = decodeLibrary(revision);
    schemes.value = data.schemes;
    groups.value = data.groups;
    extra.value = data.paths;
    localStorage.removeItem("be.folders");
    loaded.value = true;
    generation.value++;
    for (const p of [...pages.value]) {
      if (!p.source || p.dirty) continue;
      const now = groups.value.find((g) => g.name === p.source!.name);
      if (
        (!now || restore || activePage.value === -3) &&
        JSON.stringify(now) !== JSON.stringify(p.source)
      )
        closePage(p.id);
      else if (now && now.folder !== p.source.folder)
        p.source = { ...p.source, folder: now.folder };
    }
    selected.value = selected.value.filter((n) =>
      next.some((g) => g.name === n),
    );
    modal.value = "";
    notice.value = "已保存到 commands/groups.json";
    if (prefs.cleanup && previous) {
      try {
        const deleted = await invoke<string[]>("backup_cleanup", {
          limit: prefs.keepCount,
          days: prefs.keepDays,
          execute: true,
        });
        if (deleted.length)
          notice.value += " · 清理 " + deleted.length + " 份备份";
      } catch (e) {
        notice.value = "已保存，备份清理失败：" + String(e);
      }
    }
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
  if (copy) {
    draft.name = unique(draft.name, groups.value);
    delete draft.id;
    delete draft.favorite;
  }
  open([draft], false, copy ? undefined : g);
}
async function commit(p: Page, g: Group, exit: boolean) {
  const next = groups.value.slice();
  if (p.source?.favorite !== undefined) g.favorite = p.source.favorite;
  g.id = p.source?.id || crypto.randomUUID();
  const folder = (p.source || p.groups[0]).folder;
  if (folder) g.folder = folder;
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
  const siblings = next.filter((x) => x.folder === g.folder);
  const other = siblings[siblings.indexOf(g) + d];
  if (!other) return;
  const i = next.indexOf(g),
    j = next.indexOf(other);
  [next[i], next[j]] = [next[j], next[i]];
  void save(next);
}
function showPreview(
  items: Group[],
  trial = false,
  target?: number,
  scheme?: Scheme,
  scope?: string,
) {
  if (items.some((g) => !enabled(g).length)) {
    error.value = "所选组包含全部禁用的命令，请先启用";
    return;
  }
  error.value = "";
  open(items, true, undefined, trial);
  Object.assign(pages.value.at(-1)!, {
    target,
    scope,
    scheme: scheme?.name,
    separations: scheme?.steps.map((x) => x.split),
  });
}
function launch(p: Page, job: Job, target: number, queue: boolean) {
  terminal();
  emit("launch", job, target, queue);
  closePage(p.id);
  selected.value = [];
}
function context(e: MouseEvent, path = "", g?: Group) {
  if (!loaded.value || busy.value) return;
  const actions: [string, () => void][] = [];
  if (g) {
    actions.push(
      ["预览并运行", () => showPreview([g])],
      [g.favorite ? "取消收藏" : "收藏命令组", () => favorite(g)],
      ["编辑命令组", () => edit(g)],
      ["复制命令组", () => edit(g, true)],
      ["移动到文件夹", () => folderDialog("移动命令组", path, [g.name])],
      [
        selected.value.includes(g.name) ? "取消选择" : "加入选择",
        () => {
          selected.value = selected.value.includes(g.name)
            ? selected.value.filter((n) => n !== g.name)
            : [...selected.value, g.name];
        },
      ],
      [
        "删除命令组",
        () => {
          original.value = g.name;
          error.value = "";
          modal.value = "delete";
        },
      ],
    );
  } else {
    actions.push(
      [
        "新建命令组",
        () =>
          path
            ? open(
                [
                  {
                    ...blank(),
                    timeout: prefs.timeout,
                    mode: "inherit",
                    folder: path,
                  },
                ],
                false,
              )
            : edit(),
      ],
      [
        path ? "新建子文件夹" : "新建文件夹",
        () => folderDialog("新建文件夹", path ? path + "/" : ""),
      ],
    );
    if (path) {
      const names = groups.value
        .filter((x) => inside(x.folder || "", path))
        .map((x) => x.name);
      if (names.length)
        actions.push([
          "选择文件夹内全部组",
          () => {
            selected.value = [...new Set([...selected.value, ...names])];
          },
        ]);
      actions.push(
        ["重命名文件夹", () => folderDialog("重命名文件夹", path)],
        ["删除文件夹", () => folderDialog("删除文件夹", path)],
      );
    } else
      actions.push(
        ["展开全部", () => collapsed.value.clear()],
        ["折叠全部", () => (collapsed.value = new Set(dirs.value))],
        ["清空选择", () => (selected.value = [])],
        ["导入命令组", () => transfer("导入")],
        ["刷新命令库", reload],
      );
  }
  menu.value?.show(e, actions);
}

function tabMenu(e: MouseEvent, activateTab: () => void, closeTab: () => void) {
  menu.value?.show(e, [
    ["切换到此标签", activateTab],
    ["返回终端", terminal],
    ["关闭标签", closeTab],
  ]);
}

async function favorite(g: Group) {
  const next = groups.value.map((x) =>
    x === g ? { ...x, favorite: !x.favorite } : x,
  );
  if (await save(next)) {
    for (const p of pages.value)
      if (p.source?.name === g.name) p.source.favorite = !g.favorite;
  }
}
function dragStart(e: DragEvent, g: Group) {
  if (!e.dataTransfer || busy.value || !loaded.value) {
    e.preventDefault();
    return;
  }
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData("application/x-be-groups", "preview");
  emit(
    "drag",
    selected.value.includes(g.name) ? selected.value.slice() : [g.name],
  );
}
function dropGroups(names: string[], target: number) {
  if (
    !names.length ||
    !loaded.value ||
    busy.value ||
    !props.targets.some((t) => t.id === target && !t.done)
  )
    return;
  const list = names
    .map((n) => groups.value.find((g) => g.name === n))
    .filter((x): x is Group => !!x);
  if (list.length !== names.length) return;
  showPreview(list, false, target);
}
const manager = ref<{ source?: Scheme; copy: boolean }>();
function manage(source?: Scheme, copy = false) {
  error.value = "";
  manager.value = { source, copy };
}
async function updateScheme(list: Group[], plans: Scheme[]) {
  if (await save(list, false, dirs.value, plans)) {
    for (const p of pages.value)
      if (p.source && !p.source.id) {
        const id = list.find((g) => g.name === p.source!.name)?.id;
        if (id) p.source.id = id;
      }
    manager.value = undefined;
  }
}
function schemeMenu(e: MouseEvent, s: Scheme) {
  menu.value?.show(e, [
    ["打开预览", () => loadPlan(s)],
    ["编辑方案", () => manage(s)],
    ["复制方案", () => manage(s, true)],
    ["删除方案", () => removePlan(s)],
  ]);
}
const saving = ref<{ page: Page; steps: DraftStep[] }>(),
  planName = ref("");
function storePlan(page: Page, steps: DraftStep[]) {
  error.value = "";
  planName.value = page.scheme || "";
  saving.value = { page, steps };
}
async function commitPlan() {
  const name = planName.value.trim(),
    draft = saving.value;
  if (!name || !draft || busy.value) return;
  const next = clone(groups.value);
  const steps: Scheme["steps"] = [];
  for (const step of draft.steps) {
    const g = step.group;
    const match = next.find((x) => (g.id ? x.id === g.id : x.name === g.name));
    if (
      !match ||
      (!g.id && JSON.stringify(g.commands) !== JSON.stringify(match.commands))
    ) {
      error.value = "命令组已更改或删除，请重新打开预览";
      return;
    }
    match.id ??= crypto.randomUUID();
    steps.push({ id: match.id, split: step.split });
  }
  const plans = schemes.value.slice();
  const i = plans.findIndex((s) => s.name === name);
  if (i >= 0 && !confirm("覆盖已有执行方案「" + name + "」？")) return;
  plans[i < 0 ? plans.length : i] = { name, steps };
  if (await save(next, false, dirs.value, plans)) {
    draft.steps.forEach((step, i) => {
      step.group.id = steps[i].id;
    });
    draft.page.scheme = name;
    for (const page of pages.value)
      if (page.source && !page.source.id) {
        const id = next.find((g) => g.name === page.source!.name)?.id;
        if (id) page.source.id = id;
      }
    saving.value = undefined;
    notice.value = "已保存方案 · " + name;
    shelf.value = true;
  }
}
function resolvePlan(s: Scheme) {
  return s.steps.map((step) => groups.value.find((g) => g.id === step.id));
}
function loadPlan(s: Scheme) {
  const list = resolvePlan(s);
  if (list.some((g) => !g)) {
    error.value = "方案引用的命令组已删除，请恢复命令库或重新保存方案";
    return;
  }
  showPreview(list as Group[], false, undefined, s);
}
async function removePlan(s: Scheme) {
  if (confirm("删除执行方案「" + s.name + "」？命令组不受影响。"))
    await save(
      groups.value,
      false,
      dirs.value,
      schemes.value.filter((x) => x !== s),
    );
}
function affected(name: string) {
  const id = groups.value.find((g) => g.name === name)?.id;
  return schemes.value
    .filter((s) => s.steps.some((x) => x.id === id))
    .map((s) => s.name);
}
</script>

<template>
  <ContextMenu ref="menu" />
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
  <div class="row tools quick">
    <button
      :class="{ chosen: starred }"
      :aria-pressed="starred"
      title="仅看收藏"
      @click="starred = !starred"
    >
      <Star />收藏 {{ groups.filter((g) => g.favorite).length }}
    </button>
    <button :class="{ chosen: shelf }" title="执行方案" @click="shelf = !shelf">
      <Bookmark />方案 {{ schemes.length }}
    </button>
  </div>
  <div v-if="shelf" class="scheme-list">
    <button title="新建方案" :disabled="busy || !loaded" @click="manage()">
      <Plus />新建方案
    </button>
    <small v-if="!schemes.length">在批量预览中点「保存方案」</small>
    <div
      v-for="s in schemes"
      @contextmenu="schemeMenu($event, s)"
      :key="s.name"
      class="row tools"
    >
      <button
        class="spacer ellipsis"
        :class="{ warn: resolvePlan(s).includes(undefined) }"
        :title="
          resolvePlan(s)
            .map((g) => g?.name || '已失效')
            .join(' → ')
        "
        @click="loadPlan(s)"
      >
        {{ s.name }} · {{ s.steps.length }} 组{{
          resolvePlan(s).includes(undefined) ? " · 失效" : ""
        }}
      </button>
      <button title="编辑方案" @click="manage(s)"><Pencil /></button
      ><button title="删除方案" @click="removePlan(s)"><Trash2 /></button>
    </div>
  </div>
  <label class="search"
    ><Search /><input
      ref="searchInput"
      v-model="query"
      placeholder="搜索名称、目录或命令"
  /></label>
  <div class="row tools">
    <button
      title="新建文件夹"
      :disabled="!loaded"
      @click="folderDialog('新建文件夹')"
    >
      <FolderPlus />新建文件夹
    </button>
    <button
      v-if="chosen.length"
      title="移动所选组"
      @click="folderDialog('移动命令组', '', selected.slice())"
    >
      <FolderInput />移动 {{ chosen.length }}
    </button>
  </div>
  <div class="library" @contextmenu.prevent="context($event)">
    <template v-for="node in tree" :key="node.path">
      <div
        v-if="node.path"
        class="row tools branch"
        @contextmenu.stop.prevent="context($event, node.path)"
        :style="{
          paddingLeft: Math.min(3, node.path.split('/').length - 1) * 10 + 'px',
        }"
      >
        <button
          class="spacer ellipsis"
          :title="node.path"
          @click="
            collapsed.has(node.path)
              ? collapsed.delete(node.path)
              : collapsed.add(node.path)
          "
        >
          {{ collapsed.has(node.path) && !query ? "▸" : "▾" }} <Folder />
          {{ node.path.split("/").at(-1) }}
        </button>
        <button
          title="在此新建组"
          @click="
            open(
              [
                {
                  ...blank(),
                  timeout: prefs.timeout,
                  mode: 'inherit',
                  folder: node.path,
                },
              ],
              false,
            )
          "
        >
          <Plus />
        </button>
        <button
          title="重命名文件夹"
          @click="folderDialog('重命名文件夹', node.path)"
        >
          <Pencil />
        </button>
        <button
          title="删除文件夹"
          @click="folderDialog('删除文件夹', node.path)"
        >
          <Trash2 />
        </button>
      </div>
      <template v-if="query || starred || !collapsed.has(node.path)">
        <div
          v-for="g in node.items"
          :key="g.name"
          class="entry"
          draggable="true"
          @dragstart="dragStart($event, g)"
          @dragend="emit('drag', [])"
          @contextmenu.stop.prevent="context($event, g.folder, g)"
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
            <button
              class="star"
              :class="{ gold: g.favorite }"
              :title="g.favorite ? '取消收藏' : '收藏命令组'"
              :disabled="busy"
              @click="favorite(g)"
            >
              <Star :fill="g.favorite ? 'currentColor' : 'none'" />
            </button>
            <button title="预览并运行" @click="showPreview([g])">
              <Play />
            </button>
          </div>
          <div class="row tools">
            <small>{{ enabled(g).length }}/{{ g.commands.length }} 条</small
            ><span class="spacer"></span>
            <button title="上移" @click="reorder(g, -1)"><ArrowUp /></button>
            <button title="下移" @click="reorder(g, 1)"><ArrowDown /></button>
            <button
              title="移动到文件夹"
              @click="folderDialog('移动命令组', g.folder, [g.name])"
            >
              <FolderInput /></button
            ><button title="编辑" @click="edit(g)"><Pencil /></button>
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
        </div> </template></template
    ><small v-if="!filtered.length">没有匹配的命令组</small>
  </div>
  <div class="recovery-note" v-if="!loaded && !busy && error">
    <b>命令库读取失败</b>
    <p>已暂停写入。修正文件后点刷新，或从备份中选择有效版本。</p>
    <button class="outline" @click="reload">重试读取</button>
  </div>
  <small v-if="!modal" :class="{ bad: error }">{{ error || notice }}</small>
  <div class="row tools">
    <button :disabled="!loaded" @click="transfer('导入')">
      <Upload />导入
    </button>
    <button
      :disabled="!groups.length && !dirs.length"
      @click="transfer('导出')"
    >
      <Download />导出
    </button>
    <button @click="transfer('备份恢复')"><ArchiveRestore />恢复</button>
  </div>
  <div class="row tools batch-actions">
    <button
      class="primary spacer"
      :disabled="!chosen.length"
      @click="showPreview(chosen)"
    >
      <Play />预览并执行 {{ chosen.length || "" }}
    </button>
    <button v-if="chosen.length" title="取消全部选择" @click="selected = []">
      <X />清空
    </button>
  </div>
  <button @click="history"><History /> 执行历史与日志</button>
  <Teleport defer to="#edit-tabs">
    <div
      v-if="mode"
      class="row page-tab"
      id="page--3"
      @contextmenu="tabMenu($event, () => activate(-3), closeTransfer)"
      :class="{ active: activePage === -3 }"
    >
      <button @click="activate(-3)"><ArrowRightLeft />导入与导出</button
      ><button title="关闭迁移" @click="closeTransfer"><X /></button>
    </div>
    <div
      v-if="optionsOpen"
      id="page--2"
      @contextmenu="tabMenu($event, options, closeOptions)"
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
      @contextmenu="tabMenu($event, history, closeHistory)"
      :class="{ active: activePage === -1 }"
    >
      <button @click="history"><History />执行历史</button
      ><button title="关闭历史" @click="closeHistory"><X /></button>
    </div>
    <div
      class="row page-tab"
      v-for="p in pages"
      @contextmenu="
        tabMenu(
          $event,
          () => activate(p.id),
          () => requestClose(p),
        )
      "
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
    <Transfer
      v-if="mode"
      :key="generation"
      v-show="activePage === -3"
      :mode="mode"
      :groups="groups"
      :chosen="chosen"
      :schemes="schemes"
      :dirs="dirs"
      :busy="busy"
      :error="error"
      :loaded="loaded"
      @save="applyTransfer"
      @switch="transfer"
      @cancel="closeTransfer"
    />
    <Preferences
      ref="optionsView"
      v-if="optionsOpen"
      v-show="activePage === -2"
    />
    <HistoryPage
      v-if="historyOpen"
      v-show="activePage === -1"
      :active="activePage === -1"
      :library="groups"
      @latest="latest"
      @review="review"
      @back="terminal"
    />
    <template v-for="p in pages" :key="p.id">
      <Preview
        v-if="p.preview"
        v-show="activePage === p.id"
        :groups="p.groups"
        :targets="targets"
        :active="p.target ?? active"
        :scheme="p.scheme"
        :separations="p.separations"
        @store="(steps) => storePlan(p, steps)"
        :trial="p.trial"
        :scope="p.scope"
        :bindings="p.bindings"
        :parent="p.parent"
        :recording="p.record"
        @cancel="closePage(p.id)"
        @launch="(job, target, queue) => launch(p, job, target, queue)"
      />
      <Editor
        v-else
        :active="activePage === p.id"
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
        @trial="
          (g, scope) => showPreview([g], true, undefined, undefined, scope)
        "
      />
    </template>
  </Teleport>
  <Teleport to="body">
    <SchemeManager
      v-if="manager"
      :source="manager.source"
      :copy="manager.copy"
      :groups="groups"
      :plans="schemes"
      :selected="chosen"
      :busy="busy"
      :error="error"
      @save="updateScheme"
      @close="manager = undefined"
    />
    <div
      class="shade"
      v-if="saving"
      @keydown.esc="!busy && (saving = undefined)"
    >
      <form class="card" @submit.prevent="commitPlan">
        <h3>保存执行方案</h3>
        <input
          v-auto-select
          v-model="planName"
          aria-label="方案名称"
          maxlength="60"
          placeholder="输入方案名称"
        />
        <small
          >保存
          {{ saving.steps.length }}
          组的顺序及参数拆分方式。下次读取最新命令和默认值，不保存输入值或目标终端。</small
        >
        <small class="bad">{{ error }}</small>
        <div class="row actions">
          <button type="button" :disabled="busy" @click="saving = undefined">
            取消</button
          ><button class="primary" :disabled="busy || !planName.trim()">
            保存
          </button>
        </div>
      </form>
    </div>
    <div class="shade" v-if="modal">
      <section class="card">
        <h3>{{ modal === "delete" ? "删除命令组" : folderOp }}</h3>
        <p v-if="modal === 'delete'">
          将从 CLI 和桌面共用的配置中删除「{{ original }}」。<span
            class="warn"
            v-if="affected(original).length"
            >以下方案将失效：{{ affected(original).join("、") }}</span
          >
        </p>
        <p v-else-if="folderOp === '删除文件夹'">
          删除「{{ original }}」，其中的命令组和子目录移到上一级，不删除命令。
        </p>
        <label v-else-if="folderOp === '移动命令组'"
          >将 {{ moving.length }} 组移至<select v-model="folderValue">
            <option value="">根目录</option>
            <option v-for="d in dirs">{{ d }}</option>
          </select></label
        >
        <label v-else
          >文件夹路径<input
            v-auto-select.path
            placeholder="开发环境/测试"
            v-model="folderValue"
            @keydown.enter="updateFolder"
          />使用 / 创建多级文件夹。只用于命令分组，不会改变 WSL
          工作目录。</label
        >
        <p class="bad" v-if="error">{{ error }}</p>
        <div class="row actions">
          <button
            :disabled="busy"
            @click="
              modal = '';
              error = '';
            "
          >
            取消</button
          ><span class="spacer" />
          <button
            class="primary"
            :disabled="busy"
            @click="
              modal === 'delete'
                ? save(groups.filter((g) => g.name !== original))
                : updateFolder()
            "
          >
            确认
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>
