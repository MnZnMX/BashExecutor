<script setup lang="ts">
import { rule, check, options, labels as kinds } from "./controls";
import WslPicker from "./WslPicker.vue";
import ContextMenu from "./ContextMenu.vue";
import { prefs } from "./preferences";
import { useDrop } from "./drop";
import { ref, computed, reactive, nextTick } from "vue";
import {
  ListOrdered,
  Play,
  GripVertical,
  ChevronRight,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  Copy,
  X,
  AlertTriangle,
  Info,
} from "lucide-vue-next";
import {
  parameters,
  enabled,
  modes,
  startPath,
  labels,
  move,
  risk,
  type Group,
  type Job,
  type Target,
} from "./groups";
const menu = ref<InstanceType<typeof ContextMenu>>();
const props = defineProps<{
  scheme?: string;
  separations?: string[][];
  groups: Group[];
  targets: Target[];
  active?: number;
  trial: boolean;
  scope?: string;
  parent?: string;
  recording?: boolean;
  bindings?: Job["bindings"];
}>();
const emit = defineEmits<{
  launch: [job: Job, target: number, queue: boolean];
  cancel: [];
  store: [steps: import("./groups").DraftStep[]];
}>();
let seq = 0;
function instance(g: Group) {
  const commands = enabled(g);
  return {
    id: ++seq,
    g,
    commands,
    risks: commands.filter((c) => risk.test(c)).length,
    fields: parameters([{ ...g, commands }]),
    fold: false,
  };
}
type Item = ReturnType<typeof instance>;
const items = ref(props.groups.map(instance));
const record = ref(props.recording ?? prefs.record);
// Set the live property only. A bound value attribute would serialize credentials into markup.
const vFieldValue = (el: HTMLInputElement, binding: { value: string }) => {
  if (el.value !== binding.value) el.value = binding.value;
};
const protectedKeys = new Set(
  items.value.flatMap((x) =>
    x.fields
      .filter((f) => rule(x.g, f.key).kind === "secret")
      .map((f) => f.key),
  ),
);
const picker = ref<{ id: string; dir: boolean; path: string }>();
const privateJob = computed(
  () =>
    protectedKeys.size > 0 ||
    items.value.some((x) =>
      x.commands.some((c) =>
        /password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|密码|密钥|口令/i.test(
          c,
        ),
      ),
    ),
);
const target = ref(
  !props.parent &&
    !props.bindings &&
    props.targets.some((t) => t.id === props.active && !t.done)
    ? props.active!
    : 0,
);
import { watch } from "vue";
import { profile, describe, installed, type Config } from "./profiles";
const distro = ref(profile(prefs).distro),
  distros = ref<string[]>([
    "",
    ...((JSON.parse(prefs.wsl) as Config).items ?? []).map((p) => p.distro),
  ]);
const available = computed(() =>
  Array.from(new Set([...distros.value, distro.value])),
);
const listError = ref("");
async function refresh() {
  try {
    const result = await installed();
    distros.value = Array.from(
      new Set([
        "",
        ...((JSON.parse(prefs.wsl) as Config).items ?? []).map((p) => p.distro),
        ...result.map((x) => x.name),
      ]),
    );
    listError.value = "";
  } catch {
    listError.value = "发行版列表读取失败，仅显示已配置项";
  }
}
watch(
  target,
  (v) => {
    if (!v) void refresh();
  },
  { immediate: true },
);
const selected = computed(
  () => dest.value?.profile ?? profile(prefs, distro.value),
);
const dest = computed(() => props.targets.find((t) => t.id === target.value));
const queue = computed(
  () =>
    !!target.value &&
    (dest.value?.status.phase !== "ready" || dest.value.status.paused),
);
const unavailable = computed(() =>
  target.value
    ? !dest.value || dest.value.done || dest.value.status.phase === "unknown"
    : props.targets.length >= 12,
);
const expanded = ref(prefs.expanded),
  right = ref(true),
  problem = ref(""),
  panel = ref<HTMLElement>();
