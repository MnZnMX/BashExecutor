<script setup lang="ts">
import { vAutoSelect } from "./autofocus";
import ContextMenu from "./ContextMenu.vue";
import { actions, chord } from "./shortcuts";
import { computed, ref, onBeforeUnmount } from "vue";
import {
  SquareTerminal,
  Plus,
  Columns2,
  Rows2,
  Settings,
  ArrowLeft,
  ArrowUp,
} from "lucide-vue-next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Tasks from "./Tasks.vue";
import TerminalPane from "./TerminalPane.vue";

import Groups from "./Groups.vue";
import { fresh, type Job, type Status } from "./groups";
import { invoke } from "@tauri-apps/api/core";
import Profiles from "./Profiles.vue";
import Layouts from "./Layouts.vue";
import { profile, type Profile } from "./profiles";
import { ChevronDown, PanelsTopLeft } from "lucide-vue-next";
const starting = ref<string>(),
  templates = ref(false);
type Pane = {
  profile: Profile;
  id: number;
  title: string;
  custom?: boolean;
  job?: Job;
  status: Status;
  path: string;
  distro: string;
  details?: { id: number; commands: string[] };
  done: boolean;
};
import {
  arrange,
  layoutKey,
  readLayout,
  leaves,
  type Branch,
  type Tree,
  type Workspace,
} from "./layout";
const library = ref<InstanceType<typeof Groups>>();
const editing = computed(() => !!library.value?.activePage);
import { prefs } from "./preferences";
const menu = ref<InstanceType<typeof ContextMenu>>();

const panes = ref<Pane[]>([]),
  spaces = ref<Workspace[]>([]),
  current = ref(0);
