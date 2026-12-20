"""Project-scoped advisory routing. Never launch workers or call a model."""

from i18n import t
import argparse
import fcntl
import hashlib
import json
import os
import re
import runpy
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HOME = Path.home()
HERE = Path(__file__).resolve().parent
DIRECT = ("codex", "claude", "agy", "gemini")
ROLES = {
    "code": ("codex", "claude", "gemini", "agy"),
    "architecture": ("codex", "claude", "gemini", "agy"),
    "design": ("claude", "codex", "agy", "gemini"),
    "story": ("claude", "gemini", "agy", "codex"),
    "docs": ("gemini", "claude", "codex", "agy"),
    "visual": ("agy", "gemini", "claude", "codex"),
    "video": ("agy", "gemini", "codex", "claude"),
    "tests": ("agy", "codex", "gemini", "claude"),
    "review": ("claude", "codex", "agy", "gemini"),
}
SIZES = {"small": 1, "normal": 1, "large": 2, "critical": 3}
ORCA_ID = {"agy": "antigravity"}

SAFE = re.compile(r"[a-z][a-z0-9_-]{0,63}")
MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/+-]{0,149}")
PROVIDERS = {"anthropic", "openai", "google"}


def read_json(p, default):
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return default


def write_json(path, value):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(value, f, ensure_ascii=False, indent=2)
    os.replace(f.name, path)


def cli():
    if os.getenv("ORCA_CLI_COMMAND"):
        return os.environ["ORCA_CLI_COMMAND"]
    if os.getenv("ORCA_DEV_REPO_ROOT"):
        return "orca-dev"
    if sys.platform.startswith("linux") and not os.getenv("ORCA_TERMINAL_HANDLE"):
        return "orca-ide"
    return "orca"


def inventory(force=False):
    path = CONFIG / "inventory.json"
    cache = read_json(path, {})
    now = time.time()
    if (
        not isinstance(cache, dict)
        or type(cache.get("at")) not in (int, float)
        or not isinstance(cache.get("ids"), list)
    ):
        cache = {}
    if force or now - cache.get("at", 0) > 600:
        try:
            r = subprocess.run(
                [cli(), "agent", "installed", "--environment", "local", "--json"],
                capture_output=True,
                timeout=5 if force else 1.2,
            )
            reply = json.loads(r.stdout)
            if not isinstance(reply, dict) or not reply.get("ok"):
                raise ValueError()
            ids = [
                a["id"] for a in reply["result"]["agents"] if SAFE.fullmatch(a["id"])
            ]
            cache = {"at": now, "ids": ids}
            write_json(path, cache)
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
            if force:
                print(t('Orca 查詢失敗，僅使用未過期快取'), file=sys.stderr)
    return (
        cache.get("ids", []) if 0 <= now - cache.get("at", 0) < 3600 else []
    ), cache.get("at", 0)


def check_profile(name, p, cwd):
    if p.get("enabled") is not True:
        return "候補"
    if p.get("cost") not in ("free", "local"):
        return "費用未確認"
    if not MODEL.fullmatch(p.get("model", "")):
        return "模型未指定"
    if not shutil.which(p.get("executable", name)):
        return "CLI 未找到"
    if name in ("kilo", "opencode2"):
        family = "kilo" if name == "kilo" else "opencode"
        if any(
            k in os.environ
            for k in [
                "XDG_CONFIG_HOME",
                "OPENCODE_CONFIG",
                "OPENCODE_CONFIG_DIR",
                "OPENCODE_CONFIG_CONTENT",
                "KILO_CONFIG",
                "KILO_CONFIG_DIR",
                "KILO_CONFIG_CONTENT",
            ]
        ):
            return "有設定覆寫"
        root = Path(cwd).resolve()
        for base in (root, *root.parents):
            if any(
                (base / f).exists()
                for f in (family + ".json", family + ".jsonc", "." + family)
            ):
                return "需檢查專案覆寫"
        fn = "kilo/kilo.jsonc" if name == "kilo" else "opencode/opencode.json"
        data = read_json(HOME / ".config" / fn, {})
        if not isinstance(data, dict) or data.get("model") != p["model"]:
            return "預設模型不符"
        if name == "kilo":
            denied = set(data.get("disabled_providers", []))
            if data.get("small_model") != p["model"] or not p["model"].endswith(
                "/free"
            ):
                return "副模型或免費設定不符"
        else:
            denied = {
                a.get("resource")
                for a in data.get("policies", [])
                if a.get("action") == "provider.use" and a.get("effect") == "deny"
            }
            if (
                not p["model"].endswith("-free")
                or data.get("small_model", p["model"]) != p["model"]
            ):
                return "免費設定不符"
        if not PROVIDERS <= denied:
            return "付費來源未完整封鎖"
    return "可候選"