const split = reactive(new Set<string>()),
  typed = reactive(new Map<string, string>());
const keyOf = (item: Item, k: string) =>
  split.has(item.id + ":" + k) ? item.id + ":" + k : "0:" + k;
const entries = computed(() => {
  const all = new Map<string, { label: string; uses: Item[] }>();
  for (const item of items.value)
    for (const p of item.fields) {
      const id = keyOf(item, p.key);
      if (!all.has(id)) all.set(id, { label: p.label, uses: [] });
      all.get(id)!.uses.push(item);
    }
  return [...all].map(([id, { label, uses }]) => {
    const key = id.split(":")[1];
    const defaults = [
      ...new Set(
        uses
          .map((x) => x.g.params?.[key])
          .filter((v): v is string => typeof v === "string"),
      ),
    ];
    const rules = uses.map((x) => rule(x.g, key)),
      first = rules[0];
    const secret = protectedKeys.has(key);
    const value = typed.get(id) ?? defaults[0] ?? "";
    const choices = options(first).filter((v) =>
      rules.every((r) => options(r).includes(v)),
    );
    const conflict =
      rules.some((r) => r.kind !== first.kind) ||
      (["choice", "bool"].includes(first.kind) && !choices.length);
    const error = conflict
      ? "类型冲突，请拆分"
      : rules.map((r) => check(r, value)).find(Boolean) || "";
    const source = typed.has(id)
      ? "本次输入"
      : defaults.length
        ? "默认值 · " +
          uses.find((x) => x.g.params?.[key] === defaults[0])!.g.name
        : "未填写";
    return {
      id,
      label,
      uses,
      key,
      defaults,
      value,
      error,
      source,
      kind: first.kind,
      secret,
      choices,
      conflict,
    };
  });
});
props.separations?.forEach((keys, i) => {
  for (const k of keys) split.add(items.value[i].id + ":" + k);
});
function storeScheme() {
  emit(
    "store",
    items.value.map((x) => ({
      group: x.g,
      split: x.fields
        .filter((f) => split.has(x.id + ":" + f.key))
        .map((f) => f.key),
    })),
  );
}
// A transferred snapshot may bind the same key differently per instance.
if (props.bindings) {
  items.value.forEach((item, i) => {
    for (const field of item.fields) {
      const k = field.key,
        value = props.bindings![i][k];
      const shared = "0:" + k;
      if (!typed.has(shared)) typed.set(shared, value);
      else if (
        typed.get(shared) !== value ||
        items.value
          .find((x) => x.fields.some((f) => f.key === k))
          ?.g.integers?.includes(k) !== item.g.integers?.includes(k) ||
        protectedKeys.has(k)
      ) {
        const id = item.id + ":" + k;
        split.add(id);
        typed.set(id, value);
      }
    }
  });
}
function separate(x: Item, key: string) {
  const id = x.id + ":" + key;
  if (typed.has("0:" + key) && !typed.has(id))
    typed.set(id, typed.get("0:" + key)!);
  split.add(id);
}
function merge(key: string) {
  const affected = entries.value.filter((e) => e.key === key);
  if (
    new Set(affected.map((e) => e.value)).size > 1 &&
    !confirm("合并后沿用共用值，没有共用项时采用执行顺序中的首项。确认合并？")
  )
    return;
  const shared = affected.find((e) => e.id === "0:" + key) ?? affected[0];
  typed.set("0:" + key, shared.value);
  for (const x of items.value) {
    split.delete(x.id + ":" + key);
    typed.delete(x.id + ":" + key);
  }
}
function locate(id: string) {
  right.value = true;
  nextTick(() =>
    panel.value
      ?.querySelector<HTMLInputElement>('[data-id="' + id + '"]')
      ?.focus(),
  );
}
function tokens(x: Item, c: string) {
  const parts: { text: string; id?: string; tip?: string }[] = [];
  let pos = 0;
  for (const m of c.matchAll(/\$(?:\{[!#]?)?BE_PARAM_([a-zA-Z0-9_]+)\}?/g)) {
    const e = entries.value.find((v) => v.id === keyOf(x, m[1]))!;
    parts.push({ text: c.slice(pos, m.index) });
    parts.push({
      id: e.id,
      text: expanded.value
        ? e.secret
          ? "••••••"
          : e.value || "〈未填写〉"
        : m[0],
      tip: [
        e.label + " · BE_PARAM_" + e.key,
        "当前值：" + (e.secret ? "••••••" : e.value || "未填写"),
        "默认值：" + (e.secret ? "隐藏" : (x.g.params?.[e.key] ?? "无")),
        "来源：" + e.source,
        "关联组：" + e.uses.map((t) => t.g.name).join("、"),
      ].join("\n"),
    });
    pos = m.index! + m[0].length;
  }
  parts.push({ text: c.slice(pos) });
  return parts;
}
function run() {
  const invalid = entries.value.find((e) => e.error);
  if (invalid) {
    problem.value = invalid.label + " · " + invalid.error;
    locate(invalid.id);
    return;
  }
  if (unavailable.value) return;
  const bindings = items.value.map((x) =>
    Object.fromEntries(
      x.fields.map((p) => [
        p.key,
        entries.value.find((e) => e.id === keyOf(x, p.key))!.value,
      ]),
    ),
  );
  emit(
    "launch",
    {
      groups: items.value.map((x) => x.g),
      bindings,
      record: record.value && !privateJob.value,
      parent: props.parent,
      ...(!target.value ? { profile: selected.value } : {}),
    },
    target.value,
    queue.value,
  );
}
function foldAll(value: boolean) {
  items.value.forEach((x) => (x.fold = value));
}
const folded = computed(() => items.value.every((x) => x.fold));
const count = computed(() =>
  items.value.reduce((n, x) => n + x.commands.length, 0),
);
const risks = computed(() => items.value.reduce((n, x) => n + x.risks, 0));
const { line, start, end, events } = useDrop(
  () => items.value.map((x) => x.id),
  (i, j) => move(items.value, i, j - i),
);

function instanceMenu(e: MouseEvent, i: number) {
  const x = items.value[i];
  const actions: [string, () => void][] = [
    [
      x.fold ? "展开命令组" : "折叠命令组",
      () => {
        x.fold = !x.fold;
      },
    ],
    ["重复加入", () => items.value.splice(i + 1, 0, instance(x.g))],
  ];
  if (i) actions.push(["移至最前", () => move(items.value, i, -i)]);
  if (i < items.value.length - 1)
    actions.push([
      "移至最后",
      () => move(items.value, i, items.value.length - 1 - i),
    ]);
  if (items.value.length > 1)
    actions.push(["移除实例", () => items.value.splice(i, 1)]);
  menu.value?.show(e, actions);
}
</script>
<template>
  <section class="studio preview">
    <ContextMenu ref="menu" />
    <WslPicker
      :profile="selected"
      v-if="picker"
      :path="picker.path"
      :dir="picker.dir"
      @close="picker = undefined"
      @choose="
        (path) => {
          if (picker) typed.set(picker.id, path);
          picker = undefined;
          problem = '';
        }
      "
    />
    <div class="row page-head">
      <ListOrdered />
      <div class="spacer">
        <b>{{
          trial
            ? "草稿试运行 · 确认后实际执行"
            : scheme
              ? "方案 · " + scheme
              : "批量执行预览"
        }}</b><br /><small
          >{{ items.length }} 个命令组 · {{ count }} 条命令 · 失败即停 ·
          超时重试 1 次</small
        >
      </div>
      <button v-if="!trial && !bindings" title="保存方案" @click="storeScheme">
        保存方案
      </button>
      <button :class="{ chosen: !expanded }" @click="expanded = false">
        原始命令</button
      ><button
        :class="{ chosen: expanded }"
        title="仅演示参数替换，不计算 Bash 表达式"
        @click="expanded = true"
      >
        展开参数
      </button>
    </div>
    <small class="warn" v-if="scope"
      >{{ scope }} ·
      仅包含启用项。跳过的初始化命令不会补跑，请核对目录和环境。</small
    ><small v-if="parent && !bindings" class="warn"
      >按当前命令库重跑 · 使用最新启用项和默认值，请检查参数和目标终端。</small
    >
    <small v-if="bindings" class="warn"
      >{{ parent ? "来自历史快照" : "已从原队列移出" }} ·
      请核对参数和目录。跳过的初始化步骤不会补跑，新终端不继承原环境。</small
    >
    <div class="row target">
      目标终端<select v-model="target" aria-label="目标终端">
        <option :value="0">＋ 新建终端</option>
        <option
          v-for="t in targets.filter((t) => !t.done)"
          :key="t.id"
          :value="t.id"
        >
          {{ t.distro }} · {{ t.title }} {{ t.id }} ·
          {{ labels[t.status.phase] }}
        </option>
      </select>
      <select v-if="!target" v-model="distro" aria-label="新终端发行版">
        <option v-for="d in available" :key="d" :value="d">
          {{ d || "系统默认" }}
        </option></select
      ><small>{{ describe(selected) }}</small
      ><small v-if="!target && listError" class="warn">{{ listError }}</small>
      <small>起始目录</small
      ><code class="spacer">{{
        target ? dest?.path || "待确认" : startPath(items[0].g, selected.cwd)
      }}</code>
      <button class="outline" @click="target = 0">＋ 新建终端</button>
    </div>
    <div class="warn" v-if="unavailable">
      目标不可用或会话已满，请重新选择。
    </div>
    <div class="warn" v-else-if="queue">
      目标尚未就绪，排队后在原终端空闲时执行，目录以执行时为准。
    </div>
    <div class="studio-body">
      <div class="stack">
        <div class="row strip">
          <b>执行顺序</b><small>拖动排序</small><span class="spacer" />
          <button @click="foldAll(!folded)">
            {{ folded ? "展开全部" : "折叠全部" }}
          </button>
          <button @click="right = !right" :aria-expanded="right">
            执行参数 · {{ entries.length }}
          </button>
        </div>
        <div class="line-list" v-on="events">
          <div
            v-if="line !== null"
            class="insert-line"
            :style="{ top: line + 'px' }"
          ></div>
          <article
            class="drop-row"
            @contextmenu="instanceMenu($event, i)"
            v-for="(x, i) in items"
            :key="x.id"
          >
            <div class="row strip">
              <span
                draggable="true"
                @dragstart="start($event, i)"
                @dragend="end"
                ><GripVertical
              /></span>
              <button class="spacer" @click="x.fold = !x.fold">
                <ChevronRight v-if="x.fold" /><ChevronDown v-else /><em>{{
                  i + 1
                }}</em
                >{{ x.g.name }}
              </button>
              <small>{{ x.commands.length }} 条</small
              ><span class="warn" v-if="x.risks">⚠ {{ x.risks }}</span>
              <button title="上移实例" @click="move(items, i, -1)">
                <ArrowUp /></button
              ><button title="下移实例" @click="move(items, i, 1)">
                <ArrowDown />
              </button>
              <button
                title="重复加入"
                @click="items.splice(i + 1, 0, instance(x.g))"
              >
                <Copy /></button
              ><button
                title="移除实例"
                :disabled="items.length === 1"
                @click="items.splice(i, 1)"
              >
                <X />
              </button>
            </div>
            <template v-if="!x.fold">
              <small class="policy"
                >{{ x.g.timeout }} 秒 · {{ modes[x.g.mode ?? "new"] }} ·
                {{
                  x.g.mode === "always"
                    ? x.g.cwd
                    : i
                      ? "继承上一组实际目录"
                      : target
                        ? dest?.path
                        : startPath(x.g, selected.cwd)
                }}</small
              >
              <div class="row cmd" v-for="(cmd, j) in x.commands" :key="j">
                <small>{{ j + 1 }}</small><code class="spacer"
                  ><template v-for="(part, k) in tokens(x, cmd)" :key="k"
                    ><button
                      v-if="part.id"
                      class="token"
                      :title="part.tip"
                      @click="locate(part.id)"
                    >
                      {{ part.text }}</button
                    ><template v-else>{{ part.text }}</template></template
                  ></code
                ><AlertTriangle v-if="risk.test(cmd)" class="warn" />
              </div>
            </template>
          </article>
        </div>
        <small class="warn" v-if="risks"
          >{{ risks }} 条风险命令，执行前仍需输入 RUN。</small
        >
        <small v-if="expanded"
          >仅演示参数替换，不解析引号、变量运算或命令替换。</small
        >
      </div>
      <section class="side" v-show="right" ref="panel">
        <h3>执行参数 <small>同名默认共用</small></h3>
        <p v-if="!entries.length">本批无需输入参数</p>
        <div class="binding" v-for="e in entries" :key="e.id">
          <div class="row">
            <b>{{ e.label }}</b><small>{{ kinds[e.kind] }}</small
            ><em v-if="e.uses.length > 1">{{ e.uses.length }} 组共用</em>
          </div>
          <select
            v-if="!e.secret && ['bool', 'choice'].includes(e.kind)"
            :aria-label="e.label"
            :data-id="e.id"
            :value="e.value"
            @change="
              typed.set(e.id, ($event.target as HTMLSelectElement).value);
              problem = '';
            "
          >
            <option value="">请选择</option>
            <option v-for="o in e.choices" :value="o">{{ o }}</option>
          </select>
          <input
            v-else
            :type="e.secret ? 'password' : 'text'"
            autocomplete="off"
            :spellcheck="false"
            :aria-label="e.label"
            :data-id="e.id"
            v-field-value="e.value"
            @input="
              typed.set(e.id, ($event.target as HTMLInputElement).value);
              problem = '';
            "
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            placeholder="必填"
          />
          <button
            class="outline"
            v-if="!e.secret && ['file', 'dir'].includes(e.kind)"
            @click="
              picker = {
                id: e.id,
                dir: e.kind === 'dir',
                path: e.value || dest?.path || '~',
              }
            "
          >
            浏览 WSL
          </button>
          <small :class="{ warn: e.error }">{{ e.error || e.source }}</small>
          <p v-if="e.defaults.length > 1" class="warn">
            默认值不同，预填首个已设置值。
          </p>
          <div class="row" v-for="x in e.uses" :key="x.id">
            <small class="spacer"
              >{{ items.indexOf(x) + 1 }} · {{ x.g.name }}　{{
                e.secret ? "不显示默认值" : (x.g.params?.[e.key] ?? "无默认值")
              }}</small
            >
            <button v-if="e.uses.length > 1" @click="separate(x, e.key)">
              拆分
            </button>
          </div>
          <div class="row">
            <button
              v-if="e.uses.length > 1"
              @click="e.uses.forEach((x) => separate(x, e.key))"
            >
              全部拆分
            </button>
            <button
              v-if="entries.some((f) => f.key === e.key && f !== e)"
              @click="merge(e.key)"
            >
              重新合并
            </button>
            <button
              v-if="typed.has(e.id)"
              @click="
                typed.delete(e.id);
                problem = '';
              "
            >
              重置
            </button>
          </div>
        </div>
      </section>
    </div>
    <small v-if="privateJob" class="warn"
      >含可能敏感的字段，本批不保存历史和输出。</small
    >
    <label v-else class="option recording"
      ><input type="checkbox" v-model="record" />保存执行历史与日志
      <small
        >命令、参数和输出以明文保存在
        logs/desktop，涉及敏感信息时请取消勾选。</small
      ></label
    >
    <div class="row actions">
      <Info /><small class="spacer" :class="{ bad: problem }">{{
        problem || "共用同一 Bash 会话 · 执行后保留终端"
      }}</small>
      <button class="outline" @click="emit('cancel')">取消</button>
      <button class="primary" :disabled="unavailable" @click="run">
        <Play />{{ queue ? "确认加入队列" : "确认执行" }} ({{ items.length }}
        组)
      </button>
    </div>
  </section>
</template>