const space = computed(() => spaces.value.find((x) => x.id === current.value));
const focused = computed(() =>
  panes.value.find((p) => p.id === space.value?.focus),
);
// Closing the main window tears down every attached PTY.
void getCurrentWindow().onCloseRequested((event) => {
  const count = panes.value.filter((p) => !p.done).length;
  if (
    (count || library.value?.dirty) &&
    !confirm(
      `退出将关闭 ${count} 个终端，可能中断任务并丢失未保存草稿。确认退出？`,
    )
  ) {
    event.preventDefault();
  }
});
let next = 0;
function add(
  axis?: "x" | "y",
  before = false,
  job?: Job,
  config = job?.profile ??
    (axis ? focused.value?.profile : undefined) ??
    profile(prefs),
) {
  if (panes.value.length >= 12) {
    alert("最多同时打开 12 个终端");
    return;
  }
  const id = ++next,
    w = space.value;
  if (w && axis) {
    if (leaves(w.root).length >= 4) {
      alert("每个工作区最多四个分屏");
      return;
    }
    const old = w.focus;
    const split = (t: Tree): Tree =>
      typeof t === "number"
        ? t === old
          ? { axis, ratio: 0.5, a: before ? id : old, b: before ? old : id }
          : t
        : { ...t, a: split(t.a), b: split(t.b) };
    w.root = split(w.root);
    w.focus = id;
    w.zoom = false;
  } else {
    spaces.value.push({ id, root: id, focus: id, zoom: false });
    library.value?.terminal();
    current.value = id;
  }
  panes.value.push({
    id,
    profile: { ...config },
    title: job?.groups[0].name ?? "终端",
    job,
    status: fresh(),
    path: "",
    distro: "",
    done: false,
  });
}
async function launch(job: Job, target: number, queue: boolean) {
  if (!target) {
    add(undefined, false, job);
    return;
  }
  const w = spaces.value.find((w) => leaves(w.root).includes(target));
  if (!w) {
    alert("目标终端已关闭");
    return;
  }
  library.value?.terminal();
  current.value = w.id;
  w.focus = target;
  w.zoom = false;
  try {
    await invoke("terminal_event", {
      id: target,
      event: { kind: "submit", ...job, queue },
    });
  } catch (err) {
    alert(String(err));
  }
}
function reconnect(p: Pane) {
  const w = space.value;
  if (
    !p.done ||
    !w ||
    !leaves(w.root).includes(p.id) ||
    !confirm(
      "用新的 Bash 会话替换此已断开的面板？屏幕输出将清空，不会重新执行之前的命令。",
    )
  )
    return;
  const id = ++next;
  const replace = (t: Tree): Tree =>
    typeof t === "number"
      ? t === p.id
        ? id
        : t
      : { ...t, a: replace(t.a), b: replace(t.b) };
  w.root = replace(w.root);
  w.focus = id;
  panes.value.splice(panes.value.indexOf(p), 1, {
    id,
    profile: p.profile,
    title: p.custom ? p.title : "终端",
    custom: p.custom,
    status: fresh(),
    path: "",
    distro: "",
    done: false,
  });
}
function close(p: Pane) {
  const w = space.value;
  if (
    !w ||
    (!p.done &&
      !confirm(
        `关闭「${p.title} · ${p.id}」将中断其中的进程，结束 ${p.status.task ? 1 : 0} 个活动批次并移除 ${p.status.waiting} 个排队批次。确认关闭？`,
      ))
  )
    return;
  function remove(t: Tree): Tree | null {
    if (typeof t === "number") return t === p.id ? null : t;
    const a = remove(t.a),
      b = remove(t.b);
    if (a === null) return b;
    if (b === null) return a;
    return { ...t, a, b };
  }
  const root = remove(w.root);
  if (root === null) {
    spaces.value = spaces.value.filter((x) => x.id !== w.id);
    current.value = spaces.value.at(-1)?.id ?? 0;
  } else {
    w.root = root;
    w.focus = leaves(root)[0];
    w.zoom = false;
  }
  panes.value = panes.value.filter((x) => x.id !== p.id);
}
const layout = computed(() =>
  arrange(space.value?.zoom ? space.value.focus : space.value?.root),
);
type Bar = ReturnType<typeof arrange>["bars"][number];
function resize(e: PointerEvent, b: Bar) {
  const el = e.currentTarget as HTMLElement;
  if (!el.hasPointerCapture(e.pointerId)) return;
  const rect = el.parentElement!.getBoundingClientRect();
  const pos =
    b.node.axis === "x"
      ? (e.clientX - rect.left) / rect.width
      : (e.clientY - rect.top) / rect.height;
  if (Number.isFinite(pos))
    b.node.ratio = Math.max(
      0.15,
      Math.min(0.85, (pos * 100 - b.start) / b.size),
    );
}
function adjust(e: KeyboardEvent, n: Branch) {
  const keys =
    n.axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (!keys.includes(e.key) && e.key !== "Home") return;
  e.preventDefault();
  n.ratio =
    e.key === "Home"
      ? 0.5
      : Math.min(
          0.85,
          Math.max(0.15, n.ratio + (e.key === keys[0] ? -0.05 : 0.05)),
        );
}
const renameTarget = ref<Workspace | Pane>(),
  label = ref("");
