<script setup lang="ts">
import { computed, ref } from "vue";
import {
  SquareTerminal,
  Search,
  Plus,
  Columns2,
  Rows2,
  Settings,
  Folder,
  Play,
  Terminal,
  ArrowLeft,
  ArrowUp,
} from "lucide-vue-next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Tasks from "./Tasks.vue";
import TerminalPane from "./TerminalPane.vue";

import Groups from "./Groups.vue";
import { fresh, type Job, type Status } from "./groups";
import { invoke } from "@tauri-apps/api/core";
type Pane = {
  id: number;
  title: string;
  job?: Job;
  status: Status;
  path: string;
  distro: string;
  details?: { id: number; commands: string[] };
  done: boolean;
};
type Branch = { axis: "x" | "y"; a: Tree; b: Tree };
type Tree = number | Branch;
type Workspace = { id: number; root: Tree; focus: number; zoom: boolean };
const library = ref<InstanceType<typeof Groups>>();
const editing = computed(() => !!library.value?.activePage);
import { prefs } from "./preferences";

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
function add(axis?: "x" | "y", before = false, job?: Job) {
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
          ? { axis, a: before ? id : old, b: before ? old : id }
          : t
        : { axis: t.axis, a: split(t.a), b: split(t.b) };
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
function leaves(t: Tree): number[] {
  return typeof t === "number" ? [t] : [...leaves(t.a), ...leaves(t.b)];
}
function close(p: Pane) {
  const w = space.value;
  if (!w || (!p.done && !confirm("关闭此终端可能中断其中的任务。确认关闭？")))
    return;
  function remove(t: Tree): Tree | null {
    if (typeof t === "number") return t === p.id ? null : t;
    const a = remove(t.a),
      b = remove(t.b);
    if (a === null) return b;
    if (b === null) return a;
    return { axis: t.axis, a, b };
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
const layout = computed(() => {
  const out: Record<number, Record<string, string>> = {};
  function place(t: Tree, x: number, y: number, width: number, height: number) {
    if (typeof t === "number") {
      out[t] = {
        left: x + "%",
        top: y + "%",
        width: width + "%",
        height: height + "%",
      };
    } else {
      const dx = t.axis === "x" ? width / 2 : 0,
        dy = t.axis === "y" ? height / 2 : 0;
      place(t.a, x, y, width - dx, height - dy);
      place(t.b, x + dx, y + dy, width - dx, height - dy);
    }
  }
  const w = space.value;
  if (w) place(w.zoom ? w.focus : w.root, 0, 0, 100, 100);
  return out;
});
if (prefs.auto) add();
</script>

<template>
  <aside>
    <h2><SquareTerminal /> BashExecutor <small>2.0 α8</small></h2>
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
    <nav>
      <div class="tabs">
        <button
          v-for="(w, i) in spaces"
          :key="w.id"
          :class="{ active: !editing && w.id === current }"
          @click="
            library?.terminal();
            current = w.id;
          "
        >
          <SquareTerminal />工作区 {{ i + 1 }}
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
    <div class="workspace" v-show="!editing">
      <TerminalPane
        v-for="p in panes"
        :key="p.id"
        v-show="!!layout[p.id]"
        :style="layout[p.id]"
        :id="p.id"
        :title="p.title"
        :job="p.job"
        @status="p.status = $event"
        @details="p.details = $event"
        @review="library?.review($event)"
        :active="!editing && space?.focus === p.id"
        :zoom="!!space?.zoom"
        @select="space && (space.focus = p.id)"
        @maximize="space && (space.zoom = !space.zoom)"
        @close="close(p)"
        @update="
          (path, distro, done) => Object.assign(p, { path, distro, done })
        "
      />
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
