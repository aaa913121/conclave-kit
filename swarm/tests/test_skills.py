import os
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
with patch.object(sys, "path", [str(HERE), *sys.path]):
    store = runpy.run_path(str(HERE / "skill_store.py"))


class SkillTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        env = patch.dict(os.environ, HOME=str(Path(root.name).resolve()))
        env.start()
        self.addCleanup(env.stop)
        self.src = Path.home() / "demo"
        self.src.mkdir()
        (self.src / "SKILL.md").write_text("---\nname: demo\ndescription: test\n---\n")

    def test_round_trip(self):
        change = store["change"]
        change("install", "agy", str(self.src), "active")
        with self.assertRaises(ValueError):
            change("install", "agy", str(self.src), "active")
        for action, before, after in [("disable","active","disabled"), ("remove","disabled","removed"),
                                      ("restore","removed","disabled"), ("enable","disabled","active")]:
            change(action, "agy", "demo", before)
            self.assertEqual(store["inventory"]()[0]["state"], after)
        self.assertTrue((self.src / "SKILL.md").exists())

    def test_links_and_traversal(self):
        (self.src / "link").symlink_to(self.src)
        with self.assertRaises(ValueError):
            store["change"]("install", "Codex", str(self.src), "active")
        with self.assertRaises(ValueError):
            store["change"]("remove", "Claude", "../../demo", "active")
