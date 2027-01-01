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