def quotas(now):
    """Use Conclave's readers without initiating a refresh or a CLI login."""
    u = runpy.run_path(str(HERE / "usage"))
    read = u["read_json"]
    out = {n: [] for n in DIRECT}

    def add(name, at, label, pct, reset):
        if not isinstance(at, (int, float)) or not 0 <= now - at <= 1800:
            return
        if type(pct) not in (float, int) or not 0 <= pct <= 100:
            return
        ts = u["to_epoch"](reset)
        if reset is not None and (not ts or ts <= now):
            return
        out[name].append(
            dict(window=label, left=round(100 - pct, 2), reset=ts, at=int(at))
        )

    for name in ("codex", "claude", "agy"):
        try:
            if name == "agy":
                data, at = u["agy_newest"]()
                for g in (data or {}).get("groups", []):
                    if g.get("name") != "Gemini Models":
                        continue
                    for b in g.get("buckets", []):
                        if (
                            not b.get("disabled")
                            and b.get("remaining_fraction") is not None
                        ):
                            add(
                                name,
                                at,
                                b.get("window"),
                                100 * (1 - float(b["remaining_fraction"])),
                                b.get("reset_time"),
                            )
                continue
            if name == "codex":
                cached, _ = read(u["OWN_CODEX"])
                sources = [u["codex_from_sessions"]() or (0, {})]
                if cached:
                    sources.append((cached.get("at", 0), cached.get("rate_limits", {})))
                keys = ("primary", "secondary")
            else:
                sources = []
                for path in u["CLAUDE_CACHES"]:
                    d, t = read(path)
                    if d:
                        sources.append((d.get("at", t), d.get("rate_limits", {})))
                keys = ("five_hour", "seven_day")
            at, data = max(sources, key=lambda x: x[0], default=(0, {}))
            if name == "codex" and data.get("limit_id") not in ("codex", None):
                continue
            for k in keys:
                b = data.get(k) or {}
                add(
                    name,
                    at,
                    k,
                    b.get("used_percent", b.get("used_percentage")),
                    b.get("resets_at") or b.get("reset_at"),
                )
        except (AttributeError, TypeError, ValueError, OSError, OverflowError):
            out[name] = []
    return out


MIN_SAMPLES = 5


def records(now, days):
    for path in ROOT.glob("*.json"):
        if not re.fullmatch("[a-f0-9]{12}", path.stem) or path.is_symlink():
            continue
        d = read_json(path, None)
        if (
            isinstance(d, dict)
            and d.get("schema") == "conclave.route/1"
            and d.get("id") == path.stem
            and type(d.get("ts")) in (int, float)
            and 0 <= now - d["ts"] <= days * 86400
            and isinstance(d.get("attempts"), list)
        ):
            yield path, d


def history(now, scope=None):
    stats = {}
    for _, d in records(now, 30):
        if scope and (d["backend"], d["role"], d["size"]) != scope:
            continue
        for event in d.get("attempts", []):
            if event["qa"] == "untested":
                continue
            k = (event["agent"], event.get("model"), d["role"])
            a = stats.setdefault(
                k,
                dict(
                    agent=k[0],
                    model=k[1],
                    role=k[2],
                    count=0,
                    passed=0,
                    rework=0,
                    seconds=0,
                ),
            )
            a["count"] += 1
            a["passed"] += event["qa"] == "pass"
            a["rework"] += event.get("rework", False)
            a["seconds"] += event["seconds"]
    return stats


