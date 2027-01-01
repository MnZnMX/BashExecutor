import os
import pty
import select
import unittest
import venv
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
import main
import runner


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory(dir=runner.ROOT)
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name).resolve()
        for obj, key, val in [(runner, "ROOT", root), (main, "DB", root/"commands/groups.json")]:
            p = patch.object(obj, key, val)
            p.start()
            self.addCleanup(p.stop)
        self.g = dict(name="demo", cwd="~/bash_test", timeout=1, commands=["pwd"])

    def run_steps(self, cmds, answers=("y",)):
        with patch("builtins.input", side_effect=answers):
            return runner.execute(dict(self.g, commands=cmds))

    def test_desktop_fields(self):
        g = dict(self.g, mode="always", notes=["", "skip", ""], disabled=[1],
                 commands=['test "$PWD" = "$HOME/bash_test"', 'false "$BE_PARAM_skip"', 'test "$BE_PARAM_port" = 42'],
                 integers=["port"])
        main.save([g])
        with patch("builtins.input", side_effect=["abc","42","y"]):
            self.assertTrue(runner.execute(main.load(main.DB)[0]))
        with self.assertRaises(ValueError):
            runner.execute(dict(g, disabled=[0,1,2]))

    def test_empty_directories(self):
        folders = ["开发", "开发/子目录"]
        main.save([], folders)
        main.save([self.g])
        self.assertEqual(main.library(main.DB), ([self.g], folders))
        backup = next((main.DB.parent/"backups").glob("*.json"))
        self.assertEqual(main.library(backup), ([], folders))

    def test_scheme_preservation(self):
        import json
        g = dict(self.g, id="abc", favorite=True)
        main.save([g])
        schemes = [{"name":"Demo", "steps":[{"id":"abc","split":[]}]}]
        main.DB.write_text(json.dumps(dict(version=2, groups=[g], folders=[], schemes=schemes)))
        main.save([dict(main.load(main.DB)[0], name="renamed")])
        data = json.loads(main.DB.read_text())
        self.assertEqual(data["schemes"], schemes)
        self.assertTrue(data["groups"][0]["favorite"])

    def test_parameter_controls(self):
        from group_model import check_control
        g = dict(self.g,commands=['test "$BE_PARAM_x" = sample'],controls={"x":{"kind":"secret"}})
        with self.assertRaises(ValueError):
            main.save([dict(g,params={"x":"sample"})])
        with patch("getpass.getpass",return_value="sample"), patch("builtins.input",side_effect=["y"]):
            self.assertTrue(runner.execute(g))
        self.assertFalse((runner.ROOT/"logs/output.log").exists())
        for rule,value in [({"kind":"choice","options":["one"]},"two"),({"kind":"file"},"C:/"),({"kind":"bool"},"yes")]:
            with self.assertRaises(ValueError):
                check_control(rule,value)

    def test_folder_backup(self):
        g = dict(self.g, folder="开发/环境", id="local")
        main.save([g])
        main.save([dict(g, name="new")])
        files=list((main.DB.parent/"backups").glob("*.json"))
        self.assertEqual(main.load(files[0]),[g])
        with self.assertRaises(ValueError):
            main.save([dict(g,folder="../x")])
        self.assertEqual(main.load(main.DB)[0]["name"], "new")

    def test_execution(self):
        self.assertTrue(self.run_steps(["pwd", "echo PRIVATE_TEST"]))
        self.assertFalse(self.run_steps(["false | true", "echo BAD"]))
        self.assertFalse(self.run_steps(["exit 124"]))
        self.assertFalse(self.run_steps(["sleep 4", "echo BAD"]))
        data = (runner.ROOT/"logs/run.log").read_text()
        self.assertEqual(len(data.splitlines()), 6)
        self.assertEqual(data.count("timeout"), 2)
        self.assertNotIn("PRIVATE_TEST", data)

    def test_checks(self):
        self.assertFalse(self.run_steps(["sudo --version"], ["y","n"]))
        self.assertFalse(self.run_steps(["echo $NO_VALUE_A $NO_VALUE_B " + "x"*40], ["y","n"]))
        self.assertTrue(self.run_steps(["bash -c true"], ["y","RUN"]))

    def test_shared_state(self):
        self.assertTrue(self.run_steps([
            'first=$BASHPID', 'cd ..', 'export BE_EXPORTED=present',
            'myfn() { test "$BE_EXPORTED" = present; }', 'myfn',
            'test "$PWD" = "$HOME"', 'test "$first" = "$BASHPID"',
            'test -n "$BE_EXPORTED" && test -n "${first}" && true',
            'printenv BE_EXPORTED']))
        self.assertTrue(self.run_steps([
            'test "$PWD" = "$HOME/bash_test"', 'test -z "${BE_EXPORTED-}"',
            'test -z "${first-}"', '! declare -F myfn']))
        self.assertFalse(self.run_steps(['export BE_A=yes BE_B=yes', 'unset BE_B',
            'test -n "$BE_A" && test -n "${BE_B}" && echo checked'], ['y', 'n']))

    def test_activation(self):
        hook = runner.ROOT / "activate.sh"
        hook.write_text('conda() { export CONDA_DEFAULT_ENV="$2" PATH="/demo:$PATH"; }')
        self.assertTrue(self.run_steps([f'source "{hook}"', 'conda activate sample',
            'test "$CONDA_DEFAULT_ENV" = sample', '[[ $PATH == /demo:* ]]'], ['y', 'RUN']))

    def test_real_venv(self):
        directory = runner.ROOT / "venv"
        venv.EnvBuilder(with_pip=False, symlinks=False).create(directory)
        self.assertTrue(self.run_steps([
            f'source "{directory}/bin/activate"',
            f'test "$VIRTUAL_ENV" = "{directory}"',
            '[[ "$PATH" == "$VIRTUAL_ENV/bin:"* ]]',
            'deactivate', 'test -z "${VIRTUAL_ENV-}"'], ['y', 'RUN']))

    def test_retry_session(self):
        self.assertTrue(self.run_steps(['cd ..', 'export BE_TOKEN=ok', 'first=$BASHPID',
            'if [[ -z ${tried-} ]]; then tried=yes; sleep 5; false; fi',
            'test "$first" = "$BASHPID"', 'test "$PWD" = "$HOME"',
            'test "$BE_TOKEN" = ok']))
        self.assertEqual((runner.ROOT/"logs/run.log").read_text().count("timeout"), 1)

    def test_terminal(self):
        pid, fd = pty.fork()
        if not pid:
            path = Path("~/bash_test").expanduser()
            with runner.open_session(path, os.environ) as session:
                with runner.foreground(session.proc):
                    rc = session.attempt('read -rp "Answer? " reply; test "$reply" = yes', 3)
                    timeout = session.attempt("sleep 3", 1)
            if rc == 0 and timeout is None:
                os.write(1, b"Again? ")
                os._exit(0 if input() == "ok" else 2)
            os._exit(1)
        try:
            for prompt, answer in [(b"Answer?", b"yes\n"), (b"Again?", b"ok\n")]:
                output = b""
                while prompt not in output:
                    self.assertTrue(select.select([fd], [], [], 5)[0])
                    output += os.read(fd, 1024)
                os.write(fd, answer)
            self.assertEqual(os.waitpid(pid, 0)[1], 0)
        finally:
            os.close(fd)

    def test_output_log(self):
        self.assertTrue(self.run_steps(["printf 'out%s' put", "printf 'err%s' or >&2"], ["y","RUN"]))
        log = (runner.ROOT/"logs/output.log").read_text()
        self.assertIn("printf 'out%s' put", log)
        self.assertIn("output", log)
        self.assertIn("error", log)

    def test_keep(self):
        pid, fd = pty.fork()
        if not pid:
            try:
                os.environ["TERM"] = "xterm-256color"
                os.environ.pop("NO_COLOR", None)
                if self.run_steps(["false", "echo SHOULD_SKIP"], ["k"]):
                    os._exit(1)
                if self.run_steps(["sudo --version"], ["k", "n"]):
                    os._exit(1)
                cmds = ["cd ..", "export BE_TEST=ready", "first=$BASHPID",
                        'if [[ -z ${tried-} ]]; then tried=yes; sleep 4; fi',
                        'check_be() { echo "$BE_TEST:$PWD:$first:$BASHPID"; }']
                batch = [dict(self.g, commands=cmds[:-1]), dict(self.g, commands=cmds[-1:])]
                with patch("builtins.input", side_effect=["k"]):
                    ok = runner.execute_batch(batch)
                if ok:
                    os.write(1, b"MENU_OK")
                    os._exit(0)
            finally:
                os._exit(1)
        try:
            data = b""
            for marker, answer in [("手动模式".encode(), b"check_be\nbe_menu\n"), (b"MENU_OK", b"")]:
                while marker not in data:
                    self.assertTrue(select.select([fd], [], [], 6)[0], data)
                    try:
                        data += os.read(fd, 4096)
                    except OSError:
                        self.fail(data)
                if answer:
                    os.write(fd, answer)
            self.assertEqual(os.waitpid(pid, 0)[1], 0)
            self.assertIn(b"\x1b[01;32m", data)
            self.assertIn(b"\x1b[01;34m~", data)
            self.assertRegex(data.decode(), rf"ready:{Path.home()}:(\d+):\1")
            self.assertNotIn("ready:", (runner.ROOT/"logs/output.log").read_text())
            self.assertNotIn("SHOULD_SKIP", (runner.ROOT/"logs/output.log").read_text())
        finally:
            os.close(fd)

    def test_group_color(self):
        with patch("terminal_ui.enabled", return_value=True), patch("builtins.print") as out:
            main.show([self.g])
            out.assert_called_once_with("\x1b[1;93m  1  demo  · 1 条 · 1s · ~/bash_test\x1b[0m", flush=False)

    def test_params(self):
        g = dict(self.g, commands=['echo "$BE_PARAM_tag"', 'echo "${BE_PARAM_tag}"',
                                  'test "$BE_PARAM_count" = 5'], params={"count":"5"})
        value = "two words; $(echo injected) ' *"
        with patch("builtins.input", side_effect=["",value,"","y"]) as prompts:
            self.assertTrue(runner.execute(g))
            self.assertEqual(prompts.call_count, 4)
        self.assertEqual((runner.ROOT/"logs/output.log").read_text().count(value), 2)
        self.assertEqual(g["params"], {"count":"5"})
        for params in ({"oops":"x"}, {"tag":4}, []):
            with self.assertRaises(ValueError):
                main.validate([dict(g, params=params)])

    def test_params_edit(self):
        with patch("builtins.input", side_effect=["A","","","","echo $BE_PARAM_x","","p","abc","s"]):
            group = main.edit()
        main.save([group])
        self.assertEqual(main.load(main.DB)[0]["params"], {"x":"abc"})
        with patch("builtins.input", side_effect=["","","","p","-","s"]):
            self.assertNotIn("params", main.edit(group))

    def test_batch_inputs(self):
        a = dict(self.g, commands=['TEST_PARAM_1="$BE_PARAM_1"', 'test "$BE_PARAM_extra" = later'],
                 params={"1":"first"})
        b = dict(self.g, name="B", commands=['export TEST_PARAM_2="${BE_PARAM_2}"',
                 'test "$BE_PARAM_1" = first', 'test "$TEST_PARAM_2" = second'],
                 params={"1":"different","2":"second"})
        with patch("builtins.input", side_effect=["","later","","y"]) as prompts:
            self.assertTrue(runner.execute_batch([a,b]))
        self.assertEqual(prompts.call_count,4)
        self.assertIn("TEST_PARAM_1", prompts.call_args_list[0].args[0])
        self.assertIn("TEST_PARAM_2", prompts.call_args_list[2].args[0])
        self.assertEqual(runner.parameter_labels(["echo $BE_PARAM_3"])["3"], "BE_PARAM_3")
        with patch("builtins.input", side_effect=["","","","p","","","s"]) as edit:
            self.assertEqual(main.edit(b), b)
        self.assertIn("TEST_PARAM_2",edit.call_args_list[4].args[0])

    def test_preview_before_confirmation(self):
        batch = [self.g, dict(self.g, name="next", commands=["echo next", "bash -c true"])]
        with patch("runner.say") as output, patch("runner.open_session") as start:
            def cancel(prompt):
                preview = " ".join(str(call.args) for call in output.call_args_list)
                self.assertLess(preview.index("pwd"), preview.index("echo next"))
                self.assertIn("bash -c true", preview)
                self.assertIn("需 RUN 确认", preview)
                return ""
            with patch("builtins.input", side_effect=cancel) as prompts:
                self.assertFalse(runner.execute_batch(batch))
            prompts.assert_called_once()
            start.assert_not_called()

    def test_later_risk(self):
        batch = [self.g, dict(self.g, commands=["bash -c true"]), dict(self.g, commands=["echo AFTER"])]
        for answer, expected in [("n", False), ("RUN", True)]:
            with patch("builtins.input", side_effect=["y", answer]) as prompts:
                self.assertEqual(runner.execute_batch(batch), expected)
                self.assertEqual(prompts.call_count, 2)
                self.assertIn("RUN", prompts.call_args_list[1].args[0])
            self.assertEqual("echo AFTER" in (runner.ROOT/"logs/output.log").read_text(), expected)

    def test_continue(self):
        first = dict(self.g, commands=['export FIRST_TEST=yes', 'echo "$BE_PARAM_x"'], params={"x":"base"})
        second = dict(self.g, name="B", commands=['echo "${FIRST_TEST:-isolated}"', 'echo "$BE_PARAM_x"'])
        main.save([first,second])
        with patch("builtins.input", side_effect=["1","","y","2","other","y","1 2","new","y","q"]):
            main.run_menu()
        data = (runner.ROOT/"logs/output.log").read_text()
        for value in ("base","isolated","other","new","yes"):
            self.assertIn("\n"+value+"\n",data)
        self.assertEqual(data.count("\nnew\n"), 2)
        self.assertEqual(main.load(main.DB), [first,second])
        with patch("builtins.input", side_effect=["1 2","","","q"]):
            main.run_menu()
        self.assertEqual((runner.ROOT/"logs/output.log").read_text(),data)

    def test_batch_environment(self):
        directory = runner.ROOT / "env"
        venv.EnvBuilder(with_pip=False, symlinks=False).create(directory)
        first = dict(self.g, commands=['cd ..', 'pid=$BASHPID', 'export FROM_FIRST=ok',
            'verify() { test "$FROM_FIRST" = ok; }', f'source "{directory}/bin/activate"'])
        second = dict(self.g, name="next", cwd="/", commands=['verify',
            'test "$pid" = "$BASHPID"', 'test "$PWD" = "$HOME"',
            f'test "$VIRTUAL_ENV" = "{directory}"', 'echo "$BE_PARAM_tag"'])
        value = "x'; echo bad; $(echo bad)"
        with patch("builtins.input", side_effect=[value,"y","RUN"]):
            self.assertTrue(runner.execute_batch([first, second]))
        self.assertIn(value, (runner.ROOT/"logs/output.log").read_text())
        self.assertTrue(self.run_steps(['test -z "$FROM_FIRST"', 'test "$PWD" = "$HOME/bash_test"']))
        with patch("builtins.input", side_effect=[value,"y"]):
            self.assertFalse(runner.execute_batch([dict(first, commands=["false"]), second]))

    def test_menu(self):
        def menu(*answers):
            with patch("builtins.input", side_effect=answers):
                main.menu()
        file = str(runner.ROOT/"export.json")
        menu("a","Z","","","","pwd","","s")
        menu("c","1","A")
        menu("o")
        self.assertEqual(main.load(main.DB)[0]["name"],"A")
        menu("m","1","2")
        menu("e","1","B","","","e","1","true","s")
        menu("f","true","")
        menu("x","1",file)
        menu("d","1","y")
        menu("i",file,"y")
        self.assertEqual(main.load(main.DB)[1]["commands"],["true"])


if __name__ == "__main__":
    unittest.main()
