import runpy
import unittest
from pathlib import Path
from unittest.mock import patch, Mock

SWARM = Path(__file__).resolve().parents[1] / "swarm"


class PMTest(unittest.TestCase):
    def setUp(self):
        self.launch = runpy.run_path(str(SWARM))["open_pm"]
        self.board = {"members": {"pm": {"terminal": "t1", "agent": "claude"}, "qa": {}}, "posts": [{"seq": 1}]}
        self.app = Mock(return_value=(True, {"terminal": "t2"}))
        self.save = Mock()
        self.hc = Mock(side_effect=[(0, {"cwd": "/", "foreground": {"cwd": str(Path.cwd())}}),
                                    (0, {"state": "live", "foreground": {"name":"zsh", "cwd":str(Path.cwd())}}),
                                    (0, {}), (0, {"state":"live","foreground":{"name":"codex"}})])
        mocks = patch.dict(self.launch.__globals__, Core=Mock(), load=lambda c: (self.board, 1),
                           hc=self.hc, update=lambda c, f: f(self.board), save_pm=self.save,
                           open_panel=Mock(), app_do=self.app, time=Mock(), now=lambda: "now")
        mocks.start()
        self.addCleanup(mocks.stop)

    def test_handoff(self):
        self.launch(Path.cwd(), "codex", "t1")
        self.assertEqual(self.board["members"]["pm"]["terminal"], "t2")
        self.assertIn("qa", self.board["members"])
        self.assertEqual(self.board["posts"], [{"seq": 1}])
        self.assertEqual([call.args[0] for call in self.hc.call_args_list], ["get", "get", "send", "get"])
        self.save.assert_called_once_with(Path.cwd(), "codex")

    def test_stale_confirmation_and_launch_failure(self):
        with self.assertRaises(SystemExit):
            self.launch(Path.cwd(), "codex", "old")
        self.app.assert_not_called()
        self.app.return_value = False, {}
        with self.assertRaises(SystemExit):
            self.launch(Path.cwd(), "codex", "t1")
        self.assertEqual(self.board["members"]["pm"]["terminal"], "t1")
        self.save.assert_not_called()

    def test_shell_alone_does_not_replace_pm(self):
        self.hc.side_effect = None
        self.hc.return_value = (0, {"state":"live", "foreground":{"name":"zsh", "cwd":str(Path.cwd())}})
        with self.assertRaises(SystemExit):
            self.launch(Path.cwd(), "codex", "t1")
        self.assertEqual(self.board["members"]["pm"]["terminal"], "t1")
        self.save.assert_not_called()

    def test_reloading_panel_does_not_reset_board(self):
        self.board["members"]["pm"]["state"] = "live"
        self.board["tasks"] = [{"id":1}]
        with patch.dict(self.launch.__globals__, update=Mock(side_effect=AssertionError("unexpected write"))):
            self.assertTrue(self.launch.__globals__["register_pm"]("claude", "t1"))
        self.assertEqual(len(self.board["posts"]), 1)
        self.assertEqual(len(self.board["tasks"]), 1)