def rank(rows, role, size, public, stats, now, backend):
    """Hard exclusions precede quota, specialty and reported outcomes."""

    def key(pair):
        name, row = pair
        h = stats.get((name, row.get("model"), role), {})
        if h.get("count", 0) < MIN_SAMPLES:
            h = {}
        quality = (h.get("passed", 0) + 2 - h.get("rework", 0)) / (
            h.get("count", 0) + 3
        )
        order = ROLES[role]
        return (
            not row["extra"],
            -row["tier"],
            -quality,
            order.index(name) if name in order else len(order),
            h.get("seconds", 0) / max(1, h.get("count", 0)),
            name,
        )

    for name, r in rows.items():
        r["tier"] = 0
        if r["reason"]:
            continue
        if r["extra"]:
            if (
                not public
                or size not in ("small", "normal")
                or role not in ("docs", "tests", "review", "code")
                or (role == "code" and size != "small")
            ):
                r["reason"] = "限公開低風險"
            elif role not in r["roles"]:
                r["reason"] = "未授權此職能"
            else:
                r["tier"] = 1
            continue
        wins = r["windows"]
        if not wins:
            r["reason"] = "額度未知"
            continue
        low = min(w["left"] for w in wins)
        if low <= 5:
            r["reason"] = "停止新增"
        elif low < 20 and size != "critical":
            r["reason"] = "保留給關鍵任務"
        else:
            r["tier"] = 4 if low >= 70 else 3 if low >= 40 else 2 if low >= 20 else 1
            if 20 <= low < 40 and all(
                0 < (w["reset"] or 0) - now <= 1800 for w in wins if w["left"] < 40
            ):
                r["tier"] += 1
    eligible = [name for name, r in sorted(rows.items(), key=key) if not r["reason"]]
    # A reviewer can be available without being allowed to implement.
    if backend == "herdr":
        leads = {
            "code": ("claude",),
            "architecture": ("claude",),
            "tests": ("agy",),
            "review": ("codex", "claude"),
            "visual": ("codex", "agy"),
            "video": ("agy",),
        }.get(role, ("claude",))
        reviewers = ("codex", "claude")
    else:
        leads = (
            ("agy", "codex")
            if role in ("tests", "visual", "video", "review")
            else ("codex",)
        )
        reviewers = ("codex", "agy")
    primary = [n for n in eligible if n in leads or rows[n]["extra"]]
    for n in eligible:
        rows[n]["lead"] = n in primary
        if n not in primary and n not in reviewers:
            rows[n]["reason"] = "不符職能"
    plan = primary[:1]
    if SIZES[size] > 1 and plan:
        others = [n for n in eligible if n != plan[0] and n in reviewers]
        others.sort(key=lambda n: (-rows[n]["tier"], ROLES["review"].index(n)))
        plan += others[: SIZES[size] - 1]
    return plan, primary


def paused(name, now):
    paths = [CONFIG / (name + ".pause")]
    if not os.getenv("CONCLAVE_CONFIG"):
        paths.append(
            Path(tempfile.gettempdir())
            / ("agent-route-" + str(os.getuid()))
            / (name + ".pause")
        )
    for path in paths:
        data = read_json(path, {})
        if (
            isinstance(data, dict)
            and isinstance(data.get("until"), (float, int))
            and data["until"] > now
        ):
            return True
    return False


