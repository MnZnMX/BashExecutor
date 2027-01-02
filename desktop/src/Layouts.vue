<script setup lang="ts">
import { computed, ref } from "vue";
import { arrange, readLayout } from "./layout";
import { describe } from "./profiles";
const props = defineProps<{ snapshot?: string }>();
const emit = defineEmits<{ restore: [raw: string]; close: [] }>();
const key = "be.templates.v1";
type Item = { name: string; raw: string };
const items = ref<Item[]>([]),
  index = ref(0),
  name = ref(""),
  error = ref("");
try {
  const data = JSON.parse(localStorage.getItem(key) ?? "[]");
  for (const i of data) readLayout(i.raw);
  items.value = data;
  name.value = items.value[0]?.name ?? "";
} catch {
  error.value = "模板数据异常，已停止写入";
}
const current = computed(() => items.value[index.value]);
const preview = computed(() =>
  current.value ? readLayout(current.value.raw) : undefined,
);
function save(kind: string) {
  const list = items.value.slice(),
    i = index.value,
    n = name.value.trim();
  let next = i;
  if (kind === "delete") {
    if (!confirm("删除布局模板「" + current.value.name + "」？")) return;
    list.splice(i, 1);
    next = Math.max(0, i - 1);
  } else {
    if (!n || list.some((x, k) => x.name === n && (kind === "add" || k !== i)))
      return alert("请输入不重复的模板名称");
    if (kind === "add") {
      next = list.length;
      list.push({ name: n, raw: props.snapshot! });
    } else if (kind === "rename") list[i] = { ...list[i], name: n };
    else if (confirm("用当前工作区覆盖此模板？"))
      list[i] = { name: n, raw: props.snapshot! };
    else return;
  }
  try {
    localStorage.setItem(key, JSON.stringify(list));
    items.value = list;
    index.value = next;
    name.value = list[next]?.name ?? "";
  } catch (e) {
    error.value = String(e);
  }
}
</script>
<template>
  <div
    class="shade"
    @pointerdown.self="emit('close')"
    @keydown.esc="emit('close')"
  >
    <section class="card scroll">
      <div class="row">
        <h3 class="spacer">布局模板管理</h3>
        <button @click="emit('close')">关闭</button>
      </div>
      <small
        >保存分屏、名称、焦点和启动配置。恢复会新建独立会话，不包含命令和当前进程。</small
      >
      <p v-if="error" class="bad">{{ error }}</p>
      <template v-else>
        <div class="row">
          <input
            class="spacer"
            v-model="name"
            maxlength="40"
            aria-label="模板名称"
            placeholder="输入新模板名称"
          /><button class="outline" :disabled="!snapshot" @click="save('add')">
            另存当前布局
          </button>
        </div>
        <template v-if="preview">
          <select
            aria-label="已存布局"
            v-model="index"
            @change="name = current.name"
          >
            <option v-for="(item, i) in items" :key="i" :value="i">
              {{ item.name }}
            </option>
          </select>
          <div class="diagram">
            <div
              v-for="(style, id) in arrange(preview.root).panels"
              :style="style"
              :key="id"
              :class="{ chosen: Number(id) === preview.focus }"
            >
              <b>{{ preview.titles.get(Number(id)) || "终端" }}</b><small>{{
                describe(preview.profiles.get(Number(id)))
              }}</small
              ><code>{{ preview.profiles.get(Number(id))?.cwd }}</code>
            </div>
          </div>
          <div class="row">
            <button @click="save('rename')">重命名</button
            ><button :disabled="!snapshot" @click="save('replace')">覆盖</button
            ><button @click="save('delete')">删除</button
            ><span class="spacer" /><button
              class="primary"
              @click="emit('restore', current.raw)"
            >
              恢复到新工作区
            </button>
          </div></template
        >
        <small v-else>{{
          snapshot ? "尚无模板，输入名称即可保存。" : "请先新建工作区。"
        }}</small>
      </template>
    </section>
  </div>
</template>
<style scoped>
.diagram {
  position: relative;
  height: 30vh;
  background: #141a20;
}
.diagram div {
  position: absolute;
  display: grid;
  align-content: center;
  gap: 5px;
  text-align: center;
  border: 1px solid var(--line);
  overflow: auto;
}
.diagram .chosen {
  border-color: #95c4b4;
  background: #243633;
}
</style>
