import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "session-budget"


class Budget(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.log = self.dir / "rollout-abc.jsonl"
        self.state = self.dir / "state.json"

    def write(self, tokens):
        rows = [{"timestamp": "2026-01-01T00:00:00Z", "type": "session_meta", "payload": {}},
                {"timestamp": "2026-01-01T00:01:00Z", "type": "event_msg", "payload": {
                    "type": "token_count", "info": {"total_token_usage": {"total_tokens": tokens}}}}]
        self.log.write_text("\n".join(json.dumps(r) for r in rows) + "\n")

    def run_hook(self, payload, **env):
        e = {**os.environ, "CONCLAVE_LANG": "zh-TW", "SESSION_BUDGET_STATE": str(self.state),
             "SESSION_BUDGET_HOURS": "100000", "CODEX_HOME": str(self.dir), **env}
        r = subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True,
                           text=True, env=e)
        self.assertEqual(r.returncode, 0)
        return r.stdout

    def test_thresholds(self):
        payload = {"transcript_path": str(self.log)}
        self.write(5_000_000)
        self.assertEqual(self.run_hook(payload, SESSION_BUDGET_MTOKENS="10,20"), "")
        self.write(12_000_000)
        out = json.loads(self.run_hook(payload, SESSION_BUDGET_MTOKENS="10,20"))
        self.assertIn("[session-budget]", out["hookSpecificOutput"]["additionalContext"])
        self.assertEqual(self.run_hook(payload, SESSION_BUDGET_MTOKENS="10,20"), "")  # announced once
        self.write(25_000_000)
        self.assertIn("session-budget", self.run_hook(payload, SESSION_BUDGET_MTOKENS="10,20"))  # next stage

    def test_session_id_lookup_and_junk(self):
        self.write(50_000_000)
        out = self.run_hook({"session_id": "abc"}, SESSION_BUDGET_MTOKENS="10")
        self.assertEqual(out, "")  # logs are searched under CODEX_HOME/sessions only
        (self.dir / "sessions").mkdir()
        self.log.rename(self.dir / "sessions/rollout-abc.jsonl")
        self.assertIn("session-budget", self.run_hook({"session_id": "abc"}, SESSION_BUDGET_MTOKENS="10"))
        self.assertEqual(self.run_hook({}), "")
        self.assertEqual(self.run_hook({"session_id": "../x"}), "")


if __name__ == "__main__":
    unittest.main()