def snapshot(args):
    now = int(time.time())
    backend = args.backend
    installed, at = inventory(args.refresh) if backend == "orca" else ([], 0)
    q = quotas(now)
    rows = {}
    for name in DIRECT:
        provider = ORCA_ID.get(name, name)
        if backend == "orca":
            reason = (
                "Orca 政策排除"
                if name == "claude"
                else ""
                if provider in installed
                else "未偵測"
            )
        else:
            reason = (
                "Herdr 未支援"
                if name == "gemini"
                else ""
                if shutil.which(name)
                else "未偵測"
            )
        if not reason and paused(name, now):
            reason = "冷卻中"
        rows[name] = dict(
            extra=False,
            reason=reason,
            windows=q[name],
            model=None,
            provider=provider if backend == "orca" else name,
        )
    if backend == "orca":
        path = CONFIG / "pool.json"
        if not path.exists() and not os.environ.get("CONCLAVE_CONFIG"):
            path = HOME / ".local/share/agent-route/pool.json"
        profiles = read_json(path, {})
        if not isinstance(profiles, dict):
            profiles = {}
        for name in sorted(set(installed) | set(profiles)):
            if not SAFE.fullmatch(name) or name in (
                *DIRECT,
                "antigravity",
                "self",
                "none",
            ):
                continue
            p = profiles.get(name, {})
            try:
                if not isinstance(p, dict) or not isinstance(p.get("roles", []), list):
                    raise ValueError
                state = check_profile(name, p, Path.cwd()) if p else "待登記"
                if name not in installed:
                    state = "未偵測"
                if name.startswith("claude"):
                    state = "Orca 政策排除"
                if state == "可候選":
                    state = ""
                if not state and paused(name, now):
                    state = "冷卻中"
                model = p.get("model")
                if not isinstance(model, str) or not MODEL.fullmatch(model):
                    model = None
                roles = [k for k in ROLES if k in p.get("roles", [])]
            except (AttributeError, ValueError, TypeError, OSError):
                state, model, roles = "設定錯誤", None, []
            rows[name] = dict(
                extra=True,
                reason=state,
                model=model,
                provider=name,
                windows=[],
                roles=roles,
            )
    role, size = args.role, args.size
    plan, eligible = rank(
        rows, role, size, args.public, history(now, (backend, role, size)), now, backend
    )
    return dict(
        schema="conclave.route/1",
        ts=now,
        project=Path.cwd().name,
        role=role,
        size=size,
        backend=backend,
        public=args.public,
        inventory_at=at,
        rows=rows,
        plan=plan,
        eligible=eligible,
        missing=SIZES[size] - len(plan),
        attempts=[],
    )


def record(args, ap):
    if not re.fullmatch("[a-f0-9]{12}", args.id):
        ap.error(t('調度 ID 格式錯誤'))
    path = ROOT / (args.id + ".json")
    d = read_json(path, None)
    if not d or d.get("id") != args.id:
        ap.error(t('此工作目錄沒有這筆調度'))
    if args.action == "show":
        return d
    if args.action == "verify":
        if d["backend"] != "orca":
            ap.error(t('只有 Orca 可對照 Dispatch'))
        return verify(d)
    if d.get("board"):
        ap.error(t('看板任務請使用 swarm task --done'))
    if d.get("closed"):
        ap.error(t('此調度已結案'))
    agent = args.agent
    if agent not in d["eligible"]:
        ap.error(t('執行者不在當次允許名單'))
    previous = d["attempts"]
    if any(x["agent"] == agent for x in previous):
        ap.error(t('同一代理已登記失敗'))
    ids = args.dispatch
    if len(set(ids)) != len(ids) or any(
        not re.fullmatch("[a-zA-Z0-9._:-]{3,140}", x)
        or any(x in e["dispatch"] for e in previous)
        for x in ids
    ):
        ap.error(t('派工 ID 重複或格式不符'))
    now = int(time.time())
    row = d["rows"][agent]
    attempt = dict(
        agent=agent,
        model=row["model"],
        dispatch=ids,
        at=now,
        seconds=max(0, now - (previous[-1]["at"] if previous else d["ts"])),
    )
    if d["backend"] == "herdr" and ids:
        ap.error(t('Herdr 不使用 Orca Dispatch'))
    if previous and row["extra"] != d["rows"][previous[0]["agent"]]["extra"]:
        ap.error(t('跨成本類別需另開調度'))
    if args.action == "done":
        review = args.review
        if review not in ("self", "none"):
            if (
                review == agent
                or review not in d["rows"]
                or d["rows"][review]["reason"]
                or d["rows"][review]["extra"]
                or (review == "agy" and d["backend"] == "herdr")
                or any(x["agent"] == review for x in previous)
            ):
                ap.error(t('請使用另一個允許的正式複核者或 self / none'))
        if d["backend"] == "orca" and len(ids) < int(row["extra"]) + int(
            review not in ("self", "none")
        ):
            ap.error(t('請附上實際派工的 --dispatch ID'))
        attempt.update(
            qa=args.qa,
            review=review,
            rework=args.rework,
            tokens=args.tokens,
            usd=args.usd,
            rating=args.rating,
        )
        d["closed"] = now
        d.pop("next", None)
    else:
        if d["backend"] == "orca" and not ids:
            ap.error(t('請附上失敗的 --dispatch ID'))
        attempt.update(qa="failed", reason=args.reason)
        seconds = 3600 if args.reason == "quota" else 900
        write_json(CONFIG / (agent + ".pause"), {"until": now + seconds})
        live = snapshot(
            argparse.Namespace(
                **{k: d[k] for k in ["backend", "size", "role", "public"]},
                refresh=False,
            )
        )
        excluded = {agent} | {x["agent"] for x in previous}
        d["next"] = next(
            (
                n
                for n in live["eligible"]
                if n not in excluded
                and n in d["eligible"]
                and live["rows"][n]["model"] == d["rows"][n]["model"]
                and live["rows"][n]["extra"] == row["extra"]
            ),
            None,
        )
    previous.append(attempt)
    write_json(path, d)
    return d


