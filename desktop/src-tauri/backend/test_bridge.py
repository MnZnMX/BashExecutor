import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path

class Bridge(unittest.TestCase):
    def start(self, example=None, early=None):
        self.child = subprocess.Popen([sys.executable, "-Bu", str(Path(__file__).with_name("bridge.py"))],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.addCleanup(self.shutdown)
        init = dict(cols=100, rows=32, clean=True, example=example)
        messages = [init, early] if early else [init]
        self.child.stdin.write(b"".join(json.dumps(m).encode() + b"\n" for m in messages))
        self.child.stdin.flush()
        return self.prompt()

    def shutdown(self):
        self.child.stdin.close()
        self.child.wait(timeout=3)
        self.child.stdout.close()

    def send(self, **event):
        self.child.stdin.write(json.dumps(event).encode() + b"\n")
        self.child.stdin.flush()

    def prompt(self):
        text = ""
        while line := self.child.stdout.readline():
            event = json.loads(line)
            if event["kind"] == "prompt":
                return text, event["value"]
            if event["kind"] == "output":
                text += event["value"]
                self.send(kind="ack")
        self.fail("Bash exited before ready")

    def test_prompt_selection_boundary(self):
        first, _ = self.start()
        self.send(kind="input", data="echo anchor\r")
        second, _ = self.prompt()
        self.assertIn("\x1b]133;B\x07", first+second)

    def test_early_resize(self):
        self.start(early=dict(kind="resize", cols=91, rows=29))
        self.send(kind="input", data="stty size\r")
        self.assertIn("29 91", self.prompt()[0])

    def test_terminal(self):
        _, path = self.start()
        self.assertEqual(path, os.path.expanduser("~"))
        self.send(kind="resize", cols=87, rows=27)
        self.send(kind="input", data="cd ~/bash_test && export SAMPLE=中文 && original=$BASHPID\r")
        self.assertEqual(self.prompt()[1], os.path.expanduser("~/bash_test"))
        self.send(kind="input", data='stty size; test "$original" = "$BASHPID" && echo "保存:$SAMPLE"\r')
        out, _ = self.prompt()
        self.assertIn("27 87", out)
        self.assertIn("保存:中文", out)
        self.send(kind="input", data="seq 1 70000\r")
        self.assertIn("70000\r", self.prompt()[0])

    def test_parallel_sessions_and_batched_acks(self):
        import concurrent.futures
        import threading
        gate = threading.Barrier(3, timeout=5)

        def worker(i):
            session = Bridge()
            try:
                session.start()
                session.send(kind="input", data=f"export STREAM_ID={i}\r")
                session.prompt()
                gate.wait()
                session.send(kind="input", data="seq 1 90000; echo stream-$STREAM_ID\r")
                blocks = 0
                parts = []
                while True:
                    item = json.loads(session.child.stdout.readline())
                    if item["kind"] == "output":
                        parts.append(item["value"])
                        blocks += 1
                        if blocks % 8 == 0:
                            session.send(kind="ack", count=8)
                    if item["kind"] == "prompt":
                        break
                if blocks % 8:
                    session.send(kind="ack", count=blocks % 8)
                output = "".join(parts)
                self.assertGreater(blocks, 32)
                self.assertIn(f"90000\r\nstream-{i}\r\n", output)
                session.submit(["sleep 0.15", "echo current-$STREAM_ID"])
                session.until("state", "running")
                session.submit(["echo queued-$STREAM_ID"], queue=True)
                self.assertIn(f"current-{i}", session.until("result")[0])
                self.assertIn(f"queued-{i}", session.until("result")[0])
            finally:
                session.doCleanups()

        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(worker, range(3)))

    def test_interrupt(self):
        self.start()
        self.send(kind="input", data="python3 -c 'import time;print(123*456,flush=True);time.sleep(15)'\r")
        output = ""
        while True:
            event = json.loads(self.child.stdout.readline())
            if event["kind"] == "output":
                output += event["value"]
                if "56088" in output:
                    break
        start = time.monotonic()
        self.send(kind="input", data="\x03")
        self.prompt()
        self.assertLess(time.monotonic()-start, 3)
        self.send(kind="input", data="echo $((6*7))\r")
        self.assertIn("42", self.prompt()[0])

    def until(self, kind, phase=None, answer=None):
        text = ""
        while line := self.child.stdout.readline():
            item = json.loads(line)
            value = item['value']
            if item['kind'] == 'output':
                text += value
                self.send(kind='ack')
            if item['kind'] == 'confirm' and answer is not None:
                self.send(kind='answer', token=value['token'],answer=answer)
            if item['kind'] == kind and (not phase or value['phase'] == phase):
                return text, value
        self.fail("Exited: " + text)

    def submit(self, cmds, queue=False, params=None):
        self.send(kind="submit", groups=[dict(name="验证", commands=cmds, cwd="~",timeout=1)],
                  params=params or {}, queue=queue)

    def test_private_and_range(self):
        self.start()
        g=dict(name="验证",commands=['test "$BE_PARAM_x" = sample'],cwd="~",timeout=2,
               controls={"x":{"kind":"secret"}})
        self.send(kind="submit",record=True,groups=[g],bindings=[{"x":"sample"}])
        while True:
            event=json.loads(self.child.stdout.readline())
            self.assertNotEqual(event["kind"],"history")
            if event["kind"]=="output":
                self.send(kind="ack")
            if event["kind"]=="result":
                self.assertFalse(event["value"]["error"])
                break
        g["controls"]["x"]={"kind":"decimal","min":0,"max":2}
        self.send(kind="submit",groups=[g],bindings=[{"x":"3.5"}])
        self.assertTrue(self.until("result")[1]["error"])

    def test_append(self):
        self.start()
        self.send(kind="input",data="cd ~/bash_test; before=$BASHPID; export V=works; f(){ echo FUNC; }\r")
        self.prompt()
        self.submit(['test "$before" = "$BASHPID"', 'f', 'echo "$PWD:$V:$BE_PARAM_a"'], params={"a":"test ' $(false)"})
        text,result = self.until('result')
        self.assertFalse(result['error'],(text,result))
        self.assertIn('FUNC',text)
        self.assertIn("/bash_test:works:test ' $(false)",text)
        self.submit(['false','echo BAD'])
        self.assertTrue(self.until("result")[1]["error"])

    def test_edit_and_queue(self):
        self.start()
        self.send(kind="input",data="echo partial")
        self.until("state","editing")
        self.submit(["echo WRONG"])
        self.assertTrue(self.until("result")[1]["error"])
        self.submit(["echo QUEUED"],queue=True)
        self.send(kind="input",data="-kept\r")
        text,result=self.until("result")
        self.assertIn("partial-kept",text)
        self.assertNotIn("WRONG", text)
        self.assertIn("QUEUED",text)
        self.assertFalse(result['error'])

    def test_busy(self):
        self.start()
        self.send(kind="input",data="sleep 0.4\r")
        self.until("state","busy")
        self.submit(["echo REJECT"])
        self.assertTrue(self.until('result')[1]['error'])
        self.submit(["echo AFTER"],queue=True)
        self.assertIn("AFTER",self.until("result")[0])

    def test_risk_and_timeout(self):
        self.start()
        self.submit(["bash -c true"])
        self.assertTrue(self.until('result',answer="no")[1]['error'])
        self.prompt()
        self.submit(["bash -c true"])
        self.assertFalse(self.until('result',answer="RUN")[1]['error'])
        self.submit(["sleep 9"])
        self.assertIn("重试一次",self.until("result")[1]['message'])
        self.assertIn("失败",self.until("result")[1]['message'])


    def test_interactive_and_queued(self):
        self.start()
        self.submit(['read -rp "Value? " RESP', 'echo "Answer:$RESP"'])
        self.until('state','running')
        self.submit(['echo "Later:$RESP"'],queue=True)
        self.until("state","running")
        self.send(kind="input",data="typed\r")
        out,result=self.until("result")
        self.assertFalse(result["error"])
        self.assertIn("Answer:typed",out)
        self.assertIn("Later:typed", self.until("result")[0])

    def test_failure_pauses_queue(self):
        self.start()
        self.submit(['sleep 0.15','false | true','echo SKIPPED'])
        self.until("state","running")
        self.submit(['echo SECOND'], queue=True)
        out,result=self.until("result")
        self.assertTrue(result['error'])
        self.assertNotIn("SKIPPED",out)
        _,state=self.until('state','ready')
        self.assertTrue(state['paused'])
        self.assertEqual(state['waiting'],1)
        self.send(kind='resume')
        self.assertIn("SECOND",self.until('result')[0])

    def test_secondary_prompt(self):
        self.start()
        self.send(kind='input',data="echo 'half\r")
        self.until('state','busy')
        self.submit(['echo LATER'],queue=True)
        self.send(kind='input',data="more'\r")
        out,result=self.until("result")
        self.assertFalse(result["error"])
        self.assertIn("half\r\nmore",out)
        self.assertIn("LATER",out)

    def test_empty_variables_and_batch(self):
        self.start()
        a=dict(name="设置",cwd="/",commands=["export BE_VAR_A=one"],timeout=3)
        b=dict(name="读取",cwd="/",commands=['echo "checking variables in same session: $BE_VAR_A $BE_VAR_B"'],timeout=3)
        self.send(kind='submit',groups=[a,b],params={})
        _,question=self.until("confirm")
        self.assertEqual(question["empty"],"BE_VAR_B")
        self.assertFalse(question["risk"])
        self.send(kind="answer",token=question["token"],answer="y")
        out,result=self.until('result')
        self.assertIn("same session: one",out)
        self.assertFalse(result["error"])

    def test_venv_and_stopped_queue(self):
        from tempfile import TemporaryDirectory
        import venv
        with TemporaryDirectory(dir=Path(__file__).parent) as folder:
            venv.EnvBuilder(with_pip=False).create(folder)
            self.start()
            self.submit([f'source "{folder}/bin/activate"'])
            self.assertFalse(self.until('result',answer='RUN')[1]['error'])
            self.submit(['echo "prefix:$VIRTUAL_ENV"', 'deactivate'])
            self.assertIn("prefix:"+folder,self.until("result")[0])
            self.submit(['sleep 10'])
            self.until('state','running')
            time.sleep(.08)
            self.send(kind='stop')
            self.assertTrue(self.until("result")[1]['error'])
            self.until("state","ready")
            self.submit(["echo RECOVERED"])
            self.assertIn("RECOVERED",self.until("result")[0])

    def test_split_and_directory(self):
        self.start()
        a=dict(name="A",mode="always",cwd="~/bash_test",timeout=2,integers=["port"],
               commands=['echo "$PWD:$BE_PARAM_port"', 'echo "$BE_PARAM_unused"'],disabled=[1])
        b=dict(a,name="B",mode="new",cwd="/")
        self.send(kind="submit",groups=[a,b,a],bindings=[dict(port=v) for v in ("8000","3000","8000")])
        out,result=self.until("result")
        self.assertFalse(result["error"],out)
        self.assertEqual([l.split(":")[-1] for l in out.splitlines() if "bash_test:" in l],["8000","3000","8000"])
        self.send(kind="submit",groups=[b],bindings=[dict(port="文字")])
        self.assertTrue(self.until("result")[1]["error"])

    def test_bad_directory_aborts(self):
        self.start()
        g=dict(name="X",mode="always",cwd="/dev/null/not-dir",timeout=2,commands=["echo NOT-RUN"])
        self.send(kind="submit",groups=[g],bindings=[{}])
        out,result=self.until("result")
        self.assertTrue(result["error"])
        self.assertNotIn("NOT-RUN",out)
        self.assertIn("/dev/null/not-dir",out)

    def test_pause_between_steps(self):
        self.start()
        self.submit(["sleep 0.35", "echo NEXT"])
        _, state = self.until("state","running")
        task = state["task"]
        self.assertEqual((task["done"],task["total"],task["attempt"]),(0,2,1))
        self.send(kind="pause",id=task["id"])
        _,state=self.until("state","ready")
        self.assertTrue(state["paused"])
        self.assertEqual(state["task"]["done"],1)
        self.send(kind="input",data="echo MANUAL\r")
        self.assertIn("MANUAL",self.prompt()[0])
        self.send(kind="resume",id=task["id"])
        self.assertIn("NEXT",self.until("result")[0])
        _,state=self.until("state","ready")
        self.assertEqual(state["recent"]["done"],2)

    def test_queue_controls(self):
        self.start()
        self.send(kind="input",data="echo manual")
        self.until("state","editing")
        for cmd in ["echo FIRST","echo SECOND","echo SKIP","echo MOVE"]:
            self.submit([cmd],queue=True)
            _,state=self.until("state","editing")
        a,b,c,d=[x["id"] for x in state["queue"]]
        self.send(kind="pause")
        self.send(kind="inspect",id=a)
        self.assertEqual(self.until("details")[1]["commands"],["echo FIRST"])
        self.send(kind="cancel",id=c)
        self.send(kind="take",id=d)
        self.assertEqual(self.until("review")[1]["groups"][0]["commands"],["echo MOVE"])
        self.send(kind="reorder",order=[b,a,c])
        self.assertTrue(self.until("result")[1]["error"])
        self.send(kind="reorder",order=[b,a])
        self.send(kind="input",data="\r")
        _,state=self.until("state","ready")
        self.assertEqual([x["id"] for x in state["queue"]],[b,a])
        self.send(kind="resume")
        self.assertIn("SECOND",self.until("result")[0])
        self.assertIn("FIRST",self.until("result")[0])

    def test_scoped_stop(self):
        self.start()
        self.submit(["sleep 6","echo NOTRUN"])
        _,state=self.until("state","running")
        ident=state["task"]["id"]
        self.send(kind="stop",id=ident+1)
        self.submit(["echo WAITING"],queue=True)
        _,state=self.until("state","running")
        self.assertEqual(state["waiting"],1)
        time.sleep(.08)
        self.send(kind="stop",id=ident)
        self.assertTrue(self.until("result")[1]["error"])
        _,state=self.until("state","ready")
        self.assertTrue(state["paused"])
        self.assertTrue(state["recent"]["failed"])
        self.send(kind="clear",ids=[state["queue"][0]["id"]])
        self.assertFalse(self.until("state","ready")[1]["paused"])

    def test_parallel_terminals(self):
        self.start()
        other = Bridge()
        self.addCleanup(other.doCleanups)
        other.start()
        self.submit(["sleep 0.25","echo FIRST"])
        self.until("state","running")
        self.send(kind="pause")
        self.submit(["echo LATER"],queue=True)
        other.submit(["export BE_OTHER=OK","echo $BE_OTHER"])
        out,result=other.until("result")
        self.assertFalse(result["error"])
        self.assertIn("OK",out)
        _,state=self.until("state","ready")
        self.assertTrue(state["paused"])
        self.assertEqual(state["waiting"],1)
        self.send(kind="resume")
        self.assertIn("FIRST",self.until("result")[0])
        self.assertIn("LATER",self.until("result")[0])

    def test_prompt_is_not_output(self):
        self.start()
        self.send(kind="input",data="PS1='custom@host:/tmp$ '\r")
        self.prompt()
        g=dict(name="boundary",cwd="~",timeout=3,commands=["echo 1234","true","printf 'custom@host:/tmp$ '","printf err >&2"])
        self.send(kind="submit",record=True,groups=[g])
        out,data=self.until("history",answer="RUN")
        self.assertIn("custom@host:/tmp$",out)
        self.assertEqual(data["output"],["1234\n","","custom@host:/tmp$ ","err"])

    def test_split_boundary(self):
        from session import Recording, BOUNDARY
        for i in range(len(BOUNDARY)+1):
            r=Recording({"groups":[{"commands":["true"]}]},"/")
            r.start(0,1,"/")
            r.append("value"+BOUNDARY[:i])
            r.append(BOUNDARY[i:]+"user@host:~$")
            r.end("成功",0)
            self.assertEqual(r.record["output"],["value"])

    def test_history_failed_snapshot(self):
        self.start()
        self.send(kind="input",data="echo PRIVATE-MANUAL\r")
        self.prompt()
        group=dict(name="任务",cwd="~",timeout=2,commands=[
            'echo "值=$BE_PARAM_port"', 'echo error-message >&2; false', 'echo SKIP'])
        self.send(kind="submit",record=True,groups=[group],bindings=[{"port":"3000"}])
        _,data=self.until("history",answer="RUN")
        self.assertEqual(data["result"],"失败")
        self.assertEqual(data["done"],1)
        self.assertEqual(data["job"]["bindings"],[{"port":"3000"}])
        self.assertEqual([a["code"] for a in data["attempts"]],[0,1])
        self.assertIn("值=3000",data["output"][0])
        self.assertIn("error-message",data["output"][1])
        self.assertNotIn("PRIVATE-MANUAL",str(data))
        self.assertNotIn("SKIP",str(data["output"]))

    def test_history_retry(self):
        self.start()
        g=dict(name="retry",cwd="~",timeout=1,commands=['if [[ -z $TRIED ]]; then TRIED=1; sleep 4; else echo RETRIED; fi'])
        self.send(kind="submit",groups=[g],record=True)
        _,data=self.until("history")
        self.assertEqual(data["result"],"成功")
        self.assertEqual([a["result"] for a in data["attempts"]],["超时","成功"])
        self.assertEqual(data["attempts"][1]["number"],2)
        self.assertIn("RETRIED",data["output"][1])

    def test_history_pause_and_limit(self):
        self.start()
        g=dict(name="bounded",cwd="~",timeout=3,commands=["sleep .25","seq 1 20000"])
        self.send(kind="submit",groups=[g],record=True)
        self.until("state","running")
        self.send(kind="pause")
        self.until("state","ready")
        self.send(kind="input",data="echo ONLY-MANUAL\r")
        self.prompt()
        self.send(kind="resume")
        _,data=self.until("history")
        self.assertNotIn("ONLY-MANUAL",str(data))
        self.assertTrue(data["attempts"][1]["truncated"])
        self.assertIn("20000",data["output"][1])

    def test_history_opt_out_and_sensitive(self):
        self.start()
        for command,flag in [("echo PRIVATE",False),("echo $BE_PARAM_token",True)]:
            self.send(kind="submit",record=flag,groups=[dict(name="skip",cwd="~",timeout=2,commands=[command])],bindings=[dict(token="sample")])
            while True:
                event=json.loads(self.child.stdout.readline())
                self.assertNotEqual(event["kind"],"history")
                if event["kind"]=="output":
                    self.send(kind="ack")
                if event["kind"]=="result":
                    self.assertFalse(event["value"]["error"])
                    break

    def test_example(self):
        out, _ = self.start("system")
        self.assertIn("Linux", out)

if __name__ == "__main__":
    unittest.main()
