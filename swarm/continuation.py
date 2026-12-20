"""Explicit local handoffs, independent of Herdr and provider conversation stores."""

from i18n import t
import argparse
import hashlib
import json
import os
import re
import secrets
import shlex
import shutil
import sys
import time

from agent_route import read_json, write_json

COMMANDS = {
    "codex": ["codex", "resume"],
    "claude": ["claude", "--resume"],
    "agy": ["agy", "--conversation"],
}
ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{2,127}")


def folder_for(config, root):
    return config / "handoffs" / hashlib.sha256(os.fsencode(root)).hexdigest()[:20]


def save_note(folder, note, agent=None, session=None):
    if not note.strip() or len(note) > 2000:
        raise ValueError(t('交接須為 1–2000 字，勿包含憑證、原始碼或完整對話'))
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = secrets.token_hex(8)
    write_json(
        folder / (key + ".json"),
        dict(key=key, session=session, agent=agent, at=time.time(), note=note.strip()),
    )
    return key


def main(argv, config, root):
    folder = folder_for(config, root)
    save = argv[0] == "checkpoint"
    p = argparse.ArgumentParser(prog="swarm " + argv[0])
    p.add_argument("id", nargs="?", help=t('原生 session ID 或本機交接編號'))
    p.add_argument("--agent", choices=COMMANDS)
    if save:
        p.add_argument("--note", help=t('簡短交接，預設從 stdin 讀取'))
    else:
        modes = p.add_mutually_exclusive_group()
        modes.add_argument("--here", action="store_true", help=t('只讀交接，不啟動代理'))
        modes.add_argument("--list", action="store_true")
        modes.add_argument("--dry-run", action="store_true")
    a = p.parse_args(argv[1:])
    if a.id and not ID.fullmatch(a.id):
        p.error(t('ID 須為 3–128 個英數字、底線或連字號，以英數字開頭'))
    if save:
        note = a.note if a.note is not None else sys.stdin.read(2001)
        if a.id and not a.agent:
            p.error(t('連結原生 session ID 須指定 --agent'))
        try:
            print(save_note(folder, note, a.agent, a.id))
        except ValueError as e:
            p.error(str(e))
        return
    rows = []
    for path in folder.glob("*.json"):
        if path.is_symlink() or not re.fullmatch("[0-9a-f]{16}", path.stem):
            continue
        row = read_json(path, {})
        if (
            isinstance(row, dict)
            and row.get("key") == path.stem
            and type(row.get("at")) in (float, int)
            and isinstance(row.get("note"), str)
            and (not a.agent or row.get("agent") == a.agent)
        ):
            rows.append(row)
    rows.sort(key=lambda r: r["at"], reverse=True)
    if a.list:
        if a.id:
            p.error(t('--list 不接受 ID'))
        print(
            json.dumps(
                [{k: r.get(k) for k in ("key", "at", "agent", "session")} for r in rows]
            )
        )
        return
    if a.here:
        match = next(
            (r for r in rows if not a.id or a.id in (r["key"], r.get("session"))), None
        )
        if not match:
            p.error(
                t('此專案找不到交接。原生對話請在終端使用 swarm resume ID --agent AGENT')
            )
        print(json.dumps(match, ensure_ascii=False))
        return
    if not a.agent or not a.id:
        p.error(t('原生續接需指定 ID 及 --agent，讀取最新交接用 --here'))
    if any(a.id == r["key"] for r in rows):
        p.error(t('這是交接編號，請使用 --here'))
    cmd = [*COMMANDS[a.agent], a.id]
    if a.dry_run:
        print(shlex.join(cmd))
        return
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        p.error(t('請在互動終端執行，對話內改用 --here'))
    if not shutil.which(a.agent):
        p.error(t('找不到指定代理'))
    os.chdir(root)
    os.execvp(cmd[0], cmd)
