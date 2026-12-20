"""Local handoff surfaces. Send argv directly, never type into an existing shell."""

from i18n import t
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

import agent_route as route


def detect():
    if any(
        os.getenv(k)
        for k in ("ORCA_TERMINAL_HANDLE", "ORCA_SESSION_ID", "ORCA_CLI_COMMAND")
    ):
        return "orca"
    if os.getenv("HC_TERMINAL_ID"):
        return "herdr"
    if os.getenv("TMUX") or (
        any(os.getenv(k) for k in ("SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"))
        and shutil.which("tmux")
    ):
        return "tmux"
    return "terminal"


def require(name):
    path = shutil.which(name)
    if not path:
        raise RuntimeError(t('找不到 {0}，未切換到其他後端', name))
    return os.path.abspath(path)


def output(cmd, root):
    try:
        result = subprocess.run(
            cmd,
            cwd=root,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=False,
            timeout=25,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RuntimeError(t('{0} {1} 未取得回覆', Path(cmd[0]).name, cmd[1])) from e
    if result.returncode:
        raise RuntimeError(t('{0} {1} 失敗，請檢查服務與登入狀態', Path(cmd[0]).name, cmd[1]))
    return result.stdout


def models(target):
    if target == "agy":
        return [
            s.split()[0]
            for s in output([require("agy"), "models"], Path.home()).splitlines()
            if s.strip()
        ]
    home = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
    cache = route.read_json(home / "models_cache.json", {})
    return [
        m["slug"]
        for m in cache.get("models", [])
        if m.get("visibility") == "list" and m.get("slug")
    ]


def check(via, target, root, run, preview):
    require(target)
    if via == "terminal":
        if not preview and not (sys.stdin.isatty() and sys.stdout.isatty()):
            raise RuntimeError(
                t('直接交接需要互動終端，請在 SSH shell 執行或指定 --via tmux')
            )
    elif via == "tmux":
        version = output([require("tmux"), "-V"], root)
        match = re.search(r"tmux (\d+)\.(\d+)", version)
        if not match or tuple(map(int, match.groups())) < (3, 2):
            raise RuntimeError(t('需要 tmux 3.2 以上'))
    elif via == "herdr":
        info = run([require("hc"), "server", "status", "--json"], root)
        if not info.get("pid"):
            raise RuntimeError(t('Herdr core 未運行'))
    else:
        raise RuntimeError(t('不支援的交接環境'))


def launch(plan, root, key, prompt, run):
    target = plan["agent"]
    argv = [require(target), "--model", plan["model"]]
    if target == "agy":
        argv.append("--prompt-interactive")
    argv.append(prompt)
    via = plan["via"]
    name = "swarm-" + key
    proc = None
    if via == "tmux":
        cmd = [
            require("tmux"),
            "new-session",
            "-d",
            "-s",
            name,
            "-c",
            str(root),
            "-e",
            "PATH=" + os.environ.get("PATH", os.defpath),
            "--",
            *argv,
        ]
        output(cmd, root)
        handle = name
    elif via == "herdr":
        reply = run(
            [
                require("hc"),
                "run",
                "--bg",
                "--outlive-parent",
                "--json",
                "--name",
                name,
                "--cwd",
                str(root),
                "--",
                *argv,
            ],
            root,
        )
        handle = reply.get("address")
        if not isinstance(handle, str) or not handle:
            raise RuntimeError(t('Herdr 未傳回終端位址'))
    elif via == "terminal":
        proc = subprocess.Popen(argv, cwd=root)
        handle = str(proc.pid)
    else:
        raise RuntimeError(t('不支援的交接環境'))
    result = dict(status="delivered", handle=handle, delivery="started")
    if via != "terminal":
        result["attach"] = "swarm handoff attach " + key
    return result, proc


def attach(state, key):
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise RuntimeError(t('請從互動終端連接'))
    via = state.get("via", "orca")
    handle = state.get("handle")
    if via == "tmux":
        name = "swarm-" + key
        if handle not in (None, name):
            raise RuntimeError(t('tmux 名稱與交接編號不符'))
        argv = [
            require("tmux"),
            "switch-client" if os.getenv("TMUX") else "attach-session",
            "-t",
            "=" + name,
        ]
    elif (
        via == "herdr"
        and isinstance(handle, str)
        and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_./-]*", handle)
    ):
        argv = [require("hc"), "attach", handle]
    else:
        raise RuntimeError(
            t('只能接回既有的 tmux 或 Herdr 終端。Orca 請回原對話，一般終端無法重新連接')
        )
    os.execv(argv[0], argv)