def verify(d):
    ids = [i for event in d["attempts"] for i in event["dispatch"]]
    if not ids:
        return {"verification": {}, "note": "未回報 Dispatch ID"}
    try:
        r = subprocess.run(
            [
                cli(),
                "orchestration",
                "worker-list",
                "--environment",
                "local",
                "--limit",
                "100",
                "--full",
                "--json",
            ],
            capture_output=True,
            timeout=10,
        )
        body = json.loads(r.stdout)
        if not body.get("ok"):
            raise ValueError()
        workers = {w["dispatchId"]: w for w in body["result"]["workers"]}
    except (
        ValueError,
        TypeError,
        AttributeError,
        KeyError,
        subprocess.TimeoutExpired,
        OSError,
    ):
        return {"verification": {}, "note": "Orca 無法查詢，尚未核實"}
    return {
        "verification": {
            i: {
                k: workers[i].get(k)
                for k in ("taskId", "dispatchStatus", "workerState", "terminalState")
            }
            if i in workers
            else None
            for i in ids
        },
        "note": "最近 100 筆本機派工，僅核對 ID 與狀態。查無不代表未派工。",
    }


def render(d):
    if "recent" in d:
        print(t('目前工作目錄｜建議與回報'))
        for x in d["recent"]:
            print(
                x["id"],
                x["backend"],
                x["role"],
                " → ".join(x["plan"]) or t('無人選'),
                t(x["result"]),
            )
        return
    if "stats" in d:
        print(t('近 30 天自報｜代理 / 職能 / 件數 / 通過 / 返工 / 平均秒數（含等待）'))
        for a in d["stats"]:
            print(
                a["agent"],
                a["model"] or "",
                a["role"],
                a["count"],
                a["passed"],
                a["rework"],
                round(a["seconds"] / a["count"]),
            )
        return
    if "verification" in d:
        print(t(d["note"]))
        for i, w in d["verification"].items():
            print(i, w or t('未核實'))
        return
    print(d["project"], d["backend"], d["role"], d["size"], d.get("id", t('預覽')))
    print(t('建議（未派工）'), " → ".join(d["plan"]) or t('無可用人選'), t('缺額'), d["missing"])
    for n, r in d["rows"].items():
        windows = " / ".join(
            str(x["window"]) + " " + str(x["left"]) + "%" for x in r["windows"]
        )
        print(
            n,
            windows or r["model"] or "—",
            t(r["reason"]) or (t('主責候選') if r.get("lead") else t('複核候選')),
        )
    for e in d["attempts"]:
        print(t('回報'), e["agent"], e["qa"], e.get("review", ""), *e["dispatch"])
    if "next" in d:
        print(t('確認前次工作停止後，建議轉交'), d["next"] or t('暫停，請 PM 核對'))


