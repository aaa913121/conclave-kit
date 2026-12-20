"""Install this checkout for one user. Keep existing links and unrelated rules."""

from i18n import t
import argparse
import contextlib
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
START = "<!-- conclave-handoff:start -->"
END = "<!-- conclave-handoff:end -->"
BLOCK = f"""{START}
## Conclave 跨代理交接

使用者明確要求將目前工作完整交給另一個代理繼續時（例如「交給 agy 繼續」），優先使用 Conclave。先讀取 `~/.agents/skills/swarm/SKILL.md`，依該流程使用 `~/.local/bin/swarm checkpoint` 和 `~/.local/bin/swarm handoff`。使用者指定其他方法時遵從指定。
純詢問、討論額度、開發交接功能、複核與分工不觸發。不得因額度不足自行換人。只用已核准的代理和模型，先預檢；未指定模型且沒有核准設定時先詢問。工具缺失、預檢失敗或送達不明時保留進度，不改用其他方式重派。送出後原代理停止改檔並回報交接狀態。
{END}
"""
RULES = (".codex/AGENTS.md", ".claude/CLAUDE.md", ".gemini/GEMINI.md")
# Per-turn routing hook: file, event, host name, timeout unit. Only hosts whose config folder exists.
HOOKS = (
    (".claude/settings.json", "UserPromptSubmit", "claude", 5),
    (".codex/hooks.json", "UserPromptSubmit", "codex", 5),
    (".gemini/settings.json", "BeforeAgent", "gemini", 5000),
)
# Optional per-turn session-budget reminder, same hosts and events as HOOKS. Gemini CLI is skipped on
# install unless a `gemini` command is found: Google moved most accounts to Antigravity CLI (agy).
BUDGET_HOOKS = HOOKS
# Antigravity CLI (agy) keeps hooks in a different file shape: one named object per tool, and it has no
# per-prompt event, so the reminder rides PreInvocation. The stage state makes it speak once per stage.
AGY_HOOKS = (".gemini/config/hooks.json", "conclave-session-budget")


def hook_command(home, host):
    return f"{home / '.local/bin/agent-route'} hook {host}"


def hook_entries(doc, event):
    hooks = doc.get("hooks") if isinstance(doc, dict) else None
    entries = hooks.get(event) if isinstance(hooks, dict) else None
    return entries if isinstance(entries, list) else []


def budget_command(host):
    # Codex keeps the bare command so an earlier install stays trusted; the others name their host.
    return str(ROOT / "swarm/session-budget") + ("" if host == "codex" else " " + host)


def budget_needle(host):
    return "swarm/session-budget" + ("" if host == "codex" else " " + host)


def has_hook(doc, event, host):
    """Any existing agent-route hook for this host counts, wherever the binary lives."""
    return has_command(doc, event, f"agent-route hook {host}")


def has_command(doc, event, needle):
    for entry in hook_entries(doc, event):
        for h in (entry or {}).get("hooks") or [] if isinstance(entry, dict) else []:
            if isinstance(h, dict) and isinstance(h.get("command"), str) and h["command"].endswith(needle):
                return True
    return False


def load_settings(path):
    raw = contents(path)
    if raw is None:
        return raw, {}
    try:
        doc = json.loads(raw)
    except ValueError:
        raise ValueError(t('無法解析 {0}，未變更', path))
    if not isinstance(doc, dict) or not isinstance(doc.get("hooks", {}), dict):
        raise ValueError(t('{0} 的 hooks 格式不符，未變更', path))
    return raw, doc


