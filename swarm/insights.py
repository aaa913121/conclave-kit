"""Local, project-scoped observations. Never retain message bodies or task titles."""

from i18n import t
import argparse
import collections
import contextlib
import fcntl
import json
import os
import re
import sys
import time

import agent_route as route


@contextlib.contextmanager
def locked(config):
    route.configure(config)
    root = route.ROOT
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / "route.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield root


def observe(config, board, task, args=None, post=None):
    key = task.get("observation", "")
    if os.getenv("CONCLAVE_INSIGHTS") == "0" or not re.fullmatch("[0-9a-f]{12}", key):
        return
    try:
        with locked(config) as root:
            path = root / (key + ".json")
            if args and args.done is None:
                if path.exists():
                    return
                if args.role:
                    d = route.snapshot(
                        argparse.Namespace(
                            role=args.role,
                            size=args.size,
                            backend="herdr",
                            public=False,
                            refresh=False,
                        )
                    )
                    d["project"] = "local"
                else:
                    d = dict(
                        schema="conclave.route/1",
                        project="local",
                        ts=int(time.time()),
                        backend="herdr",
                        role="unknown",
                        size=args.size,
                        rows={},
                        attempts=[],
                        plan=[],
                        eligible=[],
                        missing=0,
                        public=False,
                    )
                d.update(id=key, board=True, deliveries={})
                route.write_json(path, d)
                if args.role:
                    route.render(d)
                return
            d = route.read_json(path, {})
            if not d.get("board") or d.get("id") != key:
                return
            if post:
                deliveries = {}
                for member in post["to"]:
                    agent = board["members"].get(member, {}).get("agent")
                    state = post.get("delivery", {}).get(member, "unknown")
                    if agent in route.DIRECT:
                        deliveries.setdefault(agent, []).append(state)
                d["deliveries"][str(post["seq"])] = deliveries
            elif not d.get("closed"):
                now = int(time.time())
                d["closed"] = now
                if args and args.actual:
                    d["attempts"].append(
                        dict(
                            agent=args.actual,
                            qa=args.qa,
                            review=args.review,
                            rework=args.rework,
                            at=now,
                            seconds=max(0, now - d["ts"]),
                            model=None,
                            dispatch=[],
                            tokens=args.tokens,
                            usd=args.usd,
                            rating=args.rating,
                        )
                    )
            route.write_json(path, d)
    except Exception as error:
        # A committed board operation must never be retried because of analytics.
        print(t('Insights 未寫入，請勿重派：') + type(error).__name__, file=sys.stderr)


def report(records, days):
    counts = collections.Counter()
    failures = collections.Counter()
    groups = {}
    decisions = {}
    tips = []
    for d in records:
        counts["tasks"] += 1
        counts["closed" if d.get("closed") else "open"] += 1
        for delivery in d.get("deliveries", {}).values():
            for states in delivery.values():
                counts["recipients"] += len(states)
                counts["delivery_issues"] += sum(
                    s in ("failed", "blocked", "no-terminal") for s in states
                )
        attempts = d["attempts"]
        if d.get("plan"):
            counts["recommended"] += 1
            if attempts:
                counts["comparable"] += 1
                counts["adopted"] += attempts[0]["agent"] == d["plan"][0]
        if not attempts or attempts[-1]["qa"] == "untested":
            if d.get("closed"):
                counts["unassessed"] += 1
        if len(attempts) > 1:
            counts["switched"] += 1
        for i, a in enumerate(attempts):
            if a.get("reason"):
                failures[a["reason"]] += 1
            if a["qa"] == "untested":
                continue
            key = (
                d["backend"],
                d["role"],
                d["size"],
                a["agent"],
                a.get("model") or "-",
            )
            g = groups.setdefault(key, collections.Counter())
            g["n"] += 1
            g["pass"] += a["qa"] == "pass"
            g["rework"] += bool(a.get("rework"))
            g["seconds"] += a["seconds"]
            if i == 0:
                g["first"] += 1
                g["clean"] += a["qa"] == "pass" and not a.get("rework")
            for field in ("tokens", "usd", "rating"):
                if a.get(field) is not None:
                    g[field] += a[field]
                    g[field + "_samples"] += 1
        if d.get("closed") and attempts and attempts[-1]["qa"] != "untested":
            last = attempts[-1]
            decision = (
                "no_plan"
                if not d["plan"]
                else "adopted"
                if attempts[0]["agent"] == d["plan"][0]
                else "override"
            )
            review = last.get("review", "none")
            tier = (
                "extra" if d["rows"].get(last["agent"], {}).get("extra") else "direct"
            )
            k = (
                d["backend"],
                d["role"],
                d["size"],
                decision,
                tier,
                review if review in ("self", "none") else "independent",
            )
            c = decisions.setdefault(k, collections.Counter())
            c["tasks"] += 1
            c["passed"] += last["qa"] == "pass"
            c["rework"] += len(attempts) > 1 or bool(last.get("rework"))
    rows = []
    for key, g in sorted(groups.items()):
        row = dict(zip(("backend", "role", "size", "agent", "model"), key))
        row.update(
            n=g["n"],
            pass_rate=g["pass"] / g["n"],
            rework_rate=g["rework"] / g["n"],
            first_pass=g["clean"] / g["first"] if g["first"] else None,
            first_samples=g["first"],
            mean_seconds=round(g["seconds"] / g["n"], 1),
            tokens=g.get("tokens"),
            usd=g.get("usd"),
            rating=g["rating"] / g["rating_samples"] if g["rating_samples"] else None,
            samples={f: g[f + "_samples"] for f in ("usd", "rating", "tokens")},
        )
        rows.append(row)
        if g["n"] >= route.MIN_SAMPLES and row["rework_rate"] >= 0.3:
            tips.append(" / ".join(key) + " 返工率達三成，請檢查需求與驗收紀錄。")
    if counts["unassessed"]:
        tips.append("有結案缺少驗收，請在結案時填寫主責與 QA。")
    if counts["delivery_issues"]:
        tips.append("有派工未送達，請核對成員狀態再決定是否補派。")
    if not any(r["n"] >= route.MIN_SAMPLES for r in rows):
        tips.append("同組樣本不足，暫不比較代理表現。")
    return dict(
        schema="conclave.insights/1",
        days=days,
        counts=dict(counts),
        failures=dict(failures),
        agents=rows,
        decisions=[
            dict(
                zip(("backend", "role", "size", "decision", "source", "review"), k), **c
            )
            for k, c in sorted(decisions.items())
        ],
        tips=tips,
    )


