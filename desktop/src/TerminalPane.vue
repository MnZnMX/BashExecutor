<script setup lang="ts">
import ContextMenu from "./ContextMenu.vue";
import { manageLogs } from "./logPolicy";
import { prefs } from "./preferences";
import {
  startPath,
  fresh,
  duration,
  describe,
  type Status,
  type Job,
} from "./groups";
import { onMounted, onBeforeUnmount, ref, watch } from "vue";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { nextTick } from "vue";
import {
  Search,
  ChevronUp,
  ChevronDown,
  X,
  Maximize,
  Minimize,
} from "lucide-vue-next";
const menu = ref<InstanceType<typeof ContextMenu>>();

import { describe as describeProfile, type Profile } from "./profiles";
const props = defineProps<{
  profile?: Profile;
  id: number;
  active: boolean;
  job?: Job;
  zoom: boolean;
  title: string;
}>();
const emit = defineEmits<{
  identity: [value: { user: string; distro: string }];
  select: [];
  rename: [];
  split: [axis: "x" | "y", before: boolean];
  details: [details: { id: number; commands: string[] }];
  review: [job: Job];
  close: [];
  reconnect: [];
  maximize: [];
  status: [state: Status];
  update: [path: string, distro: string, done: boolean];
}>();
const host = ref<HTMLDivElement>();
const aboveBottom = ref(false);
function follow() {
  term.scrollToBottom();
  aboveBottom.value = false;
  term.focus();
}
const term = new Terminal({
  allowProposedApi: true, // Required for SearchAddon match decorations in xterm 5.5.
  cursorBlink: true,
  scrollback: prefs.scroll,
  fontSize: 15,
  lineHeight: 1.24,
  fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei", monospace',
  theme: {
    background: "#171c21",
    foreground: "#d4dce0",
    cursor: "#91cbb8",
    blue: "#78a9dc",
    brightBlue: "#88b3e3",
    green: "#85c5a0",
    brightGreen: "#96d4b0",
    selectionBackground: "#395556",
  },
});
import { commandSelection } from "./commandSelection";
const selectInput = commandSelection(term);
const fit = new FitAddon();
const finder = new SearchAddon({ highlightLimit: 1000 });
const searching = ref(false),
  searchBox = ref<HTMLInputElement>(),
  needle = ref(""),
  exact = ref(false),
  matches = ref("");
function find(previous = false, incremental = false) {
  if (!needle.value) {
    finder.clearDecorations();
    term.clearSelection();
    matches.value = "";
    return;
  }
  const config = {
    incremental,
    caseSensitive: exact.value,
    decorations: {
      matchBackground: "#66532a",
      matchOverviewRuler: "#ccad65",
      activeMatchBackground: "#36736a",
      activeMatchColorOverviewRuler: "#8de8d1",
    },
  };
  if (
    !(previous
      ? finder.findPrevious(needle.value, config)
      : finder.findNext(needle.value, config))
  )
    matches.value = "无匹配";
}
function openSearch() {
  searching.value = true;
  const selection = term.getSelection();
  if (selection && selection.length <= 256 && !/[\r\n]/.test(selection))
    needle.value = selection;
  nextTick(() => {
    searchBox.value?.focus();
    searchBox.value?.select();
    find(false, true);
  });
}
function closeSearch() {
  searching.value = false;
  finder.clearDecorations();
  term.clearSelection();
  term.focus();
}
function shortcut(e: Event) {
  if ((e as CustomEvent).detail === props.id) openSearch();
}

const soft = { ...term.options.theme };
watch(
  () => [prefs.contrast, prefs.font, prefs.blink],
  () => {
    term.options.fontSize = prefs.font;
    term.options.cursorBlink = prefs.blink;
    term.options.theme = prefs.contrast
      ? {
          ...soft,
          background: "#050608",
          foreground: "#ffffff",
          cursor: "#81ffce",
          green: "#64ffae",
          brightBlue: "#70c3ff",
        }
      : { ...soft };
    if (host.value?.clientWidth) fit.fit();
  },
  { immediate: true },
);
let live = false,
  disposed = false,
  path = "",
  distro = "";
const status = ref<Status>(fresh());
const message = ref(""),
  failed = ref(false);
