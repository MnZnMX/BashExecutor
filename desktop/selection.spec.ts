import { test, expect, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { commandSelection } from "./src/commandSelection";
test("真实 xterm 提示符边界、中文、自动折行与行中光标", async () => {
  const term = new Terminal({ cols: 18, rows: 6 });
  const select = vi.spyOn(term, "select").mockImplementation(() => {});
  const mark = commandSelection(term);
  const write = (s: string) => new Promise<void>((done) => term.write(s, done));
  try {
    await write("u@h:~$ \x1b]133;B\x07");
    expect(mark()).toBe(false);
    await write("echo 中文1234567\x1b[3D");
    expect(mark()).toBe(true);
    expect(select).toHaveBeenLastCalledWith(7, 0, 16);
    await write("\r\nother$ \x1b]133;B\x07pwd");
    expect(mark()).toBe(true);
    expect(select).toHaveBeenLastCalledWith(7, 2, 3);
  } finally {
    term.dispose();
  }
});

test("真实 xterm 搜索组件匹配中文与大小写并标注结果", async () => {
  vi.stubGlobal("self", globalThis);
  vi.stubGlobal("window", globalThis);
  const term = new Terminal({ cols: 18, rows: 6, allowProposedApi: true });
  try {
    const { SearchAddon } = await import("@xterm/addon-search");
    const finder = new SearchAddon();
    term.loadAddon(finder);
    vi.spyOn(term, "select").mockImplementation(() => {});
    const result = vi.fn();
    finder.onDidChangeResults(result);
    await new Promise<void>((done) =>
      term.write("hello 中文\r\nHello 中文", done),
    );
    const opts = {
      decorations: {
        matchOverviewRuler: "#334455",
        activeMatchColorOverviewRuler: "#557799",
      },
    };
    expect(finder.findNext("中文", opts)).toBe(true);
    expect(result.mock.calls.at(-1)![0].resultCount).toBe(2);
    expect(finder.findPrevious("hello", { ...opts, caseSensitive: true })).toBe(
      true,
    );
    expect(result.mock.calls.at(-1)![0].resultCount).toBe(1);
  } finally {
    term.dispose();
    vi.unstubAllGlobals();
  }
});