function rename(target: Workspace | Pane) {
  renameTarget.value = target;
  label.value = "title" in target ? target.title : target.name || "";
}
function commitName() {
  const t = renameTarget.value,
    v = label.value.trim();
  if (!t || !v || v.length > 40 || /[\p{C}]/u.test(v)) return;
  if ("title" in t) {
    t.title = v;
    t.custom = true;
  } else t.name = v;
  renameTarget.value = undefined;
}
function snapshot(w: Workspace) {
  const list = panes.value.filter((p) => leaves(w.root).includes(p.id));
  const titles = Object.fromEntries(
    list.filter((p) => p.custom).map((p) => [p.id, p.title]),
  );
  const profiles = Object.fromEntries(list.map((p) => [p.id, p.profile]));
  return JSON.stringify({
    root: w.root,
    name: w.name,
    focus: w.focus,
    titles,
    profiles,
  });
}
function saveLayout(w: Workspace) {
  try {
    if (localStorage.getItem(layoutKey) && !confirm("覆盖已保存的工作区布局？"))
      return;
    localStorage.setItem(layoutKey, snapshot(w));
    alert("已保存布局和自定义名称。恢复时将创建新会话。");
  } catch (e) {
    alert(String(e));
  }
}
function restore(template?: string) {
  try {
    const raw = template ?? localStorage.getItem(layoutKey);
    if (!raw) {
      alert("请先右键工作区标签保存布局");
      return;
    }
    const saved = readLayout(raw);
    if (saved.titles.size + panes.value.length > 12) {
      alert("恢复后将超过 12 个终端，请先关闭部分终端");
      return;
    }
    if (
      !confirm(
        "将在新工作区创建 " +
          saved.titles.size +
          " 个独立 Bash 会话，不恢复进程、目录、环境和队列。继续？",
      )
    )
      return;
    const map = new Map<number, number>();
    for (const [old, title] of saved.titles) {
      const id = ++next;
      map.set(old, id);
      panes.value.push({
        id,
        profile: saved.profiles.get(old) ?? profile(prefs),
        title: title || "终端",
        custom: !!title,
        status: fresh(),
        path: "",
        distro: "",
        done: false,
      });
    }
    function build(t: Tree): Tree {
      return typeof t === "number"
        ? map.get(t)!
        : { ...t, a: build(t.a), b: build(t.b) };
    }
    spaces.value.push({
      id: next,
      name: saved.name,
      root: build(saved.root),
      focus: map.get(saved.focus)!,
      zoom: false,
    });
    templates.value = false;
    current.value = next;
    library.value?.terminal();
  } catch (e) {
    alert(String(e));
  }
}
function closeWorkspace(w: Workspace) {
  const ids = leaves(w.root),
    list = panes.value.filter((p) => ids.includes(p.id));
  if (
    !confirm(
      "关闭工作区中的 " +
        ids.length +
        " 个终端？将中断其中的进程和 " +
        list.filter((p) => p.status.task).length +
        " 个活动批次，并移除 " +
        list.reduce((n, p) => n + p.status.waiting, 0) +
        " 个排队批次。",
    )
  )
    return;
  panes.value = panes.value.filter((p) => !ids.includes(p.id));
  spaces.value = spaces.value.filter((x) => x.id !== w.id);
  if (current.value === w.id) current.value = spaces.value.at(-1)?.id ?? 0;
}
function workspaceMenu(e: MouseEvent, w?: Workspace) {
  const actions: [string, () => void][] = [["新建工作区", () => add()]];
  if (w)
    actions.push(
      ["重命名工作区", () => rename(w)],
      ["保存工作区布局", () => saveLayout(w)],
    );
  actions.push(
    ["恢复布局到新工作区", () => restore()],
    ["布局模板管理", () => (templates.value = true)],
    ["选择发行版启动", () => (starting.value = prefs.wsl)],
  );
  if (w) actions.push(["关闭工作区", () => closeWorkspace(w)]);
  menu.value?.show(e, actions);
}
const dragging = ref<string[]>([]),
  over = ref(0);