const question = ref<{
  token: number;
  label: string;
  command: string;
  risk: boolean;
  empty: string;
  path: string;
  attempt: number;
}>();
const answer = ref("");
function reply(ok: boolean) {
  if (question.value)
    void send({
      kind: "answer",
      token: question.value.token,
      answer: ok ? answer.value : "",
    });
  question.value = undefined;
}
function change(next: Status) {
  status.value = next;
  emit("status", next);
  if (next.phase !== "confirm") question.value = undefined;
}
let initial = props.job;

let frame = 0;
const observe = new ResizeObserver(() => {
  if (!frame && host.value?.clientWidth)
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!disposed && host.value?.clientWidth) fit.fit();
    });
});
// Acknowledge only chunks xterm has consumed. Keep the bridge's 32-chunk limit.
let pending = 0,
  ackTimer: number | undefined;
function flushAck() {
  window.clearTimeout(ackTimer);
  ackTimer = undefined;
  if (pending && !disposed) void send({ kind: "ack", count: pending });
  pending = 0;
}
function consumed() {
  if (disposed) return;
  if (++pending >= 8) flushAck();
  else if (!ackTimer) ackTimer = window.setTimeout(flushAck, 12);
}
const channel = new Channel<{ kind: string; value: any }>();
function send(event: { kind: string; [key: string]: unknown }) {
  return invoke("terminal_event", { id: props.id, event }).catch((err) => {
    if (
      !disposed &&
      status.value.phase !== "closed" &&
      event.kind !== "close"
    ) {
      failed.value = true;
      message.value = "通信失败，操作未确认，请检查终端：" + String(err);
    }
  });
}
function end(message: string) {
  live = false;
  change({ ...fresh(), phase: "closed" });
  term.writeln("\r\n" + message);
  emit("update", path, distro, true);
}
channel.onmessage = ({ kind, value }) => {
  if (disposed) return;
  if (kind === "state") {
    change(value);
    if (initial && value.phase === "ready") {
      const batch = initial;
      initial = undefined;
      void send({ kind: "submit", ...batch });
    }
  }
  if (kind === "details") emit("details", value);
  if (kind === "review") emit("review", value);
  if (kind === "step") {
    message.value = "";
    term.writeln("\r\n\x1b[36m$ " + value + "\x1b[0m");
  }
  if (kind === "confirm") {
    question.value = value;
    answer.value = "";
  }
  if (kind === "saved") {
    window.dispatchEvent(new Event("history-saved"));
    if (prefs.autoArchive || prefs.autoCleanLogs)
      void manageLogs(prefs, true)
        .then((rows) => {
          if (rows.length) window.dispatchEvent(new Event("history-updated"));
        })
        .catch((e) => {
          if (!disposed) {
            failed.value = true;
            message.value = "日志维护失败：" + String(e);
          }
        });
  }
  if (kind === "archive_error") term.writeln("\r\n历史保存失败：" + value);
  if (kind === "result") {
    message.value = value.message;
    failed.value = value.error;
  }
  if (kind === "output") term.write(value, consumed);
  if (kind === "exit") end(value);
  if (kind === "identity") emit("identity", value);
  if (kind === "distro") {
    distro = value;
  }
  if (kind === "prompt") {
    path = value;
  }
  if (kind === "prompt" || kind === "distro")
    emit("update", path, distro, false);
};
watch(
  () => props.active,
  (active) => {
    if (active)
      requestAnimationFrame(() => {
        if (
          !disposed &&
          props.active &&
          !searching.value &&
          !document.querySelector(".menu-back,.shade")
        )
          term.focus();
      });
  },
);
onMounted(async () => {
  term.loadAddon(fit);
  term.loadAddon(finder);
  finder.onDidChangeResults(({ resultIndex, resultCount }) => {
    matches.value =
      resultCount < 0 || (resultCount >= 1000 && resultIndex < 0)
        ? "1000+"
        : resultCount
          ? (resultIndex < 0 ? "–" : resultIndex + 1) + " / " + resultCount
          : "无匹配";
  });
  window.addEventListener("terminal-search", shortcut);
  term.open(host.value!);
  fit.fit();
  observe.observe(host.value!);
  term.onScroll((y) => {
    aboveBottom.value = y < term.buffer.active.baseY;
  });
  term.onData((data) => {
    if (!live) return;

    void send({ kind: "input", data });
  });
  term.onResize(({ cols, rows }) => {
    if (live) void send({ kind: "resize", cols, rows });
  });
  if (props.active) term.focus();
  try {
    await invoke("open_terminal", {
      id: props.id,
      cols: term.cols,
      rows: term.rows,
      profile: props.profile,
      cwd: props.job
        ? startPath(props.job.groups[0], props.profile?.cwd)
        : (props.profile?.cwd ?? prefs.cwd),
      events: channel,
    });
    if (disposed) await send({ kind: "close" });
    else if (status.value.phase !== "closed") live = true;
  } catch (e) {
    end(String(e));
  }
});
onBeforeUnmount(() => {
  disposed = true;
  window.removeEventListener("terminal-search", shortcut);
  observe.disconnect();
  window.clearTimeout(ackTimer);
  if (frame) cancelAnimationFrame(frame);
  if (live) void send({ kind: "close" });
  term.dispose();
});

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    alert("无法访问剪贴板，请检查系统权限");
  }
}
async function pasteText() {
  try {
    insertClipboard(await navigator.clipboard.readText());
  } catch {
    alert("无法读取剪贴板，请检查系统权限。");
  }
}
function insertClipboard(text: string) {
  if (
    !text ||
    !live ||
    disposed ||
    !props.active ||
    question.value ||
    !host.value?.clientWidth
  )
    return;
  if (
    /[\r\n\x00-\x08\x0b-\x1f\x7f]/.test(text) &&
    !confirm("剪贴板含换行或控制字符，粘贴可能立即执行命令。继续？")
  )
    return;
  term.focus();
  term.paste(text);
}
function pasteEvent(e: ClipboardEvent) {
  e.preventDefault();
  e.stopPropagation();
  insertClipboard(e.clipboardData?.getData("text/plain") ?? "");
}
function terminalKey(e: KeyboardEvent) {
  if (e.isComposing || e.altKey || e.metaKey || !e.shiftKey) return;
  if (e.ctrlKey && e.code === "End") {
    e.preventDefault();
    e.stopPropagation();
    follow();
    return;
  }
  const copy = e.ctrlKey && e.code === "KeyC";
  const paste = e.ctrlKey ? e.code === "KeyV" : e.code === "Insert";
  if (!copy && !paste) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (copy) {
    const selected = term.getSelection();
    if (selected) void copyText(selected);
  } else void pasteText();
}
function paneMenu(e: MouseEvent, body: boolean) {
  const actions: [string, () => void][] = [];
  emit("select");
  if (body) term.focus();
  if (status.value.phase === "closed")
    actions.push(["重新连接", () => emit("reconnect")]);
  if (body) {
    actions.push(["搜索终端内容", openSearch]);
    actions.push([
      "全选当前命令",
      () => {
        if (
          !["ready", "editing"].includes(status.value.phase) ||
          !selectInput()
        ) {
          term.clearSelection();
          message.value = "没有可识别的 Bash 输入，请在提示符后输入命令";
          failed.value = false;
        }
      },
    ]);
    const selection = term.getSelection();
    if (selection) actions.push(["复制选中文本", () => copyText(selection)]);
    if (live && !question.value) actions.push(["粘贴", pasteText]);
    actions.push(
      ["全选终端文本", () => term.selectAll()],
      ["滚动到底部", follow],
    );
  }
  const cwd = path;
  if (cwd) actions.push(["复制工作目录", () => copyText(cwd)]);
  actions.push(
    ["重命名终端", () => emit("rename")],
    [props.zoom ? "还原分屏" : "最大化终端", () => emit("maximize")],
    ["向左分屏", () => emit("split", "x", true)],
    ["向右分屏", () => emit("split", "x", false)],
    ["向上分屏", () => emit("split", "y", true)],
    ["向下分屏", () => emit("split", "y", false)],
    ["关闭终端", () => emit("close")],
  );
  menu.value?.show(e, actions);
}
</script>

