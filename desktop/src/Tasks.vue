<script setup lang="ts">
import ContextMenu from "./ContextMenu.vue";
import { computed, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronRight,
  Pause,
  Play,
  Square,
  GripVertical,
  X,
  ArrowUp,
  ArrowDown,
  ExternalLink,
  CheckCircle2,
  Circle,
  LoaderCircle,
  CircleX,
} from "lucide-vue-next";
import { duration, describe, move, type Status } from "./groups";
import { useDrop } from "./drop";
const menu = ref<InstanceType<typeof ContextMenu>>();
const props = defineProps<{
  id: number;
  status: Status;
  details?: { id: number; commands: string[] };
}>();
const selected = ref(0),
  fold = ref(false),
  hide = ref(0),
  compact = ref(false),
  error = ref("");
const task = computed(() => props.status.task);
const shown = computed(
  () =>
    task.value ??
    (props.status.recent?.id === hide.value ? undefined : props.status.recent),
);
const groups = computed(() => {
  const p = shown.value;
  if (!p) return [];
  let left = p.done;
  return p.groups.map((g) => {
    const done = Math.min(g.count, Math.max(left, 0));
    left -= g.count;
    return { ...g, done };
  });
});
const percent = computed(() =>
  shown.value ? Math.floor((100 * shown.value.done) / shown.value.total) : 0,
);
const current = computed(() =>
  props.status.queue.find((q) => q.id === selected.value),
);
const ids = () => props.status.queue.map((q) => q.id);
watch(current, (q) => {
  if (!q) selected.value = 0;
});
function send(kind: string, extra: object = {}) {
  error.value = "";
  void invoke("terminal_event", {
    id: props.id,
    event: { kind, ...extra },
  }).catch((e) => (error.value = String(e)));
}
function control(kind: string) {
  const id = task.value?.id ?? null;
  if (
    kind === "stop" &&
    !confirm(
      "停止当前批次？将请求中断正在执行的命令，后续队列暂停。已发生的修改不会回滚。",
    )
  )
    return;
  send(kind, { id });
}
function reorder(i: number, j: number) {
  const order = ids();
  move(order, i, j - i);
  send("reorder", { order });
}
const { line, start, end, events } = useDrop(ids, reorder);
function inspect(id: number) {
  selected.value = selected.value === id ? 0 : id;
  if (selected.value) send("inspect", { id });
}
function take(id: number) {
  if (
    confirm(
      "从当前队列移出这批命令并重新预览？默认改用新终端，取消预览后不再排队。",
    )
  )
    send("take", { id });
}
function clear() {
  const targets = ids();
  if (
    confirm(
      "清空该终端的 " + targets.length + " 个等待批次？当前任务不受影响。",
    )
  )
    send("clear", { ids: targets });
}