def metric_flags(p):
    p.add_argument("--tokens", type=nonnegative)
    p.add_argument("--usd", type=amount)
    p.add_argument("--rating", type=int, choices=range(1, 6))


def nonnegative(value):
    n = int(value)
    if n < 0:
        raise argparse.ArgumentTypeError(t('需為非負數'))
    return n


def amount(value):
    n = float(value)
    if not 0 <= n < float("inf"):
        raise argparse.ArgumentTypeError(t('需為有限非負數'))
    return n


def configure(config):
    global CONFIG, ROOT
    CONFIG = config / "route"
    ROOT = CONFIG / hashlib.sha256(os.fsencode(Path.cwd().resolve())).hexdigest()[:20]


def main(argv, config):
    configure(config)
    ap = argparse.ArgumentParser(
        prog="swarm route",
        description=t('單一專案的代理分工建議與驗收紀錄。只查詢，不啟動代理。'),
    )
    sub = ap.add_subparsers(dest="action", required=True)
    for action in (
        "recommend",
        "begin",
        "show",
        "done",
        "fail",
        "verify",
        "stats",
        "status",
    ):
        p = sub.add_parser(action)
        p.add_argument("--json", action="store_true")
        if action in ("recommend", "begin"):
            p.add_argument("role", choices=ROLES)
            p.add_argument("size", choices=SIZES, nargs="?", default="normal")
            p.add_argument("--backend", choices=("herdr", "orca"), default="herdr")
            p.add_argument(
                "--public", action="store_true", help=t('明確公開、非敏感、低風險')
            )
            p.add_argument("--refresh", action="store_true", help=t('重查 Orca 安裝清單'))
        elif action not in ("stats", "status"):
            p.add_argument("id")
            if action in ("done", "fail"):
                p.add_argument("agent")
                p.add_argument("--dispatch", action="append", default=[])
                if action == "done":
                    p.add_argument(
                        "qa", choices=("pass", "partial", "failed", "untested")
                    )
                    p.add_argument("--review", default="none")
                    p.add_argument("--rework", action="store_true")

                    metric_flags(p)
                else:
                    p.add_argument("reason", choices=("quota", "error", "quality"))
    args = ap.parse_args(argv)
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (ROOT / "route.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action in ("begin", "recommend"):
            d = snapshot(args)
            if args.action == "begin":
                d["id"] = secrets.token_hex(6)
                write_json(ROOT / (d["id"] + ".json"), d)
        elif args.action == "status":
            d = {"recent": []}
            for f in sorted(
                ROOT.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True
            )[:10]:
                task = read_json(f, {})
                if (
                    not isinstance(task, dict)
                    or task.get("schema") != "conclave.route/1"
                ):
                    continue
                events = task["attempts"]
                result = (
                    "尚無回報"
                    if not events
                    else events[-1]["agent"] + " " + events[-1]["qa"]
                )
                d["recent"].append(
                    dict(
                        id=task["id"],
                        backend=task["backend"],
                        role=task["role"],
                        plan=task["plan"],
                        result=result,
                    )
                )
        elif args.action == "stats":
            stats = list(history(time.time()).values())
            for a in stats:
                a.update(
                    pass_rate=a["passed"] / a["count"],
                    rework_rate=a["rework"] / a["count"],
                    mean_seconds=a["seconds"] / a["count"],
                )
            d = {"stats": stats}
        else:
            d = record(args, ap)
    if args.json:
        print(json.dumps(d, ensure_ascii=False))
    else:
        render(d)
