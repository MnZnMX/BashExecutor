<script setup lang="ts">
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
import { X, Maximize, Minimize } from "lucide-vue-next";

const props = defineProps<{
  id: number;
  active: boolean;
  job?: Job;
  zoom: boolean;
  title: string;
}>();
const emit = defineEmits<{
  select: [];
  details: [details: { id: number; commands: string[] }];
  review: [job: Job];
  close: [];
  maximize: [];
  status: [state: Status];
  update: [path: string, distro: string, done: boolean];
}>();
const host = ref<HTMLDivElement>();
const term = new Terminal({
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
const fit = new FitAddon();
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

const observe = new ResizeObserver(() => {
  if (host.value?.clientWidth) fit.fit();
});
const channel = new Channel<{ kind: string; value: any }>();
function send(event: object) {
  return invoke("terminal_event", { id: props.id, event }).catch(() => {});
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
  if (kind === "saved") window.dispatchEvent(new Event("history-saved"));
  if (kind === "archive_error") term.writeln("\r\n历史保存失败：" + value);
  if (kind === "result") {
    message.value = value.message;
    failed.value = value.error;
  }
  if (kind === "output") term.write(value, () => send({ kind: "ack" }));
  if (kind === "exit") end(value);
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
    if (active) requestAnimationFrame(() => term.focus());
  },
);
onMounted(async () => {
  term.loadAddon(fit);
  term.open(host.value!);
  fit.fit();
  observe.observe(host.value!);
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
      cwd: props.job ? startPath(props.job.groups[0]) : prefs.cwd,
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
  observe.disconnect();
  if (live) void send({ kind: "close" });
  term.dispose();
});
</script>

<template>
  <section :class="['pane', { focused: active }]" @pointerdown="emit('select')">
    <header @dblclick="emit('maximize')">
      <i
        :class="{
          offline: status.phase === 'closed',
          busy: status.phase === 'busy' || status.phase === 'editing',
          executing: status.progress,
        }"
      ></i
      ><strong>{{ title }} · {{ id }}</strong>
      <small
        >{{ describe(status) }}
        <template v-if="status.task">
          · {{ duration(status.task.elapsed) }}</template
        ><template v-else-if="status.phase === 'busy'">
          · {{ duration(status.busySeconds) }}</template
        ></small
      ><span class="spacer"></span>
      <button title="最大化或还原" @click="emit('maximize')">
        <component :is="zoom ? Minimize : Maximize" />
      </button>
      <button title="关闭终端" @click="emit('close')"><X /></button>
    </header>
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
    <div class="host" ref="host"></div>
  </section>
</template>
