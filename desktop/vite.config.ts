import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
export default defineConfig({
  plugins: [vue()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          terminal: ["@xterm/xterm", "@xterm/addon-fit", "@xterm/addon-search"],
        },
      },
    },
  },
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
});