function drag(names: string[]) {
  dragging.value = names;
  over.value = 0;
}
function leavePane(e: DragEvent, id: number) {
  const pane = e.currentTarget as HTMLElement;
  if (
    over.value !== id ||
    (e.relatedTarget instanceof Node && pane.contains(e.relatedTarget))
  )
    return;
  const box = pane.getBoundingClientRect();
  if (
    !e.relatedTarget &&
    e.clientX > box.left &&
    e.clientX < box.right &&
    e.clientY > box.top &&
    e.clientY < box.bottom
  )
    return;
  over.value = 0;
}
function hoverPane(e: DragEvent, p: Pane, drop = false) {
  if (
    !dragging.value.length ||
    !e.dataTransfer?.types.includes("application/x-be-groups")
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = p.done ? "none" : "copy";
  over.value = p.done ? 0 : p.id;
  if (drop) {
    if (!p.done) library.value?.dropGroups(dragging.value, p.id);
    drag([]);
  }
}
function keydown(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    document.querySelector(".shade,.menu-back") ||
    (e.target as HTMLElement)?.closest?.(".risk") ||
    (e.target as HTMLElement)?.closest?.(".shortcut")
  )
    return;
  const combo = chord(e);
  if (!combo) return;
  const action = actions.find((k) => prefs[k] === combo);
  if (!action) return;
  if (
    ["splitRight", "splitDown", "maximizePane", "searchTerminal"].includes(
      action,
    ) &&
    (editing.value || !space.value)
  )
    return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (action === "searchTerminal")
    window.dispatchEvent(
      new CustomEvent("terminal-search", { detail: focused.value?.id }),
    );
  else if (action === "newSpace") add();
  else if (action === "splitRight") add("x");
  else if (action === "splitDown") add("y");
  else if (action === "maximizePane" && space.value)
    space.value.zoom = !space.value.zoom;
  else library.value?.quick(action);
}
window.addEventListener("keydown", keydown, true);
onBeforeUnmount(() => window.removeEventListener("keydown", keydown, true));
if (prefs.auto) add();
</script>