def dump_settings(doc):
    return (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode()


def links():
    return {
        ".local/bin/swarm": ROOT / "swarm/swarm",
        ".local/bin/agent-route": ROOT / "swarm/agent-route",
        ".agents/skills/swarm": ROOT / "skills/swarm",
        ".claude/skills/swarm": ROOT / "skills/swarm",
    }


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            if path.exists():
                os.fchmod(f.fileno(), stat.S_IMODE(path.stat().st_mode))
            f.write(data)
            f.flush()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def link_state(path, target):
    if path.is_symlink() and path.resolve() == target:
        return "ok"
    return "conflict" if os.path.lexists(path) else "missing"


def contents(path):
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError(t('保留非一般檔案 {0}', path))
    return path.read_bytes() if path.exists() else None


def apply(home, a, statefile):
    raw = contents(statefile)
    state = json.loads(raw) if raw is not None else {}
    if state and state.get("root") != str(ROOT):
        raise ValueError(t('已由另一份 Conclave 安裝，請從原目錄管理'))
    owned = state.setdefault("links", [])
    rules = state.setdefault("rules", {})
    state["root"] = str(ROOT)
    install = a.action == "install"
    changes = []
    if a.status:
        for name, target in links().items():
            print(
                name,
                link_state(home / name, target),
                "managed" if name in owned else "",
            )
        for name in RULES:
            path = home / name
            data = (contents(path) or b"").decode()
            print(
                name,
                "enabled"
                if BLOCK in data
                else "modified"
                if START in data or END in data
                else "off",
            )
        for name, event, host, _ in HOOKS:
            path = home / name
            if not path.parent.is_dir():
                print(name, "skip")
                continue
            _, doc = load_settings(path)
            print(name, "hook", "enabled" if has_hook(doc, event, host) else "off",
                  "managed" if name in state.get("hooks", {}) else "")
        name, key = AGY_HOOKS
        if (home / name).parent.is_dir():
            print(name, "budget", "enabled" if key in load_settings(home / name)[1] else "off",
                  "managed" if name in state.get("budget", {}) else "")
        for name, event, host, _ in BUDGET_HOOKS:
            path = home / name
            if path.parent.is_dir():
                _, doc = load_settings(path)
                print(name, "budget", "enabled" if has_command(doc, event, budget_needle(host)) else "off",
                      "managed" if name in state.get("budget", {}) else "")
        print("PATH", shutil.which("swarm") or t('未找到 swarm'))
        return
    for name, target in links().items():
        if (not install and (a.advanced or a.hooks or a.budget or name not in owned)) or (
            a.cli_only and not name.startswith(".local/bin/")
        ) or (install and a.budget):
            continue
        path = home / name
        status = link_state(path, target)
        if status == "conflict":
            raise ValueError(t('保留現有項目，未變更 {0}', path))
        if install:
            if not target.exists():
                raise ValueError(t('找不到 {0}', target))
            if status == "missing":
                changes.append(("link", path, target, None))
                if name not in owned:
                    owned.append(name)
        else:
            if status == "ok":
                changes.append(("unlink", path, target, None))
            owned.remove(name)
    if a.advanced or (not install and not a.hooks and not a.budget):
        for name in RULES:
            if not install and name not in rules:
                continue
            path = home / name
            original = contents(path)
            text = (original or b"").decode()
            if START in text or END in text:
                if (
                    text.count(START) != 1
                    or text.count(END) != 1
                    or BLOCK not in text
                    or name not in rules
                ):
                    raise ValueError(t('規則區塊已變動，請先檢查 {0}', path))
                if install:
                    continue
                entry = rules.pop(name)
                prefix = entry["prefix"]
                if prefix not in ("", "\n", "\n\n"):
                    raise ValueError(t('無效的安裝紀錄'))
                segment = prefix + BLOCK if prefix + BLOCK in text else BLOCK
                updated = text.replace(segment, "", 1).encode()
                if not updated and entry["created"]:
                    updated = None
            elif install:
                prefix = "" if not text else "\n" if text.endswith("\n") else "\n\n"
                rules[name] = dict(prefix=prefix, created=original is None)
                updated = (text + prefix + BLOCK).encode()
            else:
                rules.pop(name)
                continue
            changes.append(("rules", path, original, updated))
    hooks = state.setdefault("hooks", {})
    budget = state.setdefault("budget", {})
    plan = []
    if a.hooks or (not install and not a.advanced and not a.budget):
        plan += [(hooks, spec, hook_command(home, spec[2]), f"agent-route hook {spec[2]}") for spec in HOOKS]
    if a.budget or (not install and not a.advanced and not a.hooks):
        plan += [(budget, spec, budget_command(spec[2]), budget_needle(spec[2]))
                 for spec in BUDGET_HOOKS if not install or spec[2] != "gemini" or shutil.which("gemini")]
    docs, touched = {}, set()
    for store, (name, event, host, timeout), cmd, needle in plan:
        path = home / name
        if install and not path.parent.is_dir():
            continue
        if not install and name not in store:
            continue
        if name not in docs:
            docs[name] = load_settings(path)
        original, doc = docs[name]
        if install:
            if has_command(doc, event, needle):
                continue
            # Append last: Codex trusts hooks by position, so earlier entries keep their approval.
            doc.setdefault("hooks", {}).setdefault(event, []).append(
                {"hooks": [{"type": "command", "command": cmd, "timeout": timeout}]})
            store[name] = cmd
        else:
            cmd = store.pop(name)
            entries = hook_entries(doc, event)
            keep = [e for e in entries if not (isinstance(e, dict) and e.get("hooks") ==
                    [{"type": "command", "command": cmd, "timeout": timeout}])]
            if len(keep) == len(entries):
                continue  # already removed by hand
            doc["hooks"][event] = keep
            if not keep:
                del doc["hooks"][event]
        touched.add(name)
    for name in docs:
        if name in touched:
            changes.append(("hooks", home / name, docs[name][0], dump_settings(docs[name][1])))
    if a.budget or (not install and not a.advanced and not a.hooks):
        name, key = AGY_HOOKS
        path = home / name
        cmd = budget_command("agy")
        entry = {"PreInvocation": [{"type": "command", "command": cmd, "timeout": 5}]}
        if (install and path.parent.is_dir()) or (not install and name in budget):
            original, doc = load_settings(path)
            if install:
                if key not in doc:
                    doc[key] = entry
                    budget[name] = cmd
                    changes.append(("hooks", path, original, dump_settings(doc)))
            else:
                budget.pop(name)
                if doc.get(key) == entry:  # leave it alone if edited by hand
                    del doc[key]
                    changes.append(("hooks", path, original, dump_settings(doc)))
    if not hooks:
        state.pop("hooks")
    if not budget:
        state.pop("budget")
    new = json.dumps(state, sort_keys=True).encode() if owned or rules or hooks or budget else None
    if raw != new:
        changes.append(("state", statefile, raw, new))
    if not changes:
        print(t('無需變更'))
    for kind, path, _, _ in changes:
        print(kind, path)
    if a.dry_run:
        return
    # Claude Code and Gemini CLI both name theirs settings.json, so hook backups carry the folder.
    backups = [(p.name if k == "rules" else f"{p.parent.name.lstrip('.')}-{p.name}", p, b)
               for k, p, b, _ in changes if k in ("rules", "hooks") and b is not None]
    if backups:
        backup = Path(tempfile.mkdtemp(prefix="backup-", dir=statefile.parent))
        for fname, _, data in backups:
            atomic(backup / fname, data)
        print(t('規則備份'), backup)
    with contextlib.ExitStack() as rollback:
        for kind, path, before, after in changes:
            if kind == "link":
                path.parent.mkdir(parents=True, exist_ok=True)
                path.symlink_to(before)
                rollback.callback(path.unlink)
            elif kind == "unlink":
                if link_state(path, before) != "ok":
                    raise ValueError(t('連結已變更 {0}', path))
                path.unlink()
                rollback.callback(path.symlink_to, before)
            else:
                if contents(path) != before:
                    raise ValueError(t('檔案已變更 {0}', path))
                if after is None:
                    path.unlink()
                else:
                    atomic(path, after)
                if before is None:
                    rollback.callback(path.unlink)
                else:
                    rollback.callback(atomic, path, before)
        rollback.pop_all()
    if install and Path(shutil.which("swarm") or ".").resolve() != ROOT / "swarm/swarm":
        print(t('請把以下設定加到 shell 設定檔：export PATH="$HOME/.local/bin:$PATH"'))
    if changes:
        print(t('完成。請在新對話確認技能與規則。'))


def main(argv):
    p = argparse.ArgumentParser(prog="swarm " + argv[0])
    p.set_defaults(action=argv[0], cli_only=False, status=False, hooks=False, budget=False)
    group = p.add_mutually_exclusive_group()
    group.add_argument(
        "--global",
        dest="advanced",
        action="store_true",
        help=t('安裝時加入交接規則；解除時只移除規則'),
    )
    group.add_argument(
        "--hooks",
        action="store_true",
        help=t('安裝時另加每輪調度 hook（Claude Code、Codex、Gemini CLI）；解除時只移除 hook'),
    )
    group.add_argument(
        "--budget",
        action="store_true",
        help=t('安裝時另加 session 用量提醒 hook（Claude Code、Codex、Gemini CLI、Antigravity CLI）；解除時只移除該 hook'),
    )
    if argv[0] == "install":
        group.add_argument("--cli-only", action="store_true", help=t('僅建立 CLI 連結'))
        group.add_argument(
            "--status", action="store_true", help=t('檢查連結、規則與 PATH')
        )
    p.add_argument("--dry-run", action="store_true", help=t('預覽，不寫入'))
    a = p.parse_args(argv[1:])
    home = Path.home()
    state = home / ".config/conclave-kit/installer/state.json"
    try:
        if a.status or a.dry_run or (a.action == "uninstall" and not state.exists()):
            return apply(home, a, state)
        state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (state.parent / "install.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            apply(home, a, state)
    except (
        OSError,
        ValueError,
        RuntimeError,
        KeyError,
        AttributeError,
        TypeError,
    ) as e:
        sys.exit(f"swarm: {e}")
