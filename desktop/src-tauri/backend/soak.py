"""WSL PTY endurance test. Logs remain in memory; only aggregate metrics are printed."""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import statistics
import time

from test_bridge import Bridge


def resources(pid):
    proc = Path("/proc") / str(pid)
    rss = int((proc / "statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE") // 1024
    return rss, len(list((proc / "fd").iterdir()))


def exercise(index, seconds):
    shell = Bridge()
    try:
        shell.start()
        shell.send(kind="input", data=f"export BE_SOAK={index}; original=$BASHPID\r")
        shell.prompt()
        start = time.monotonic()
        report = start + 60
        rounds = size = 0
        memory, handles, times = [], [], []
        while time.monotonic() - start < seconds:
            begin = time.monotonic()
            shell.send(kind="resize", cols=83+rounds % 55, rows=22+rounds % 12)
            for commands in [['test "$original" = "$BASHPID"', "seq 1 30000", "echo 完成-$BE_SOAK"],
                             ['echo queued-$BE_SOAK']]:
                shell.send(kind="submit", queue=True, record=True, groups=[
                    dict(name="soak", cwd="~", timeout=10, commands=commands)])
            histories = results = chunks = 0
            while results < 2:
                event = json.loads(shell.child.stdout.readline())
                kind, value = event["kind"], event["value"]
                if kind == "output":
                    size += len(value.encode())
                    chunks += 1
                    if chunks == 8:
                        shell.send(kind="ack", count=chunks)
                        chunks = 0
                elif kind == "confirm":
                    raise AssertionError("unexpected confirmation")
                elif kind == "history":
                    expected = ("完成-", "queued-")[histories] + str(index)
                    shell.assertEqual(value["result"], "成功")
                    shell.assertEqual(value["output"][-1].strip(), expected)
                    if not histories:
                        shell.assertTrue(value["attempts"][1]["truncated"])
                        shell.assertIn("30000", value["output"][1])
                    histories += 1
                elif kind == "result":
                    shell.assertFalse(value["error"], value["message"])
                    results += 1
            if chunks:
                shell.send(kind="ack", count=chunks)
            shell.assertEqual(histories, 2)
            rss, count = resources(shell.child.pid)
            memory.append(rss)
            handles.append(count)
            rounds += 1
            now = time.monotonic()
            times.append(round((now-begin)*1000))
            if now >= report:
                print(f"session={index} seconds={now-start:.1f} rounds={rounds} KiB={rss} fd={count}", flush=True)
                report += 60
            time.sleep(max(0, .7 - (now - begin)))
        elapsed = time.monotonic()-start
        delta = statistics.median(memory[-10:])-statistics.median(memory[:10])
        shell.assertLessEqual(max(handles)-min(handles), 2)
        shell.assertLess(delta, 16384)
        return dict(session=index, seconds=round(elapsed, 2), batches=rounds*2, output_bytes=size,
                    rss_growth_KiB=delta, peak_KiB=max(memory), descriptors=[min(handles),max(handles)],
                    pair_p95_ms=sorted(times)[int(.95*len(times))])
    finally:
        shell.doCleanups()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, default=600)
    args = parser.parse_args()
    if args.seconds < 1:
        parser.error("duration must be positive")
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        print(json.dumps(list(pool.map(exercise, range(3), [args.seconds]*3)), indent=2))
