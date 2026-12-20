"""Global agent-route: persistent records, migration from the old temp directory, history JSON."""
import json
import os
import runpy
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "agent-route"


class GlobalRouteTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.state = self.base / "state"
        self.state.mkdir()
        env = patch.dict(os.environ, AGENT_ROUTE_STATE=str(self.state))
        env.start()
        self.addCleanup(env.stop)
        self.mod = runpy.run_path(str(SCRIPT), run_name="agent_route_global")

    def write(self, name, data, mtime=None):
        path = self.state / name
        path.write_text(json.dumps(data))
        if mtime:
            os.utime(path, (mtime, mtime))
        return path

    def task(self, key, ts, **extra):
        data = dict(id=key, ts=int(ts), host="claude", role="code", size="normal",
                    project="demo", source="hook", plan=["claude"], candidates=[], models={})
        data.update(extra)
        return self.write(key + ".json", data)

    def test_third_pool_is_agy_with_gemini_models_quota(self):
        self.assertEqual(self.mod["NAMES"], ("codex", "claude", "agy"))
        for pool in self.mod["ROLES"].values():
            self.assertEqual(sorted(pool.split()), sorted(self.mod["NAMES"]))
        now = time.time()
        reset = "2026-12-23T10:58:00Z"
        data = {"groups": [
            {"name": "Gemini Models", "buckets": [
                {"window": "weekly", "remaining_fraction": 0.25, "reset_time": reset},
                {"window": "5h", "remaining_fraction": 1, "reset_time": None},
                {"window": "weekly", "remaining_fraction": 0.9, "disabled": True}]},
            {"name": "Claude and GPT models", "buckets": [{"window": "weekly", "remaining_fraction": 0.1}]}]}
        fake = {"agy_newest": lambda: (data, now), "to_epoch": lambda v: 4_000_000_000 if v else None}
        quota = self.mod["quota"]
        with patch.dict(quota.__globals__, {"runpy": type("R", (), {"run_path": staticmethod(lambda *_: fake)}),
                                            "shutil": type("S", (), {"which": staticmethod(lambda n: "/x/" + n)})}):
            got = quota("agy", now)
            stale = {"agy_newest": lambda: (data, now - 7200), "to_epoch": fake["to_epoch"]}
            with patch.dict(quota.__globals__, {"runpy": type("R", (), {"run_path": staticmethod(lambda *_: stale)})}):
                self.assertEqual(quota("agy", now)["windows"], [])  # older than 30 minutes is unknown
        self.assertEqual(got["windows"], [["seven_day", 25.0, 4_000_000_000], ["five_hour", 100.0, None]])
        self.assertTrue(got["available"])

    def test_default_root_is_persistent(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AGENT_ROUTE_STATE", None)
            mod = runpy.run_path(str(SCRIPT), run_name="agent_route_global")
        self.assertEqual(mod["ROOT"], Path.home() / ".local/state/agent-route")

    def test_records_merge_done_and_fail(self):
        now = time.time()
        self.task("aaaaaaaaaaaa", now - 60, candidates=["kilo"], models={"kilo": "m1"})
        self.write("aaaaaaaaaaaa.kilo.fail", dict(agent="kilo", model="m1", reason="quota",
                                                  dispatch="ctx_1", at=now - 30))
        self.write("aaaaaaaaaaaa.done", dict(actual="codex", qa="pass", review="self",
                                             rework=False, dispatch=["ctx_2"]))
        self.task("bbbbbbbbbbbb", now - 10)
        self.task("cccccccccccc", now - 40 * 86400)  # outside the window
        self.write("not-a-record.json", {"ts": int(now)})
        rows = self.mod["records"](30)
        self.assertEqual([r["id"] for r in rows], ["bbbbbbbbbbbb", "aaaaaaaaaaaa"])
        self.assertIsNone(rows[0]["done"])
        done = rows[1]["done"]
        self.assertEqual((done["actual"], done["qa"], done["review"], done["dispatch"]),
                         ("codex", "pass", "self", ["ctx_2"]))
        self.assertEqual(rows[1]["fails"][0]["dispatch"], "ctx_1")

    def test_history_links_orca_dispatches(self):
        now = time.time()
        self.task("aaaaaaaaaaaa", now)
        self.write("aaaaaaaaaaaa.done", dict(actual="codex", qa="pass", review="none", dispatch=["ctx_2"]))
        found = {"ctx_2": {"status": "completed"}, "ctx_9": {"status": "completed"}}
        self.mod["history_json"].__globals__["orca_dispatches"] = lambda: (found, None)
        out = self.mod["history_json"](30, True)
        self.assertEqual(out["schema"], "agent-route.history/1")
        self.assertTrue(out["orca"]["checked"])
        self.assertEqual(list(out["orca"]["dispatches"]), ["ctx_2"])
        self.assertEqual(out["orca"]["unlinked"], ["ctx_9"])
        json.dumps(out)

    def test_history_survives_orca_failure(self):
        self.mod["history_json"].__globals__["orca_dispatches"] = lambda: (None, "OSError")
        out = self.mod["history_json"](7, True)
        self.assertFalse(out["orca"]["checked"])
        self.assertEqual(out["orca"]["unlinked"], [])

    def old_dir(self):
        old = self.base / "old"
        old.mkdir()
        return old

    def aged(self, path, text="{}"):
        path.write_text(text)
        past = time.time() - 60
        os.utime(path, (past, past))
        return path

    def run_migrate(self, old):
        g = self.mod["migrate"].__globals__
        with patch.dict(g, LEGACY_ROOT=old, STATE_ENV=None):
            self.mod["migrate"]()

    def test_migrate_moves_records_and_keeps_everything_else(self):
        old = self.old_dir()
        self.aged(old / "aaaaaaaaaaaa.json")
        self.aged(old / "aaaaaaaaaaaa.done", '{"from": "old"}')
        self.aged(old / "kilo.pause")
        self.aged(old / "inventory.json")
        (self.state / "aaaaaaaaaaaa.done").write_text('{"kept": 1}')
        self.run_migrate(old)
        self.assertTrue((self.state / "aaaaaaaaaaaa.json").exists())
        self.assertTrue((self.state / "kilo.pause").exists())
        self.assertFalse((old / "aaaaaaaaaaaa.json").exists())
        # A conflict keeps both copies, and unrelated files are never deleted.
        self.assertEqual(json.loads((self.state / "aaaaaaaaaaaa.done").read_text()), {"kept": 1})
        self.assertEqual(json.loads((old / "aaaaaaaaaaaa.done").read_text()), {"from": "old"})
        self.assertTrue((old / "inventory.json").exists())

    def test_migrate_removes_empty_legacy_dir(self):
        old = self.old_dir()
        self.aged(old / "aaaaaaaaaaaa.json")
        self.run_migrate(old)
        self.assertFalse(old.exists())

    def test_migrate_skips_files_still_being_written(self):
        old = self.old_dir()
        (old / "aaaaaaaaaaaa.json").write_text("{}")  # fresh mtime
        self.run_migrate(old)
        self.assertTrue((old / "aaaaaaaaaaaa.json").exists())
        self.assertFalse((self.state / "aaaaaaaaaaaa.json").exists())

    def test_migrate_never_replaces_a_dangling_symlink_target(self):
        old = self.old_dir()
        self.aged(old / "aaaaaaaaaaaa.json")
        (self.state / "aaaaaaaaaaaa.json").symlink_to(self.base / "nowhere")
        self.run_migrate(old)
        self.assertTrue((self.state / "aaaaaaaaaaaa.json").is_symlink())
        self.assertFalse((self.base / "nowhere").exists())
        self.assertTrue((old / "aaaaaaaaaaaa.json").exists())

    def test_publish_across_volumes_does_not_overwrite(self):
        src = self.aged(self.base / "src.json", '{"a": 1}')
        target = self.state / "aaaaaaaaaaaa.json"
        g = self.mod["publish"].__globals__
        real_rename = os.rename

        def cross_device(a, b):
            raise OSError(18, "Invalid cross-device link")

        with patch.object(g["os"], "rename", cross_device):
            self.assertTrue(self.mod["publish"](src, target))
            again = self.aged(self.base / "src2.json", '{"b": 2}')
            self.assertFalse(self.mod["publish"](again, target))
        self.assertIs(os.rename, real_rename)
        self.assertEqual(json.loads(target.read_text()), {"a": 1})
        self.assertFalse(src.exists())
        self.assertTrue(again.exists())
        self.assertEqual([p.name for p in self.state.iterdir() if p.name.startswith(".migrate.")], [])

    def test_records_tolerate_malformed_fields(self):
        now = int(time.time())
        self.task("aaaaaaaaaaaa", now, plan=5, project=["x"])
        self.write("aaaaaaaaaaaa.kilo.fail", None)
        self.write("aaaaaaaaaaaa.done", dict(actual="codex", qa="pass", dispatch="ctx_1"))
        self.task("bbbbbbbbbbbb", now)
        rows = self.mod["records"](30)
        self.assertEqual(len(rows), 2)
        bad = [r for r in rows if r["id"] == "aaaaaaaaaaaa"][0]
        self.assertEqual((bad["plan"], bad["project"], bad["fails"]), ([], None, []))
        self.assertEqual(bad["done"]["dispatch"], [])

    def test_orca_reply_with_unexpected_shape_is_unverified(self):
        g = self.mod["orca_dispatches"].__globals__

        class Done:
            stdout = json.dumps({"ok": True, "result": []}).encode()

        with patch.object(g["subprocess"], "run", lambda *a, **k: Done()):
            found, error = self.mod["orca_dispatches"]()
        self.assertIsNone(found)
        self.assertTrue(error)

    def test_migrate_skips_symlinked_legacy_dir(self):
        real = self.base / "elsewhere"
        real.mkdir()
        (real / "aaaaaaaaaaaa.json").write_text("{}")
        link = self.base / "old"
        link.symlink_to(real)
        self.run_migrate(link)
        self.assertTrue((real / "aaaaaaaaaaaa.json").exists())
        self.assertFalse((self.state / "aaaaaaaaaaaa.json").exists())


class TokenTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.state = self.home / "state"
        self.state.mkdir()
        env = patch.dict(os.environ, AGENT_ROUTE_STATE=str(self.state), HOME=str(self.home))
        env.start()
        self.addCleanup(env.stop)
        self.mod = runpy.run_path(str(SCRIPT), run_name="agent_route_global")
        self.mod["attach_tokens"].__globals__["HOME"] = self.home
        self.mod["session_of"].__globals__["TRANSCRIPT_ROOTS"] = (
            self.home / ".claude/projects", self.home / ".codex/sessions")

    @staticmethod
    def iso(ts):
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))

    def claude_transcript(self, entries):
        path = self.home / ".claude/projects/-p/s1.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        lines = []
        for ts, mid, usage in entries:
            lines.append(json.dumps({"type": "assistant", "timestamp": self.iso(ts),
                                     "message": {"id": mid, "model": "claude-x", "usage": usage}}))
        path.write_text("\n".join(lines) + "\n")
        return path

    def test_session_of_rejects_paths_outside_transcript_roots(self):
        good = self.home / ".claude/projects/-p/s1.jsonl"
        good.parent.mkdir(parents=True)
        good.write_text("")
        ok = self.mod["session_of"]({"session_id": "abcdef12-3456", "transcript_path": str(good)})
        self.assertEqual(ok, {"id": "abcdef12-3456", "transcript": str(good)})
        self.assertIsNone(self.mod["session_of"]({"session_id": "../../etc", "transcript_path": "/etc/passwd.jsonl"}))
        sneaky = str(good.parent / ".." / ".." / ".." / "x.jsonl")
        self.assertNotIn("transcript", self.mod["session_of"]({"session_id": "abcdef12", "transcript_path": sneaky}) or {})

    def test_claude_turn_counts_each_message_once_within_window(self):
        t0 = 1_800_000_000
        u = {"input_tokens": 10, "cache_creation_input_tokens": 5, "cache_read_input_tokens": 100, "output_tokens": 7}
        path = self.claude_transcript([(t0 - 50, "m0", u), (t0 + 10, "m1", u), (t0 + 11, "m1", u), (t0 + 20, "m2", u), (t0 + 100, "m3", u)])
        got = self.mod["claude_usage"](path, t0, t0 + 60)
        self.assertEqual((got["input"], got["cached"], got["output"], got["total"]), (30, 200, 14, 244))
        self.assertEqual(got["models"], ["claude-x"])
        self.assertIsNone(self.mod["claude_usage"](path, t0 + 500, None))

    def test_codex_window_uses_running_total_difference(self):
        path = self.home / ".codex/sessions/2026/12/19/rollout-x.jsonl"
        path.parent.mkdir(parents=True)
        t0 = 1_800_000_000
        def ev(ts, inp, cached, out):
            return json.dumps({"timestamp": self.iso(ts), "type": "event_msg", "payload": {"type": "token_count", "info": {
                "total_token_usage": {"input_tokens": inp, "cached_input_tokens": cached, "output_tokens": out}}}})
        path.write_text("\n".join([ev(t0 - 10, 100, 40, 5), ev(t0 + 10, 300, 140, 25), ev(t0 + 20, 400, 200, 30)]) + "\n")
        got = self.mod["codex_usage"](path, t0, None)
        self.assertEqual((got["input"], got["cached"], got["output"], got["total"]), (140, 160, 25, 325))

    def test_dispatch_usage_finds_worker_transcript_and_caches_settled_rows(self):
        path = self.home / ".codex/sessions/2026/12/19/rollout-w.jsonl"
        path.parent.mkdir(parents=True)
        t0 = int(time.time()) - 7200
        path.write_text("\n".join([
            json.dumps({"type": "response_item", "payload": {"text": "Dispatch ID: ctx_abc123"}}),
            json.dumps({"timestamp": self.iso(t0 + 5), "type": "event_msg", "payload": {"type": "token_count", "info": {
                "total_token_usage": {"input_tokens": 50, "cached_input_tokens": 20, "output_tokens": 4}}}}),
        ]) + "\n")
        rows = [dict(id="aaaaaaaaaaaa", ts=t0, done=dict(dispatch=["ctx_abc123", "ctx_none"], at=t0 + 60))]
        self.mod["attach_tokens"](rows)
        got = rows[0]["tokens"]["dispatch"]
        self.assertEqual(got["ctx_abc123"]["total"], 54)  # input 50 already includes the 20 cached
        self.assertIsNone(got["ctx_none"])
        cache = json.loads((self.state / "tokens.json").read_text())
        self.assertIn("dispatch:ctx_abc123", cache)
        self.assertNotIn("dispatch:ctx_none", cache)
        self.assertNotIn("session", rows[0])

    def opencode_db(self, rel, session_table, msg_table, sid, prompt, model_json, totals):
        import sqlite3
        path = self.home / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(path)
        con.execute(f"create table {session_table} (id text, cost real, tokens_input int, tokens_output int,"
                    " tokens_reasoning int, tokens_cache_read int, tokens_cache_write int)")
        con.execute(f"create table {msg_table} (session_id text, data text)")
        con.execute(f"insert into {session_table} values (?,?,?,?,?,?,?)", (sid, *totals))
        con.execute(f"insert into {msg_table} values (?,?)", (sid, json.dumps({"text": prompt})))
        con.execute(f"insert into {msg_table} values (?,?)", (sid, model_json))
        con.commit()
        con.close()

    def test_opencode_and_kilo_dispatch_usage_from_sqlite(self):
        self.opencode_db(".local/share/opencode/opencode.db", "session_v2", "session_message", "ses_a",
                         "Dispatch ID ctx_oc1", '{"model":{"id":"free-a","providerID":"opencode"}}',
                         (0.0, 100, 10, 5, 400, 7))
        self.opencode_db(".local/share/kilo/kilo.db", "session", "part", "ses_b",
                         "Dispatch ID ctx_k1", '{"modelID":"kilo-auto/free","providerID":"kilo"}',
                         (0.0, 50, 4, 0, 0, 0))
        usage = self.mod["dispatch_usage"]
        oc = usage("ctx_oc1", 0, "opencode2")
        self.assertEqual((oc["input"], oc["cached"], oc["output"], oc["total"]), (107, 400, 15, 522))
        self.assertEqual((oc["source"], oc["models"], oc["cost"]), ("opencode2", ["free-a"], 0.0))
        k = usage("ctx_k1", 0, "kilo")
        self.assertEqual((k["source"], k["models"], k["total"]), ("kilo", ["kilo-auto/free"], 54))
        self.assertIsNone(usage("ctx_missing", 0, "kilo"))
        # Without a known agent the transcript search falls back to the SQLite stores.
        self.assertEqual(usage("ctx_k1", 0)["source"], "kilo")


if __name__ == "__main__":
    unittest.main()
