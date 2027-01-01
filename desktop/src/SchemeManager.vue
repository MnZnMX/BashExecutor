<script setup lang="ts">
import { computed, ref } from "vue";
import { ArrowUp, ArrowDown, Trash2, Copy, Plus } from "lucide-vue-next";
import {
  type Group,
  type Scheme,
  parameters,
  enabled,
  clone,
  move,
} from "./groups";
import { vAutoSelect } from "./autofocus";
const props = defineProps<{
  groups: Group[];
  plans: Scheme[];
  selected: Group[];
  source?: Scheme;
  copy: boolean;
  busy: boolean;
  error: string;
}>();
const emit = defineEmits<{
  close: [];
  save: [groups: Group[], plans: Scheme[]];
}>();
const groups = clone(props.groups);
const original = props.copy ? undefined : props.source;
function newStep(g: Group) {
  return { id: (g.id ??= crypto.randomUUID()), split: [] as string[] };
}
const steps = ref(
  props.source
    ? clone(props.source.steps)
    : props.selected.map((x) =>
        newStep(groups.find((g) => g.name === x.name)!),
      ),
);
const name = ref((props.source?.name || "") + (props.copy ? " 副本" : ""));
const added = ref(0);
const lookup = (id: string) => groups.find((g) => g.id === id);
function keys(id: string) {
  const g = lookup(id);
  return g ? parameters([{ ...g, commands: enabled(g) }]) : [];
}
const problem = computed(() => {
  if (!name.value.trim()) return "请输入方案名称";
  if (
    props.plans.some(
      (s) => s.name !== original?.name && s.name === name.value.trim(),
    )
  )
    return "方案名称已存在";
  if (!steps.value.length) return "请添加命令组";
  if (steps.value.some((x) => !lookup(x.id))) return "请替换或移除失效引用";
  if (steps.value.some((x) => !enabled(lookup(x.id)!).length))
    return "存在全部禁用的组，请先启用命令";
  return "";
});
function save() {
  if (problem.value || props.busy) return;
  const plans = props.plans.slice();
  const plan = {
    name: name.value.trim(),
    steps: steps.value.map((x) => ({
      id: x.id,
      split: x.split.filter((k) => keys(x.id).some((f) => f.key === k)),
    })),
  };
  if (original) plans[plans.indexOf(original)] = plan;
  else plans.push(plan);
  const used = new Set(plan.steps.map((x) => x.id));
  emit(
    "save",
    groups.map((g, i) => (g.id && used.has(g.id) ? g : props.groups[i])),
    plans,
  );
}
</script>
<template>
  <div class="shade" @keydown.esc="!busy && emit('close')">
    <section class="card manager">
      <h3>
        {{ original ? "编辑方案" : copy ? "复制方案" : "新建方案" }} ·
        {{ steps.length }} 组
      </h3>
      <input
        v-auto-select
        aria-label="方案名称"
        maxlength="60"
        v-model="name"
        placeholder="方案名称"
      />
      <div class="row">
        <select class="spacer" aria-label="添加命令组" v-model="added">
          <option v-for="(g, i) in groups" :value="i">
            {{ g.name }}
          </option></select
        ><button
          class="outline"
          :disabled="!groups.length"
          @click="steps.push(newStep(groups[added]))"
        >
          <Plus />添加
        </button>
      </div>
      <small
        >勾选的参数将单独输入，未勾选的同名参数共用。只保存引用和绑定方式。</small
      >
      <div class="scroll">
        <div v-for="(x, i) in steps" :key="i" class="scheme-row">
          <div class="row">
            {{ i + 1
            }}<select
              class="spacer"
              :aria-label="'第 ' + (i + 1) + ' 组'"
              :value="groups.indexOf(lookup(x.id)!)"
              @change="
                steps[i] = newStep(
                  groups[Number(($event.target as HTMLSelectElement).value)],
                )
              "
            >
              <option v-if="!lookup(x.id)" value="-1" disabled>
                已失效 · 请选择替代组
              </option>
              <option v-for="(g, n) in groups" :value="n">{{ g.name }}</option>
            </select>
            <button title="上移" :disabled="!i" @click="move(steps, i, -1)">
              <ArrowUp />
            </button>
            <button
              title="下移"
              :disabled="i === steps.length - 1"
              @click="move(steps, i, 1)"
            >
              <ArrowDown />
            </button>
            <button title="重复此组" @click="steps.splice(i + 1, 0, clone(x))">
              <Copy />
            </button>
            <button title="移除此组" @click="steps.splice(i, 1)">
              <Trash2 />
            </button>
          </div>
          <label v-for="f in keys(x.id)" :key="f.key"
            ><input type="checkbox" :value="f.key" v-model="x.split" />
            {{ f.label }}</label
          >
        </div>
      </div>
      <div class="row actions">
        <small class="warn spacer">{{ error || problem }}</small><button
          :disabled="busy"
          @click="emit('close')"
        >
          取消</button
        ><button class="primary" :disabled="busy || !!problem" @click="save">
          保存方案
        </button>
      </div>
    </section>
  </div>
</template>
