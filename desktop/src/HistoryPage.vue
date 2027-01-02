<script setup lang="ts">
import ContextMenu from "./ContextMenu.vue";
import {
  computed,
  ref,
  nextTick,
  watch,
  shallowRef,
  onMounted,
  onBeforeUnmount,
} from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  History,
  Search,
  RefreshCw,
  Download,
  ArrowLeft,
  RotateCcw,
  Folder,
  LocateFixed,
  Copy,
} from "lucide-vue-next";
import { diffLines, describeGroup, latestGroups, subset } from "./history";
import { validate, clone, type Job, type Group, enabled } from "./groups";
const menu = ref<InstanceType<typeof ContextMenu>>();
type Attempt = {
  step: number;
  number: number;
  path: string;
  result: string;
  code: number | null;
  ms: number;
  truncated: boolean;
};
type Run = {
  id: string;
  start: number;
  ms: number;
  cwd: string;
  distro: string;
  terminal: number;
  result: string;
  done: number;
  message: string;
  job: Job;
  bytes: number | null;
  archived?: boolean;
};
type Detail = Run & {
  attempts: Attempt[];
  outputError?: boolean;
  output?: string[];
};
const props = defineProps<{ active: boolean; library: Group[] }>();
const emit = defineEmits<{
  back: [];
  review: [job: Job];
  latest: [groups: Group[], parent: string];
}>();
const runs = shallowRef<Run[]>([]),
  detail = ref<Detail>(),
  folder = ref(""),
  query = ref(""),
  filter = ref(""),
  days = ref(0),
  step = ref(0),
  find = ref(""),
  tab = ref("运行日志"),
  notice = ref(""),
  skipped = ref(0),
  busy = ref(false);
const time = (ms: number) =>
  new Date(ms).toLocaleString("zh-CN", { hour12: false });
const elapsed = (ms: number) => (ms / 1000).toFixed(2) + " 秒";
const size = (n: number | null) =>
  n === null ? "已清理" : n < 1024 ? n + " B" : (n / 1024).toFixed(1) + " KiB";
const title = (r: Run) => r.job.groups.map((g) => g.name).join(" → ");
const needle = computed(() => query.value.trim().toLowerCase());
const shown = ref(80);
watch([query, days, filter], () => (shown.value = 80));
const results = computed(() =>
  runs.value.filter(
    (r) =>
      (!filter.value || r.result === filter.value) &&
      (!days.value || r.start >= Date.now() - days.value * 86400000) &&
      (!needle.value ||
        [
          title(r),
          r.distro,
          "终端 " + r.terminal,
          r.cwd,
          ...r.job.groups.flatMap((g) => g.commands),
          JSON.stringify(r.job.bindings),
        ]
          .join(" ")
          .toLowerCase()
          .includes(needle.value)),
  ),
);
const steps = computed(
  () =>
    detail.value?.job.groups.flatMap((g, i) =>
      g.commands.map((cmd, j) => ({
        cmd,
        i,
        j,
        name: g.name,
        values: detail.value!.job.bindings[i],
        defaults: g.params || {},
      })),
    ) ?? [],
);
const current = computed(() => steps.value[step.value]);
const expanded = computed(() =>
  current.value?.cmd.replace(
    /\$(?:\{)?BE_PARAM_([a-zA-Z0-9_]+)\}?/g,
    (raw, k) => current.value.values[k] ?? raw,
  ),
);
const attempts = computed(
  () =>
    detail.value?.attempts.map((a, i) => ({
      ...a,
      text: detail.value!.output?.[i] ?? "",
    })) ?? [],
);
const failed = computed(() =>
  detail.value && detail.value.result !== "成功"
    ? Math.min(detail.value.done, steps.value.length - 1)
    : -1,
);
const log = computed(() =>
  attempts.value.filter((a) =>
    find.value
      ? a.text.toLowerCase().includes(find.value.toLowerCase())
      : a.step === step.value,
  ),
);
const summary = computed(() =>
  runs.value.reduce((sum, r) => sum + (r.bytes ?? 0), 0),
);
let request = 0,
  listing = 0;
