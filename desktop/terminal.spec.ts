// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { test, expect, vi } from "vitest";
import TerminalPane from "./src/TerminalPane.vue";
const mock = vi.hoisted(() => ({
  paste: vi.fn(),
  scroll: vi.fn(),
  bottom: vi.fn(),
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
    buffer = { active: { baseY: 25 } };
    onScroll = mock.scroll;
    scrollToBottom = mock.bottom;
    write(_text: string, done: () => void) {
      done();
    }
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
    const host = w.get(".host");
    mock.scroll.mock.calls[0][0](3);
    await flushPromises();
    expect(w.get(".follow-output").isVisible()).toBe(true);
    await host.trigger("keydown", {
      ctrlKey: true,
      shiftKey: true,
      code: "End",
    });
    expect(mock.bottom).toHaveBeenCalled();
    expect(w.find(".follow-output").exists()).toBe(false);
    await host.trigger("keydown", {
      ctrlKey: true,
      shiftKey: true,
      code: "KeyC",
    });
    expect(clipboard.writeText).toHaveBeenCalledWith("demo");
    clipboard.writeText.mockClear();
    await host.trigger("keydown", { shiftKey: true, code: "Insert" });
    await host.trigger("keydown", {
      ctrlKey: true,
      shiftKey: true,
      code: "KeyV",
    });
    await host.trigger("paste", {
      clipboardData: { getData: () => "line1\nline2" },
    });
    expect(confirm).toHaveBeenCalledTimes(3);
    const events = mock.invoke.mock.calls.find(
      (c) => c[0] === "open_terminal",
    )![1].events;
    for (let i = 0; i < 8; i++)
      events.onmessage({ kind: "output", value: "test" });
    expect(mock.invoke).toHaveBeenCalledWith("terminal_event", {
      id: 5,
      event: { kind: "ack", count: 8 },
    });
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

test("快速关闭启动中的终端 100 次，忽略迟到消息并释放监听器和连接", async () => {
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect = disconnect;
    },
  );
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  mock.invoke.mockClear();
  try {
    for (let i = 0; i < 100; i++) {
      const id = i + 1;
      const w = mount(TerminalPane, {
        props: { id, title: "并发会话", active: false, zoom: false },
        global: { stubs: { teleport: true } },
      });
      const channel = mock.invoke.mock.calls.at(-1)![1].events;
      w.unmount();
      channel.onmessage({ kind: "state", value: { phase: "ready" } });
      expect(w.emitted("status")).toBeUndefined();
    }
    await flushPromises();
    expect(disconnect).toHaveBeenCalledTimes(100);
    const opens = add.mock.calls.filter(([n]) => n === "terminal-search");
    const closes = remove.mock.calls.filter(([n]) => n === "terminal-search");
    expect(opens).toHaveLength(100);
    expect(closes.map((c) => c[1])).toEqual(opens.map((c) => c[1]));
    expect(
      mock.invoke.mock.calls.filter(([, a]) => a.event?.kind === "close"),
    ).toHaveLength(100);
  } finally {
    add.mockRestore();
    remove.mockRestore();
    vi.unstubAllGlobals();
  }
});
