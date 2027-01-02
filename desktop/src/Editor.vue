<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { profile, describe } from "./profiles";
import { Undo2, Redo2, Search, X } from "lucide-vue-next";
import { editFind } from "./editFind";
import { editHistory } from "./editHistory";
import { onBeforeUnmount } from "vue";
import WslPicker from "./WslPicker.vue";
import ContextMenu from "./ContextMenu.vue";
import { prefs } from "./preferences";
import { useDrop } from "./drop";
import { computed, ref, watch, nextTick } from "vue";
import {
  Save,
  Play,
  Plus,
  PanelRight,
  ChevronDown,
  ChevronUp,
  Copy,
  Trash2,
  GripVertical,
  Pencil,
  ArrowUp,
  ArrowDown,
} from "lucide-vue-next";
import {
  parameters,
  modes,
  validate,
  enabled,
  move,
  type Group,
} from "./groups";
const menu = ref<InstanceType<typeof ContextMenu>>();
const props = defineProps<{
  active?: boolean;
  group: Group;
  source?: Group;
  busy: boolean;
  error: string;
  closing: boolean;
  path?: string;
}>();
const emit = defineEmits<{
  save: [group: Group, exit: boolean];
  change: [name: string, dirty: boolean];
  trial: [group: Group, scope: string];
  discard: [];
  dismiss: [];
}>();
let seq = 0;
const row = (text = "", i = -1) => ({
  id: ++seq,
  text,
  on: !props.group.disabled?.includes(i),
  note: props.group.notes?.[i] || "",
});
const rows = ref(props.group.commands.map(row));
const name = ref(props.group.name),
  mode = ref(props.group.mode ?? "new"),
  cwd = ref(props.group.cwd),
  timeout = ref(props.group.timeout);
const browseKey = ref("");
const defaults = ref<Record<string, string>>(
  Object.assign(Object.create(null), props.group.params),
);
import { rule, labels, options, type Kind, type Rule } from "./controls";
const rules = ref<Record<string, Rule>>(
  Object.assign(
    Object.create(null),
    Object.fromEntries(
      parameters([props.group]).map((p) => [p.key, rule(props.group, p.key)]),
    ),
  ),
);
function config(k: string): Rule {
  return rules.value[k] ?? { kind: "text" };
}
function typeChange(k: string, kind: Kind) {
  rules.value[k] = { kind };
  if (["secret", "bool", "choice"].includes(kind)) delete defaults.value[k];
}
function bound(k: string, key: "min" | "max", v: string) {
  if (v === "") delete rules.value[k][key];
  else rules.value[k][key] = Number(v);
}
const settings = ref(prefs.settings),
  bottom = ref(prefs.bottom),
  problem = ref(""),
  list = ref<HTMLElement>();
const fields = computed(() =>
  parameters([{ ...props.group, commands: rows.value.map((r) => r.text) }]),
);
const state = computed(() =>
  JSON.stringify([
    name.value,
    mode.value,
    cwd.value,
    timeout.value,
    rows.value,
    defaults.value,
    rules.value,
  ]),
);
const {
  finding,
  replacing,
  query,
  replacement,
  exact,
  enabledOnly,
  index,
  search,
  message,
  hits,
  current,
  results,
  parts,
  open,
  close,
  step,
  substitute,
} = editFind(rows, list);
const { back, forward, travel, input, boundary } = editHistory(state, (raw) => {
  const [n, m, c, t, r, d, k] = JSON.parse(raw);
  name.value = n;
  mode.value = m;
  cwd.value = c;
  timeout.value = t;
  rows.value = r;
  defaults.value = Object.assign(Object.create(null), d);
  rules.value = Object.assign(Object.create(null), k);
  message.value = "";
});
function keys(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    e.isComposing ||
    props.busy ||
    browseKey.value ||
    props.closing ||
    e.altKey ||
    e.metaKey
  )
    return;
  const k = (e.key || "").toLowerCase();
  if (
    ["arrowleft", "arrowright", "arrowup", "arrowdown", "home", "end"].includes(
      k,
    )
  )
    boundary();
  if (e.ctrlKey && !e.shiftKey && (k === "f" || k === "h")) {
    e.preventDefault();
    open(k === "h");
    return;
  }
  if (finding.value && k === "escape") {
    e.preventDefault();
    close();
    return;
  }
  if (finding.value && k === "f3") {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
    return;
  }
  if ((e.target as HTMLElement)?.closest?.(".edit-find input")) return;
  if (e.ctrlKey && (k === "z" || k === "y")) {
    e.preventDefault();
    travel(k === "y" || e.shiftKey);
  }
}
function globalKey(e: KeyboardEvent) {
  if (
    !props.active ||
    document.querySelector(".shade,.menu-back") ||
    (e.target as HTMLElement)?.closest?.(
      "input,textarea,select,.editor,[contenteditable=true]",
    )
  )
    return;
  if (
    !props.busy &&
    !props.closing &&
    !e.isComposing &&
    !e.altKey &&
    !e.shiftKey
  ) {
    if (e.key === "F7") {
      e.preventDefault();
      void syntax();
      return;
    }
    if (e.ctrlKey && e.code === "KeyS") {
      e.preventDefault();
      if (!e.repeat) submit();
      return;
    }
  }
  keys(e);
}
window.addEventListener("keydown", globalKey);
onBeforeUnmount(() => window.removeEventListener("keydown", globalKey));
const checking = ref(false),
  diagnostics = ref<string[]>([]),
  checkError = ref("");