const trail = ref<HTMLElement>();
function focus(n: number) {
  step.value = n;
  find.value = "";
  tab.value = "运行日志";
  nextTick(() =>
    trail.value?.children[n]?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    }),
  );
}
async function select(id?: string) {
  const ticket = ++request;
  detail.value = undefined;
  if (!id) return;
  try {
    const data = await invoke<Detail>("history_detail", { id });
    if (ticket !== request) return;
    data.job.groups.forEach((g) => validate([g]));
    if (data.job.groups.length !== data.job.bindings.length)
      throw Error("参数快照不完整");
    const count = data.job.groups.reduce(
      (sum, g) => sum + g.commands.length,
      0,
    );
    if (
      !Array.isArray(data.attempts) ||
      data.attempts.some(
        (a) => !Number.isInteger(a.step) || a.step < 0 || a.step >= count,
      ) ||
      data.job.bindings.some(
        (b) => !b || Object.values(b).some((v) => typeof v !== "string"),
      )
    )
      throw Error("历史步骤或参数损坏");
    detail.value = data;
    focus(failed.value >= 0 ? failed.value : 0);
  } catch (e) {
    if (ticket === request) notice.value = String(e);
  }
}
async function refresh(force = false) {
  const ticket = ++listing;
  try {
    const data = await invoke<{
      records: Run[];
      skipped: number;
      folder: string;
    }>("history_list");
    if (ticket !== listing) return;
    skipped.value = data.skipped;
    folder.value = data.folder;
    runs.value = data.records.filter((r) => {
      try {
        if (!r.job.groups.length) throw Error();
        r.job.groups.forEach((g) => validate([g]));
        return true;
      } catch {
        skipped.value++;
        return false;
      }
    });
    if (force && results.value.some((r) => r.id === detail.value?.id))
      await select(detail.value?.id);
  } catch (e) {
    notice.value = String(e);
  }
}
watch(results, (list) => {
  if (!list.some((r) => r.id === detail.value?.id)) void select(list[0]?.id);
});
// Combine bursts across terminals. Allow only one automatic directory scan at a time.
let changed = false,
  pending = false,
  scanning = false,
  timer: number | undefined,
  disposed = false;
function update(e: Event) {
  changed ||= e.type === "history-updated";
  if (!props.active || disposed) return;
  pending = true;
  if (!scanning && timer === undefined) timer = window.setTimeout(reload, 500);
}
async function reload() {
  window.clearTimeout(timer);
  timer = undefined;
  if (!props.active || disposed) return;
  if (scanning) {
    pending = true;
    return;
  }
  scanning = true;
  pending = false;
  const force = changed;
  changed = false;
  try {
    await refresh(force);
  } finally {
    scanning = false;
    if (pending && props.active && !disposed)
      timer = window.setTimeout(reload, 500);
  }
}
watch(() => props.active, reload);
onMounted(() => {
  reload();
  window.addEventListener("history-saved", update);
  window.addEventListener("history-updated", update);
});
onBeforeUnmount(() => {
  disposed = true;
  window.clearTimeout(timer);
  listing++;
  request++;
  window.removeEventListener("history-saved", update);
  window.removeEventListener("history-updated", update);
});
const compareId = ref(""),
  changesOnly = ref(true);
