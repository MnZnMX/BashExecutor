// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { test, expect, vi } from "vitest";
import TerminalPane from "./src/TerminalPane.vue";
const mock = vi.hoisted(() => ({
  paste: vi.fn(),
  focus: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: mock.invoke,
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {}
    findNext() {
      return false;
    }
    clearDecorations() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    parser = { registerOscHandler: vi.fn() };
    focus = mock.focus;
    paste = mock.paste;
    open() {}
    loadAddon() {}
    onResize() {}
    onData() {}
    dispose() {}
    clearSelection() {}
    getSelection() {
      return "demo";
    }
  },
}));
test("终端右键区分标题和正文，复制选中内容，多行粘贴须确认", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const clipboard = {
    readText: vi.fn(async () => "echo ok\n"),
    writeText: vi.fn(),
  };
  vi.stubGlobal("navigator", { clipboard });
  mock.invoke.mockResolvedValue(undefined);
  const w = mount(TerminalPane, {
    props: { id: 5, title: "新会话", active: true, zoom: false },
    global: { stubs: { teleport: true } },
  });
  try {
    await flushPromises();
    Object.defineProperty(w.get(".host").element, "clientWidth", {
      value: 600,
    });
    const choose = async (where: string, name: string) => {
      await w.get(where).trigger("contextmenu");
      await w
        .findAll("[role=menuitem]")
        .find((b) => b.text() === name)!
        .trigger("click");
      await flushPromises();
    };
    window.dispatchEvent(new CustomEvent("terminal-search", { detail: 5 }));
    await flushPromises();
    expect(w.get(".terminal-search input").element.value).toBe("demo");
    await w.get(".terminal-search input").trigger("keydown", { key: "Escape" });
    expect(w.find(".terminal-search").exists()).toBe(false);
    await choose("header", "向左分屏");
    expect(w.emitted("split")).toEqual([["x", true]]);
    await choose(".host", "复制选中文本");
    expect(clipboard.writeText).toHaveBeenCalledWith("demo");
    await choose(".host", "粘贴");
    expect(mock.paste).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    await choose(".host", "粘贴");
    expect(mock.paste).toHaveBeenCalledWith("echo ok\n");
  } finally {
    w.unmount();
    confirm.mockRestore();
    vi.unstubAllGlobals();
  }
});
