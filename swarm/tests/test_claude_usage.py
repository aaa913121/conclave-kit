"""Regression tests for Claude status lines sharing one home directory."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


SWARM = Path(__file__).resolve().parents[1]


class ClaudeUsageTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        env = patch.dict(os.environ, HOME=home.name, CONCLAVE_CONFIG=home.name,
                         HC_TERMINAL_ID="", CONCLAVE_CLAUDE_TERMINAL="")
        env.start()
        self.addCleanup(env.stop)
        self.claude = runpy.run_path(str(SWARM / "usage"))["claude"]
        self.reset = int(time.time()) + 3600

    def draw(self, terminal, percent):
        limits = {} if percent is None else {
            "seven_day": {"used_percentage": percent, "resets_at": self.reset}}
        subprocess.run([sys.executable, str(SWARM / "statusline-tap")],
                       input=json.dumps({"rate_limits": limits}), text=True,
                       env=dict(os.environ, HC_TERMINAL_ID=terminal),
                       check=True, capture_output=True)

    def windows(self, terminal):
        with patch.dict(os.environ, CONCLAVE_CLAUDE_TERMINAL=terminal):
            return self.claude(time.time())["windows"]

    def test_other_member_redraw_cannot_overwrite_pm(self):
        self.draw("t1", 97)
        self.draw("t2", 88)
        self.assertEqual(self.windows("t1"), [
            {"label": "週", "pct": 97, "resets_at": self.reset, "level": "depleted"}])
        self.assertEqual(self.windows("t2")[0]["pct"], 88)
        self.assertEqual(self.windows("")[0]["pct"], 88)

    def test_missing_or_empty_pm_does_not_inherit_other_usage(self):
        self.draw("t2", 88)
        self.assertEqual(self.windows("t1"), [])
        self.draw("t1", 0)
        self.assertEqual(self.windows("t1")[0]["pct"], 0)
        self.draw("t1", None)
        self.assertEqual(self.windows("t1"), [])
        self.assertEqual(self.windows("../t2"), [])