const comparison = computed(() =>
  runs.value.find((r) => r.id === compareId.value && r.id !== detail.value?.id),
);
const latest = computed(() =>
  detail.value ? latestGroups(detail.value.job, props.library) : [],
);
const canUseLatest = computed(
  () =>
    latest.value.length > 0 &&
    latest.value.every((g) => g && enabled(g).length),
);
const diff = computed(() => {
  const a = detail.value!,
    b = comparison.value;
  const right = b?.job.groups ?? latest.value;
  const blocks = Array.from(
    { length: Math.max(a.job.groups.length, right.length) },
    (_, i) => {
      const lines = diffLines(
        describeGroup(a.job.groups[i], a.job.bindings[i]),
        describeGroup(right[i], b?.job.bindings[i]),
      );
      return {
        title:
          "第 " + (i + 1) + " 组" + (!b && !right[i] ? " · 当前库缺失" : ""),
        lines,
      };
    },
  );
  if (b) {
    const info = (r: Run) => [
      "结果 · " + r.result,
      "耗时 · " + elapsed(r.ms),
      "已完成 · " + r.done,
      "终端 · " + r.distro + " " + r.terminal,
      "起始目录 · " + r.cwd,
    ];
    blocks.unshift({ title: "任务结果", lines: diffLines(info(a), info(b)) });
  }
  return blocks
    .map((x) => ({
      ...x,
      lines: x.lines.filter((r) => !changesOnly.value || r.left !== r.right),
    }))
    .filter((x) => x.lines.length);
});
const retryable = computed(
  () =>
    detail.value &&
    ["失败", "超时"].includes(detail.value.result) &&
    failed.value >= 0 &&
    detail.value.done < steps.value.length,
);
function retry(only: boolean) {
  if (!retryable.value) return;
  const d = detail.value!,
    s = steps.value[failed.value];
  emit("review", subset(d.job, s.i, s.j, only, d.id));
}
function replay(part = false) {
  const d = detail.value!;
  const job = clone(d.job);
  if (part) {
    const i = current.value.i;
    job.groups = job.groups.slice(i);
    job.bindings = job.bindings.slice(i);
  }
  emit("review", { ...job, parent: d.id });
}
const rerun = ref(false);
watch(detail, () => (rerun.value = false));
const actions = computed(() => {
  const reason = retryable.value ? "" : "此任务没有可重跑的失败或超时命令";
  return [
    { label: "整批重跑（历史快照）", reason: "", run: () => replay() },
    {
      label: "从所选组开始重跑",
      reason: current.value ? "" : "请先选择命令",
      run: () => replay(true),
    },
    { label: "从失败命令重跑", reason, run: () => retry(false) },
    { label: "仅重跑失败命令", reason, run: () => retry(true) },
    {
      label: "按当前配置重跑",
      reason: canUseLatest.value
        ? ""
        : "当前库中缺少原命令组，或组内命令已全部禁用",
      run: () => emit("latest", latest.value as Group[], detail.value!.id),
    },
  ];
});
async function archive() {
  const d = detail.value!;
  busy.value = true;
  try {
    await invoke("history_archive", { id: d.id, pack: !d.archived });
    await refresh(true);
    if (detail.value?.id === d.id) tab.value = "日志文件";
    notice.value = d.archived ? "已解压日志" : "已压缩归档，仍可查看和导出";
  } catch (e) {
    notice.value = String(e);
  } finally {
    busy.value = false;
  }
}
async function remove(whole: boolean) {
  const d = detail.value!;
  if (
    !confirm(
      whole
        ? "永久删除本条历史、参数快照和关联输出？"
        : "仅删除本批次输出？命令、参数和结果仍会保留。",
    )
  )
    return;
  busy.value = true;
  try {
    await invoke("history_remove", { id: d.id, whole });
    await refresh(true);
    notice.value = whole ? "已删除历史" : "已清理输出";
  } catch (e) {
    notice.value = String(e);
  } finally {
    busy.value = false;
  }
}
function exportLog() {
  const d = detail.value!;
  if (!d.output) {
    notice.value = "无可导出的日志";
    return;
  }
  const text = attempts.value
    .map((a) =>
      [
        steps.value[a.step].name +
          " · 第 " +
          (steps.value[a.step].j + 1) +
          " 条 · 第 " +
          a.number +
          " 次 · " +
          a.result +
          (a.code == null ? "" : " exit=" + a.code) +
          " · " +
          elapsed(a.ms) +
          " · " +
          a.path,
        "$ " + steps.value[a.step].cmd,
        a.truncated ? "[仅保留末尾]" : "",
        a.text,
      ].join("\n"),
    )
    .join("\n\n");
  const link = document.createElement("a");
  link.download = "BashExecutor-" + d.id + ".log";
  link.href = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    notice.value = "已复制";
  } catch {
    notice.value = "无法访问剪贴板，请手动选择文本复制";
  }
}
function parts(text: string) {
  if (!find.value) return [text];
  return text.split(
    new RegExp(
      "(" + find.value.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + ")",
      "gi",
    ),
  );
}