<template>
  <section :class="['pane', { focused: active }]" @pointerdown="emit('select')">
    <ContextMenu ref="menu" />
    <header @dblclick="emit('maximize')" @contextmenu="paneMenu($event, false)">
      <i
        :class="{
          offline: status.phase === 'closed',
          busy: status.phase === 'busy' || status.phase === 'editing',
          executing: status.progress,
        }"
      ></i
      ><strong
        class="ellipsis"
        :title="describeProfile(profile) + ' · ' + (profile?.cwd ?? prefs.cwd)"
        >{{ title }} · {{ id
        }}{{
          profile?.distro
            ? " · " + (profile.user ? profile.user + "@" : "") + profile.distro
            : ""
        }}</strong
      >
      <small
        >{{ describe(status) }}
        <template v-if="status.task">
          · {{ duration(status.task.elapsed) }}</template
        ><template v-else-if="status.phase === 'busy'">
          · {{ duration(status.busySeconds) }}</template
        ></small
      ><span class="spacer"></span>
      <button v-if="status.phase === 'closed'" @click="emit('reconnect')">
        重新连接
      </button>
      <button
        :title="'搜索终端内容 ' + prefs.searchTerminal"
        @click="openSearch"
      >
        <Search />
      </button>
      <button title="最大化或还原" @click="emit('maximize')">
        <component :is="zoom ? Minimize : Maximize" />
      </button>
      <button title="关闭终端" @click="emit('close')"><X /></button>
    </header>
    <div
      class="terminal-search row"
      v-if="searching"
      @keydown.esc.stop.prevent="closeSearch"
    >
      <input
        ref="searchBox"
        v-model="needle"
        aria-label="搜索终端内容"
        placeholder="搜索此终端"
        @input="find(false, true)"
        @keydown.enter="!$event.isComposing && find($event.shiftKey)"
      />
      <small>{{ matches }}</small>
      <button
        title="区分大小写"
        :class="{ chosen: exact }"
        @click="
          exact = !exact;
          find(false, true);
        "
      >
        Aa
      </button>
      <button title="上一处" @click="find(true)"><ChevronUp /></button>
      <button title="下一处" @click="find()"><ChevronDown /></button>
      <button title="关闭搜索" @click="closeSearch"><X /></button>
    </div>
    <div v-if="status.task || status.waiting || message" class="activity">
      <span v-if="status.task" :title="status.progress"
        >第 {{ status.task.index + 1 }}/{{ status.task.groups.length }} 组 ·
        {{ status.progress }}</span
      >
      <span v-else-if="message" :class="{ bad: failed }" :title="message">{{
        message
      }}</span>
      <span v-else>{{ status.paused ? "队列暂停" : "等待终端空闲" }}</span>
      <small v-if="status.task"
        >第 {{ status.task.attempt }} 次 ·
        {{ duration(status.task.stepElapsed) }}</small
      >
      <small v-if="status.waiting" class="warn"
        >排队 {{ status.waiting }}</small
      >
      <button v-if="message && !status.task" @click="message = ''">×</button>
    </div>
    <form v-if="question" class="risk" @submit.prevent="reply(true)">
      <b
        >{{ question.risk ? "风险命令确认" : "空变量确认" }} · 第
        {{ question.attempt }} 次</b
      >
      <p>终端 {{ id }} · {{ question.label }} · {{ question.path }}</p>
      <pre>{{ question.command }}</pre>
      <p v-if="question.empty">以下变量为空或未设置：{{ question.empty }}</p>
      <input
        v-model="answer"
        :placeholder="question.risk ? '输入 RUN 确认' : '输入 y 确认'"
      />
      <button type="button" @click="reply(false)">取消批次</button>
      <button
        class="primary"
        :disabled="answer !== (question.risk ? 'RUN' : 'y')"
      >
        确认执行
      </button>
    </form>
    <button
      class="follow-output"
      title="滚动到底部 (Ctrl+Shift+End)"
      v-if="aboveBottom && !question && !searching"
      @click="follow"
    >
      <ChevronDown />回到底部
    </button>
    <div
      class="host"
      ref="host"
      @keydown.capture="terminalKey"
      @paste.capture="pasteEvent"
      @contextmenu.capture="paneMenu($event, true)"
    ></div>
  </section>
</template>
