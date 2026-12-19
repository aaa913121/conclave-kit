import argparse
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import agent_route as route

sys.path.pop(0)


class Routes(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.config = Path(temp.name)
        self.quota = {a: [dict(window="week", left=64, reset=0)] for a in route.DIRECT}
        self.ids = [
            "codex",
            "claude",
            "antigravity",
            "gemini",
            "sample",
            "second",
            "other",
        ]
        for m in [
            patch.dict(os.environ, CONCLAVE_CONFIG=temp.name),
            patch.object(route, "inventory", side_effect=lambda refresh: (self.ids, 0)),
            patch.object(route.shutil, "which", return_value="cli"),
            patch.object(route, "quotas", return_value=self.quota),
        ]:
            m.start()
            self.addCleanup(m.stop)
        path = self.config / "route"
        path.mkdir()
        profile = dict(
            enabled=True,
            roles=["docs", "code", "review"],
            model="example/free",
            cost="free",
        )
        (path / "pool.json").write_text(
            json.dumps(
                dict(
                    sample=profile, second=profile, other=dict(profile, cost="unknown")
                )
            )
        )

    def call(self, *args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
            route.main([*args, "--json"], self.config)
        return json.loads(buf.getvalue())

    def test_backend_policies(self):
        self.assertEqual(
            self.call("recommend", "code", "large")["plan"], ["claude", "codex"]
        )
        orca = self.call("recommend", "code", "large", "--backend", "orca")
        self.assertEqual(orca["plan"], ["codex", "agy"])
        self.assertEqual(orca["rows"]["agy"]["provider"], "antigravity")
        self.assertNotIn("claude", orca["eligible"])

    def test_unknown_and_reserve(self):
        for left in (19, 5):
            self.quota["codex"][0]["left"] = left
            self.assertEqual(
                self.call("recommend", "code", "--backend", "orca")["plan"], []
            )
            plan = self.call("recommend", "code", "critical", "--backend", "orca")[
                "plan"
            ]
            self.assertEqual(bool(plan), left > 5)
        self.quota["codex"] = []
        self.assertEqual(
            self.call("recommend", "code", "--backend", "orca")["missing"], 1
        )

    def test_public_gate(self):
        for role, size in [
            ("architecture", "small"),
            ("code", "normal"),
            ("docs", "large"),
        ]:
            self.assertNotIn(
                "sample",
                self.call("recommend", role, size, "--backend", "orca", "--public")[
                    "eligible"
                ],
            )
        self.assertNotIn(
            "sample", self.call("recommend", "docs", "--backend", "orca")["eligible"]
        )
        d = self.call("recommend", "docs", "--backend", "orca", "--public")
        self.assertEqual(d["plan"], ["sample"])
        self.assertNotIn("other", d["eligible"])
        self.assertEqual(list(route.ROOT.glob("*.json")), [])

    def test_no_orca(self):
        self.ids.clear()
        self.assertFalse(
            self.call("recommend", "docs", "--backend", "orca", "--public")["eligible"]
        )

    def test_record(self):
        task = self.call("begin", "docs", "--backend", "orca", "--public")["id"]
        with self.assertRaises(SystemExit):
            self.call("done", task, "sample", "pass")
        d = self.call("fail", task, "sample", "quota", "--dispatch", "ctx_1")
        self.assertEqual(d["next"], "second")
        self.assertEqual(
            self.call("recommend", "docs", "--backend", "orca", "--public")["rows"][
                "sample"
            ]["reason"],
            "冷卻中",
        )
        with self.assertRaises(SystemExit):
            self.call("done", task, "second", "pass", "--dispatch", "ctx_1")
        d = self.call("done", task, "second", "pass", "--dispatch", "ctx_2", "--rework")
        self.assertIn("closed", d)
        with self.assertRaises(SystemExit):
            self.call("done", task, "codex", "pass")
        self.assertEqual(len(self.call("stats")["stats"]), 2)
        body = {
            "ok": True,
            "result": {
                "workers": [
                    dict(dispatchId="ctx_2", dispatchStatus="succeeded", private="no")
                ]
            },
        }
        with patch.object(
            subprocess, "run", return_value=argparse.Namespace(stdout=json.dumps(body))
        ):
            v = self.call("verify", task)["verification"]
            self.assertIsNone(v["ctx_1"])
            self.assertNotIn("private", v["ctx_2"])

    def test_model_change_no_paid_fallback(self):
        task = self.call("begin", "docs", "--backend", "orca", "--public")["id"]
        (self.config / "route/pool.json").write_text("{}")
        self.assertIsNone(
            self.call("fail", task, "sample", "quality", "--dispatch", "ctx_3")["next"]
        )

    def test_project_isolation(self):
        task = self.call("begin", "code")["id"]
        with (
            patch.object(Path, "cwd", return_value=self.config),
            self.assertRaises(SystemExit),
        ):
            self.call("show", task)
        with self.assertRaises(SystemExit):
            self.call("show", "../../x")

    def test_cli(self):
        result = subprocess.run(
            [
                sys.executable,
                str(HERE / "swarm"),
                "route",
                "recommend",
                "docs",
                "--json",
            ],
            env=dict(os.environ, HOME=str(self.config)),
            capture_output=True,
            check=True,
        )
        self.assertEqual(json.loads(result.stdout)["schema"], "conclave.route/1")


if __name__ == "__main__":
    unittest.main()