function historyMenu(e: MouseEvent, id: string) {
  async function run(action: () => void) {
    if (detail.value?.id !== id) await select(id);
    if (detail.value?.id === id) action();
  }
  menu.value?.show(e, [
    [
      "查看运行日志",
      () =>
        run(() => {
          tab.value = "运行日志";
        }),
    ],
    [
      "查看执行详情",
      () =>
        run(() => {
          tab.value = "执行详情";
        }),
    ],

    ["导出日志", () => run(exportLog)],
    [
      "日志文件管理",
      () =>
        run(() => {
          tab.value = "日志文件";
        }),
    ],
  ]);
}
function stepMenu(e: MouseEvent, i: number) {
  const id = detail.value?.id,
    cmd = steps.value[i].cmd;
  menu.value?.show(e, [
    ["复制原始命令", () => copy(cmd)],
    [
      "定位输出",
      () => {
        if (detail.value?.id === id) focus(i);
      },
    ],
  ]);
}
</script>
<template>
  <section class="studio history">
    <ContextMenu ref="menu" />
    <Teleport to="#past">
      <div class="row">
        <b class="spacer"><History /> 历史任务</b
        ><button title="刷新历史" @click="refresh(true)"><RefreshCw /></button
        ><button @click="emit('back')" title="返回终端"><ArrowLeft /></button>
      </div>
      <label class="search"
        ><Search /><input
          v-model="query"
          placeholder="搜索组名、命令、参数或终端"
      /></label>
      <div class="row">
        <select aria-label="历史时间范围" v-model="days">
          <option :value="0">全部时间</option>
          <option v-for="d in [1, 7, 30]" :value="d">近 {{ d }} 天</option>
        </select>
        <select aria-label="历史状态" v-model="filter">
          <option value="">全部状态</option>
          <option
            v-for="s in ['成功', '失败', '超时', '已取消', '已停止', '已断开']"
          >
            {{ s }}
          </option>
        </select>
      </div>
      <small>{{ results.length }} 条记录 · 输出 {{ size(summary) }}</small>
      <div class="library">
        <button
          class="past-item"
          @contextmenu="historyMenu($event, r.id)"
          v-for="r in results.slice(0, shown)"
          :key="r.id"
          :class="{ chosen: detail?.id === r.id }"
          @click="select(r.id)"
        >
          <div class="row">
            <span class="ellipsis spacer" :title="title(r)">{{
              title(r)
            }}</span><small :class="r.result === '成功' ? 'mint' : 'bad'">{{
              r.result
            }}</small>
          </div>
          <small
            >{{ time(r.start) }}<br />终端 {{ r.terminal }} · {{ elapsed(r.ms)
            }}{{
              r.archived ? " · 已归档" : r.bytes === null ? " · 已清理" : ""
            }}</small
          >
        </button>
        <button
          v-if="shown < results.length"
          class="more-history"
          @click="shown += 80"
        >
          加载更多 · 剩余 {{ results.length - shown }} 条
        </button>
      </div>
      <button v-if="detail" @click="tab = '日志文件'">
        <Folder />日志文件管理
      </button>
    </Teleport>
    <small v-if="skipped" class="warn"
      >已跳过 {{ skipped }} 条无法读取的历史记录</small
    >
    <button v-if="notice" class="warn" @click="notice = ''">
      {{ notice }} ×
    </button>
    <template v-if="detail && current">
      <div class="row page-head">
        <div class="spacer">
          <b>{{ title(detail) }}</b>　<span
            :class="detail.result === '成功' ? 'mint' : 'bad'"
            >{{ detail.result }}</span
          ><br />
          <small
            >{{ time(detail.start) }} · {{ elapsed(detail.ms) }} ·
            {{ detail.distro }} · 终端 {{ detail.terminal }} ·
            {{ detail.cwd }}</small
          >
        </div>
        <button class="outline" :disabled="!detail.output" @click="exportLog">
          <Download />导出日志
        </button>
        <div
          class="rerun"
          @keydown.esc="rerun = false"
          @focusout="
            !($event.currentTarget as HTMLElement).contains(
              $event.relatedTarget as Node | null,
            ) && (rerun = false)
          "
        >
          <button
            class="primary"
            :aria-expanded="rerun"
            @click="rerun = !rerun"
          >
            <RotateCcw />重新执行 <span aria-hidden="true" class="caret"></span>
          </button>
          <div v-if="rerun" class="choices">
            <span
              v-for="a in actions"
              :key="a.label"
              :data-reason="a.reason"
              :tabindex="a.reason ? 0 : -1"
              :aria-description="a.reason"
            >
              <button
                :disabled="!!a.reason"
                @click="
                  rerun = false;
                  a.run();
                "
              >
                {{ a.label }}
              </button></span
            >
            <small>均先进入预览。跳过前置命令时请检查环境。</small>
          </div>
        </div>
      </div>
      <div ref="trail" class="trail">
        <button
          v-for="(s, i) in steps"
          :key="i"
          :class="{ chosen: step === i, bad: failed === i }"
          @click="focus(i)"
          @contextmenu="stepMenu($event, i)"
        >
          {{ i < detail.done ? "✓" : i === failed ? "×" : "○" }} {{ s.i + 1 }} ·
          {{ s.name }} / {{ s.j + 1 }}
          {{ i > failed && failed >= 0 ? "未执行" : "" }}
        </button>
      </div>
      <div class="compare" v-if="tab !== '差异对比'">
        <div>
          <div class="row">
            <b>原始命令</b
            ><button title="复制原命令" @click="copy(current.cmd)">
              <Copy />
            </button>
          </div>
          <pre>{{ current.cmd }}</pre>
          <small>参数展开演示</small>
          <pre class="mint">{{ expanded }}</pre>
        </div>
        <div>
          <h3>参数快照</h3>
          <div
            v-for="(value, key) in current.values"
            :key="key"
            class="snapshot"
          >
            <code>{{ key }}</code><span class="mint">{{ value }}</span
            ><small>默认值 · {{ current.defaults[key] ?? "无" }}</small>
          </div>
          <small v-if="!Object.keys(current.values).length">本组无参数</small>
        </div>
      </div>
      <div class="row hist-controls">
        <button
          v-for="label in ['运行日志', '执行详情', '差异对比', '日志文件']"
          :class="{ chosen: tab === label }"
          @click="tab = label"
        >
          {{ label }}
        </button>
        <label v-if="tab === '运行日志'" class="search spacer"
          ><Search /><input v-model="find" placeholder="搜索整批输出"
        /></label>
        <button v-if="failed >= 0" class="bad" @click="focus(failed)">
          <LocateFixed />定位中断步骤
        </button>
      </div>
      <div class="log-view" :key="detail.id + ':' + step + tab">
        <template v-if="tab === '运行日志'">
          <small v-if="detail.outputError" class="bad"
            >输出损坏或无法读取，历史快照仍可查看。</small
          ><small v-else-if="!detail.output">日志已清理，快照仍可查看。</small>
          <small v-else-if="!log.length">{{
            find
              ? "无匹配输出"
              : step === failed
                ? detail.message
                : "该步骤未执行"
          }}</small>
          <template v-else
            ><div v-for="a in log" class="attempt">
              <div class="row">
                <button @click="focus(a.step)">
                  {{ steps[a.step].name }} · 第
                  {{ steps[a.step].j + 1 }} 条</button
                ><small>尝试 {{ a.number }} · {{ elapsed(a.ms) }}</small
                ><span :class="a.result === '成功' ? 'mint' : 'bad'"
                  >{{ a.result }}
                  {{ a.code !== null ? " · exit=" + a.code : "" }}</span
                ><button title="复制输出" @click="copy(a.text)">
                  <Copy />
                </button>
              </div>
              <small>{{ a.path }}</small><small v-if="a.truncated" class="warn">
                · 长输出仅保留末尾</small
              >
              <pre
                class="log-text"
              ><template v-for="(part,i) in parts(a.text)" :key="i"><mark v-if="i%2">{{part}}</mark><template v-else>{{part}}</template></template>{{!a.text?'（无输出）':''}}</pre>
            </div></template
          ></template
        >
        <template v-else-if="tab === '执行详情'"
          ><p>
            {{ detail.message }} · 成功 {{ detail.done }} /
            {{ steps.length }} 条
          </p>
          <small v-if="detail.job.parent"
            >重跑来源 · {{ detail.job.parent }}</small
          >
          <button class="row" v-for="a in attempts" @click="focus(a.step)">
            第 {{ a.step + 1 }} 条 · 尝试 {{ a.number }} · {{ a.result }} ·
            {{ elapsed(a.ms) }} · {{ a.path }}
          </button></template
        >
        <template v-else-if="tab === '差异对比'">
          <div class="row diff-actions">
            <b>对比目标</b
            ><select
              class="spacer"
              aria-label="对比目标"
              :value="comparison?.id || ''"
              @change="compareId = ($event.target as HTMLSelectElement).value"
            >
              <option value="">当前命令库 · 启用项与默认值</option>
              <option
                v-for="r in runs.filter((x) => x.id !== detail?.id)"
                :key="r.id"
                :value="r.id"
              >
                {{ time(r.start) }} · {{ title(r) }} · {{ r.result }}
              </option>
            </select>
            <label
              ><input type="checkbox" v-model="changesOnly" />仅看差异</label
            >
          </div>
          <small v-if="!comparison && !canUseLatest" class="warn"
            >当前库缺失组或存在全部禁用的组，无法按当前配置重跑。</small
          >
          <div class="diff-row">
            <b>所选历史 · {{ time(detail.start) }}</b
            ><b>{{
              comparison
                ? time(comparison.start)
                : "当前命令库（旧组无 ID 时按名称匹配）"
            }}</b>
          </div>
          <p v-if="!diff.length">未发现差异。</p>
          <section v-for="block in diff" class="diff-block">
            <b>{{ block.title }}</b>
            <div
              v-for="r in block.lines"
              class="diff-row"
              :class="{ changed: r.left !== r.right }"
            >
              <code>{{ r.left ?? "—" }}</code><code>{{ r.right ?? "—" }}</code>
            </div>
          </section>
        </template>
        <template v-else
          ><p>{{ folder }}\{{ detail.id }}.json</p>
          <p>
            输出 · {{ size(detail.bytes) }} · {{ detail.id }}.out{{
              detail.archived ? ".gz · 已归档" : ""
            }}
          </p>
          <button
            class="outline"
            :disabled="busy || !detail.output"
            @click="archive"
          >
            {{ detail.archived ? "解压归档" : "压缩归档" }}
          </button>
          <small>自动压缩和容量清理可在「软件设置 → 历史与日志」中配置。</small>
          <p class="warn">导出文件含明文命令及输出。分享前请检查敏感内容。</p>
          <div class="row">
            <button
              class="outline"
              :disabled="busy || !detail.output"
              @click="remove(false)"
            >
              仅清理输出</button
            ><button class="bad" :disabled="busy" @click="remove(true)">
              删除本条历史和输出
            </button>
          </div></template
        >
      </div></template
    >
    <div v-else class="history-empty">
      <History />
      <h3>{{ runs.length ? "没有匹配的历史" : "暂无执行历史" }}</h3>
      <p>在批量预览中勾选保存执行历史与日志，自动任务结束后会出现在这里。</p>
    </div>
  </section>
</template>

<style scoped>
.rerun {
  position: relative;
}
.caret {
  border: 4px solid transparent;
  border-top-color: currentColor;
  margin-top: 5px;
}
.choices {
  position: absolute;
  top: calc(100% + 5px);
  right: 0;
  width: 238px;
  padding: 6px;
  background: #242c33;
  border: 1px solid var(--line);
  border-radius: 7px;
  box-shadow: 0 8px 24px #0006;
  z-index: 20;
}
.choices span {
  display: block;
  position: relative;
}
.choices button {
  width: 100%;
  justify-content: flex-start;
  padding: 9px;
}
.choices button:disabled {
  pointer-events: none;
  opacity: 0.42;
}
.choices small {
  display: block;
  white-space: normal;
  padding: 6px;
}
span:not([data-reason=""])[data-reason]:is(:hover, :focus)::after {
  content: attr(data-reason);
  position: absolute;
  right: 8px;
  top: 95%;
  background: #10171c;
  color: #efd79f;
  z-index: 1;
  width: 195px;
  padding: 8px;
  border-radius: 6px;
  white-space: normal;
}
</style>
