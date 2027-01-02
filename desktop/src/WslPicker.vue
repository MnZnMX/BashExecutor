<script setup lang="ts">
import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { Folder, File } from "lucide-vue-next";
import { prefs } from "./preferences";
import { profile, type Profile } from "./profiles";
const props = defineProps<{ profile?: Profile; path: string; dir: boolean }>();
const emit = defineEmits<{ close: []; choose: [path: string] }>();
type Listing = {
  path: string;
  parent: string;
  entries: { name: string; dir: boolean }[];
  truncated: boolean;
};
const data = ref<Listing>(),
  address = ref(""),
  error = ref(""),
  pending = ref(false),
  filter = ref("");
async function browse(path: string) {
  if (pending.value) return;
  pending.value = true;
  error.value = "";
  try {
    const result = await invoke<Listing>("browse_wsl", {
      path,
      profile: props.profile ?? profile(prefs),
    });
    data.value = result;
    address.value = result.path;
    filter.value = "";
  } catch (e) {
    error.value = String(e);
  } finally {
    pending.value = false;
  }
}
void browse(props.path);
</script>
<template>
  <div class="shade" @keydown.esc.stop="emit('close')">
    <section class="card picker">
      <h3>选择 WSL {{ dir ? "目录" : "文件" }} · 默认发行版</h3>
      <div class="row">
        <button @click="browse('~')">主目录</button
        ><button v-if="data" @click="browse(data.parent)">上一级</button
        ><input
          v-model="address"
          class="spacer"
          placeholder="WSL 绝对路径"
          @keydown.enter.prevent="browse(address)"
        /><button @click="browse(address)">转到</button>
      </div>
      <small v-if="error" class="bad">{{ error }}</small>
      <input v-model="filter" placeholder="筛选当前目录" />
      <div class="scroll" v-if="data">
        <button
          :disabled="pending"
          v-for="item in data.entries.filter(
            (x) => (!dir || x.dir) && x.name.includes(filter),
          )"
          :key="item.name"
          @click="
            item.dir
              ? browse(data.path.replace(/\/$/, '') + '/' + item.name)
              : emit('choose', data.path.replace(/\/$/, '') + '/' + item.name)
          "
        >
          <component :is="item.dir ? Folder : File" />{{ item.name }}</button
        ><small v-if="data.truncated">仅显示前 2000 项，可手动填写路径</small>
      </div>
      <div class="row actions">
        <span class="spacer">{{
          pending ? "读取中…" : data?.path
        }}</span><button @click="emit('close')">取消</button
        ><button
          class="primary"
          v-if="dir && data"
          :disabled="pending || !!error"
          @click="emit('choose', data.path)"
        >
          选择此目录
        </button>
      </div>
    </section>
  </div>
</template>