const code = computed(() =>
  JSON.stringify([rows.value.map((r) => [r.id, r.text, r.on]), prefs.wsl]),
);
watch(code, () => {
  diagnostics.value = [];
  checkError.value = "";
});
function locate(i: number) {
  const field = list.value?.querySelectorAll("textarea")[i];
  field?.focus();
  field?.closest(".line")?.scrollIntoView?.({ block: "nearest" });
}
async function syntax() {
  if (checking.value || browseKey.value) return;
  checking.value = true;
  const before = code.value;
  checkError.value = "";
  diagnostics.value = [];
  try {
    const commands = rows.value.map((r) => r.text);
    const result = await invoke<string[]>("syntax_check", {
      profile: profile(prefs),
      commands,
    });
    if (before !== code.value) return;
    diagnostics.value = result.map((s, i) =>
      commands[i].trim() ? s : "命令不能为空",
    );
    const i = diagnostics.value.findIndex(Boolean);
    if (i >= 0) nextTick(() => locate(i));
  } catch (e) {
    if (before === code.value) checkError.value = String(e);
  } finally {
    checking.value = false;
  }
}
function editKey(e: KeyboardEvent, i: number) {
  if (e.isComposing) return;
  if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === "KeyD") {
    e.preventDefault();
    add(i, true);
  }
  if (
    e.altKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    ["ArrowUp", "ArrowDown"].includes(e.key)
  ) {
    e.preventDefault();
    const d = e.key === "ArrowUp" ? -1 : 1;
    if (rows.value[i + d]) {
      move(rows.value, i, d);
      nextTick(() => locate(i + d));
    }
  }
  if (e.key === "Enter") {
    e.preventDefault();
    if (e.ctrlKey && !e.altKey) {
      if (!e.repeat) submit(true, false, i, !e.shiftKey);
    } else add(i);
  }
}
function tokens(text: string) {
  return text
    .split(
      /(\$\{?[\w]+\}?|&&|\|\||[|;<>]|\b(?:if|then|elif|else|fi|do|done|for|while|case|esac|export|local|function)\b)/,
    )
    .map((part, i) => ({
      part,
      color:
        i % 2
          ? part.startsWith("$")
            ? /^\$\{?BE_PARAM_/.test(part)
              ? "warn"
              : "mint"
            : "operator"
          : "",
    }));
}
const baseline = ref(state.value);
watch(
  () => props.source,
  () => {
    baseline.value = state.value;
  },
);
watch([state, baseline], () => {
  problem.value = "";
  emit("change", name.value, !props.source || state.value !== baseline.value);
});
function submit(trial = false, exit = false, from?: number, only = false) {
  emit("dismiss");
  try {
    if (from !== undefined && !rows.value[from]?.on)
      throw Error("请先启用当前命令");
    const selected =
      from === undefined
        ? rows.value
        : rows.value
            .slice(from, only ? from + 1 : undefined)
            .filter((r) => r.on);
    const g: Group = {
      name: name.value.trim() || (trial ? "未命名草稿" : ""),
      ...(mode.value === "new" && !props.group.mode
        ? {}
        : { mode: mode.value }),
      cwd: mode.value === "inherit" ? "~" : cwd.value.trim(),
      timeout: timeout.value,
      commands: selected.map((r) => r.text),
    };
    const off = selected.flatMap((r, i) => (r.on ? [] : [i]));
    if (off.length) g.disabled = off;
    if (selected.some((r) => r.note.trim()))
      g.notes = selected.map((r) => r.note.trim());
    const relevant = parameters([g]);
    const pairs = relevant
      .filter((p) => defaults.value[p.key]?.trim())
      .map((p) => [p.key, defaults.value[p.key]]);
    if (pairs.length) g.params = Object.fromEntries(pairs);
    const custom = relevant.filter((p) => config(p.key).kind !== "text");
    const simple = custom.filter(
      (p) =>
        config(p.key).kind === "int" &&
        config(p.key).min === undefined &&
        config(p.key).max === undefined,
    );
    if (simple.length) g.integers = simple.map((p) => p.key);
    const other = custom.filter((p) => !simple.includes(p));
    if (other.length)
      g.controls = Object.fromEntries(other.map((p) => [p.key, config(p.key)]));
    validate([g]);
    boundary();
    if (trial) {
      if (!enabled(g).length) throw Error("请至少启用一条命令");
      emit(
        "trial",
        g,
        from === undefined
          ? ""
          : only
            ? "仅第 " + (from + 1) + " 条"
            : "从第 " + (from + 1) + " 条开始",
      );
    } else emit("save", g, exit);
  } catch (e) {
    problem.value = String(e);
  }
}
function add(i = rows.value.length - 1, copy = false) {
  rows.value.splice(i + 1, 0, copy ? { ...rows.value[i], id: ++seq } : row());
  nextTick(() => list.value?.querySelectorAll("textarea")[i + 1]?.focus());
}

function paste(e: ClipboardEvent, i: number) {
  const text = e.clipboardData
    ?.getData("text/plain")
    .replace(/\r\n?/g, "\n")
    .trimEnd();
  if (!text || !e.clipboardData?.getData("text/plain").match(/[\r\n]/)) return;
  if (!text.includes("\n")) {
    e.preventDefault();
    const field = e.target as HTMLTextAreaElement;
    field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
    rows.value[i].text = field.value;
    return;
  }
  e.preventDefault();
  if (
    !confirm(
      "检测到多行文本。按非空行拆成独立命令？复杂语句请取消并整理成单行。",
    )
  )
    return;
  const lines = text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => ({ ...row(l), on: rows.value[i].on }));
  if (rows.value[i].text) rows.value.splice(i + 1, 0, ...lines);
  else rows.value.splice(i, 1, ...lines);
}
const { line, start, end, events } = useDrop(
  () => rows.value.map((x) => x.id),
  (i, j) => move(rows.value, i, j - i),
);