def main(argv, config):
    p = argparse.ArgumentParser(prog="swarm insights")
    p.add_argument("--days", type=int, default=30)
    p.add_argument("--json", action="store_true", help=t('匯出彙總，不含任務與派工 ID'))
    p.add_argument(
        "--clear-closed",
        action="store_true",
        help=t('清除指定期間內開始且已結案的本專案紀錄'),
    )
    p.add_argument("--yes", action="store_true")
    a = p.parse_args(argv)
    if not 1 <= a.days <= 36500 or a.clear_closed != a.yes:
        p.error(t('天數 1–36500，清除須同時指定 --clear-closed --yes'))
    with locked(config):
        records = list(route.records(time.time(), a.days))
        if a.clear_closed:
            paths = [path for path, d in records if d.get("closed")]
            for path in paths:
                path.unlink()
            print(json.dumps({"cleared": len(paths)}))
            return
        result = report([d for _, d in records], a.days)
    if a.json:
        print(json.dumps(result, ensure_ascii=False))
        return
    c = collections.Counter(result["counts"])
    print(
        t('近 {0} 天｜任務 {1}\u3000進行中 {2}\u3000結案 {3}\u3000未驗收 {4}', a.days, c['tasks'], c['open'], c['closed'], c['unassessed'])
    )
    print(
        t('首選採用 {0}/{1}（可比）\u3000換人 {2}\u3000派送異常 {3}/{4}', c['adopted'], c['comparable'], c['switched'], c['delivery_issues'], c['recipients'])
    )
    print(t('失敗原因'), result["failures"] or t('無回報'))
    print(
        t('後端 / 職能 / 規模 / 代理 / 模型\u3000次數\u3000一次通過\u3000通過\u3000返工\u3000平均秒數（含等待）')
    )
    for r in result["agents"]:
        first = "—" if r["first_pass"] is None else format(r["first_pass"], ".0%")
        print(
            *(r[f] for f in ("backend", "role", "size", "agent", "model", "n")),
            first,
            f"{r['pass_rate']:.0%} {r['rework_rate']:.0%}",
            r["mean_seconds"],
        )
        if any(r["samples"].values()):
            print(
                t('  Token / 美元 / 評分'),
                *(
                    r[f] if r[f] is not None else "—"
                    for f in ("tokens", "usd", "rating")
                ),
                t('樣本'),
                r["samples"],
            )
    for d in result["decisions"]:
        print(
            *(
                d[f]
                for f in ("backend", "role", "size", "decision", "source", "review")
            ),
            t('通過 {0}/{1}\u3000返工或換人 {2}', d['passed'], d['tasks'], d['rework']),
        )
    for tip in result["tips"]:
        suffix = " 返工率達三成，請檢查需求與驗收紀錄。"
        print("•", tip[:-len(suffix)] + t(suffix) if tip.endswith(suffix) else t(tip))