function queueMenu(e: MouseEvent, id: number) {
  const order = ids();
  function shift(to: number) {
    if (order.join() !== ids().join()) {
      error.value = "队列已变化，请重新选择";
      return;
    }
    reorder(order.indexOf(id), to);
  }
  const actions: [string, () => void][] = [
    [selected.value === id ? "收起详情" : "查看详情", () => inspect(id)],
  ];
  if (order[0] !== id) actions.push(["移至队首", () => shift(0)]);
  if (order.at(-1) !== id)
    actions.push(["移至队尾", () => shift(order.length - 1)]);
  actions.push(
    ["移出并重新预览", () => take(id)],
    ["取消排队", () => send("cancel", { id })],
  );
  menu.value?.show(e, actions);
}
</script>
<template>
  <ContextMenu ref="menu" />
  <section
    class="tasks"
    v-if="
      shown ||
      status.waiting ||
      status.phase === 'busy' ||
      status.phase === 'editing' ||
      status.phase === 'unknown'
    "
  >
    <button
      class="row section-head"
      :aria-expanded="!compact"
      @click="compact = !compact"
    >
      <component :is="compact ? ChevronRight : ChevronDown" /><b>{{
        shown ? "执行进度" : "终端状态"
      }}</b
      ><small class="spacer">终端 {{ id }}</small
      ><span v-if="shown">{{ shown.done }} / {{ shown.total }}</span
      ><small v-else>{{ describe(status) }}</small>
    </button>
    <template v-if="!compact">
      <div
        v-if="status.phase === 'busy' || status.phase === 'editing'"
        class="warn brief"
      >
        {{
          status.phase === "busy"
            ? "前台忙碌 · " + duration(status.busySeconds)
            : "正在编辑，保留输入"
        }}
        · {{ status.paused ? "队列已暂停" : "可排队或另开终端" }}
      </div>
      <div v-if="status.phase === 'unknown'" class="warn brief">
        无法确认前台状态，已停止调度。
      </div>
      <template v-if="shown">
        <div class="row">
          <progress
            class="spacer"
            :max="shown.total"
            :value="shown.done"
          /><small>{{ percent }}%</small>
        </div>
        <div class="row brief">
          <small
            class="spacer"
            :class="{ bad: !task && status.recent?.failed }"
            >{{
              task ? describe(status) : status.recent?.message
            }}</small><small>{{ duration(shown.elapsed) }}</small
          ><button v-if="!task" title="收起上次结果" @click="hide = shown.id">
            <X />
          </button>
        </div>
        <div class="stages">
          <div v-for="(g, i) in groups" :key="i" class="row stage">
            <CheckCircle2 v-if="g.done === g.count" class="mint" />
            <CircleX v-else-if="!task && shown.index === i" class="bad" />
            <LoaderCircle
              v-else-if="task && shown.index === i"
              :class="{ spin: status.phase === 'running' }"
            />
            <Circle v-else />
            <span class="spacer ellipsis" :title="g.name">{{ g.name }}</span>
            <small>{{
              !task && i > shown.index ? "未执行" : g.done + "/" + g.count
            }}</small>
          </div>
        </div>
        <small v-if="task" class="brief"
          >第 {{ task.attempt }} 次 · {{ duration(task.stepElapsed) }}
          {{
            status.paused && status.phase !== "ready" ? " · 本条后暂停" : ""
          }}</small
        >
      </template>
      <div class="row controls" v-if="task || status.waiting">
        <button
          class="outline spacer"
          :disabled="status.phase === 'unknown'"
          @click="control(status.paused ? 'resume' : 'pause')"
        >
          <component :is="status.paused ? Play : Pause" />{{
            status.paused ? "继续队列" : "暂停队列"
          }}
        </button>
        <button
          v-if="task"
          class="outline spacer"
          :disabled="status.phase === 'stopping'"
          @click="control('stop')"
        >
          <Square class="bad" />停止任务
        </button>
      </div>
      <template v-if="status.waiting">
        <div class="row queue-head">
          <button class="spacer" @click="fold = !fold">
            待执行队列 · {{ status.waiting
            }}<component :is="fold ? ChevronRight : ChevronDown" /></button
          ><button @click="clear">清空</button>
        </div>
        <div v-show="!fold" class="pending" v-on="events">
          <div
            v-if="line !== null"
            class="insert-line"
            :style="{ top: line + 'px' }"
          />
          <div
            v-for="(q, i) in status.queue"
            :key="q.id"
            class="row pending-item drop-row"
            @contextmenu="queueMenu($event, q.id)"
          >
            <span draggable="true" @dragstart="start($event, i)" @dragend="end"
              ><GripVertical
            /></span>
            <button
              class="spacer ellipsis"
              :class="{ chosen: selected === q.id }"
              :title="q.groups.map((g) => g.name).join(' → ')"
              @click="inspect(q.id)"
            >
              {{ q.groups[0].name
              }}{{
                q.groups.length > 1 ? " 等 " + q.groups.length + " 组" : ""
              }}
            </button>
            <button title="取消排队" @click="send('cancel', { id: q.id })">
              <X />
            </button>
          </div>
        </div>
        <div v-if="current && !fold" class="queue-detail">
          <div class="row">
            <small class="spacer">{{ current.total }} 条命令</small>
            <button
              title="提前"
              :disabled="current === status.queue[0]"
              @click="
                reorder(
                  ids().indexOf(current.id),
                  ids().indexOf(current.id) - 1,
                )
              "
            >
              <ArrowUp />
            </button>
            <button
              title="延后"
              :disabled="current === status.queue.at(-1)"
              @click="
                reorder(
                  ids().indexOf(current.id),
                  ids().indexOf(current.id) + 1,
                )
              "
            >
              <ArrowDown />
            </button>
          </div>
          <pre v-if="details?.id === current.id">{{
            details.commands.join("\n")
          }}</pre>
          <button @click="take(current.id)">
            <ExternalLink />移出并重新预览
          </button>
        </div>
      </template>
      <small v-if="error" class="bad">{{ error }}</small>
    </template>
  </section>
</template>
