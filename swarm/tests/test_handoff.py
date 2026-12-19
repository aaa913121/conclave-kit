import contextlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import handoff as h  # noqa: E402

sys.path.pop(0)


class Handoff(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.folder = h.folder_for(self.root, self.root)
        self.key = h.save_note(self.folder, "private summary")
        self.commands = []
        self.left = 0.75
        self.host = "local"
        self.reply = {
            "outcome": {"handle": "chat-1"},
            "prompt": {"outcome": "journaled"},
        }
        self.launch = ["agy", self.key, "--model", "gemini-test"]
        for m in (
            patch.dict(
                os.environ, CONCLAVE_CONFIG=tmp.name, ORCA_TERMINAL_HANDLE="mock"
            ),
            patch.object(h, "run", side_effect=self.fake),
        ):
            m.start()
            self.addCleanup(m.stop)

    def fake(self, cmd, cwd, timeout=20):
        self.commands.append(cmd)
        if cmd[0] == "agy":
            return {
                "command": {
                    "data": {
                        "groups": [
                            {
                                "name": "Gemini Models",
                                "buckets": [{"remaining_fraction": self.left}],
                            }
                        ]
                    }
                }
            }
        self.assertEqual(cmd[-3:], ["--environment", "local", "--json"])
        action = cmd[2]
        if action == "current":
            r = dict(
                worktree=dict(
                    id="work",
                    path=str(self.root),
                    hostId=self.host,
                    environment={"id": "local"},
                )
            )
        elif action == "installed":
            r = dict(agents=[dict(id="antigravity"), dict(id="codex")])
        elif action == "models":
            r = dict(models=[dict(id="gemini-test"), dict(id="gpt-test")])
        elif action == "launch":
            if callable(self.reply):
                r = self.reply()
            else:
                r = self.reply
        else:
            self.fail(action)
        return dict(ok=True, result=r)

    def cli(self, *argv):
        stream = io.StringIO()
        with (
            contextlib.redirect_stdout(stream),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            h.main(argv, self.root, self.root)
        return json.loads(stream.getvalue())

    def ticket(self):
        return re.search(
            "--ticket ([a-f0-9]+)",
            self.commands[-1][self.commands[-1].index("--prompt") + 1],
        )[1]

    def test_delivery_and_acceptance(self):
        d = self.cli(*self.launch)
        self.assertEqual(d["status"], "delivered")
        self.assertNotIn("private summary", str(self.commands))
        self.assertIn("antigravity", self.commands[-1])
        ticket = self.ticket()
        with self.assertRaises(SystemExit):
            self.cli("accept", self.key, "--ticket", "fake")
        self.assertEqual(
            self.cli("accept", self.key, "--ticket", ticket)["note"], "private summary"
        )
        self.assertEqual(self.cli("status", self.key)["status"], "accepted")
        for args in (self.launch, ["accept", self.key, "--ticket", ticket]):
            with self.assertRaises(SystemExit):
                self.cli(*args)
        self.assertEqual(sum("launch" in c for c in self.commands), 1)

    def test_early_receipt(self):
        def accept():
            self.cli("accept", self.key, "--ticket", self.ticket())
            return {
                "launch": {
                    "outcome": {"handle": "term_1"},
                    "prompt": {"outcome": "handed-to-terminal"},
                }
            }

        self.reply = accept
        d = self.cli(*self.launch)
        self.assertEqual((d["status"], d["handle"]), ("accepted", "term_1"))

    def test_changed_note(self):
        self.cli(*self.launch)
        p = self.folder / (self.key + ".json")
        p.write_text(p.read_text().replace("private", "altered"))
        with self.assertRaises(SystemExit):
            self.cli("accept", self.key, "--ticket", self.ticket())

    def test_no_relaunch_after_unknown(self):
        self.reply = {"outcome": {"handle": "term_1"}}
        for _ in range(2):
            with self.assertRaises(SystemExit):
                self.cli(*self.launch)
        self.assertEqual(sum("launch" in c for c in self.commands), 1)

    def test_preview(self):
        self.assertEqual(
            self.cli("agy", "--model", "gemini-test", "--dry-run")["left"], 75
        )
        self.assertFalse((self.folder / "transfers").exists())
        self.assertFalse(any("launch" in c for c in self.commands))

    def test_denied(self):
        for cmd in (["agy", "../bad"], ["agy", self.key, "--model", "gpt-test"]):
            with self.assertRaises(SystemExit):
                self.cli(*cmd)
        self.left = 0.12
        with self.assertRaises(SystemExit):
            self.cli(*self.launch)
        self.host = "remote"
        self.left = 1
        with self.assertRaises(SystemExit):
            self.cli(*self.launch)
        self.assertFalse(any("launch" in c for c in self.commands))

    def test_codex_stdin(self):
        with (
            patch.object(h.route, "quotas", return_value={"codex": [{"left": 50}]}),
            patch.object(sys, "stdin", io.StringIO("next steps")),
        ):
            row = self.cli("codex", "--model", "gpt-test")
        self.assertEqual(row["agent"], "codex")
        self.assertEqual(h.checkpoint(self.folder, row["key"]), "next steps")

    def test_timeout(self):
        def timeout():
            raise RuntimeError("timeout")

        self.reply = timeout
        with self.assertRaises(SystemExit):
            self.cli(*self.launch)
        self.assertEqual(
            self.cli("accept", self.key, "--ticket", self.ticket())["status"],
            "accepted",
        )

    def test_auto_surface(self):
        cases = [
            ({}, "terminal"),
            ({"SSH_CONNECTION": "x"}, "tmux"),
            ({"TMUX": "x"}, "tmux"),
            ({"SSH_TTY": "x", "HC_TERMINAL_ID": "t3"}, "herdr"),
            ({"ORCA_TERMINAL_HANDLE": "a", "SSH_TTY": "x"}, "orca"),
        ]
        for env, want in cases:
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(h.local.shutil, "which", return_value="/tools/tmux"),
            ):
                self.assertEqual(h.local.detect(), want)
        with (
            patch.dict(os.environ, {"SSH_TTY": "x"}, clear=True),
            patch.object(h.local.shutil, "which", return_value=None),
        ):
            self.assertEqual(h.local.detect(), "terminal")

    def test_tmux_handoff_and_list(self):
        def output(cmd, root):
            if cmd[1] == "-V":
                return "tmux 3.8a"
            if cmd[1] == "models":
                return "gemini-test\tDisplay name"
            self.assertIn("new-session", cmd)
            self.assertIn("swarm-" + self.key, cmd)
            self.assertIn("--prompt-interactive", cmd)
            self.assertNotIn("private summary", str(cmd))
            self.assertIn("--model", cmd)
            return ""

        with (
            patch.object(h.local, "require", side_effect=lambda name: "/tools/" + name),
            patch.object(h.local, "output", side_effect=output),
        ):
            args = [*self.launch, "--via", "tmux"]
            self.assertEqual(self.cli(*args, "--dry-run")["via"], "tmux")
            row = self.cli(*args)
        self.assertEqual(row["handle"], "swarm-" + self.key)
        self.assertEqual(row["status"], "delivered")
        self.assertEqual(row["attach"], "swarm handoff attach " + self.key)
        entries = self.cli("list")["transfers"]
        self.assertEqual(entries[0]["via"], "tmux")
        self.assertNotIn("ticket", str(entries))
        self.assertNotIn("summary", str(entries))
        with self.assertRaises(SystemExit):
            self.cli(*self.launch)

    def test_explicit_missing_tmux_no_fallback(self):
        with (
            patch.object(h.local.shutil, "which", return_value=None),
            self.assertRaises(SystemExit),
        ):
            self.cli(*self.launch, "--via", "tmux")
        self.assertFalse(self.commands)

    def test_terminal_needs_tty(self):
        with (
            patch.object(h.local, "require", return_value="/mock"),
            patch.object(sys.stdin, "isatty", return_value=False),
            self.assertRaises(SystemExit),
        ):
            self.cli(*self.launch, "--via", "terminal")
        self.assertFalse(self.commands)

    def test_herdr(self):
        def runner(cmd, root, timeout=20):
            if cmd[0] == "agy":
                return self.fake(cmd, root)
            if cmd[1] == "server":
                return dict(pid=123)
            self.assertEqual(cmd[:2], ["/tools/hc", "run"])
            self.assertIn("--outlive-parent", cmd)
            self.assertIn("--cwd", cmd)
            self.assertIn(str(self.root), cmd)
            self.assertNotIn("private summary", str(cmd))
            return {"address": "t13"}

        with (
            patch.object(h.local, "require", side_effect=lambda name: "/tools/" + name),
            patch.object(h.local, "models", return_value=["gemini-test"]),
            patch.object(h, "run", side_effect=runner),
        ):
            state = self.cli(*self.launch, "--via", "herdr")
            self.assertEqual(state["handle"], "t13")
            self.assertEqual(state["via"], "herdr")

    def test_attach_only_existing_session(self):
        with (
            patch.object(sys.stdin, "isatty", return_value=True),
            patch.object(sys.stdout, "isatty", return_value=True),
            patch.object(h.local, "require", side_effect=lambda n: n),
            patch.object(os, "execv") as launch,
            patch.dict(os.environ, {}, clear=True),
        ):
            h.local.attach({"via": "tmux", "handle": "swarm-" + self.key}, self.key)
            launch.assert_called_with(
                "tmux", ["tmux", "attach-session", "-t", "=swarm-" + self.key]
            )
            with patch.dict(os.environ, TMUX="existing"):
                h.local.attach({"via": "tmux", "handle": "swarm-" + self.key}, self.key)
                launch.assert_called_with(
                    "tmux", ["tmux", "switch-client", "-t", "=swarm-" + self.key]
                )
            h.local.attach({"via": "herdr", "handle": "t13"}, self.key)
            launch.assert_called_with("hc", ["hc", "attach", "t13"])
            for row in (
                {"via": "tmux", "handle": "other"},
                {"via": "terminal"},
                {"via": "herdr", "handle": "--bad"},
                {},
            ):
                with self.assertRaises(RuntimeError):
                    h.local.attach(row, self.key)

    def test_codex_local_catalog(self):
        (self.root / "models_cache.json").write_text(
            json.dumps(
                {
                    "models": [
                        dict(slug="gpt-test", visibility="list"),
                        dict(slug="hidden", visibility="hide"),
                    ]
                }
            )
        )
        with (
            patch.dict(os.environ, CODEX_HOME=str(self.root)),
            patch.object(h.local, "require", return_value="codex"),
            patch.object(h.route, "quotas", return_value={"codex": [{"left": 75}]}),
        ):
            self.assertEqual(
                self.cli(
                    "codex", "--via", "terminal", "--model", "gpt-test", "--dry-run"
                )["via"],
                "terminal",
            )
            with self.assertRaises(SystemExit):
                self.cli("codex", "--via", "terminal", "--model", "hidden", "--dry-run")
