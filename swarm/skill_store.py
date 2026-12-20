"""Manage local SKILL.md directories without running their contents."""
from i18n import t
import json
import re
import shutil
from pathlib import Path

ROOTS = {"Claude": ".claude/skills", "Codex": ".codex/skills", "agy": ".gemini/config/skills",
         "共用": ".agents/skills", "agy CLI": ".gemini/antigravity-cli/skills", "Gemini": ".gemini/skills"}
STATES = ("active", "disabled", "removed")


def directory(source, state):
    home = Path.home()
    if state == "active":
        return home / ROOTS[source]
    return home / ".config/conclave-kit/skills" / state / source


def metadata(path):
    with (path / "SKILL.md").open(encoding="utf-8", errors="replace") as f:
        header = f.read(16384).split("\n---", 1)[0]
    def field(key):
        m = re.search(r"(?m)^" + key + r":[ \t]*(.*(?:\n[ \t]+.*)*)", header)
        return " ".join(m[1].strip(" >|-'\"\n").split()) if m else ""
    return field("name"), field("description")[:600]


def inventory():
    entries = []
    for source in ROOTS:
        for state in STATES:
            base = directory(source, state)
            folders = list(base.glob("*/SKILL.md"))
            if state == "active":
                folders += list(base.glob("synced/*/*/SKILL.md")) + list(base.glob(".system/*/SKILL.md"))
            for md in folders:
                path = md.parent
                try:
                    name, desc = metadata(path)
                except OSError:
                    continue
                entries.append(dict(name=name or path.name, description=desc, source=source,
                                    state=state, path=str(path), folder=path.name,
                                    locked=path.parent != base or path.resolve()!=path or md.is_symlink()))
    # Cached plugin skills belong to their plugin, never rename these folders.
    for source in ("Claude", "Codex"):
        cache = Path.home() / ("." + source.lower()) / "plugins/cache"
        for plugin in cache.glob("*/*"):
            if not plugin.is_dir():
                continue
            versions = sorted(plugin.glob("*/.*-plugin/plugin.json"), key=lambda f: f.stat().st_mtime, reverse=True)
            for manifest in versions:
                if manifest.parent.name != "." + source.lower() + "-plugin":
                    continue
                try:
                    folder = json.loads(manifest.read_text()).get("skills", "skills")
                    if not isinstance(folder, str):
                        continue
                    base = (manifest.parent.parent / folder).resolve()
                    if not base.is_relative_to(manifest.parent.parent.resolve()):
                        continue
                    for md in base.glob("*/SKILL.md"):
                        name, desc = metadata(md.parent)
                        entries.append(dict(name=name or md.parent.name, description=desc, source=source,
                                            plugin=plugin.name, state="plugin", path=str(md.parent),
                                            folder=md.parent.name, locked=True))
                except (ValueError, OSError):
                    continue
                break
    links = {Path(i["path"]).resolve() for i in entries if i["locked"]}
    for i in entries:
        if Path(i["path"]) in links:
            i["locked"] = True
    return sorted(entries, key=lambda x: (x["name"].lower(), x["source"]))


def change(action, source, item, state):
    if source not in ROOTS or state not in STATES:
        raise ValueError(t('未知來源或狀態'))
    if action == "install":
        src = Path(item)
        if not src.is_absolute() or src.resolve()!=src or not (src/"SKILL.md").is_file():
            raise ValueError(t('請選擇含 SKILL.md 的本機資料夾'))
        name, desc = metadata(src)
        if not name or not desc or not re.fullmatch("[a-zA-Z0-9_-]+", src.name):
            raise ValueError(t('請確認技能名稱、說明與資料夾名稱'))
        if any(p.is_symlink() or not (p.is_file() or p.is_dir()) for p in src.rglob("*")):
            raise ValueError(t('不支援含連結或特殊檔案的技能'))
        target = "active"
    else:
        src = directory(source, state) / item
        target = {("disable","active"):"disabled", ("enable","disabled"):"active",
                  ("remove","active"):"removed", ("remove","disabled"):"removed",
                  ("restore","removed"):"disabled"}.get((action,state))
        if not target or not any(i["path"]==str(src) and not i["locked"] and i["source"]==source
                                 and i["state"]==state for i in inventory()):
            raise ValueError(t('技能已變更或為唯讀'))
    dst = directory(source, target) / src.name
    if dst.resolve()!=dst or src in dst.parents or dst.exists() or dst.is_symlink():
        raise ValueError(t('目的地不可用或已有同名技能'))
    dst.parent.mkdir(parents=True, exist_ok=True)
    if action == "install":
        shutil.copytree(src, dst)
    else:
        src.rename(dst)


def command(a):
    try:
        if a.action != "list":
            change(a.action, a.source, a.item, a.state)
        print(json.dumps(inventory(), ensure_ascii=False))
    except (OSError, ValueError) as e:
        raise SystemExit(str(e))
