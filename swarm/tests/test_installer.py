import contextlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import installer as ins  # noqa: E402

sys.path.pop(0)


class Installer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        env = patch.dict(os.environ, CONCLAVE_LANG="zh-TW", HOME=str(self.home))
        env.start()
        self.addCleanup(env.stop)
        self.cli = self.home / ".local/bin/swarm"
        self.skill = self.home / ".agents/skills/swarm"
        self.rule = self.home / ins.RULES[0]

    def call(self, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            ins.main(argv)
        return out.getvalue()

    def test_preview(self):
        self.call("install", "--global", "--dry-run")
        self.call("install", "--status")
        self.assertFalse(list(self.home.iterdir()))

    def test_modes(self):
        self.call("install", "--cli-only")
        self.assertTrue(self.cli.is_symlink())
        route = self.home / ".local/bin/agent-route"
        self.assertEqual(route.resolve(), ins.ROOT / "swarm/agent-route")
        self.assertFalse(self.skill.exists())
        self.call("install")
        self.assertTrue(self.skill.is_symlink())
        self.assertFalse(self.rule.exists())
        self.call("install", "--global")
        self.assertEqual(self.call("install", "--status").count("enabled"), 3)
        self.assertIn("無需變更", self.call("install", "--global"))
        self.call("uninstall", "--global")
        self.assertFalse(self.rule.exists())
        self.assertTrue(self.skill.is_symlink())
        self.call("uninstall")
        self.assertFalse(self.cli.is_symlink())
        self.assertFalse(self.skill.is_symlink())
        self.assertIn("無需變更", self.call("uninstall"))

    def test_hooks(self):
        import json
        claude = self.home / ".claude/settings.json"
        claude.parent.mkdir(parents=True)
        mine = {"hooks": [{"type": "command", "command": "other-tool"}]}
        claude.write_text(json.dumps({"model": "x", "hooks": {"UserPromptSubmit": [mine]}}))
        gemini = self.home / ".gemini/settings.json"
        gemini.parent.mkdir()
        gemini.write_text(json.dumps({"hooks": {"BeforeAgent": [{"hooks": [
            {"type": "command", "command": "/opt/bin/agent-route hook gemini"}]}]}}))
        self.call("install", "--hooks", "--dry-run")
        self.assertEqual(len(json.loads(claude.read_text())["hooks"]["UserPromptSubmit"]), 1)
        self.call("install", "--hooks")
        doc = json.loads(claude.read_text())
        entries = doc["hooks"]["UserPromptSubmit"]
        self.assertEqual(doc["model"], "x")
        self.assertEqual(entries[0], mine)  # existing hooks keep their place
        self.assertTrue(entries[1]["hooks"][0]["command"].endswith("/.local/bin/agent-route hook claude"))
        self.assertTrue(self.cli.is_symlink())
        # Gemini already had its own agent-route hook; Codex has no config folder.
        self.assertEqual(len(json.loads(gemini.read_text())["hooks"]["BeforeAgent"]), 1)
        self.assertFalse((self.home / ".codex").exists())
        status = self.call("install", "--status")
        self.assertIn(".claude/settings.json hook enabled managed", status)
        self.assertIn(".codex/hooks.json skip", status)
        self.assertIn("無需變更", self.call("install", "--hooks"))
        self.assertTrue(list(self.home.glob(".config/conclave-kit/installer/backup-*/claude-settings.json")))
        self.call("install", "--global")
        self.call("uninstall", "--hooks")
        self.assertEqual(json.loads(claude.read_text())["hooks"]["UserPromptSubmit"], [mine])
        self.assertTrue(self.cli.is_symlink())  # --hooks leaves links and rules
        self.assertTrue(self.rule.exists())
        self.call("install", "--hooks")
        self.call("uninstall")
        self.assertEqual(json.loads(claude.read_text())["hooks"]["UserPromptSubmit"], [mine])
        self.assertEqual(len(json.loads(gemini.read_text())["hooks"]["BeforeAgent"]), 1)

    def test_budget(self):
        import json
        codex = self.home / ".codex/hooks.json"
        codex.parent.mkdir(parents=True)
        mine = {"hooks": [{"type": "command", "command": "other-tool"}]}
        codex.write_text(json.dumps({"hooks": {"UserPromptSubmit": [mine]}}))
        self.call("install", "--budget", "--dry-run")
        self.assertEqual(len(json.loads(codex.read_text())["hooks"]["UserPromptSubmit"]), 1)
        self.call("install", "--budget")
        entries = json.loads(codex.read_text())["hooks"]["UserPromptSubmit"]
        self.assertEqual(entries[0], mine)  # appended last, earlier approvals keep their position
        self.assertTrue(entries[1]["hooks"][0]["command"].endswith("/swarm/session-budget"))
        self.assertFalse(self.cli.exists())  # --budget touches no links or rules
        self.assertIn(".codex/hooks.json budget enabled managed", self.call("install", "--status"))
        claude = self.home / ".claude/settings.json"
        claude.parent.mkdir()
        claude.write_text(json.dumps({"hooks": {"UserPromptSubmit": [mine]}}))
        self.call("install", "--budget")
        cmd = json.loads(claude.read_text())["hooks"]["UserPromptSubmit"][1]["hooks"][0]["command"]
        self.assertTrue(cmd.endswith("/swarm/session-budget claude"))
        self.assertEqual(len(json.loads(codex.read_text())["hooks"]["UserPromptSubmit"]), 2)  # codex untouched
        self.assertIn("無需變更", self.call("install", "--budget"))
        self.call("install", "--hooks")  # routing hook shares the file; both coexist
        self.assertEqual(len(json.loads(codex.read_text())["hooks"]["UserPromptSubmit"]), 3)
        self.call("uninstall", "--budget")
        left = json.loads(codex.read_text())["hooks"]["UserPromptSubmit"]
        self.assertEqual(len(left), 2)
        self.assertTrue(left[1]["hooks"][0]["command"].endswith("agent-route hook codex"))
        self.call("install", "--budget")
        agy = self.home / ".gemini/config/hooks.json"
        agy.parent.mkdir(parents=True)
        other = {"orca-status": {"PreInvocation": [{"type": "command", "command": "x"}]}}
        agy.write_text(json.dumps(other))
        self.call("install", "--budget")
        doc = json.loads(agy.read_text())
        self.assertEqual(doc["orca-status"], other["orca-status"])  # other tools' hooks stay untouched
        pre = doc["conclave-session-budget"]["PreInvocation"][0]
        self.assertTrue(pre["command"].endswith("/swarm/session-budget agy"))
        self.assertIn(".gemini/config/hooks.json budget enabled managed", self.call("install", "--status"))
        self.assertIn("無需變更", self.call("install", "--budget"))
        self.call("uninstall", "--budget")
        self.assertEqual(json.loads(agy.read_text()), other)
        self.call("install", "--budget")
        self.call("uninstall")  # plain uninstall removes both
        self.assertEqual(json.loads(agy.read_text()), other)
        self.assertEqual(json.loads(codex.read_text())["hooks"]["UserPromptSubmit"], [mine])
        self.assertEqual(json.loads(claude.read_text())["hooks"]["UserPromptSubmit"], [mine])

    def test_budget_skips_gemini_without_cli(self):
        import json
        gemini = self.home / ".gemini/settings.json"
        gemini.parent.mkdir(parents=True)
        gemini.write_text("{}")
        with patch.object(ins.shutil, "which", return_value=None):
            self.call("install", "--budget")
        self.assertEqual(json.loads(gemini.read_text()), {})
        with patch.object(ins.shutil, "which", return_value="/usr/bin/gemini"):
            self.call("install", "--budget")
        self.assertEqual(len(json.loads(gemini.read_text())["hooks"]["BeforeAgent"]), 1)
        with patch.object(ins.shutil, "which", return_value=None):
            self.call("uninstall", "--budget")  # removal never depends on the CLI being present
        self.assertNotIn("BeforeAgent", json.loads(gemini.read_text()).get("hooks", {}))

    def test_bad_settings_untouched(self):
        bad = self.home / ".claude/settings.json"
        bad.parent.mkdir(parents=True)
        bad.write_text("{not json")
        with self.assertRaises(SystemExit):
            self.call("install", "--hooks")
        self.assertEqual(bad.read_text(), "{not json")

    def test_existing_rules_and_link(self):
        self.cli.parent.mkdir(parents=True)
        self.cli.symlink_to(HERE / "swarm")
        self.rule.parent.mkdir()
        original = b"<!-- agent-route:start -->\r\ncustom"
        self.rule.write_bytes(original)
        self.rule.chmod(0o600)
        self.call("install", "--global")
        self.assertEqual(self.rule.stat().st_mode & 0o777, 0o600)
        self.assertEqual(
            next(
                self.home.glob(".config/conclave-kit/installer/backup-*/AGENTS.md")
            ).read_bytes(),
            original,
        )
        self.rule.write_bytes(self.rule.read_bytes() + b"\nnew rule")
        self.call("uninstall")
        self.assertTrue(self.cli.is_symlink())
        self.assertEqual(self.rule.read_bytes(), original + b"\nnew rule")

    def test_conflict(self):
        self.skill.mkdir(parents=True)
        with self.assertRaises(SystemExit):
            self.call("install", "--global")
        self.assertFalse(self.cli.exists())
        self.assertTrue(self.skill.is_dir())

    def test_modified_rule(self):
        self.call("install", "--global")
        self.rule.write_text(self.rule.read_text().replace("Conclave", "changed"))
        with self.assertRaises(SystemExit):
            self.call("uninstall")
        self.assertTrue(self.cli.exists())
        self.assertIn("changed", self.rule.read_text())

    def test_rollback(self):
        original = ins.atomic

        def fail(path, data):
            if path.name == "CLAUDE.md":
                raise PermissionError("test")
            original(path, data)

        with (
            patch.object(ins, "atomic", side_effect=fail),
            self.assertRaises(SystemExit),
        ):
            self.call("install", "--global")
        self.assertFalse(self.rule.exists())
        self.assertFalse(self.cli.is_symlink())

    def test_setup(self):
        for cmd in [
            [str(HERE.parent / "setup"), "install"],
            [str(self.cli), "install", "--status"],
            [str(self.cli), "uninstall"],
        ]:
            subprocess.run(cmd, check=True, capture_output=True, cwd=self.home)
        self.assertFalse(self.cli.is_symlink())
