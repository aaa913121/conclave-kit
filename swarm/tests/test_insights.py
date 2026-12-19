import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import agent_route as route  # noqa: E402

sys.path.pop(0)


class Flow(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, str(HERE))
        self.addCleanup(sys.path.remove, str(HERE))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.board = dict(posts=[], members={"dev": {"agent": "claude"}})
        self.main = runpy.run_path(str(HERE / "swarm"))["main"]
        self.g = self.main.__globals__
        for m in [
            patch.dict(
                os.environ,
                HOME=tmp.name,
                CONCLAVE_CONFIG=tmp.name,
                CONCLAVE_INSIGHTS="1",
            ),
            patch.dict(
                self.g,
                CONFIG=self.root,
                Core=Mock(),
                update=lambda c, f: (self.board, f(self.board)),
                deliver=lambda b, p: {"dev": "sent"},
            ),
            patch.object(
                route,
                "quotas",
                return_value={
                    a: [dict(left=60, reset=0, window="week")] for a in route.DIRECT
                },
            ),
            patch.object(route.shutil, "which", return_value="cli"),
        ]:
            m.start()
            self.addCleanup(m.stop)

    def cli(self, *argv):
        buf = io.StringIO()
        with (
            patch.object(sys, "argv", ["swarm", *argv]),
            contextlib.redirect_stdout(buf),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            self.main()
        return buf.getvalue().strip()

    def summary(self):
        return json.loads(self.cli("insights", "--json"))

    def test_board(self):
        self.cli("task", "secret-title", "--role", "code")
        self.g["do_post"](None, "@dev secret-message", sender="pm")
        self.cli(
            "task",
            "--done",
            "1",
            "--actual",
            "claude",
            "--qa",
            "pass",
            "--review",
            "codex",
            "--rating",
            "5",
            "--tokens",
            "100",
        )
        self.cli("task", "--done", "1")
        d = self.summary()
        self.assertEqual(d["counts"]["adopted"], 1)
        self.assertEqual(d["counts"]["recipients"], 1)
        self.assertEqual(d["agents"][0]["first_pass"], 1)
        self.assertEqual(d["agents"][0]["tokens"], 100)
        self.assertEqual(d["decisions"][0]["review"], "independent")
        self.assertNotIn("secret", next(route.ROOT.glob("*.json")).read_text())

    def test_close_and_clear(self):
        self.cli("task", "old")
        self.g["do_post"](None, "[done]", sender="pm")
        self.cli("task", "new")
        d = self.summary()
        self.assertEqual(d["counts"]["unassessed"], 1)
        self.assertEqual(d["agents"], [])
        with self.assertRaises(SystemExit):
            self.cli("insights", "--clear-closed")
        self.cli("insights", "--clear-closed", "--yes")
        self.assertEqual(self.summary()["counts"]["tasks"], 1)

    def test_manual_orca(self):
        with patch.object(
            route, "inventory", return_value=(["antigravity", "codex"], 0)
        ):
            key = json.loads(
                self.cli("route", "begin", "tests", "--backend", "orca", "--json")
            )["id"]
            self.cli("route", "fail", key, "agy", "quota", "--dispatch", "private-id")
            self.cli("route", "done", key, "codex", "pass", "--usd", "0.2")
        d = self.summary()
        self.assertEqual(d["counts"]["switched"], 1)
        self.assertEqual(d["failures"]["quota"], 1)
        self.assertNotIn("private-id", json.dumps(d))
        self.assertEqual(d["decisions"][0]["rework"], 1)

    def test_threshold(self):
        for i in range(5):
            key = json.loads(self.cli("route", "begin", "review", "--json"))["id"]
            self.cli("route", "done", key, "claude", "failed")
            plan = json.loads(self.cli("route", "recommend", "review", "--json"))[
                "plan"
            ]
            self.assertEqual(plan, ["claude" if i < 4 else "codex"])
        self.assertEqual(
            json.loads(self.cli("route", "recommend", "review", "large", "--json"))[
                "plan"
            ][0],
            "claude",
        )

    def test_off(self):
        with patch.dict(os.environ, CONCLAVE_INSIGHTS="0"):
            self.cli("task", "secret")
            self.assertFalse(self.summary()["agents"])
            self.assertNotIn("observation", self.board["tasks"][0])

    def test_exec(self):
        with (
            patch.dict(self.g, project_root=lambda cwd: self.root),
            patch.object(sys.stdin, "isatty", return_value=True),
            patch.object(sys.stdout, "isatty", return_value=True),
            patch.object(os, "chdir") as cd,
            patch.object(os, "execvp") as launch,
        ):
            with patch.object(
                sys, "argv", ["swarm", "resume", "session-abc", "--agent", "codex"]
            ):
                self.main()
            cd.assert_called_once_with(self.root.resolve())
            launch.assert_called_once_with("codex", ["codex", "resume", "session-abc"])

    def test_resume(self):
        with patch.dict(self.g, project_root=lambda cwd: self.root):
            key = self.cli(
                "checkpoint", "abc-123", "--agent", "codex", "--note", "brief"
            )
            for id in (key, "abc-123"):
                self.assertEqual(
                    json.loads(self.cli("resume", id, "--here"))["note"], "brief"
                )
            self.assertNotIn("brief", self.cli("resume", "--list"))
            for agent, flag in (
                ("codex", "resume"),
                ("claude", "--resume"),
                ("agy", "--conversation"),
            ):
                self.assertEqual(
                    self.cli("resume", "abc-123", "--agent", agent, "--dry-run"),
                    agent + " " + flag + " abc-123",
                )
            for bad in ("../../bad", "--last", "bad;id", "missing"):
                with self.assertRaises(SystemExit):
                    self.cli("resume", bad, "--here")
        with (
            patch.dict(self.g, project_root=lambda cwd: self.root / "other"),
            self.assertRaises(SystemExit),
        ):
            self.cli("resume", key, "--here")
