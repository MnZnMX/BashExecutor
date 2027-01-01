import type { Terminal, IMarker } from "@xterm/xterm";
// The shell emits OSC 133;B after PS1. Use display cells, not JS string lengths.
export function commandSelection(term: Terminal) {
  let anchor: IMarker | undefined,
    col = 0,
    prefix = "";
  term.parser.registerOscHandler(133, (data) => {
    if (data !== "B") return false;
    anchor?.dispose();
    anchor = term.registerMarker();
    const b = term.buffer.active;
    col = b.cursorX;
    prefix =
      b.getLine(b.baseY + b.cursorY)?.translateToString(false, 0, col) ?? "";
    return true;
  });
  return () => {
    const b = term.buffer.active;
    if (!anchor || anchor.isDisposed || b.type !== "normal") return false;
    const start = anchor.line,
      cursor = b.baseY + b.cursorY;
    if (
      cursor < start ||
      col > term.cols ||
      b.getLine(start)?.translateToString(false, 0, col) !== prefix
    )
      return false;
    let last = start;
    while (b.getLine(last + 1)?.isWrapped) last++;
    if (cursor > last) return false;
    let end = (cursor - start) * term.cols + b.cursorX;
    for (let y = last; y >= start; y--) {
      const line = b.getLine(y)!;
      for (let x = line.length - 1; x >= 0; x--) {
        const cell = line.getCell(x);
        if (cell?.getChars()) {
          end = Math.max(end, (y - start) * term.cols + x + cell.getWidth());
          break;
        }
      }
    }
    if (end <= col) return false;
    term.select(col, start, end - col);
    return true;
  };
}
