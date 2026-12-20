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
        (self.dir / "sessions").mkdir()
        self.log = self.dir / "sessions/rollout-abc.jsonl"
        self.state = self.dir / "state.json"

    def write(self, tokens):
        rows = [{"timestamp": "2026-01-01T00:00:00Z", "type": "session_meta", "payload": {}},
                {"timestamp": "2026-01-01T00:01:00Z", "type": "event_msg", "payload": {
                    "type": "token_count", "info": {"total_token_usage": {"total_tokens": tokens}}}}]
        self.log.write_text("\n".join(json.dumps(r) for r in rows) + "\n")

    def run_hook(self, payload, host="codex", **env):
        e = {**os.environ, "HOME": str(self.dir), "CONCLAVE_LANG": "zh-TW", "SESSION_BUDGET_STATE": str(self.state),
             "SESSION_BUDGET_HOURS": "100000", "CODEX_HOME": str(self.dir), **env}
        r = subprocess.run([sys.executable, str(SCRIPT), host], input=json.dumps(payload), capture_output=True,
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
        self.assertIn("session-budget", self.run_hook({"session_id": "abc"}, SESSION_BUDGET_MTOKENS="10"))
        self.assertEqual(self.run_hook({}), "")
        self.assertEqual(self.run_hook({"session_id": "../x"}), "")
        outside = self.dir / "other.jsonl"
        outside.write_text(self.log.read_text())  # transcript paths outside the agents' folders are ignored
        self.assertEqual(self.run_hook({"transcript_path": str(outside)}, SESSION_BUDGET_MTOKENS="10"), "")

    def test_claude_dedupes_streamed_replies(self):
        log = self.dir / ".claude/projects/p/s.jsonl"
        log.parent.mkdir(parents=True)
        use = {"input_tokens": 2, "cache_creation_input_tokens": 3_000_000, "cache_read_input_tokens": 5_000_000,
               "output_tokens": 1_000_000}
        rows = [{"type": "user", "timestamp": "2026-01-01T00:00:00Z"},
                {"type": "assistant", "uuid": "a", "message": {"id": "m1", "usage": use}},
                {"type": "assistant", "uuid": "b", "message": {"id": "m1", "usage": use}}]  # same reply twice
        log.write_text("\n".join(json.dumps(r) for r in rows))
        out = json.loads(self.run_hook({"transcript_path": str(log)}, "claude", SESSION_BUDGET_MTOKENS="8,20"))
        hook = out["hookSpecificOutput"]
        self.assertEqual(hook["hookEventName"], "UserPromptSubmit")
        self.assertIn("約 9M", hook["additionalContext"])  # 9M once, not 18M

    def test_gemini_chat_file_and_roots(self):
        chat = self.dir / ".gemini/tmp/x/chats/c.json"
        chat.parent.mkdir(parents=True)
        chat.write_text(json.dumps({"startTime": "2026-01-01T00:00:00Z", "messages": [
            {"type": "user"}, {"type": "gemini", "id": "1", "tokens": {"total": 6_000_000}},
            {"type": "gemini", "id": "2", "tokens": {"total": 7_000_000}}]}))
        out = json.loads(self.run_hook({"transcript_path": str(chat)}, "gemini", SESSION_BUDGET_MTOKENS="10"))
        self.assertNotIn("hookEventName", out["hookSpecificOutput"])
        self.assertIn("約 13M", out["hookSpecificOutput"]["additionalContext"])
        outside = self.dir / "elsewhere.json"
        outside.write_text(chat.read_text())
        self.assertEqual(self.run_hook({"transcript_path": str(outside)}, "gemini", SESSION_BUDGET_MTOKENS="1"), "")

    def test_agy_steps(self):
        log = self.dir / ".gemini/antigravity-cli/brain/c/.system_generated/logs/transcript.jsonl"
        log.parent.mkdir(parents=True)
        step = {"created_at": "2026-01-01T00:00:00Z", "input_tokens": 1_000_000, "cache_read_tokens": 4_000_000,
                "output_tokens": 1_000_000}
        rows = [{"step_index": 1, **step}, {"step_index": 1, **step}, {"step_index": 2, **step},
                {"step_index": 3, "type": "USER_INPUT", "created_at": "2026-01-01T00:00:00Z"}]
        log.write_text("\n".join(json.dumps(r) for r in rows))
        out = json.loads(self.run_hook({"transcriptPath": str(log)}, "agy", SESSION_BUDGET_MTOKENS="10"))
        msg = out["injectSteps"][0]["systemMessage"]["systemMessage"]
        self.assertIn("約 12M", msg)  # two distinct steps, repeated record counted once
        two = {"transcriptPath": str(log), "conversationId": "one"}
        self.assertIn("injectSteps", self.run_hook(two, "agy", SESSION_BUDGET_MTOKENS="10"))
        self.assertEqual(self.run_hook(two, "agy", SESSION_BUDGET_MTOKENS="10"), "")
        two["conversationId"] = "two"  # same file name, other conversation: its own stage
        self.assertIn("injectSteps", self.run_hook(two, "agy", SESSION_BUDGET_MTOKENS="10"))

    def test_report_matches_logs_by_working_folder(self):
        cwd = "/work/game"
        old = self.dir / "sessions/2026/01/01/rollout-old.jsonl"
        new = self.dir / "sessions/2026/01/02/rollout-new.jsonl"
        for f, tokens, folder in ((old, 1_000_000, cwd), (new, 45_000_000, cwd)):
            f.parent.mkdir(parents=True)
            f.write_text(json.dumps({"timestamp": "2026-01-01T00:00:00Z", "type": "session_meta",
                                     "payload": {"cwd": folder}}) + "\n" + json.dumps({"payload": {
                "type": "token_count", "info": {"total_token_usage": {"total_tokens": tokens}}}}) + "\n")
        os.utime(old, (1, 1))
        other = self.dir / "sessions/2026/01/03/rollout-other.jsonl"
        other.parent.mkdir(parents=True)
        other.write_text(json.dumps({"type": "session_meta", "payload": {"cwd": "/work/else"}}) + "\n")
        env = {**os.environ, "HOME": str(self.dir), "CODEX_HOME": str(self.dir), "CONCLAVE_LANG": "zh-TW",
               "SESSION_BUDGET_HOURS": "100000", "SESSION_BUDGET_MTOKENS": "30,60"}
        ask = [{"agent": "codex", "cwd": cwd}, {"agent": "codex", "cwd": "/nowhere"}, {"agent": "agy", "cwd": cwd}]
        r = subprocess.run([sys.executable, str(SCRIPT), "--report", json.dumps(ask)], capture_output=True,
                           text=True, env=env)
        rows = json.loads(r.stdout)
        self.assertEqual(rows[0]["tokens"], 45_000_000)  # the newest matching log, not the old one
        self.assertEqual(rows[0]["stage"], 1)
        self.assertIsNone(rows[1]["tokens"])
        self.assertIsNone(rows[2]["tokens"])  # agy transcripts do not record a folder


if __name__ == "__main__":
    unittest.main()
