import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
with patch.object(sys, "path", [str(HERE), *sys.path]):
    import i18n


class LanguageTest(unittest.TestCase):
    def test_precedence(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(sys, "platform", "linux"):
            self.assertEqual(i18n.language(), "en")
            for name, value, expected in [
                ("LANG", "zh_CN.UTF-8", "zh-TW"),
                ("LC_MESSAGES", "fr", "en"),
                ("LC_ALL", "zh-Hant", "zh-TW"),
                ("CONCLAVE_LANG", "en", "en"),
                ("CONCLAVE_LANG", "zh-TW", "zh-TW"),
            ]:
                os.environ[name] = value
                self.assertEqual(i18n.language(), expected)

    def test_macos_fallback(self):
        i18n.apple_language.cache_clear()
        self.addCleanup(i18n.apple_language.cache_clear)
        with patch.dict(os.environ, {}, clear=True), patch.object(sys, "platform", "darwin"), \
                patch.object(subprocess, "check_output", return_value='(\n "zh-Hant-TW", "en-US"\n)') as read:
            os.environ["LANG"] = "C"
            self.assertEqual(i18n.language(), "en")
            read.assert_not_called()
            del os.environ["LANG"]
            self.assertEqual(i18n.language(), "zh-TW")
            self.assertEqual(i18n.language(), "zh-TW")
            read.assert_called_once()
            i18n.apple_language.cache_clear()
            read.side_effect = OSError()
            self.assertEqual(i18n.language(), "en")

    def test_dictionaries(self):
        zh, en = i18n.MESSAGES["zh-TW"], i18n.MESSAGES["en"]
        self.assertEqual(zh.keys(), en.keys())
        for key in zh:
            self.assertTrue(zh[key].strip() and en[key].strip(), key)


class EnglishCLI(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.route = self.home / ".local/bin/agent-route"
        self.route.parent.mkdir(parents=True)
        self.route.symlink_to(HERE / "agent-route")

    def cli(self, *args, data="", lang="en"):
        env = dict(HOME=str(self.home), CONCLAVE_LANG=lang, LANG="zh_TW.UTF-8",
                   TMPDIR=str(self.home), PATH="/usr/bin:/bin", PYTHONDONTWRITEBYTECODE="1")
        return subprocess.run([sys.executable, *args], input=data, text=True,
                              env=env, cwd=self.home, capture_output=True, check=True).stdout

    def test_hook_and_status(self):
        result = json.loads(self.cli(self.route, "hook", "codex", data='{"prompt":"code"}'))
        hook = result["hookSpecificOutput"]
        self.assertEqual(hook["hookEventName"], "UserPromptSubmit")
        self.assertIn("Advisory only", hook["additionalContext"])
        status = self.cli(self.route, "status")
        self.assertIn("Estimated remaining quota", status)
        self.assertIn("Last 8 records", status)
        self.assertNotRegex(status + hook["additionalContext"], "[一-鿿]")

    def test_install_status(self):
        args = HERE / "swarm", "install", "--status"
        self.assertIn("PATH swarm not found", self.cli(*args))
        self.assertIn("PATH 未找到 swarm", self.cli(*args, lang="zh-TW"))

    def test_json_stays_in_source_language(self):
        args = HERE / "swarm", "insights", "--json"
        self.assertEqual(json.loads(self.cli(*args)), json.loads(self.cli(*args, lang="zh-TW")))