function rowMenu(e: MouseEvent, i: number) {
  const field = e.target;
  const r = rows.value[i];
  const actions: [string, () => void][] = [
    ["在上方插入", () => add(i - 1)],
    ["在下方插入", () => add(i)],
    ["复制命令", () => add(i, true)],
    [
      r.on ? "禁用命令" : "启用命令",
      () => {
        r.on = !r.on;
      },
    ],
  ];
  if (r.on)
    actions.unshift(
      ["仅预览此命令", () => submit(true, false, i, true)],
      ["从此处开始预览", () => submit(true, false, i)],
    );
  if (i) actions.push(["上移命令", () => move(rows.value, i, -1)]);
  if (i < rows.value.length - 1)
    actions.push(["下移命令", () => move(rows.value, i, 1)]);
  if (rows.value.length > 1)
    actions.push(["删除命令", () => rows.value.splice(i, 1)]);
  if (
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && field.type === "text")
  ) {
    const start = field.selectionStart ?? 0,
      end = field.selectionEnd ?? start,
      original = field.value;
    const selection = original.slice(start, end);
    const clipboard = async (action: "复制" | "剪切" | "粘贴") => {
      try {
        const text =
          action === "粘贴" ? await navigator.clipboard.readText() : "";
        if (action !== "粘贴") await navigator.clipboard.writeText(selection);
        if (
          action === "复制" ||
          !field.isConnected ||
          field.value !== original ||
          props.busy
        )
          return;
        field.focus();
        field.setSelectionRange(start, end);
        if (field instanceof HTMLTextAreaElement && /[\r\n]/.test(text)) {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          field.dispatchEvent(
            new ClipboardEvent("paste", {
              clipboardData: data,
              cancelable: true,
              bubbles: true,
            }),
          );
          return;
        }
        field.setRangeText(text, start, end, "end");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      } catch {
        alert("无法访问剪贴板，请使用键盘快捷键");
      }
    };
    actions.unshift(
      ["撤销", () => travel()],
      ["重做", () => travel(true)],
      [
        "查找与替换",
        () => {
          field.focus();
          open(true);
        },
      ],
      ["粘贴", () => clipboard("粘贴")],
      [
        "全选文本",
        () => {
          field.focus();
          field.select();
        },
      ],
    );
    if (selection)
      actions.unshift(
        ["剪切", () => clipboard("剪切")],
        ["复制", () => clipboard("复制")],
      );
  }
  menu.value?.show(e, actions);
}
</script>
<template>
  <section
    :inert="busy"
    class="studio editor"
    @keydown="keys"
    @input.capture="input"
    @pointerdown="boundary"
    @focusin="boundary"
    @keydown.f7.prevent="syntax"
    @keydown.ctrl.s.exact.prevent="!browseKey && submit()"
  >
    <ContextMenu ref="menu" />
    <WslPicker
      v-if="browseKey"
      :dir="config(browseKey).kind === 'dir'"
      :path="defaults[browseKey] || path || '~'"
      @close="browseKey = ''"
      @choose="
        (v) => {
          defaults[browseKey] = v;
          browseKey = '';
        }
      "
    />
    <div class="row page-head">
      <Pencil />
      <div class="spacer">
        <input
          aria-label="组名"
          v-model="name"
          placeholder="输入命令组名称"
        /><small
          >命令组编辑器 ·
          {{
            state === baseline ? (source ? "已保存" : "新草稿") : "未保存"
          }}</small
        >
      </div>
      <button class="outline" :disabled="busy" @click="submit()">
        <Save />保存
      </button>
      <button class="primary" @click="submit(true)"><Play />试运行</button>
      <button
        title="折叠或展开执行设置"
        :aria-expanded="settings"
        @click="settings = !settings"
      >
        <PanelRight />
      </button>
    </div>
    <div class="bad" v-if="problem || error">{{ problem || error }}</div>
    <div class="studio-body">
      <div class="stack">
        <div class="row strip">
          <b>命令列表</b
          ><small
            >{{ rows.filter((r) => r.on).length }} /
            {{ rows.length }} 启用</small
          ><span class="spacer" />
          <button
            title="撤销 (Ctrl+Z)"
            :disabled="!back.length"
            @click="travel()"
          >
            <Undo2 />
          </button>
          <button
            title="重做 (Ctrl+Y)"
            :disabled="!forward.length"
            @click="travel(true)"
          >
            <Redo2 />
          </button>
          <button
            title="查找与替换 (Ctrl+H)"
            :class="{ chosen: finding }"
            @click="finding ? close() : open(true)"
          >
            <Search />
          </button>
          <small
            v-if="diagnostics.length"
            :class="diagnostics.some(Boolean) ? 'bad' : 'mint'"
            >{{
              diagnostics.some(Boolean)
                ? diagnostics.filter(Boolean).length + " 条提示"
                : "语法通过"
            }}</small
          >
          <button
            class="syntax"
            :title="
              'F7 · 仅解析全部命令（含禁用行） · ' + describe(profile(prefs))
            "
            :disabled="checking"
            @click="syntax"
          >
            {{ checking ? "检查中…" : "语法检查" }}
          </button>
          <button @click="add()"><Plus />添加命令</button>
        </div>
        <div class="edit-find" v-if="finding">
          <div class="row">
            <input
              ref="search"
              class="spacer"
              aria-label="查找命令"
              placeholder="查找命令正文"
              v-model="query"
              @keydown.enter="
                if (!$event.isComposing) {
                  $event.preventDefault();
                  step($event.shiftKey ? -1 : 1);
                }
              "
            />
            <small aria-live="polite">{{
              query
                ? hits.length
                  ? index + 1 + " / " + hits.length
                  : "无匹配"
                : "输入关键词"
            }}</small>
            <button
              title="区分大小写"
              :aria-pressed="exact"
              :class="{ chosen: exact }"
              @click="exact = !exact"
            >
              Aa
            </button>
            <button
              title="上一处 (Shift+Enter)"
              :disabled="!hits.length"
              @click="step(-1)"
            >
              <ChevronUp />
            </button>
            <button
              title="下一处 (Enter)"
              :disabled="!hits.length"
              @click="step(1)"
            >
              <ChevronDown />
            </button>
            <button title="关闭查找 (Esc)" @click="close"><X /></button>
          </div>
          <div class="row">
            <button :aria-expanded="replacing" @click="replacing = !replacing">
              {{ replacing ? "收起替换" : "展开替换" }}
            </button>
            <label class="option"
              ><input type="checkbox" v-model="enabledOnly" />仅启用项</label
            >
            <small v-if="current">第 {{ current.row + 1 }} 条</small>
            <small class="mint">{{ message }}</small>
          </div>
          <small class="warn" v-if="results.overflow"
            >匹配数超过 10 万处，请缩小查找范围。</small
          >
          <div class="row" v-if="replacing">
            <input
              class="spacer"
              aria-label="替换内容"
              placeholder="替换为（留空删除匹配文本）"
              v-model="replacement"
              @keydown.enter="
                if (!$event.isComposing) {
                  $event.preventDefault();
                  substitute();
                }
              "
            />
            <button :disabled="!hits.length" @click="substitute()">替换</button>
            <button :disabled="!hits.length" @click="substitute(true)">
              全部替换
            </button>
          </div>
        </div>
        <div class="line-list" ref="list" v-on="events">
          <small class="bad" v-if="checkError">{{ checkError }}</small>
          <div
            v-if="line !== null"
            class="insert-line"
            :style="{ top: line + 'px' }"
          ></div>
          <div
            class="line drop-row"
            @contextmenu="rowMenu($event, i)"
            v-for="(r, i) in rows"
            :key="r.id"
            :class="{ muted: !r.on, found: current?.row === i }"
          >
            <div class="row">
              <span
                draggable="true"
                @dragstart="start($event, i)"
                @dragend="end"
                ><GripVertical /></span
              ><input
                type="checkbox"
                v-model="r.on"
                title="启用命令"
              /><small>{{ i + 1 }}</small>
              <input
                class="spacer note"
                v-model="r.note"
                placeholder="# 添加注释"
                aria-label="注释"
              />
              <button
                title="仅预览此命令 (Ctrl+Enter)"
                :disabled="!r.on"
                @click="submit(true, false, i, true)"
              >
                <Play /></button
              ><button title="上移命令" @click="move(rows, i, -1)">
                <ArrowUp /></button
              ><button title="下移命令" @click="move(rows, i, 1)">
                <ArrowDown /></button
              ><button title="复制命令" @click="add(i, true)"><Copy /></button
              ><button
                title="删除命令"
                :disabled="rows.length === 1"
                @click="rows.splice(i, 1)"
              >
                <Trash2 />
              </button>
            </div>
            <div class="code-edit">
              <textarea
                rows="1"
                spellcheck="false"
                placeholder='echo "$BE_PARAM_name"'
                :aria-label="'命令 ' + (i + 1)"
                v-model="r.text"
                @paste="paste($event, i)"
                title="Ctrl+F 查找 · Ctrl+H 替换 · Enter 插入 · Ctrl+D 复制 · Alt+↑/↓ 移动 · F7 检查"
                @keydown="editKey($event, i)"
              ></textarea>
              <div aria-hidden="true" v-if="results.byRow.has(i)">
                <template v-for="(piece, j) in parts(i)" :key="j"
                  ><mark v-if="piece.kind" :class="piece.kind">{{
                    piece.text
                  }}</mark
                  ><span v-else>{{ piece.text }}</span></template
                >
              </div>
              <div v-else aria-hidden="true">
                <template v-for="(part, j) in tokens(r.text)" :key="j"
                  ><span :class="part.color">{{ part.part }}</span></template
                >
              </div>
            </div>
            <button
              v-if="diagnostics[i]"
              class="bad diagnostic"
              @click="locate(i)"
            >
              第 {{ i + 1 }} 条 · {{ diagnostics[i] }}
            </button>
          </div>
        </div>
        <button class="strip" :aria-expanded="bottom" @click="bottom = !bottom">
          参数 · {{ fields.length }}<span class="spacer" /><ChevronDown
            v-if="bottom"
          /><ChevronUp v-else />
        </button>
        <div v-show="bottom" class="defaults">
          <small v-if="!fields.length"
            >在命令中使用 $BE_PARAM_name，参数会自动出现在这里。</small
          >
          <div v-for="p in fields" :key="p.key" class="param-row">
            <label :title="'BE_PARAM_' + p.key">{{ p.label }}</label>
            <select
              :aria-label="p.key + ' 类型'"
              :value="config(p.key).kind"
              @change="
                typeChange(
                  p.key,
                  ($event.target as HTMLSelectElement).value as Kind,
                )
              "
            >
              <option v-for="(title, k) in labels" :value="k">
                {{ title }}
              </option>
            </select>
            <small v-if="config(p.key).kind === 'secret'" class="warn"
              >仅运行时输入 · 禁止默认值与日志</small
            >
            <select
              v-else-if="['choice', 'bool'].includes(config(p.key).kind)"
              :aria-label="p.key + ' 默认值'"
              :value="defaults[p.key] ?? ''"
              @change="
                defaults[p.key] = ($event.target as HTMLSelectElement).value
              "
            >
              <option value="">不设默认值</option>
              <option v-for="o in options(config(p.key))" :value="o">
                {{ o }}
              </option>
            </select>
            <div
              v-else-if="['dir', 'file'].includes(config(p.key).kind)"
              class="row path-field"
            >
              <input
                :aria-label="p.key + ' 默认值'"
                v-model="defaults[p.key]"
                placeholder="WSL 绝对路径"
              /><button @click="browseKey = p.key">浏览</button>
            </div>
            <input
              v-else
              :aria-label="p.key + ' 默认值'"
              v-model="defaults[p.key]"
              placeholder="默认值 · 留空必填"
            />
            <div
              v-if="['int', 'decimal'].includes(config(p.key).kind)"
              class="row limits"
            >
              <input
                v-for="key in ['min', 'max'] as const"
                type="number"
                :placeholder="
                  key === 'min' ? '最小值（可选）' : '最大值（可选）'
                "
                :value="config(p.key)[key]"
                @input="
                  bound(p.key, key, ($event.target as HTMLInputElement).value)
                "
              />
            </div>
            <input
              class="limits"
              v-if="config(p.key).kind === 'choice'"
              placeholder="候选值用英文逗号分隔"
              :value="config(p.key).options?.join(',')"
              @change="
                rules[p.key].options = ($event.target as HTMLInputElement).value
                  .split(',')
                  .map((x) => x.trim())
              "
            />
          </div>
        </div>
      </div>
      <section class="side" v-show="settings">
        <h3>执行设置</h3>
        <h4>工作目录</h4>
        <label v-for="(label, k) in modes" :key="k" class="option"
          ><input type="radio" v-model="mode" :value="k" />{{ label }}</label
        >
        <small v-if="mode === 'inherit'"
          >当前终端 · {{ path || "新终端使用 " + profile(prefs).cwd }}</small
        >
        <input
          v-else
          aria-label="指定目录"
          v-model="cwd"
          placeholder="~/bash_test"
        />
        <h4>超时与重试</h4>
        <label class="row"
          >单条超时<input
            class="spacer"
            type="number"
            min="1"
            max="86400"
            v-model.number="timeout"
          />秒</label
        >
        <p>超时重试 1 次</p>
        <p>失败时停止</p>
        <small>试运行将预览当前草稿，确认后实际执行，不修改已保存的组。</small>
      </section>
    </div>
    <div class="shade" v-if="closing">
      <section class="card">
        <h3>保存对「{{ name || "新命令组" }}」的修改？</h3>
        <div class="row actions">
          <button @click="emit('dismiss')">取消</button
          ><span class="spacer" /><button class="bad" @click="emit('discard')">
            放弃修改</button
          ><button class="primary" @click="submit(false, true)">
            保存并关闭
          </button>
        </div>
      </section>
    </div>
  </section>
</template>
