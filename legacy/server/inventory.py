"""Read-only inventory of Claude Code skills / slash commands / MCP servers, plus
observations of how they were actually used (from ~/.claude/projects transcripts).

Scope model (matches Claude Code):
  skills   user    ~/.claude/skills/*/SKILL.md           -> every project
           project <proj>/.claude/skills/*/SKILL.md      -> this project only
           plugin  <installPath>/skills/*/SKILL.md       -> every project, while the plugin is enabled
  commands user ~/.claude/commands/*.md, project <proj>/.claude/commands/*.md
  mcp      user    ~/.claude.json  mcpServers            -> every project
           local   ~/.claude.json  projects[<proj>].mcpServers -> this project, only on this machine
           project <proj>/.mcp.json                      -> this project, shared via git
           settings ~/.claude/settings.json mcpServers   -> every project
           plugin  <installPath>/.mcp.json
Nothing here writes to those files. Env values / headers of MCP servers are masked.
"""
import json, re, time
from pathlib import Path

HOME = Path.home()
CLAUDE = HOME / ".claude"
_cache = {}  # transcript path -> (mtime, size, parsed)


def _json(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except Exception:
        return {}


def _frontmatter(text):
    m = re.match(r"---\n(.*?)\n---\n?", text, re.S)
    fm = {}
    if m:
        for line in m.group(1).splitlines():
            k, _, v = line.partition(":")
            if _ and not line.startswith(" "):
                fm[k.strip()] = v.strip().strip("'\"")
    return fm, text[m.end():] if m else text


def _plugins():
    data = _json(CLAUDE / "plugins" / "installed_plugins.json").get("plugins", {})
    enabled = _json(CLAUDE / "settings.json").get("enabledPlugins", {})
    out = []
    for key, installs in data.items():
        for i in installs:
            out.append({"key": key, "path": Path(i["installPath"]), "scope": i.get("scope"),
                        "enabled": bool(enabled.get(key))})
    return out


def _skill(path, scope, origin, enabled=True):
    text = path.read_text(encoding="utf-8", errors="replace")
    fm, body = _frontmatter(text)
    refs = sorted(set(re.findall(r"(?:\./|scripts/|references/|assets/)[\w./-]+\.\w+", body)))
    broken = [r for r in refs if not (path.parent / r.removeprefix("./")).exists()]
    return {"name": fm.get("name") or path.parent.name, "description": fm.get("description", ""),
            "scope": scope, "origin": origin, "enabled": enabled, "path": str(path),
            "dir": str(path.parent), "bytes": len(text.encode()), "broken_refs": broken,
            "allowed_tools": fm.get("allowed-tools", "")}


def skills(project):
    out = []
    for base, scope, origin, en in [(CLAUDE / "skills", "user", "~/.claude/skills", True),
                                    (Path(project) / ".claude" / "skills", "project", ".claude/skills", True)]:
        for p in sorted(base.glob("*/SKILL.md")):
            out.append(_skill(p, scope, origin, en))
    for pl in _plugins():
        for p in sorted(pl["path"].glob("skills/*/SKILL.md")):
            s = _skill(p, "plugin", pl["key"], pl["enabled"])
            s["name"] = pl["key"].split("@")[0] + ":" + s["name"]
            out.append(s)
    for base, scope in [(CLAUDE / "commands", "user"), (Path(project) / ".claude" / "commands", "project")]:
        for p in sorted(base.glob("*.md")):
            fm, _ = _frontmatter(p.read_text(encoding="utf-8", errors="replace"))
            out.append({"name": "/" + p.stem, "description": fm.get("description", ""), "scope": scope,
                        "origin": "commands", "enabled": True, "path": str(p), "dir": str(p.parent),
                        "bytes": p.stat().st_size, "broken_refs": [], "allowed_tools": fm.get("allowed-tools", "")})
    return out


def _mask(cfg):
    c = dict(cfg)
    for k in ("env", "headers"):
        if isinstance(c.get(k), dict):
            c[k] = {a: "***" for a in c[k]}
    if isinstance(c.get("args"), list):  # args may carry tokens: keep shape, hide long/secret-looking ones
        c["args"] = [("***" if re.search(r"(key|token|secret)=", str(a), re.I) else a) for a in c["args"]]
    return c


def mcp_servers(project):
    project = str(Path(project).resolve())
    cj = _json(HOME / ".claude.json")
    pj = (cj.get("projects") or {}).get(project, {})
    pm = Path(project) / ".mcp.json"
    out = []

    def add(name, cfg, scope, path, note=""):
        out.append({"name": name, "scope": scope, "path": str(path), "note": note,
                    "type": cfg.get("type") or ("stdio" if cfg.get("command") else "?"),
                    "target": cfg.get("url") or " ".join([cfg.get("command", ""), *map(str, cfg.get("args", []))]),
                    "config": _mask(cfg)})
    for n, c in (cj.get("mcpServers") or {}).items():
        add(n, c, "user", HOME / ".claude.json")
    for n, c in (pj.get("mcpServers") or {}).items():
        add(n, c, "local", HOME / ".claude.json", f"projects[{project}]")
    for n, c in (_json(pm).get("mcpServers") or {}).items():
        ok = n in (pj.get("enabledMcpjsonServers") or [])
        add(n, c, "project", pm, "已核准" if ok else "尚未核准（首次使用會詢問）")
    for n, c in (_json(CLAUDE / "settings.json").get("mcpServers") or {}).items():
        add(n, c, "settings", CLAUDE / "settings.json")
    for pl in _plugins():
        for n, c in (_json(pl["path"] / ".mcp.json").get("mcpServers") or _json(pl["path"] / ".mcp.json") or {}).items():
            if isinstance(c, dict):
                add(n, c, "plugin", pl["path"] / ".mcp.json", pl["key"] + ("" if pl["enabled"] else "（外掛已停用）"))
    disabled = set(pj.get("disabledMcpServers") or [])
    for s in out:
        s["disabled_here"] = s["name"] in disabled
    return out


# ---------- observation: what actually happened, from transcripts ----------

def _parse(path):
    """-> list of events: ('skill', name, ts, session, errs_after) / ('mcp', server, tool, ts, is_error) / ('user', text, ts, session)"""
    st = path.stat()
    c = _cache.get(path)
    if c and c[0] == st.st_mtime and c[1] == st.st_size:
        return c[2]
    ev, pending, tail = [], {}, []  # pending: tool_use_id -> [("skill"|"after"|"mcp", event)]
    for line in path.open(encoding="utf-8", errors="replace"):
        try:
            o = json.loads(line)
        except Exception:
            continue
        m, ts, sid = o.get("message") or {}, o.get("timestamp", ""), o.get("sessionId", path.stem)
        ct = m.get("content")
        if o.get("type") == "user" and isinstance(ct, str) and not o.get("isMeta"):
            ev.append({"k": "user", "text": ct[:600], "ts": ts, "sid": sid})
        if not isinstance(ct, list):
            continue
        for b in ct:
            if b.get("type") == "tool_use":
                n, targets = b.get("name", ""), []
                if n == "Skill":
                    e = {"k": "skill", "name": (b.get("input") or {}).get("skill", "?"), "ts": ts, "sid": sid, "next": 0, "next_err": 0}
                    ev.append(e); tail.append(e); targets.append(("skill", e))
                else:
                    for e in tail:  # the next 15 tool calls after a skill = what it led to
                        if e["next"] < 15 and e["sid"] == sid:
                            e["next"] += 1; targets.append(("after", e))
                    if n.startswith("mcp__"):
                        _, srv, *tool = n.split("__")
                        e = {"k": "mcp", "server": srv, "tool": "__".join(tool), "ts": ts, "sid": sid, "err": False}
                        ev.append(e); targets.append(("mcp", e))
                pending[b.get("id")] = targets
            elif b.get("type") == "tool_result" and b.get("is_error"):
                for kind, e in pending.get(b.get("tool_use_id"), []):
                    if kind == "after":
                        e["next_err"] += 1
                    elif kind == "mcp":
                        e["err"] = True
                    else:
                        e["load_err"] = True
    _cache[path] = (st.st_mtime, st.st_size, ev)
    return ev


def _triggers(desc):
    """Phrases a description promises to trigger on: 'quoted' or “quoted” or (e.g. a, b)."""
    t = re.findall(r"['\"“‘「]([^'\"”’」]{2,40})['\"”’」]", desc)
    return [x.strip().lower() for x in t if not x.startswith("/")]


def observe(project, days=90):
    cutoff = time.strftime("%Y-%m-%dT", time.gmtime(time.time() - days * 86400))
    events = []
    for f in (CLAUDE / "projects").glob("*/*.jsonl"):
        proj_dir = f.parent.name
        for e in _parse(f):
            if e.get("ts", "") >= cutoff or e["k"] == "user" and e["ts"] >= cutoff:
                events.append({**e, "proj": proj_dir})
    sk = {s["name"]: s for s in skills(project)}
    used = {}
    for e in events:
        if e["k"] == "skill":
            u = used.setdefault(e["name"], {"uses": 0, "last": "", "projects": set(), "sessions": set(), "next": 0, "next_err": 0, "load_err": 0})
            u["uses"] += 1; u["last"] = max(u["last"], e["ts"]); u["projects"].add(e["proj"]); u["sessions"].add(e["sid"])
            u["next"] += e["next"]; u["next_err"] += e["next_err"]; u["load_err"] += bool(e.get("load_err"))
    # missed triggers: user wrote a trigger phrase from the description, but that skill never ran in that session
    sess_skills = {}
    for e in events:
        if e["k"] == "skill":
            sess_skills.setdefault(e["sid"], set()).add(e["name"].split(":")[-1])
    users = [e for e in events if e["k"] == "user"]
    rows = []
    for name, s in sk.items():
        if name.startswith("/"):
            continue
        short = name.split(":")[-1]
        u = used.get(name) or used.get(short) or {"uses": 0, "last": "", "projects": set(), "sessions": set(), "next": 0, "next_err": 0, "load_err": 0}
        trig = _triggers(s["description"])
        missed = [x for x in users if any(t in x["text"].lower() for t in trig) and short not in sess_skills.get(x["sid"], set())] if trig else []
        verdict, why = "unknown", "描述沒有可比對的觸發詞"
        if u["uses"] == 0 and trig:
            verdict, why = ("never-fired", f"{days} 天內從未被叫用；對話裡出現觸發詞 {len(missed)} 次")
        elif u["uses"] == 0:
            verdict, why = "never-fired", f"{days} 天內從未被叫用"
        else:
            rate = u["next_err"] / u["next"] if u["next"] else 0
            miss_ratio = len(missed) / (len(missed) + len(u["sessions"])) if trig else 0
            if u["load_err"] or s["broken_refs"]:
                verdict, why = "broken", "載入失敗或引用的檔案不存在"
            elif rate > 0.25:
                verdict, why = "noisy", f"叫用後 15 步內工具錯誤率 {rate:.0%}"
            elif miss_ratio > 0.5:
                verdict, why = "under-triggered", f"觸發詞出現 {len(missed)} 次沒叫用，只叫用 {len(u['sessions'])} 個 session"
            else:
                verdict, why = "healthy", f"叫用 {u['uses']} 次，錯誤率 {rate:.0%}"
        rows.append({"name": name, "scope": s["scope"], "uses": u["uses"], "sessions": len(u["sessions"]),
                     "projects": sorted(u["projects"]), "last": u["last"], "after_tools": u["next"],
                     "after_errors": u["next_err"], "missed_triggers": len(missed),
                     "missed_samples": [m["text"][:120] for m in missed[:3]], "broken_refs": s["broken_refs"],
                     "verdict": verdict, "why": why, "claim": s["description"]})
    mc = {}
    for e in events:
        if e["k"] == "mcp":
            m = mc.setdefault(e["server"], {"server": e["server"], "calls": 0, "errors": 0, "last": "", "tools": {}})
            m["calls"] += 1; m["errors"] += e["err"]; m["last"] = max(m["last"], e["ts"])
            m["tools"][e["tool"]] = m["tools"].get(e["tool"], 0) + 1
    return {"days": days, "skills": sorted(rows, key=lambda r: -r["uses"]),
            "mcp": sorted(mc.values(), key=lambda r: -r["calls"]),
            "note": "啟發式：從 transcript 推斷。「錯誤率」是叫用後 15 次工具呼叫的失敗比例，不等於 skill 好壞；「觸發詞」取自描述裡的引號片段。"}


def inventory(project):
    project = str(Path(project).resolve())
    den = denied_skills(project)
    sk = skills(project)
    for s in sk:
        s["denied_here"] = s["name"] in den
        s["plugin_key"] = s["origin"] if s["scope"] == "plugin" else None
    return {"project": project, "skills": sk, "mcp": mcp_servers(project)}


def read_doc(project, path):
    """Only files the inventory itself lists (plus siblings inside a listed skill dir) can be read."""
    p = Path(path).resolve()
    inv = inventory(project)
    ok = {Path(s["path"]).resolve() for s in inv["skills"]} | {Path(m["path"]).resolve() for m in inv["mcp"]}
    dirs = [Path(s["dir"]).resolve() for s in inv["skills"] if s["origin"] != "commands"]
    if p in ok and p.name in (".claude.json",):
        raise PermissionError("~/.claude.json 含敏感設定，請改看上面遮蔽後的 config")
    if not (p in ok or any(d in p.parents for d in dirs)) or not p.is_file() or p.stat().st_size > 400_000:
        raise PermissionError("not an inventoried file")
    if p.name in (".claude.json", "settings.json", ".mcp.json"):
        return json.dumps(_mask_all(_json(p)), ensure_ascii=False, indent=1)
    return p.read_text(encoding="utf-8", errors="replace")


def _mask_all(d):
    if isinstance(d, dict):
        return {k: ("***" if k.lower() in ("env", "headers", "oauthaccount", "apikey", "token") else _mask_all(v)) for k, v in d.items()
                if k not in ("projects", "cachedGrowthBookFeatures", "cachedFeatureFlags", "userID")}
    if isinstance(d, list):
        return [_mask_all(x) for x in d]
    return d


# ---------- toggles: the only writes in this module. Each backs the file up first. ----------

def _write_json(p, mutate):
    p = Path(p)
    data = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
    if p.exists():
        bak = CLAUDE / "backups" / f"conclave-{p.name}.{time.strftime('%Y%m%d-%H%M%S')}"
        bak.parent.mkdir(parents=True, exist_ok=True)
        bak.write_text(p.read_text(encoding="utf-8"), encoding="utf-8")
    mutate(data)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".conclave-tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(p)


def set_mcp(project, name, disabled):
    """Per-project switch (~/.claude.json projects[proj].disabledMcpServers). The server stays configured."""
    proj = str(Path(project).resolve())
    if name not in {m["name"] for m in mcp_servers(proj)}:
        raise ValueError("unknown MCP server")

    def m(d):
        lst = d.setdefault("projects", {}).setdefault(proj, {}).setdefault("disabledMcpServers", [])
        if disabled and name not in lst: lst.append(name)
        if not disabled and name in lst: lst.remove(name)
    _write_json(HOME / ".claude.json", m)


def set_plugin(key, enabled):
    if key not in {p["key"] for p in _plugins()}:
        raise ValueError("unknown plugin")
    _write_json(CLAUDE / "settings.json", lambda d: d.setdefault("enabledPlugins", {}).__setitem__(key, bool(enabled)))


def set_skill(project, name, disabled):
    """Project-local deny rule Skill(name) in <proj>/.claude/settings.local.json (not committed)."""
    proj = Path(project).resolve()
    if name.startswith("/") or name not in {s["name"] for s in skills(proj)}:
        raise ValueError("unknown skill")
    rule = f"Skill({name})"

    def m(d):
        lst = d.setdefault("permissions", {}).setdefault("deny", [])
        if disabled and rule not in lst: lst.append(rule)
        if not disabled and rule in lst: lst.remove(rule)
    _write_json(proj / ".claude" / "settings.local.json", m)


def denied_skills(project):
    d = _json(Path(project) / ".claude" / "settings.local.json").get("permissions", {}).get("deny", [])
    return {r[6:-1] for r in d if r.startswith("Skill(") and r.endswith(")")}