<template>
  <ContextMenu ref="menu" />
  <Layouts
    v-if="templates"
    :snapshot="space ? snapshot(space) : undefined"
    @close="templates = false"
    @restore="restore"
  />
  <div
    v-if="starting !== undefined"
    class="shade"
    @keydown.esc="starting = undefined"
    @pointerdown.self="starting = undefined"
  >
    <section class="card scroll">
      <div class="row">
        <h3 class="spacer">启动 WSL 终端</h3>
        <button @click="starting = undefined">取消</button>
      </div>
      <small
        >仅本次启动使用。要保存默认配置，请打开软件设置 → WSL 发行版。</small
      >
      <Profiles
        v-model="starting"
        :cwd="prefs.cwd"
        launch
        :split="!!space && !editing"
        @start="
          (p, a) => {
            add(a === 'x' || a === 'y' ? a : undefined, false, undefined, p);
            starting = undefined;
          }
        "
      />
    </section>
  </div>
  <div
    class="shade"
    v-if="renameTarget"
    @keydown.esc="renameTarget = undefined"
    @pointerdown.self="renameTarget = undefined"
  >
    <form class="card" @submit.prevent="commitName">
      <h3>重命名{{ "title" in renameTarget ? "终端" : "工作区" }}</h3>
      <input
        aria-label="新名称"
        placeholder="输入名称，最多 40 字"
        maxlength="40"
        v-model="label"
        v-auto-select
      />
      <div class="row actions">
        <button type="button" @click="renameTarget = undefined">取消</button
        ><button class="primary" :disabled="!label.trim()">确定</button>
      </div>
    </form>
  </div>
  <aside>
    <h2><SquareTerminal /> BashExecutor <small>2.0 α13</small></h2>
    <div id="prefs" v-show="library?.activePage === -2"></div>
    <div id="past" v-show="library?.activePage === -1"></div>
    <div
      class="live-library"
      v-show="![-1, -2].includes(library?.activePage ?? 0)"
    >
      <Groups
        ref="library"
        :targets="panes"
        :active="focused?.id"
        @drag="drag"
        @launch="launch"
      />
    </div>
    <Tasks
      v-if="focused && !editing && !focused.done"
      :key="focused.id"
      :id="focused.id"
      :status="focused.status"
      :details="focused.details"
    />
    <button @click="library?.options()"><Settings /> 软件设置</button>
  </aside>
  <main>
    <nav @contextmenu="workspaceMenu($event)">
      <div class="tabs">
        <button
          v-for="(w, i) in spaces"
          :key="w.id"
          @dragenter="
            dragging.length && (library?.terminal(), (current = w.id))
          "
          @contextmenu.stop="workspaceMenu($event, w)"
          :class="{ active: !editing && w.id === current }"
          @click="
            library?.terminal();
            current = w.id;
          "
        >
          <SquareTerminal />{{ w.name || "工作区 " + (i + 1) }}
          <small
            v-if="
              panes.some(
                (p) =>
                  leaves(w.root).includes(p.id) && p.status.phase === 'confirm',
              )
            "
            class="warn"
            >待确认</small
          >
          <small
            v-else-if="
              panes.some((p) => leaves(w.root).includes(p.id) && p.status.task)
            "
            class="mint"
            >●</small
          >
        </button>
        <div id="edit-tabs" class="row"></div>
      </div>
      <button title="新工作区" @click="add()"><Plus /></button>
      <button title="选择发行版启动" @click="starting = prefs.wsl">
        <ChevronDown /></button
      ><button title="布局模板管理" @click="templates = true">
        <PanelsTopLeft />
      </button>
      <div class="spacer"></div>
      <button v-if="!editing" title="向左分屏" @click="add('x', true)">
        <ArrowLeft />
      </button>
      <button v-if="!editing" title="向上分屏" @click="add('y', true)">
        <ArrowUp />
      </button>
      <button v-if="!editing" title="向右分屏" @click="add('x')">
        <Columns2 />
      </button>
      <button v-if="!editing" title="向下分屏" @click="add('y')">
        <Rows2 />
      </button>
    </nav>
    <div id="pages" v-show="editing"></div>
    <div
      class="workspace"
      :class="{ dragging: dragging.length > 0 }"
      v-show="!editing"
    >
      <TerminalPane
        v-for="p in panes"
        :key="p.id"
        v-show="!!layout.panels[p.id]"
        :style="layout.panels[p.id]"
        :class="{ 'drop-target': over === p.id }"
        :data-drop-label="
          '松开预览 ' + dragging.length + ' 组 → ' + p.title + ' · ' + p.id
        "
        @dragover.capture="hoverPane($event, p)"
        @dragenter.capture="hoverPane($event, p)"
        @dragleave="leavePane($event, p.id)"
        @drop.capture="hoverPane($event, p, true)"
        :id="p.id"
        :title="p.title"
        :job="p.job"
        :profile="p.profile"
        @identity="
          (v) => {
            p.profile = {
              ...p.profile,
              user: v.user,
              distro: v.distro || p.profile.distro,
            };
          }
        "
        @status="p.status = $event"
        @details="p.details = $event"
        @review="library?.review($event)"
        :active="!editing && space?.focus === p.id"
        :zoom="!!space?.zoom"
        @select="space && (space.focus = p.id)"
        @maximize="space && (space.zoom = !space.zoom)"
        @close="close(p)"
        @reconnect="reconnect(p)"
        @rename="rename(p)"
        @split="
          (axis, before) => {
            if (space) space.focus = p.id;
            add(axis, before);
          }
        "
        @update="
          (path, distro, done) => Object.assign(p, { path, distro, done })
        "
      />
      <div
        v-for="(bar, index) in layout.bars"
        :key="index"
        :style="bar.style"
        :class="['divider', bar.node.axis]"
        role="separator"
        tabindex="0"
        aria-label="调整分屏比例"
        :aria-orientation="bar.node.axis === 'x' ? 'vertical' : 'horizontal'"
        :aria-valuenow="Math.round(bar.node.ratio * 100)"
        aria-valuemin="15"
        aria-valuemax="85"
        title="拖动调整分屏，双击等分"
        @pointerdown.left.prevent="
          ($event.currentTarget as HTMLElement).setPointerCapture(
            $event.pointerId,
          )
        "
        @pointermove="resize($event, bar)"
        @dblclick="bar.node.ratio = 0.5"
        @keydown="adjust($event, bar.node)"
      ></div>
      <button v-if="!space" class="primary empty" @click="add()">
        <Plus /> 新建 WSL 终端
      </button>
    </div>
  </main>
  <footer>
    <SquareTerminal /> {{ focused?.distro || "WSL" }}
    <span>{{ panes.length }} 个会话</span>
    <span v-if="focused">当前终端 · {{ focused.id }}</span
    ><span>{{ focused?.path }}</span>
    <div class="spacer"></div>
    UTF-8　Bash
  </footer>
</template>
