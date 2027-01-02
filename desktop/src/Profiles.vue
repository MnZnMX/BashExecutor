<script setup lang="ts">
import { computed, ref, watch, onMounted } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  type Config,
  type Distribution,
  type Profile,
  installed,
  profile,
  validProfile,
} from "./profiles";
const props = defineProps<{
  modelValue: string;
  cwd: string;
  launch?: boolean;
  split?: boolean;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: string];
  start: [p: Profile, axis: string];
}>();
const config = computed<Config>(() => JSON.parse(props.modelValue));
const active = ref(config.value.current ?? ""),
  axis = ref(""),
  rows = ref<Distribution[]>([]),
  error = ref(""),
  result = ref(""),
  busy = ref(false);
const selected = computed(() =>
  profile({ wsl: props.modelValue, cwd: props.cwd }, active.value),
);
const names = computed(() =>
  Array.from(
    new Set([
      "",
      config.value.current ?? "",
      ...rows.value.map((r) => r.name),
      ...(config.value.items ?? []).map((x) => x.distro),
    ]),
  ),
);
function status(d: string) {
  const item = rows.value.find((r) => r.name === d);
  return item ? (item.running ? "运行中" : "已停止") : "未检测到";
}
function update(p?: Partial<Profile> | null, current = config.value.current) {
  const items =
    p === undefined
      ? config.value.items
      : [
          ...(config.value.items ?? []).filter(
            (x) => x.distro !== active.value,
          ),
          ...(p ? [{ ...selected.value, ...p }] : []),
        ];
  emit("update:modelValue", JSON.stringify({ current, items }));
}
watch(names, (n) => {
  if (!n.includes(active.value)) active.value = config.value.current ?? "";
});
watch(selected, () => (result.value = ""));
async function refresh() {
  error.value = "";
  try {
    rows.value = await installed();
  } catch (e) {
    error.value = String(e);
  }
}
onMounted(refresh);
async function probe() {
  busy.value = true;
  const p = selected.value;
  try {
    const v = await invoke<{
      distro: string;
      user: string;
      path: string;
      accessible: boolean;
      python: string;
      bash: boolean;
    }>("wsl_probe", { profile: p });
    if (p === selected.value)
      result.value = [
        v.distro,
        v.user,
        "Python " + v.python,
        v.bash ? "Bash 可用" : "缺少 Bash",
        v.path + (v.accessible ? " 可访问" : " 不可访问"),
      ].join(" · ");
  } catch (e) {
    if (p === selected.value) result.value = String(e);
  } finally {
    busy.value = false;
    void refresh();
  }
}
</script>
<template>
  <section class="profiles">
    <div class="row">
      <select aria-label="WSL 发行版" v-model="active" class="spacer">
        <option v-for="d in names" :value="d" :key="d">
          {{ d ? d + " · " + status(d) : "跟随系统默认发行版"
          }}{{ d === (config.current ?? "") ? "（默认）" : "" }}
        </option>
      </select>
      <button class="outline" @click="refresh">刷新</button>
      <button
        v-if="!launch"
        :disabled="active === (config.current ?? '')"
        @click="update(undefined, active)"
      >
        设为默认
      </button>
    </div>
    <small class="bad" v-if="error">{{ error }}</small>
    <label
      >Linux 用户<input
        placeholder="发行版默认用户"
        :value="selected.user"
        @input="
          update({ user: ($event.target as HTMLInputElement).value.trim() })
        "
    /></label>
    <label
      >起始目录<input
        :value="selected.cwd"
        @input="update({ cwd: ($event.target as HTMLInputElement).value })"
    /></label>
    <label
      ><input
        type="checkbox"
        :checked="selected.clean"
        @change="update({ clean: !selected.clean })"
      />跳过 ~/.bashrc</label
    >
    <small v-if="!validProfile(selected)" class="bad"
      >检查用户名和目录，请使用 ~、~/子目录 或 / 开头的 Linux 路径。</small
    >
    <div class="row">
      <button
        class="outline"
        :disabled="busy || !validProfile(selected)"
        @click="probe"
      >
        {{ busy ? "正在检查…" : "检查环境（会启动 WSL）" }}
      </button>
      <button @click="update(null)">重置此项</button>
    </div>
    <small v-if="result" class="mint">{{ result }}</small>
    <div v-if="launch" class="row">
      <select class="spacer" v-model="axis">
        <option value="">新工作区</option>
        <template v-if="split"
          ><option value="x">向右分屏</option>
          <option value="y">向下分屏</option></template
        ></select
      ><button
        class="primary"
        :disabled="!validProfile(selected)"
        @click="emit('start', selected, axis)"
      >
        启动终端
      </button>
    </div>
  </section>
</template>
<style scoped>
.profiles {
  display: grid;
  gap: 12px;
  padding: 14px 0;
  max-width: 660px;
}
.profiles label {
  display: flex;
  gap: 12px;
  align-items: center;
}
.profiles label input:not([type="checkbox"]) {
  flex: 1;
  min-width: 0;
}
.profiles select {
  min-width: 0;
}
.profiles small {
  overflow-wrap: anywhere;
}
</style>
