// Swarm board: the cross-company swarm, live, in Herdr's right-hand panel.
// Laid out after Antigravity's swarm view (title and Live; overview, board, members and a
// hive graph with a replay bar), with a few things of its own: each hexagon's outline fills
// in green as that member's tasks are done, a dot in the sender's colour flies to whoever a
// new post names, the replay bar shows the whole run as a strip of posts you can click, and
// a banner says who is waiting for your approval and takes you there.
// The board is an hc shared document; the panel reads it through the `swarm` tool and
// sleeps in `swarm wait` until somebody posts, so it costs nothing while quiet.

import { View, div, image, svg, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, Slider, SliderTrack, SliderIndicator, SliderThumb, SliderState } from "gpui-base";
import { pickFolder, exec, home, terminals, theme, run, props as hostProps, focused, panes, readTextFile, checking, hc } from "herdr";

const VENDOR = { claude: "#D97757", codex: "#10A37F", agy: "#4285F4" };
const VENDOR_NAME = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };
const PROGRAM = { claude: "claude", codex: "codex", agy: "antigravity" };
const LEAD = "pm";
const AGENT_KEY = { claude: "claude", codex: "codex", antigravity: "agy", agy: "agy" }; // herdr program key -> swarm agent
const WRAP_UP_MARK = "老闆要求收工";
const WRAP_UP_TEXT = `@pm ${WRAP_UP_MARK}：請確認每個 [done] 都有審查和測試通過，再貼收工總結並向我報告。`;
const ROLE = { pm: "PM", architect: "架構師", implementer: "工程師", reviewer: "審查員", tester: "測試員" };
const ROLE_ZH = { ...ROLE, artist: "美術", composer: "配樂" }; // the models tab also names roles the board has no member for
const ROLE_ORDER = ["senior", "engineer", "designer", "artist", "qa"];
const STATE = { working: "工作中", blocked: "等你處理", done: "完成", idle: "待命", killed: "離開", gone: "不在", live: "在線" };

const GREEN = "#5E8F3F", GREEN_FILL = "#EEF4E7";
const BLUE = "#3D7BD9";
const RED = "#D14343";
const AMBER = "#D2961B", AMBER_FILL = "#FFF6E3";
// Text on the fixed light fills above (buttons, pills, banner, graph hexagons): theme colours turn pale in dark mode, these do not.
const INK = "#2B2F36", INK_MUTED = "#5B6370", INK_DIM = "#7B8493", AMBER_INK = "#8A5A00";
const USAGE_DARK = { ok: "#55CDB0", warn: "#F6BF59", critical: "#FF996D", depleted: "#FF707C", context: "#94B8FF" };
const USAGE_LIGHT = { ok: "#148469", warn: "#946000", critical: "#B14819", depleted: "#BB293F", context: "#426CC4" };
const GREY = "#C8CDD4", LIVE = "#3FA34D";
const FLIGHT_MS = 900;    // a post's dot takes this long to reach the members it names
const FRESH_MS = 12000;   // how long the newest post's arrows stay up when live

// ---- hive geometry: flat-top hexagons sized to the panel, the PM in the middle ----

const HEX = [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]];

function geometry(width, count) {
  const gap = 8;
  const hw = Math.max(128, Math.min(196, Math.floor((width - 40 - gap * 4) / 2.5)));
  const hh = Math.round(hw * 0.866);
  const slots = [ // in the order of ROLE_ORDER, then by name
    [0, -(hh + gap)],
    [-(hw * 0.75 + gap), hh / 2 + gap / 2],
    [hw * 0.75 + gap, hh / 2 + gap / 2],
    [-(hw * 0.75 + gap), -(hh / 2 + gap / 2)],
    [hw * 0.75 + gap, -(hh / 2 + gap / 2)],
    [0, hh + gap],
  ];
  const used = [[0, 0], ...slots.slice(0, Math.min(count, slots.length))];
  const top = Math.min(...used.map(([, y]) => y)) - hh / 2;
  const bottom = Math.max(...used.map(([, y]) => y)) + hh / 2;
  const w = Math.round(hw * 2.5 + gap * 2 + 4);
  return { hw, hh, slots, w, h: Math.round(bottom - top + 4), cx: w / 2, cy: 2 - top };
}

const hexPoints = (w, h, inset) => HEX.map(([x, y]) => [inset + x * (w - 2 * inset), inset + y * (h - 2 * inset)]);

function hexPath(w, h, inset, stroke, dash) {
  let b = stroke ? PathBuilder.stroke(stroke) : PathBuilder.fill();
  if (dash) b = b.dash_array(dash);
  return b.add_polygon(hexPoints(w, h, inset), true).build();
}

// The outline from the top-left corner, clockwise, `part` (0..1) of the way round.
function hexArc(w, h, inset, stroke, part) {
  const pts = hexPoints(w, h, inset);
  const edges = Math.max(0, Math.min(1, part)) * 6;
  let b = PathBuilder.stroke(stroke).move_to(pts[0][0], pts[0][1]);
  for (let i = 0; i < 6 && i < edges; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 6];
    const f = Math.min(1, edges - i);
    b = b.line_to(ax + (bx - ax) * f, ay + (by - ay) * f);
  }
  return b.build();
}

const paint = (path, color) => window.paint_path(path, Background.solid(color)).absolute().top(0).left(0).size_full();

// ---- board helpers ----

const clock = (at) => (at ?? "").slice(11, 16);
const ms = (at) => (at ? Date.parse(at) : NaN);
const strip = (text) => text.replace(/^(@[a-z0-9_-]+[\s,，、]*)+/, "");
// A post's headline: what comes after the @names and the [done]/[blocked] mark, first line, first sentence.
const TAG = /^\s*\[(done|blocked)\]\s*/i;
function headline(text, max) {
  const body = strip(text).replace(TAG, "").trim();
  const line = body.split("\n").find((l) => l.trim()) ?? "";
  const m = line.match(/^.*?[。！？!?]/);
  const one = (m ? m[0] : line).trim();
  return one.length > max ? one.slice(0, max).trimEnd() + "…" : one;
}
const ease = (x) => 1 - Math.pow(1 - x, 3);
const closedRun = (posts) => !!posts.filter(p => p.from === LEAD && (p.done || p.to?.length)).at(-1)?.done;
function requests(posts, tasks = [], replay = false) {
  const limit = replay ? posts.at(-1)?.seq ?? 0 : Infinity;
  const rows = tasks.filter(t => t.start <= limit).map(t => ({...t, steps: [], complete: t.done != null && t.done <= limit}));
  const links = new Map();
  for (const row of rows) for (const seq of row.posts) links.set(seq, row);
  const pending = [];
  let boss = null;
  for (const p of posts) {
    if (p.from === "boss" && !p.text.includes(WRAP_UP_MARK)) {
      boss = rows.find(r => r.start === p.seq) ?? {start:p.seq, title:headline(p.text,48), steps:[]};
      if (!rows.includes(boss)) rows.push(boss);
    } else if (p.from === LEAD && p.done) {
      for (const row of rows) if (row.start <= p.seq && (row.steps.length || row === boss)) row.complete = true;
      pending.length = 0;
      boss = null;
    } else if (p.from === LEAD && p.to?.length) {
      const row = links.get(p.seq) ?? boss ?? {start:p.seq, title:headline(p.text,48), steps:[]};
      if (!rows.includes(row)) rows.push(row);
      for (const name of p.to) {
        const step = {name, post:p, row};
        row.steps.push(step);
        pending.push(step);
      }
    } else if (p.done) {
      const open = pending.filter(s => !s.reply && s.name === p.from && !(s.row.done < p.seq));
      const refs = open.filter(s => new RegExp("#" + s.post.seq + "(?![0-9])").test(p.text));
      for (const step of refs.length ? refs : open.slice(0,1)) step.reply = p;
    }
  }
  for (const row of rows) {
    row.total = row.steps.length || 1;
    row.count = row.complete ? row.total : row.steps.filter(s => s.reply).length;
  }
  return rows.sort((a,b) => Number(a.count===a.total)-Number(b.count===b.total) || b.start-a.start || (b.id ?? 0)-(a.id ?? 0));
}


const roleOf = (members, n) => ROLE[members[n]?.role ?? n] ?? n;
const named = (p, members) => (p.to?.length ? p.to : Object.keys(members).filter((n) => n !== p.from));

function span(a, b) {
  const s = Math.max(0, Math.round((b - a) / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} 小時 ${m % 60} 分` : `${m} 分 ${s % 60} 秒`;
}

function ordered(members) {
  const rank = (n) => { const i = ROLE_ORDER.indexOf(members[n]?.role ?? n); return i < 0 ? 99 : i; };
  return Object.keys(members).filter((n) => n !== LEAD).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// Tasks: every post the PM addresses to a member (other than its closing post) is a
// task for them; a later [done] from that member settles every task it was given before,
// and the PM's own [done] closes the run and settles whatever is still open (members
// often answer a small fix without marking it [done]).
function progress(members, posts) {
  const p = {};
  for (const n of Object.keys(members)) p[n] = { given: 0, settled: 0, open: 0, posts: 0 };
  for (const post of posts) {
    if (p[post.from]) p[post.from].posts++;
    if (post.from === LEAD && post.done) {
      for (const n of Object.keys(p)) { p[n].settled += p[n].open; p[n].open = 0; }
    } else if (post.from === LEAD) {
      for (const n of post.to ?? []) if (p[n] && n !== LEAD) { p[n].given++; p[n].open++; }
    } else if (post.done && p[post.from]) {
      p[post.from].settled += p[post.from].open;
      p[post.from].open = 0;
    }
  }
  return p;
}

// Whatever `swarm read --json` says, drawing must not throw: members and posts that are not objects are dropped,
// text / to get usable defaults.
function cleanBoard(j) {
  if (!j || typeof j !== "object") throw new Error("看板資料格式不對");
  const members = {};
  if (j.members && typeof j.members === "object") {
    for (const [k, v] of Object.entries(j.members)) if (v && typeof v === "object") members[k] = v;
  }
  const posts = (Array.isArray(j.posts) ? j.posts : [])
    .filter((p) => p && typeof p === "object")
    .map((p) => ({ ...p, text: typeof p.text === "string" ? p.text : "", from: typeof p.from === "string" ? p.from : "", to: Array.isArray(p.to) ? p.to.filter((x) => typeof x === "string") : [] }));
  return { ...j, members, posts };
}

export default class SwarmBoard extends View {
  init(given, cx) {
    const props = { ...(hostProps() ?? {}), ...(given ?? {}) };
    this.swarm = props.swarm ?? `${home()}/.local/bin/swarm`;
    this.board = null;
    this.error = null;
    this.tab = props.tab ?? "overview";
    if (this.tab === "skills") this.loadSkills(cx);
    this.mode = "hive";      // hive | mentions
    this.cursor = Number.isInteger(props.cursor) ? props.cursor : null; // null = live, else how many posts are shown
    this.playing = false;
    this.pacing = "even";    // even | real
    this.speed = 1;
    this.wrapSent = false;   // 請 PM 收工 was pressed
    this.note = null;        // last button failure
    this.models = null;      // `swarm models --json`, read once when the 模型 tab is first opened
    this.modelsErr = null;
    this.modelsBusy = false;
    this.modelsAt = 0;       // when `swarm models` last answered; OmniRoute is looked at again every 30 s while the tab is open
    this.setOpen = null;     // {n, kind}: which member's 模型／強度 choices are unfolded
    this.setAsk = null;      // {n, kind, value}: a choice made once, waiting for 確定
    this.modelOpen = new Set(); // "agent/model" rows unfolded to price and notes
    this.killTerm = null;    // the terminal the 停掉 button was first pressed for
    this.reopenTerm = null;  // the terminal the 重開 button was first pressed for
    this.pendingReopen = null; // member whose 重開 button is waiting for its second click
    this.pendingKill = null; // member whose 停掉 button is waiting for its second click
    this.icons = {};         // agent -> program icon, remembered from a live terminal
    this.slider = null;
    this.sliderMax = -1;
    this.width = 480;
    this.flight = null;      // {seq, start}: the post whose dot is in the air
    this.flying = false;

    cx.spawn(async (cx) => {
      let first = true;
      for (;;) {
        let version = -1;
        try {
          const r = await exec(this.swarm, ["read", "--json"], { timeout: 30000 });
          if (r.code === 0) {
            const before = this.board?.posts?.length ?? 0;
            this.board = cleanBoard(JSON.parse(r.stdout));
            const key = `${this.board.title ?? ""}|${this.board.posts?.[0]?.at ?? ""}|${this.board.posts?.[0]?.seq ?? ""}`;
            if (this.boardKey !== key) { this.boardKey = key; this.openPosts.clear(); this.wrapSent = false; } // reset / new run: old #1's unfolded state must not carry over
            this.error = null;
            const posts = this.board.posts ?? [];
            version = this.board.version;
            this.syncSlider(posts.length);
            if (!first && this.cursor == null && posts.length > before) this.fly(posts[posts.length - 1], cx);
            first = false;
          } else {
            this.error = (r.stderr || r.stdout).trim().slice(0, 300);
          }
        } catch (e) {
          this.error = String(e).slice(0, 300);
        }
        cx.notify();
        if (this.error) { await cx.sleep(5000); continue; }
        try {
          // Any write, not only a new post: a reset, a member joining or leaving, a delivery mark.
          await exec(this.swarm, ["wait", "--version", String(version), "--timeout", "290"], { timeout: 300000 });
        } catch {
          await cx.sleep(3000);
        }
      }
    });

    // Replay clock.
    let wait = 0;
    cx.timer.every(100, (cx) => {
      if (!this.playing) return;
      const posts = this.board?.posts ?? [];
      const at = this.cursor ?? posts.length;
      if (at >= posts.length) { this.playing = false; this.cursor = null; this.slider?.set_value(posts.length); cx.notify(); return; }
      wait -= 100 * this.speed;
      if (wait > 0) return;
      this.cursor = at + 1;
      this.slider?.set_value(this.cursor);
      this.fly(posts[this.cursor - 1], cx);
      const gap = posts[this.cursor] && posts[this.cursor - 1] ? (ms(posts[this.cursor].at) - ms(posts[this.cursor - 1].at)) / 60 : 900;
      wait = this.pacing === "even" ? 1200 : Math.min(4000, Math.max(400, gap || 1200));
      cx.notify();
    });
    // Which project the window is looking at, and whether it is hooked up to conclave-kit yet.
    this.root = null;        // git root of the project in view
    this.pmInfo = null;      // `swarm pm --json` for it: {project, pm, have}
    this.ctx = null;         // the PM's context use: {pct, at}
    this.ctxTerm = null;     // the terminal this.ctx was read for; a different PM's number is never shown
    this.ctxBusy = false;    // a loadCtx run is still in flight (its status query can take up to 15 s)
    this.boardKey = null;    // identity of the board in view (title + first post); a change clears openPosts
    this.tapOn = null;       // is the status line routed through statusline-tap?
    this.tapAt = 0;          // when we last asked
    this.openPosts = new Set(); // seqs of posts unfolded to full text
    this.tapAsk = false;     // 啟用 pressed once
    this.compactAsk = null;  // terminal awaiting /compact confirmation
    this.usage = null;       // {providers:[…]} from swarm/usage --json; null: not there (yet)
    this.usageAt = 0;
    this.usageTerm = "";
    this.usageErr = false;   // the usage script is there but failed (timeout, non-zero exit, bad JSON)
    this.usageOpen = false;
    this.usageFocus = cx.focus_handle();
    this.registered = new Set(); // terminals already put on the board as the PM from here
    this.pmOpen = false;     // the 更換 PM choices are folded away until asked for
    this.pmAsk = null;
    this.pmLaunching = false;
    this.offer = null;       // project root to offer `swarm adopt` for, else null
    this.adoptAsk = false;   // the 接上 button has been pressed once
    this.roots = new Map();  // folder -> its git root (null: not in a repo)
    this.busy = false;
    this.checkProject(cx);
    cx.timer.every(3000, (cx) => { this.checkProject(cx); this.loadCtx(cx); this.loadUsage(cx); if (this.tab === "models" || (this.tab === "members" && !this.models)) this.loadModels(cx); });
    // Member states come live from Herdr; the clock and the waiting banner tick on this.
    cx.timer.every(1000, (cx) => cx.notify());
  }

  async checkProject(cx) {
    if (this.busy || checking()) return; // `herdr-app check` runs init for real: don't touch files then
    this.busy = true;
    try {
      const f = focused();
      let dir = f?.cwd ?? null;
      if (!dir && f) dir = panes().find((p) => p.tab === f.tab && p.terminal && p.cwd)?.cwd ?? null;
      if (!dir) return; // focus is somewhere with no folder: keep what we showed
      if (!this.roots.has(dir)) {
        const r = await exec("/usr/bin/git", ["rev-parse", "--show-toplevel"], { cwd: dir, timeout: 10000 });
        this.roots.set(dir, r.code === 0 ? r.stdout.trim() : null);
      }
      const root = this.roots.get(dir);
      const here = root && root !== home() ? root : null;
      if (here !== this.root) { this.root = here; this.pmInfo = null; this.pmAsk = null; this.pmOpen = false; if (here) this.loadPm(cx); }
      if (!this.pmLaunching) this.detectPm(cx);
      let next = null;
      if (root && root !== home()) {
        const isKit = (await readTextFile(`${root}/swarm/RULES.md`)) != null; // conclave-kit itself
        const md = isKit ? null : await readTextFile(`${root}/CLAUDE.md`);
        if (!isKit && !(md && md.includes("conclave-kit:start"))) next = root;
      }
      if (next !== this.offer) { this.offer = next; this.adoptAsk = false; cx.notify(); }
    } catch {
      // no git, no file: nothing to offer
    } finally {
      this.busy = false;
    }
  }

  // The PM's context use: written by statusline-tap (see `swarm statusline`), one small file per terminal.
  async loadCtx(cx) {
    if (checking() || this.ctxBusy) return;
    this.ctxBusy = true;
    try {
      if (this.tapOn === null || Date.now() - this.tapAt > 15000) {
        this.tapAt = Date.now();
        const r = await exec(this.swarm, ["statusline", "status", "--json"], { timeout: 15000 });
        if (r.code === 0) {
          const on = !!JSON.parse(r.stdout).enabled;
          if (on !== this.tapOn) { this.tapOn = on; cx.notify(); }
        }
      }
      const term = this.board?.members?.[LEAD]?.terminal ?? null;
      if (term !== this.ctxTerm) { this.ctxTerm = term; this.ctx = null; cx.notify(); } // new PM: drop the old PM's number first
      let next = null;
      if (term) {
        try {
          const txt = await readTextFile(`${home()}/.config/conclave-kit/ctx/${term}.json`);
          if (txt) next = JSON.parse(txt);
        } catch {
          next = null; // unreadable file for this terminal: no number
        }
      }
      if (term !== (this.board?.members?.[LEAD]?.terminal ?? null)) return; // PM changed while reading
      if (JSON.stringify(next) !== JSON.stringify(this.ctx)) { this.ctx = next; cx.notify(); }
    } catch {
      // status query failed: try again later
    } finally {
      this.ctxBusy = false;
    }
  }

  // Codex / agy usage, from swarm/usage (next to the swarm script). Asked at most every 30 s; a missing script just means no cards.
  async loadUsage(cx) {
    const pm = this.board?.members?.[LEAD];
    const term = pm?.agent === "claude" && pm.state !== "killed" && this.tapOn ? pm.terminal || "" : this.board?.claude_terminal || "";
    if (checking() || (term === this.usageTerm && Date.now() - this.usageAt < 30000)) return;
    this.usageTerm = term;
    this.usageAt = Date.now();
    try {
      const r = await exec("/bin/sh", ["-c",
        'd=$(dirname "$(readlink "$1" 2>/dev/null || echo "$1")"); [ -e "$d/usage" ] || exit 127; [ -x "$d/usage" ] || exit 126; export CONCLAVE_CLAUDE_TERMINAL="$2"; exec "$d/usage" --json',
        "sh", this.swarm, term], { timeout: 25000 });
      if (term !== this.usageTerm) return;
      if (r.code === 127) { // no usage script next to swarm (a script that exists but cannot run is exit 126: an error): nothing to show, nothing to complain about
        if (this.usage || this.usageErr) { this.usage = null; this.usageErr = false; cx.notify(); }
        return;
      }
      if (r.code !== 0) throw new Error("usage exited non-zero");
      const j = JSON.parse(r.stdout);
      if (!Array.isArray(j?.providers)) throw new Error("usage: bad shape");
      // validate: skip anything that is not a provider object / window object, so drawing can never throw
      const providers = j.providers
        .filter((p) => p && typeof p === "object" && typeof p.id === "string")
        .map((p) => ({ ...p, windows: Array.isArray(p.windows) ? p.windows.filter((w) => w && typeof w === "object") : [] }));
      const next = { ...j, providers, term };
      if (JSON.stringify(next) !== JSON.stringify(this.usage) || this.usageErr) { this.usage = next; this.usageErr = false; cx.notify(); }
    } catch {
      if (term === this.usageTerm && !this.usageErr) { this.usageErr = true; cx.notify(); }
    }
  }

  // Two clicks each: turning the status line tap on edits ~/.claude/settings.json; compacting ends the detail of the PM's chat.
  enableTap(cx) {
    if (!this.tapAsk) { this.tapAsk = true; cx.notify(); return; }
    this.tapAsk = false;
    this.act(["statusline", "enable"], cx).then(() => { this.tapAt = 0; this.loadCtx(cx); });
  }

  disableTap(cx) {
    this.act(["statusline", "disable"], cx).then(() => { this.tapAt = 0; this.ctx = null; this.loadCtx(cx); });
  }

  async compact(term, cx) {
    if (this.compactAsk !== term) return;
    this.compactAsk = null;
    const pm = this.board?.members?.[LEAD];
    const live = new Map(terminals().map(x => [x.address, x]));
    if (!term || pm?.terminal !== term || pm.agent !== "claude" || this.ctxTerm !== term ||
        !this.tapOn || !Number.isFinite(this.ctx?.pct) || !["idle", "done"].includes(this.liveState(pm, live))) {
      cx.notify();
      return;
    }
    this.note = null;
    cx.notify();
    try {
      const r = await hc(["send", term, "/compact"]);
      if (r && r.code !== 0) this.note = String(r.stderr || r.stdout || "送不出 /compact").trim().slice(0, 200);
    } catch (e) {
      this.note = String(e?.message ?? e).slice(0, 200);
    }
    cx.notify();
  }

  // An agent you opened by hand in this project is its PM (the rule in CLAUDE.md): put it on the board, once.
  detectPm(cx) {
    const root = this.root;
    if (!root) return;
    const members = this.board?.members ?? {};
    const pm = members[LEAD];
    const alive = new Set(terminals().map((x) => x.address));
    if (pm && pm.state !== "killed" && pm.terminal && alive.has(pm.terminal)) return; // a PM is already there
    const taken = new Set(Object.entries(members).filter(([n, m]) => n !== LEAD && m.state !== "killed").map(([, m]) => m.terminal));
    const mine = panes().filter((p) => p.terminal && p.program?.agent && AGENT_KEY[p.program.key] && !taken.has(p.terminal)
      && p.cwd && (p.cwd === root || p.cwd.startsWith(root + "/")));
    if (mine.length !== 1) return; // none, or several: don't guess
    const p = mine[0];
    if (this.registered.has(p.terminal)) return;
    this.registered.add(p.terminal);
    this.act(["register", "--agent", AGENT_KEY[p.program.key], "--terminal", p.terminal], cx, root).then(() => this.loadPm(cx));
  }

  async loadPm(cx) {
    const root = this.root;
    if (!root) return;
    try {
      const r = await exec(this.swarm, ["pm", "--json"], { cwd: root, timeout: 15000 });
      if (r.code === 0 && root === this.root) { this.pmInfo = JSON.parse(r.stdout); cx.notify(); }
    } catch {
      // leave what we had
    }
  }

  // Changing the PM ends its current conversation, so it takes two clicks (the first time, one: nothing to end).
  async changePm(agent, cx) {
    if (!this.pmInfo || !this.root || this.pmLaunching) return;
    const term = this.board?.members?.[LEAD]?.terminal ?? "";
    if (this.pmAsk !== agent || this.pmExpected !== term) {
      this.pmAsk = agent;
      this.pmExpected = term;
      cx.notify();
      return;
    }
    this.pmAsk = null;
    this.pmLaunching = true;
    this.pmOpen = false;
    cx.notify();
    try {
      await this.act(["pm", agent, "--open", "--expect-terminal", term], cx, this.root);
      await this.loadPm(cx);
    } finally {
      this.pmLaunching = false;
      cx.notify();
    }
  }

  // Two clicks to hook a project up: it edits that project's CLAUDE.md.
  adopt(cx) {
    if (!this.offer) return;
    if (!this.adoptAsk) { this.adoptAsk = true; cx.notify(); return; }
    const root = this.offer;
    this.adoptAsk = false;
    this.act(["adopt", root], cx).then(() => this.checkProject(cx));
  }

  syncSlider(n) {
    if (n === this.sliderMax) return;
    this.sliderMax = n;
    this.slider = SliderState.new({ min: 0, max: Math.max(1, n), step: 1, value: this.cursor ?? n });
    this.slider.on("change", (v, cx) => {
      const k = Math.round(Number(v));
      this.cursor = k >= (this.board?.posts?.length ?? 0) ? null : k;
      this.playing = false;
      cx.notify();
    });
  }

  // Send a post's dot on its way; frames run only while one is in the air.
  fly(post, cx) {
    if (!post) return;
    this.flight = { seq: post.seq, start: Date.now() };
    if (this.flying) return;
    this.flying = true;
    cx.spawn(async (cx) => {
      while (this.flight && Date.now() - this.flight.start < FLIGHT_MS + 100) {
        await cx.sleep(33);
        cx.notify();
      }
      this.flying = false;
      cx.notify();
    });
  }

  seek(k, cx, fly) {
    const n = this.board?.posts?.length ?? 0;
    this.cursor = k >= n ? null : Math.max(0, k);
    this.playing = false;
    this.slider?.set_value(this.cursor ?? n);
    if (fly && this.cursor) this.fly(this.board.posts[this.cursor - 1], cx);
    cx.notify();
  }

  // Buttons that run swarm commands. A failure shows in this.note until the next action.
  async act(args, cx, cwd) {
    this.note = null;
    try {
      const r = await exec(this.swarm, args, { timeout: 60000, ...(cwd ? { cwd } : {}) });
      if (r.code !== 0) {
        this.note = (r.stderr || r.stdout || `swarm ${args[0]} 失敗`).trim().slice(0, 200);
        if (args[0] === "post") this.wrapSent = false;
      }
    } catch (e) {
      this.note = String(e?.message ?? e).slice(0, 200);
    }
    cx.notify();
  }

  // A member whose terminal was closed: mark it gone on the board, then add it again with the same agent / role / model.
  // Two clicks. (`swarm add` refuses a name that is not killed yet, hence the kill first.)
  async reopen(n, cx) {
    const m = this.board?.members?.[n];
    if (!m) return;
    if (this.pendingReopen !== n) { this.pendingReopen = n; this.reopenTerm = m.terminal ?? null; cx.notify(); return; }
    this.pendingReopen = null;
    if ((m.terminal ?? null) !== this.reopenTerm) { this.note = `${n} 的終端機已經換過了，沒有重開；請再看一次卡片`; cx.notify(); return; }
    // one command: it checks the terminal is still the one meant, makes sure the old one is gone, then adds it again
    // with the same agent / role / model / effort / folder / read-only
    await this.act(["reopen", n, ...(m.terminal ? ["--expect-terminal", m.terminal] : [])], cx);
  }

  // 模型／強度 of one member (not the PM): chips that unfold the choices; a choice needs 確定, and the message says
  // whether the conversation is kept (claude: live /model, /effort) or ended (codex, agy: restarted with new options).
  setControls(t, n, m) {
    const ag = (this.models?.agents ?? []).find((a) => a?.id === m.agent);
    if (!ag) return null;
    const live = ag.switch === "live";
    const models = (Array.isArray(ag.models) ? ag.models : []).filter((x) => x && typeof x.id === "string");
    const efforts = (Array.isArray(ag.efforts) ? ag.efforts : []).filter((x) => typeof x === "string");
    const kinds = [
      { kind: "model", label: "模型", cur: m.model || "預設", opts: models.length > 1 ? models.map((x) => ({ v: x.id, text: x.name ?? x.id })) : [], off: models.length > 1 ? null : "只有預設" },
      { kind: "effort", label: "強度", cur: m.effort || "預設", opts: efforts.map((e) => ({ v: e, text: e })), off: efforts.length ? null : "不支援" },
    ];
    const open = this.setOpen?.n === n ? this.setOpen.kind : null;
    const ask = this.setAsk?.n === n ? this.setAsk : null;
    const chip = (k) => div().id(`set-${n}-${k.kind}`).flex_none().px(8).py(2).rounded(6).text_size(11.5)
      .bg(open === k.kind ? AMBER_FILL : "#F2F3F5").text_color(k.off ? INK_DIM : open === k.kind ? AMBER_INK : INK_MUTED)
      .when(!k.off, (el) => el.cursor_pointer().hover((x) => x.bg(AMBER_FILL))
        .on_click((e, cx) => { cx.stop_propagation(); this.setAsk = null; this.setOpen = open === k.kind ? null : { n, kind: k.kind }; cx.notify(); }))
      .child(k.off ? `${k.label}：${k.off}` : `${k.label}：${k.cur}`);
    const pick = (k, o) => div().id(`set-${n}-${k.kind}-${o.v}`).flex_none().px(8).py(2).rounded(6).text_size(11.5).cursor_pointer()
      .bg(String(o.v) === String(k.kind === "model" ? m.model : m.effort) ? GREEN_FILL : "#F2F3F5").text_color(INK_MUTED)
      .hover((x) => x.bg(AMBER_FILL))
      .on_click((e, cx) => { cx.stop_propagation(); this.setAsk = { n, kind: k.kind, value: o.v, text: o.text, term: m.terminal ?? null }; this.setOpen = null; cx.notify(); })
      .child(o.text);
    const cur = kinds.find((k) => k.kind === open);
    return v_flex().gap(6)
      .child(h_flex().gap(6).items_center().flex_wrap().children(kinds.map(chip)))
      .when(!!cur, (el) => el.child(h_flex().gap(5).flex_wrap().children(cur.opts.map((o) => pick(cur, o)))))
      .when(!!ask, (el) => el.child(h_flex().gap(8).items_center().flex_wrap()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(AMBER)
          .child(`把${ask.kind === "model" ? "模型" : "強度"}改成 ${ask.text}？${live ? "會保留對話。" : "會結束他目前的對話並重開。"}`))
        .child(div().id(`set-ok-${n}`).flex_none().px(8).py(2).rounded(6).text_size(11.5).cursor_pointer().bg(AMBER_FILL).text_color(AMBER_INK)
          .on_click((e, cx) => { cx.stop_propagation(); const a = this.setAsk; this.setAsk = null;
            const cur = this.board?.members?.[a.n];
            if (!cur || (cur.terminal ?? null) !== a.term) { this.note = `${a.n} 的終端機已經換過了，沒有更改`; cx.notify(); return; }
            this.act(["set", a.n, `--${a.kind}`, String(a.value), ...(a.term ? ["--expect-terminal", a.term] : [])], cx); cx.notify(); })
          .child("確定"))
        .child(div().id(`set-no-${n}`).flex_none().px(8).py(2).rounded(6).text_size(11.5).cursor_pointer().bg("#F2F3F5").text_color(INK_MUTED)
          .on_click((e, cx) => { cx.stop_propagation(); this.setAsk = null; cx.notify(); })
          .child("取消"))));
  }

  // Two clicks to stop a member: the first asks, the second does it.
  kill(n, cx) {
    const m = this.board?.members?.[n];
    if (!m || n === LEAD) return;
    if (this.pendingKill !== n) { this.pendingKill = n; this.killTerm = m.terminal ?? null; cx.notify(); return; }
    this.pendingKill = null;
    if ((m.terminal ?? null) !== this.killTerm) { this.note = `${n} 的終端機已經換過了，沒有停掉；請再看一次卡片`; cx.notify(); return; }
    // swarm checks the terminal again and only marks him gone once it is really closed
    this.act(["kill", n, ...(m.terminal ? ["--expect-terminal", m.terminal] : [])], cx);
  }

  goTo(terminal) {
    if (!terminal || !terminals().some((x) => x.address === terminal)) return; // closed terminal: nothing to focus
    Promise.resolve(run("pane.focus", { terminal })).catch(() => run("terminal.peek", { terminal }));
  }

  pmBadge() {
    return div().flex_none().px(4).rounded(4).text_size(10).font_semibold()
      .bg("#A9C8FF").text_color("#162F54").accessibility_label("目前的 PM").child("PM");
  }

  // Shared quota columns stay aligned regardless of whether the PM reports context.
  dock(t, members, live, dark) {
    if (this.cursor != null) return null;
    const block = this.usageBlock(t, members, live, dark ? USAGE_DARK : USAGE_LIGHT);
    if (!block) return null;
    return v_flex().id("dock").flex_none().w_full().bg(t.surface ?? t.background)
      .child(div().w_full().h(1).bg(t.border)) // a plain 1px rule: border_t_1 is not used anywhere else in this file
      .child(v_flex().px(this.width < 320 ? 10 : 16).py(4).child(block));
  }

  usageBlock(t, members, live, tint) {
    const pm = members[LEAD];
    // A registered PM wins over the project's selection for the next session.
    const pmAgent = pm && pm.state !== "killed" ? pm.agent : this.pmInfo?.pm;
    const pmClaude = pmAgent === "claude" && pm?.state !== "killed" && !!pm?.terminal;
    const expectedTerm = pmClaude && this.tapOn ? pm.terminal : this.board?.claude_terminal || "";
    const provs = (this.usage?.providers ?? []).filter(p => p.id !== "claude" || this.usage.term == null || this.usage.term === expectedTerm);
    if (pmClaude && !provs.some((p) => p.id === "claude")) provs.unshift({ id: "claude", name: "Claude", status: "unavailable", windows: [] });
    if (!provs.length && !this.usageErr) return null;
    const LEVELS = ["ok", "warn", "critical", "depleted"];
    // swarm/usage's own level wins; without one: <60 ok, <80 warn, <95 critical, else depleted (pct is "used")
    const levelOf = (w) => (LEVELS.includes(w.level) ? w.level : w.pct >= 95 ? "depleted" : w.pct >= 80 ? "critical" : w.pct >= 60 ? "warn" : "ok");
    const worst = (ws) => ws.reduce((x, w) => (!x || LEVELS.indexOf(w.lv) > LEVELS.indexOf(x.lv) || (w.lv === x.lv && w.pct > x.pct) ? w : x), null);
    const rel = (at) => {
      const m = Math.round((at - Date.now() / 1000) / 60);
      return m <= 0 ? "即將重置" : m < 60 ? `${m} 分鐘後重置` : m < 2880 ? `${Math.round(m / 60)} 小時後重置` : `${Math.round(m / 1440)} 天後重置`;
    };
    const resetOf = (w) => Number.isFinite(w?.resets_at) ? rel(w.resets_at) : "";
    const small = (id, label, onClick, hot, off) => div().id(id).px(7).py(2).rounded(6).text_size(11.5)
      .bg(hot ? AMBER_FILL : "#F2F3F5").text_color(hot ? AMBER_INK : INK_MUTED).opacity(off ? 0.75 : 1)
      .when(!off, (el) => el.cursor_pointer().hover((x) => x.bg(AMBER_FILL)).on_click((e, cx) => onClick(cx))).child(label);
    // PM context (statusline-tap's number), stale after 90 s: kept on screen, greyed
    const has = !!this.ctx && this.ctxTerm === (pm?.terminal ?? null) && Number.isFinite(this.ctx.pct);
    const age = has ? Math.max(0, Date.now() / 1000 - this.ctx.at) : 0;
    const stale = has && age >= 90;
    const ago = age < 3600 ? `${Math.max(1, Math.floor(age / 60))} 分鐘前` : `${Math.floor(age / 3600)} 小時前`;
    const ctxW = has && this.tapOn ? { pct: this.ctx.pct, lv: levelOf(this.ctx) } : null;
    const narrow = this.width < 320;
    const compact = this.width < 250;
    const labelWidth = narrow ? 72 : 92;
    const now = new Date();
    const pad = n => String(n).padStart(2, "0");
    // Keep the next reset beside the percentage. A narrow pane gets just the date for later days.
    const split = this.width >= 340 ? 1.6 : 1.25;
    const resetTime = (w, weekly) => {
      if (!Number.isFinite(w?.resets_at)) return "";
      const date = new Date(w.resets_at * 1000);
      if (!Number.isFinite(date.getTime())) return "";
      if (date <= now) return "即將";
      const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      if (date.toDateString() === now.toDateString()) return time;
      const day = `${date.getMonth() + 1}/${date.getDate()}`;
      const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()];
      if (!weekly) return this.width >= 400 ? `${weekday} ${time}` : `明 ${time}`;
      if (this.width < 280) return day;
      return this.width < 340 ? `${weekday} ${day}` : `${weekday} ${day} ${time}`;
    };
    const line = () => h_flex().items_center().gap(narrow ? 8 : 12);
    const meter = (id, label, w, kind) => {
      const context = kind === "context";
      const pct = w ? Math.max(0, Math.min(100, Math.round(w.pct))) : 0;
      const muted = !w || (context && stale);
      const normal = w?.lv === "ok";
      const color = muted ? t.muted : context && normal ? tint.context : tint[w.lv];
      const value = w ? `${pct}%` : "—";
      const info = context && stale ? ago : resetOf(w);
      const hint = w ? `${label} 已用 ${value}${info ? `，${info}` : ""}` : `${label} 暫無資料`;
      const number = div().flex_none().text_size(11.5).font_semibold()
        .text_color(normal && !muted ? t.foreground : color).child(value);
      const track = h_flex().h(context ? 4 : 3).rounded(2)
        .when(!!w, bar => bar.bg(t.border)
          .child(div().h_full().rounded(2).bg(color).flex_grow(pct / 100))
          .child(div().h_full().flex_grow(1 - pct / 100)));
      const cell = v_flex().id(id).flex_1().min_w(0).tooltip(hint).accessibility_label(hint);
      if (context) return cell.child(h_flex().items_center().gap(10).child(track.flex_1()).child(number));
      const reset = resetTime(w, kind === "week");
      if (kind === "week") cell.flex_grow(split);
      const values = compact ? v_flex().items_center() : h_flex().items_center().justify_between();
      return cell.child(values.child(number)
        .when(!!reset, el => el.child(div().flex_none().text_size(10.5).text_color(t.muted).child(reset))))
        .child(track.w_full());
    };
    const rows = provs.map((pv) => {
      const all = (pv.status === "ok" ? pv.windows ?? [] : []).filter((w) => Number.isFinite(w?.pct)).map((w) => ({ ...w, lv: levelOf(w) }));
      const five = worst(all.filter((w) => /5\s*(小時|h)/i.test(w.label ?? "")));
      const week = worst(all.filter((w) => /週|week/i.test(w.label ?? "")));
      const name = pv.name ?? pv.id;
      return line().id(`usage-${pv.id}`).when(!!pv.note, el => el.tooltip(pv.note))
        .child(h_flex().w(labelWidth).flex_none().gap(5).items_center()
          .when(!narrow, el => el.child(this.icon(pv.id, 15)))
          .child(div().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(name))
          .when(pv.id === pmAgent, el => el.child(this.pmBadge())))
        .child(meter(`five-${pv.id}`, `${name} ${five?.label ?? "5 小時"}`, five))
        .child(meter(`week-${pv.id}`, `${name} ${week?.label ?? "每週"}`, week, "week"));
    });
    if (this.usageErr) rows.push(div().id("usage-err").text_size(10.5).text_color(t.dim).child("用量讀取失敗"));
    const open = this.usageOpen;
    const toggle = (_, cx) => {
      this.usageOpen = !open;
      this.compactAsk = null;
      this.tapAsk = false;
      cx.notify();
    };
    const heading = (title, grow = 1) => h_flex().flex_1().flex_grow(grow).min_w(0).items_center().justify_between()
      .child(title).when(!compact, el => el.child(div().text_size(10.5).child("重置")));
    const header = line().id("usage-more").text_size(11).text_color(t.muted).rounded(4).h(18)
      .role("button").accessibility_label(open ? "收合用量明細" : "展開用量明細")
      .track_focus(this.usageFocus).tab_stop(true).focus(s => s.bg(t.selected))
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(toggle)
      .on_key_down((e, cx) => {
        if (!e.is_held && (e.keystroke === "enter" || e.keystroke === "space" || (open && e.keystroke === "escape"))) {
          cx.stop_propagation();
          toggle(e, cx);
        }
      })
      .child(h_flex().w(labelWidth).flex_none().items_center().gap(4)
        .child("用量明細").child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12)))
      .child(heading("5 小時")).child(heading("每週", split));
    const st = pmClaude ? this.liveState(pm, live) : null;
    const idle = st === "idle" || st === "done";
    const canCompact = pmClaude && !!ctxW && idle;
    if (!canCompact || this.compactAsk !== pm.terminal) this.compactAsk = null;
    const contextRow = () => {
      const term = pm.terminal;
      if (this.compactAsk === term) {
        return h_flex().gap(6).items_center().flex_wrap()
          .child(div().flex_1().min_w(0).text_size(11).text_color(t.foreground).child("壓縮後，PM 對話細節會被摘要。"))
          .child(small("ctx-confirm", "確定壓縮", cx => this.compact(term, cx), true, false))
          .child(small("ctx-cancel", "取消", cx => { this.compactAsk = null; cx.notify(); }, false, false));
      }
      const hint = !ctxW ? "等待 PM 上下文用量" : !idle ? "PM 閒置後才能壓縮" : "壓縮 PM 對話（/compact）";
      const arrow = PathBuilder.stroke(1.6).move_to(16, 11)
        .arc_to(6, 6, 0, true, true, 15.5, 7.5)
        .move_to(11, 7.5).line_to(16, 7.5).line_to(16, 2.5).build();
      return line().mt(1)
        .child(div().w(labelWidth).flex_none().text_size(11).text_color(t.muted).child("PM 上下文"))
        .child(meter("usage-ctx", "PM 上下文", ctxW, "context"))
        .child(div().id("ctx-compact").relative().flex_none().w(20).h(20).rounded(5).role("button")
          .accessibility_label("壓縮 PM 對話").tooltip(hint).bg(t.hover)
          .when(canCompact, btn => btn.cursor_pointer().hover(s => s.bg(t.selected))
            .on_click((_, cx) => { this.compactAsk = term; cx.notify(); }))
          .child(paint(arrow, canCompact ? tint.context : t.muted)));
    };
    const detail = () => {
      const out = [];
      if (pmClaude && this.tapOn !== null) {
        if (!this.tapOn) {
          out.push(h_flex().gap(8).items_center()
            .child(small("tap-on", this.tapAsk ? "確定啟用" : "啟用顯示", (cx) => this.enableTap(cx), this.tapAsk, false))
            .child(div().flex_1().min_w(0).text_size(10.5).text_color(this.tapAsk ? AMBER : t.dim)
              .child(this.tapAsk ? "會修改 ~/.claude/settings.json 的狀態列設定。原本的狀態列照樣顯示，隨時可停用。" : "啟用後可查看 PM 的上下文用量")));
        } else {
          out.push(h_flex().gap(8).items_center().text_size(10.5).text_color(t.muted)
            .child(div().flex_1().min_w(0).child(!has ? "等 PM 回覆後顯示用量" : stale ? `上次更新於 ${ago}` : "PM 上下文"))
            .child(div().id("tap-off").cursor_pointer().hover(x => x.text_color(t.foreground))
              .on_click((e, cx) => this.disableTap(cx)).child("停用用量顯示")));
        }
      }
      for (const pv of provs) {
        const ws = (pv.status === "ok" ? pv.windows ?? [] : []).filter((w) => Number.isFinite(w?.pct));
        out.push(h_flex().gap(8).items_center().mt(5)
          .child(div().flex_none().text_size(11.5).font_semibold().text_color(t.foreground).child(pv.name ?? pv.id))
          .when(!!pv.note, el => el.child(div().id(`usage-note-${pv.id}`).flex_1().min_w(0).truncate()
            .tooltip(String(pv.note)).text_size(10.5).text_color(t.muted).child(String(pv.note)))));
        for (const w of ws) {
          const lv = levelOf(w);
          out.push(h_flex().gap(8).text_size(11).text_color(t.muted)
            .child(div().flex_1().min_w(0).truncate().child(String(w.label ?? "")))
            .child(div().font_semibold().text_color(tint[lv]).child(`${Math.round(w.pct)}%`))
            .child(div().w(85).flex_none().text_right().text_color(t.muted).child(resetOf(w))));
        }
        if (!ws.length) out.push(div().text_size(10.5).text_color(t.muted).child("目前無法取得"));
      }
      return out;
    };
    return v_flex().id("usage-block").gap(3).child(header).children(rows)
      .when(pmClaude, el => el.child(contextRow()))
      .when(open, el => el.child(v_flex().id("usage-detail").max_h(270).overflow_y_scrollbar()
        .child(v_flex().flex_none().gap(2).children(detail()))));
  }

  // New tab, same board. A second click confirms the handoff.
  pmControls(t) {
    const info = this.pmInfo;
    if (!info || !this.root || this.cursor != null) return null;
    if (this.pmLaunching) return div().text_size(12).text_color(t.muted).child("正在開啟新 PM 分頁…");
    const others = info.have ?? [];
    const current = this.board?.members?.[LEAD]?.agent;
    if (!others.length) return null;
    const name = (a) => VENDOR_NAME[a] ?? a;
    const asking = this.pmAsk;
    const open = this.pmOpen || !info.pm; // with no PM chosen yet there is nothing to mis-click: show the choices
    const small = (id, label, onClick, hot) => div().id(id).px(8).py(3).rounded(6).text_size(12).cursor_pointer()
      .bg(hot ? AMBER_FILL : "#F2F3F5").text_color(hot ? AMBER_INK : INK_MUTED).hover((s) => s.bg(AMBER_FILL))
      .on_click((e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);
    if (!open) {
      return h_flex().child(small("pm-open", "更換 PM…", (cx) => { this.pmOpen = true; cx.notify(); }, false));
    }
    return v_flex().gap(6)
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().flex_none().text_size(12).text_color(t.muted).child(info.pm ? "更換 PM：" : "選擇 PM："))
        .children(others.map((a) => small(`pm-${a}`, asking === a ? `確定開啟 ${name(a)}？` : current === a ? `重開 ${name(a)}` : name(a), (cx) => this.changePm(a, cx), asking === a)))
        .when(!!info.pm, (el) => el.child(small("pm-close", "收起", (cx) => { this.pmOpen = false; this.pmAsk = null; cx.notify(); }, false))))
      .when(!!asking, (el) => el.child(div().text_size(12).text_color(AMBER).child("將在新分頁接手 PM，保留原對話和看板。")));
  }

  // Before any PM is on the board (nobody has run `swarm` here yet) the choice still lives in the Members tab.
  pmPlaceholder(t) {
    const info = this.pmInfo;
    const controls = this.pmControls(t);
    if (!info || !controls) return null;
    return v_flex().id("pm-placeholder").p(14).gap(8).rounded(10).bg(t.background).border_1().border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(info.pm ? this.icon(info.pm, 24) : div())
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("PM"))
          .child(div().text_size(12).text_color(t.muted).child(info.pm ? `${VENDOR_NAME[info.pm] ?? info.pm} · 尚未開工` : "尚未選擇"))))
      .child(controls);
  }

  // Offered when the project in view isn't hooked up to conclave-kit yet.
  adoptBanner(t) {
    if (!this.offer || this.cursor != null) return null;
    const name = this.offer.split("/").filter(Boolean).pop();
    return v_flex().gap(6).px(16).pt(10)
      .child(h_flex().id("adopt").gap(10).items_center().px(12).py(9).rounded(10).bg(t.background).border_1().border_color(this.adoptAsk ? AMBER : t.border)
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(13).text_color(t.foreground).truncate().child(`「${name}」還沒接上 conclave-kit`))
          .child(div().text_size(12).text_color(this.adoptAsk ? AMBER : t.muted)
            .child(this.adoptAsk ? "會在這個專案的 CLAUDE.md 加一段說明，再按一次確定" : "或在這個資料夾執行 swarm，會自動接上並開 PM")))
        .child(div().id("adopt-btn").flex_none().px(10).py(4).rounded(6).text_size(12).cursor_pointer()
          .bg(this.adoptAsk ? AMBER_FILL : "#F2F3F5").text_color(this.adoptAsk ? AMBER_INK : INK_MUTED)
          .hover((s) => s.bg(AMBER_FILL))
          .on_click((e, cx) => this.adopt(cx))
          .child(this.adoptAsk ? "確定接上" : "接上")));
  }

  // ---- pieces ----

  icon(agent, size) {
    const p = this.icons[agent];
    if (p?.icon) return p.tint ? svg(p.icon).size(size).flex_none().text_color(VENDOR[agent] ?? "#888") : image(p.icon).w(size).h(size).flex_none();
    if (PROGRAM[agent]) return image(`icons/${PROGRAM[agent]}.svg`).w(size).h(size).flex_none();
    return div().w(size).h(size).rounded(size / 2).flex_none().bg(VENDOR[agent] ?? "#999")
      .flex().items_center().justify_center().text_size(Math.round(size * 0.5)).font_semibold().text_color("#FFFFFF")
      .child((agent ?? "?").slice(0, 1).toUpperCase());
  }

  liveState(m, live) {
    if (!m) return "live";
    if (m.state === "killed") return "killed";
    const term = m.terminal ? live.get(m.terminal) : null;
    if (term?.program?.icon && !this.icons[m.agent]) this.icons[m.agent] = term.program;
    return term ? (term.status || term.state) : m.terminal ? "gone" : "live";
  }

  header(t, b, waiters = []) {
    return h_flex().px(16).pt(14).pb(10).gap(8).items_center()
      .child(div().flex_1().min_w(0).text_size(15.5).font_semibold().line_height("22px")
        .text_color(t.foreground).child(b?.tasks?.length && this.root ? this.root.split("/").pop() : b?.title || "Swarm"))
      .when(waiters.length > 0, el => el.child(div().id("wait-badge").flex_none().px(7).py(2).rounded(5)
        .text_size(11.5).font_semibold().bg(AMBER_FILL).text_color(AMBER_INK).cursor_pointer()
        .on_click(() => this.goTo(waiters[0][1].terminal)).child(`${waiters.length} 待確認`)))
      .when(this.cursor != null, el => el.child(this.liveBadge(t, "live-head")));
  }

  tabs(t, nPosts, nMembers) {
    const tab = (key, label, count) => {
      const on = this.tab === key;
      return h_flex().id(`tab-${key}`).gap(5).items_center().pb(8).cursor_pointer()
        .border_b(2).border_color(on ? t.foreground : t.surface ?? t.background)
        .on_click((_, cx) => { this.tab = key; if (key === "skills") this.loadSkills(cx); if (key === "models" || key === "members") this.loadModels(cx); cx.notify(); })
        .child(div().text_size(13.5).text_color(on ? t.foreground : t.muted).when(on, (el) => el.font_semibold()).child(label))
        .when(count != null, el => el.tooltip(`${label}（${count}）`));
    };
    return h_flex().justify_between().px(this.width < 280 ? 10 : 16).pt(4).border_b(1).border_color(t.border)
      .child(tab("overview", "總覽"))
      .child(tab("board", "看板", nPosts))
      .child(tab("members", "成員", nMembers))
      .child(tab("graph", "關係圖"))
      .child(tab("models", "模型"))
      .child(tab("skills", "技能"));
  }

  async loadModels(cx) {
    if (this.modelsBusy || (this.models && Date.now() - this.modelsAt < 30000)) return;
    this.modelsBusy = true;
    try {
      const r = await exec(this.swarm, ["models", "--json"], { timeout: 20000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "swarm models 失敗").trim().slice(0, 200));
      const j = JSON.parse(r.stdout);
      if (!Array.isArray(j?.agents)) throw new Error("模型資料格式不對");
      this.models = j;
      this.modelsErr = null;
    } catch (e) {
      if (!this.models) this.modelsErr = String(e?.message ?? e).slice(0, 200); // a failed refresh keeps what we had, quietly
    } finally {
      this.modelsAt = Date.now();
      this.modelsBusy = false;
      cx.notify();
    }
  }

  modelsTab(t) {
    const j = this.models;
    const om = j?.omniroute?.reachable ? j.omniroute : null;
    const omModels = Array.isArray(om?.models) ? om.models.filter((m) => m && typeof m.id === "string") : null;
    const head = div().text_size(11.5).text_color(om ? t.muted : t.dim)
      .child(om ? `OmniRoute：已連線${omModels ? `（${omModels.length} 個模型）` : "（模型清單需要 API key）"}` : "OmniRoute：未連線");
    if (!j) {
      return v_flex().id("models").flex_1().min_h(0).p(16).gap(10).child(head)
        .child(div().text_size(13).text_color(this.modelsErr ? AMBER : t.muted).child(this.modelsErr ? `讀不到模型資料：${this.modelsErr}` : "讀取中…"));
    }
    const price = (m) => (m.price && typeof m.price === "object" ? `${m.price.in ?? "?"} / ${m.price.out ?? "?"}` : null);
    const tag = (r) => div().flex_none().px(6).py(1).rounded(5).text_size(11)
      .bg(r.rank === 1 ? GREEN_FILL : "#F2F3F5").text_color(r.rank === 1 ? INK : INK_MUTED).when(r.rank === 1, (el) => el.font_semibold())
      .child(`${ROLE_ZH[r.role] ?? r.role}${r.rank === 1 ? "" : ` ${r.rank}`}`);
    const row = (ag, m) => {
      const key = `${ag.id}/${m.id}`;
      const open = this.modelOpen.has(key);
      const roles = (Array.isArray(m.roles) ? m.roles : []).filter((r) => r && Number.isFinite(r.rank)).sort((a, b) => a.rank - b.rank);
      return v_flex().id(`model-${key}`).gap(5).py(7).cursor_pointer()
        .on_click((e, cx) => { if (open) this.modelOpen.delete(key); else this.modelOpen.add(key); cx.notify(); })
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(m.name ?? m.id))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`${price(m) ?? "價格未公布"}`))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(open ? "︿" : "⋯")))
        .when(roles.length > 0, (el) => el.child(h_flex().gap(5).flex_wrap().children(roles.map(tag))))
        .when(open, (el) => el.child(v_flex().gap(3)
          .child(div().text_size(12).text_color(t.muted).child(m.note ?? ""))
          .child(div().text_size(11.5).text_color(t.dim).child(
            `價格（每百萬 token 輸入／輸出）：${price(m) ?? "官方頁面沒寫"}${m.price?.note ? `（${m.price.note}）` : ""}　脈絡：${m.context ?? "官方頁面沒寫"}`))
          .children(roles.filter((r) => r.note).map((r) => div().text_size(11.5).text_color(t.dim).child(`${ROLE_ZH[r.role] ?? r.role}：${r.note}`)))));
    };
    const OM_MAX = 40;
    const omGroup = om ? v_flex().id("agent-omniroute").gap(2)
      .child(h_flex().gap(8).items_center().pb(2)
        .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child("OmniRoute"))
        .child(div().text_size(11.5).text_color(t.dim).child(om.url ?? "")))
      .children(omModels
        ? omModels.slice(0, OM_MAX).map((m) => h_flex().gap(8).items_center().py(3)
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(m.name ?? m.id))
          .when(m.free === true || m.free === false, (el) => el.child(div().flex_none().px(6).py(1).rounded(5).text_size(11)
            .bg(m.free ? GREEN_FILL : "#F2F3F5").text_color(m.free ? INK : INK_MUTED).child(m.free ? "免費" : "付費"))))
        : [div().text_size(12).text_color(t.dim).child("沒有金鑰讀不到模型清單（設環境變數 OMNIROUTE_API_KEY 後重開面板）")])
      .when(!!omModels && omModels.length > OM_MAX, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`…還有 ${omModels.length - OM_MAX} 個`)))
      : null;
    return v_flex().id("models").flex_1().min_h(0).p(16).gap(14).overflow_y_scrollbar()
      .child(head)
      .when(!!omGroup, (el) => el.child(omGroup))
      .children(j.agents.filter((ag) => ag && Array.isArray(ag.models)).map((ag) =>
        v_flex().id(`agent-${ag.id}`).gap(2).opacity(ag.installed ? 1 : 0.55)
          .child(h_flex().gap(8).items_center().pb(2)
            .child(this.icon(ag.id, 16))
            .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child(ag.name ?? ag.id))
            .when(!ag.installed, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("未安裝"))))
          .children(ag.models.filter((m) => m && typeof m === "object").map((m) => row(ag, m)))));
  }

  liveBadge(t, id) {
    const live = this.cursor == null;
    return h_flex().id(id).gap(6).items_center().cursor_pointer()
      .on_click((_, cx) => this.seek(Infinity, cx))
      .child(div().w(7).h(7).rounded(4).bg(live ? LIVE : t.dim))
      .child(div().text_size(12.5).text_color(live ? t.foreground : t.muted).child(live ? "Live" : "回到 Live"));
  }

  // Who is waiting for you to approve something; a click takes you to their terminal.
  waiting(t, members, live) {
    if (this.cursor != null) return null;
    const who = Object.entries(members).filter(([, m]) => !!m.terminal && live.has(m.terminal) && this.liveState(m, live) === "blocked");
    if (!who.length) return null;
    const on = Math.floor(Date.now() / 1000) % 2 === 0;
    return v_flex().gap(6).px(16).pt(10).children(who.map(([n, m]) =>
      h_flex().id(`wait-${n}`).gap(10).items_center().px(12).py(9).rounded(10).bg(AMBER_FILL).border_1().border_color(AMBER)
        .cursor_pointer().hover((s) => s.bg("#FFEFCC"))
        .on_click(() => this.goTo(m.terminal))
        .child(div().w(8).h(8).rounded(4).bg(AMBER).opacity(on ? 1 : 0.3))
        .child(this.icon(m.agent, 18))
        .child(div().flex_1().min_w(0).text_size(13).text_color(INK).child(`${roleOf(members, n)}在等你同意`))
        .child(div().text_size(12.5).font_semibold().text_color(AMBER_INK).child("切過去 →"))));
  }

  // ---- graph ----

  hexagon(g, key, x, y, look, part, body) {
    const W = g.hw, H = g.hh;
    return div().id(key).absolute().left(Math.round(x - W / 2)).top(Math.round(y - H / 2)).w(W).h(H)
      .child(paint(hexPath(W, H, 2, 0, null), look.fill))
      .when(!look.urgent, (el) => el.child(paint(hexPath(W, H, 2, look.width, look.dash), look.border)))
      .when(part > 0, (el) => el.child(paint(hexArc(W, H, 2.5, 5, part), GREEN)))
      .when(!!look.urgent, (el) => el.child(paint(hexPath(W, H, 2.5, 5, null), AMBER_FILL)).child(paint(hexPath(W, H, 2.5, 3, [8, 5]), AMBER)))
      .when(!!look.lit, (el) => el.child(paint(hexPath(W, H, 2, 3, null), BLUE)))
      .child(v_flex().absolute().top(0).left(0).size_full().items_center().justify_center().px(16).gap(3).children(body));
  }

  look(state, complete, lit) {
    let l = { fill: "#FFFFFF", border: GREY, width: 1.5 };
    if (state === "blocked") l = { fill: AMBER_FILL, border: AMBER, width: 2.5, dash: [7, 5], urgent: true }; // drawn over the progress
    else if (state === "killed" || state === "gone") l = { fill: "#F6F6F7", border: GREY, width: 1.5, dash: [4, 4] };
    else if (state === "working") l = { fill: "#F6F9FE", border: "#B7C9E6", width: 1.5 };
    else if (complete) l = { fill: GREEN_FILL, border: GREY, width: 1.5 };
    return { ...l, lit };
  }

  memberBody(t, members, n, pg, state) {
    const m = members[n];
    const dot = state === "blocked" ? AMBER : state === "working" ? LIVE : state === "killed" || state === "gone" ? GREY : "#9CC48A";
    return [
      div().text_size(14).font_semibold().text_color(INK).child(roleOf(members, n)),
      div().h(2),
      div().relative().child(this.icon(m.agent, 28))
        .child(div().absolute().top(-2).right(-5).w(9).h(9).rounded(5).bg(dot).border_1().border_color("#FFFFFF")),
      div().text_size(11.5).text_color(INK_MUTED).child(m.model ?? VENDOR_NAME[m.agent] ?? m.agent ?? ""),
      h_flex().gap(4).items_center()
        .child(div().text_size(11).text_color(state === "blocked" ? AMBER_INK : INK_DIM).child((state === "blocked" ? "! " : "") + (STATE[state] ?? state ?? "")))
        .when(!!pg?.given, (el) => el.child(div().text_size(11).text_color(INK_DIM).child(`· ${pg.settled}/${pg.given}`))),
    ];
  }

  ends(g, a, z) {
    const [x1, y1] = a, [x2, y2] = z;
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    const cut = g.hh * 0.31; // reaches into both hexes, so neighbours still show a clear arrow
    return { ax: x1 + ux * cut, ay: y1 + uy * cut, bx: x2 - ux * cut, by: y2 - uy * cut, ux, uy };
  }

  line(g, a, z, color, width, arrow, part = 1) {
    const e = this.ends(g, a, z);
    const bx = e.ax + (e.bx - e.ax) * part, by = e.ay + (e.by - e.ay) * part;
    const els = [paint(PathBuilder.stroke(width).move_to(e.ax, e.ay).line_to(bx, by).build(), color)];
    if (arrow) {
      const px = -e.uy, py = e.ux, h = 12, w = 6;
      els.push(paint(PathBuilder.fill().add_polygon([[bx, by], [bx - e.ux * h + px * w, by - e.uy * h + py * w], [bx - e.ux * h - px * w, by - e.uy * h - py * w]], true).build(), color));
    }
    return els;
  }

  graph(t, b, posts, live) {
    const members = b?.members ?? {};
    const names = ordered(members);
    const ghosts = Math.max(0, 3 - names.length); // empty seats until the usual three have joined
    const g = geometry(this.width, names.length + ghosts);
    const pos = { [LEAD]: [g.cx, g.cy] };
    names.slice(0, g.slots.length).forEach((n, i) => { pos[n] = [g.cx + g.slots[i][0], g.cy + g.slots[i][1]]; });
    const prog = progress(members, posts);
    const replay = this.cursor != null;
    const hive = this.mode === "hive";
    const last = posts[posts.length - 1];
    const now = Date.now();
    const flown = this.flight && last && this.flight.seq === last.seq ? Math.min(1, (now - this.flight.start) / FLIGHT_MS) : 1;
    const fresh = !!last && (replay || now - ms(last.at) < FRESH_MS || flown < 1);
    const to = last ? named(last, members).filter((n) => pos[n] && n !== last.from) : [];
    const lit = new Set(fresh && hive ? [last.from, ...(flown >= 1 ? to : [])] : []);
    const stateOf = (n) => (replay ? (prog[n]?.open > 0 ? "working" : "idle") : this.liveState(members[n], live));

    const edges = [];
    if (!hive) {
      const pairs = new Map();
      for (const p of posts) for (const n of named(p, members)) {
        if (!pos[p.from] || !pos[n] || n === p.from) continue;
        const k = [p.from, n].sort().join("|");
        pairs.set(k, (pairs.get(k) ?? 0) + 1);
      }
      for (const [k, c] of pairs) {
        const [a, z] = k.split("|");
        edges.push(...this.line(g, pos[a], pos[z], "#9AA4B2", 1 + Math.min(5, Math.log2(c + 1)), false));
        const mx = (pos[a][0] + pos[z][0]) / 2, my = (pos[a][1] + pos[z][1]) / 2;
        edges.push(div().absolute().left(Math.round(mx - 14)).top(Math.round(my - 10)).w(28).h(20).rounded(10).bg("#FFFFFF")
          .border_1().border_color("#9AA4B2").flex().items_center().justify_center()
          .text_size(11).text_color(INK).child(String(c)));
      }
    } else if (fresh && pos[last.from]) {
      const color = VENDOR[members[last.from]?.agent] ?? BLUE;
      for (const n of to) {
        if (flown < 1) {
          const k = ease(flown);
          edges.push(...this.line(g, pos[last.from], pos[n], BLUE, 2.5, false, k));
          const e = this.ends(g, pos[last.from], pos[n]);
          const x = e.ax + (e.bx - e.ax) * k, y = e.ay + (e.by - e.ay) * k;
          edges.push(div().absolute().left(Math.round(x - 7)).top(Math.round(y - 7)).w(14).h(14).rounded(7)
            .bg(color).border_2().border_color("#FFFFFF").shadow_sm());
        } else {
          edges.push(...this.line(g, pos[last.from], pos[n], BLUE, 2.5, true));
        }
      }
    }

    const total = names.reduce((s, n) => s + (prog[n]?.given ?? 0), 0);
    const settled = names.reduce((s, n) => s + (prog[n]?.settled ?? 0), 0);
    const closed = closedRun(posts);
    const plain = { fill: "#FFFFFF", border: GREY, width: 1.5 };
    const hexes = [];
    const cap = members[LEAD];
    if (cap) {
      const look = !hive ? plain : this.look(closed ? "idle" : stateOf(LEAD), closed, lit.has(LEAD));
      hexes.push(this.hexagon(g, "hx-lead", g.cx, g.cy, look, hive && total ? settled / total : 0, [
        this.icon(cap.agent, 36),
        div().h(3),
        div().text_size(14.5).font_semibold().text_color(INK).child("PM"),
        ...(cap.model ? [div().text_size(11.5).text_color(INK_MUTED).child(cap.model)] : []),
        div().text_size(12).text_color(closed ? GREEN : INK_MUTED).when(closed, (el) => el.font_semibold())
          .child(closed ? `收工 · ${settled}/${total}` : total ? `${settled}/${total} 完成` : "開工中"),
      ]));
    }
    for (const n of names) {
      if (!pos[n]) continue;
      const st = stateOf(n), pg = prog[n];
      const complete = pg.given > 0 && pg.open === 0 && st !== "working";
      const look = !hive ? plain : this.look(st, complete, lit.has(n));
      hexes.push(this.hexagon(g, `hx-${n}`, pos[n][0], pos[n][1], look, hive && pg.given ? pg.settled / pg.given : 0,
        this.memberBody(t, members, n, pg, st)));
    }
    const ghost = { fill: "#FAFAFA", border: GREY, width: 1.5, dash: [4, 4] };
    const seat = (key, x, y, text) => this.hexagon(g, key, x, y, ghost, 0, [div().text_size(12).text_color(INK_DIM).child(text)]);
    if (!cap) hexes.push(seat("hx-wait-lead", g.cx, g.cy, "等 PM 開工"));
    for (let i = names.length; i < names.length + ghosts && i < g.slots.length; i++) {
      hexes.push(seat(`hx-seat-${i}`, g.cx + g.slots[i][0], g.cy + g.slots[i][1], "等成員加入"));
    }
    const canvas = div().relative().w(g.w).h(g.h).flex_none().children(hexes).children(edges);

    const swatch = (color, dash) => div().relative().w(20).h(4)
      .child(paint((dash ? PathBuilder.stroke(2.5).dash_array(dash) : PathBuilder.stroke(2.5)).move_to(0, 2).line_to(20, 2).build(), color));
    const legend = h_flex().gap(16).items_center().px(18).pt(10).pb(16)
      .child(h_flex().gap(6).items_center().child(swatch(GREEN)).child(div().text_size(12).text_color(t.muted).child("任務進度")))
      .child(h_flex().gap(6).items_center().child(swatch(BLUE)).child(div().text_size(12).text_color(t.muted).child("剛送出的訊息")))
      .child(h_flex().gap(6).items_center().child(swatch(AMBER, [5, 4])).child(div().text_size(12).text_color(t.muted).child("等你處理")));

    return v_flex().id("graph").flex_1().min_h(0).overflow_y_scrollbar()
      .child(this.replayBar(t, b, members))
      .child(h_flex().justify_center().pt(10).pb(2).child(canvas))
      .child(this.feed(t, members, posts, this.banner ? 2 : 3))
      .when(hive, (el) => el.child(legend));
  }

  // The last few posts, newest first, with a bar in the sender's colour.
  feed(t, members, posts, rows = 3) {
    const recent = posts.slice(-rows).reverse();
    if (!recent.length) return div().px(18).pt(10).text_size(12.5).text_color(t.dim).child("PM 開工後，對話會出現在這裡。");
    return v_flex().px(16).pt(8).gap(6)
      .child(div().px(2).text_size(12).text_color(t.muted).child("最新對話"))
      .children(recent.map((p, i) => {
        const color = VENDOR[members[p.from]?.agent] ?? GREY;
        const to = (p.to ?? []).map((n) => roleOf(members, n)).join("、") || "大家";
        return h_flex().id(`feed-${p.seq}`).gap(10).items_center().px(10).py(8).rounded(9).bg(t.background)
          .border_1().border_color(p.done ? GREEN : t.border).opacity(i === 0 ? 1 : 0.7)
          .child(div().w(3).h(32).rounded(2).bg(color).flex_none())
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().gap(6).items_center()
              .child(this.icon(members[p.from]?.agent, 14))
              .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(roleOf(members, p.from)))
              .child(div().text_size(12).text_color(t.dim).child("→"))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(to))
              .when(!!p.done, (el) => el.child(div().px(6).rounded(5).bg(GREEN_FILL).text_color(GREEN).text_size(11).font_semibold().child("完成")))
              .child(div().text_size(11.5).text_color(t.dim).child(clock(p.at))))
            .child(div().truncate().text_size(12.5).text_color(t.foreground).child(strip(p.text))));
      }));
  }

  replayBar(t, b, members) {
    const all = b?.posts ?? [];
    const n = all.length;
    const at = this.cursor ?? n;
    const first = all[0], upto = all[Math.max(0, at - 1)];
    const end = this.cursor == null && !closedRun(all) ? Date.now() : ms(upto?.at);
    const btn = (id, glyph, onClick, on) => div().id(id).w(30).h(30).rounded(8).flex().items_center().justify_center()
      .cursor_pointer().bg(on ? t.hover : t.surface ?? t.background).hover((s) => s.bg(t.hover))
      .text_size(12.5).text_color(t.foreground).on_click(onClick).child(glyph);
    const s = this.slider;
    const slider = s ? Slider.new(s).w_full().child(
      SliderTrack.new(s).flex().items_center().h(20).w_full().child(
        SliderIndicator.new(s).relative().w_full().h(3).rounded(2).bg(t.border)
          .range_style((fill) => fill.rounded(2).bg(t.foreground))
          .child(SliderThumb.new(s).size(13).rounded(7).bg(t.foreground).ml(-6)))) : div().h(20);
    // The whole run as one strip: a tick per post in the sender's colour (taller for the
    // PM, green and tallest for [done]); click one to jump there.
    const ticks = n ? h_flex().h(18).w_full().items_end().gap(n > 120 ? 0 : 1).children(all.map((p, i) => {
      const color = p.done ? GREEN : VENDOR[members[p.from]?.agent] ?? GREY;
      // each post owns an equal slot (so ticks line up with the slider); the bar in it stays narrow
      return div().id(`tick-${i}`).flex_1().min_w(1).h_full().flex().items_end().justify_center()
        .cursor_pointer().on_click((_, cx) => this.seek(i + 1, cx, true))
        .child(div().w_full().max_w(12).h(p.done ? 18 : p.from === LEAD ? 12 : 8).rounded(1).bg(color).opacity(i < at ? 1 : 0.25));
    })) : div().h(18);
    const chip = (id, label, on, onClick) => div().id(id).px(9).h(26).rounded(7).flex().items_center().cursor_pointer()
      .bg(on ? t.background : t.hover).when(on, (el) => el.border_1().border_color(t.border))
      .text_size(12.5).text_color(on ? t.foreground : t.muted).on_click(onClick).child(label);
    return v_flex().px(18).pt(12).gap(6)
      .child(h_flex().gap(3).items_center()
        .child(btn("first", "⏮", (_, cx) => this.seek(0, cx)))
        .child(btn("prev", "◀", (_, cx) => this.seek(at - 1, cx)))
        .child(btn("play", this.playing ? "⏸" : "▶", (_, cx) => {
          if (this.playing) this.playing = false;
          else { if (this.cursor == null) this.cursor = 0; this.playing = true; }
          this.slider?.set_value(this.cursor ?? n);
          cx.notify();
        }, true))
        .child(btn("next", "▶", (_, cx) => this.seek(at + 1, cx, true)))
        .child(div().w(8))
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(this.cursor == null ? `${n} 則貼文` : `第 ${at} / ${n} 則`))
        .child(div().flex_1())
        .child(div().text_size(12.5).text_color(t.muted).child(first ? `歷時 ${span(ms(first.at), end)}` : "")))
      .child(ticks)
      .child(slider)
      .child(h_flex().gap(6).items_center()
        .child(h_flex().p(3).gap(2).rounded(9).bg(t.hover)
          .child(chip("m-hive", "蜂巢", this.mode === "hive", (_, cx) => { this.mode = "hive"; cx.notify(); }))
          .child(chip("m-mentions", "點名", this.mode === "mentions", (_, cx) => { this.mode = "mentions"; cx.notify(); })))
        .child(div().flex_1())
        .child(chip("pacing", this.pacing === "even" ? "平均間隔" : "照實際時間", false, (_, cx) => { this.pacing = this.pacing === "even" ? "real" : "even"; cx.notify(); }))
        .child(chip("speed", `${this.speed}×`, false, (_, cx) => { this.speed = this.speed >= 4 ? 1 : this.speed * 2; cx.notify(); })));
  }

  // ---- other tabs ----

  postCard(t, p, members) {
    const from = members[p.from];
    const to = (p.to ?? []).map((n) => roleOf(members, n)).join("、") || "大家";
    const full = strip(p.text).replace(TAG, "").trim();
    const blocked = /^\s*(@[a-z0-9_-]+[\s,，、]*)*\[blocked\]/i.test(p.text);
    const max = Math.max(30, Math.floor(((this.width || 480) - 56) / 13) * 2 - 2); // about two lines
    const head = headline(p.text, max);
    const more = full !== head; // something to unfold
    const open = more && this.openPosts.has(p.seq);
    return v_flex().id(`p-${p.seq}`).w_full().p(12).gap(6).rounded(10).bg(t.background)
      .border_1().border_color(p.done ? GREEN : blocked ? AMBER : t.border)
      .when(more, (el) => el.cursor_pointer().on_click((e, cx) => {
        if (this.openPosts.has(p.seq)) this.openPosts.delete(p.seq); else this.openPosts.add(p.seq);
        cx.notify();
      }))
      .child(h_flex().gap(8).items_center()
        .child(this.icon(from?.agent, 16))
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(roleOf(members, p.from)))
        .child(div().text_size(12).text_color(t.dim).child("→"))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(to))
        .when(!!p.done, (el) => el.child(div().px(7).py(1).rounded(5).bg(GREEN_FILL).text_color(GREEN).text_size(11.5).font_semibold().child("完成")))
        .when(blocked && !p.done, (el) => el.child(div().px(7).py(1).rounded(5).bg(AMBER_FILL).text_color(AMBER_INK).text_size(11.5).font_semibold().child("卡住")))
        .child(div().text_size(12).text_color(t.dim).child(`#${p.seq} ${clock(p.at)}`)))
      .child(div().text_size(13).line_height("20px").text_color(t.foreground).child(open ? full : head))
      .when(more, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(open ? "收回" : "展開全文")));
  }

  boardTab(t, b, posts) {
    const members = b?.members ?? {};
    if (!posts.length) return div().p(20).text_size(13).text_color(t.dim).child("PM 開工後，貼文會出現在這裡。");
    return v_flex().id("posts").flex_1().min_h(0).p(16).gap(10).overflow_y_scrollbar()
      .children([...posts].reverse().map((p) => this.postCard(t, p, members)));
  }

  membersTab(t, b, posts, live) {
    const members = b?.members ?? {};
    const prog = progress(members, posts);
    const card = (n) => {
      const m = members[n];
      const st = this.liveState(m, live);
      const pg = prog[n];
      const pct = pg?.given ? pg.settled / pg.given : 0;
      // Model controls can be absent on the first frame while the catalogue loads.
      const controls = n === LEAD ? this.pmControls(t)
        : st !== "gone" && st !== "killed" && this.cursor == null ? this.setControls(t, n, m) : null;
      return v_flex().id(`mem-${n}`).p(14).gap(8).rounded(10).bg(t.background).border_1().border_color(st === "blocked" ? AMBER : t.border)
        .when(!!m.terminal && st !== "gone", (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.goTo(m.terminal)))
        .child(h_flex().gap(10).items_center()
          .child(div().flex_none().child(this.icon(m.agent, 24)))
          .child(v_flex().flex_1().min_w(0)
            .child(n === LEAD && m.state !== "killed"
              ? h_flex().items_center().gap(6).child(this.pmBadge()).child(div().text_size(14).font_semibold().text_color(t.foreground).child("專案經理"))
              : div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(`${roleOf(members, n)}　${n}`))
            .child(div().text_size(12).text_color(t.muted).truncate().child([VENDOR_NAME[m.agent] ?? m.agent, m.model, m.terminal].filter(Boolean).join(" · "))))
          .child(div().flex_none().px(8).py(2).rounded(6).text_size(12)
            .bg(st === "blocked" ? AMBER_FILL : st === "working" ? "#EFF4FC" : "#F2F3F5")
            .text_color(st === "blocked" ? AMBER_INK : st === "working" ? BLUE : INK_MUTED)
            .child((st === "blocked" ? "! " : "") + (STATE[st] ?? st))))
        .when(!!controls, el => el.child(controls))
        .when(n !== LEAD && st === "gone" && this.cursor == null, (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).text_size(12).text_color(this.pendingReopen === n ? AMBER : t.dim)
            .child(this.pendingReopen === n ? "會用同樣的 agent／模型／角色重新加入看板。" : "他的終端機已關閉"))
          .child(div().id(`reopen-${n}`).flex_none().px(8).py(2).rounded(6).text_size(12).cursor_pointer()
            .bg(this.pendingReopen === n ? AMBER_FILL : "#F2F3F5").text_color(this.pendingReopen === n ? AMBER_INK : INK_MUTED)
            .hover((x) => x.bg(AMBER_FILL))
            .on_click((e, cx) => { cx.stop_propagation(); this.reopen(n, cx); })
            .child(this.pendingReopen === n ? "再按一次確定" : "重開"))))
        .when(n !== LEAD, (el) => el
          .child(h_flex().w_full().h(4).rounded(2).bg(t.border)
            .child(div().h_full().rounded(2).bg(GREEN).flex_grow(pct)).child(div().h_full().flex_grow(1 - pct)))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).truncate().child(`任務 ${pg?.settled ?? 0}/${pg?.given ?? 0} 完成 · 貼文 ${pg?.posts ?? 0} 則`))
            .when(this.cursor == null && st !== "killed" && st !== "gone", (row) => row
              .child(div().id(`kill-${n}`).flex_none().px(8).py(2).rounded(6).text_size(12).cursor_pointer()
                .bg(this.pendingKill === n ? AMBER_FILL : "#F2F3F5").text_color(this.pendingKill === n ? AMBER_INK : INK_MUTED)
                .hover((s) => s.bg(AMBER_FILL))
                .on_click((e, cx) => { cx.stop_propagation(); this.kill(n, cx); })
                .child(this.pendingKill === n ? "再按一次確定" : "停掉")))));
    };
    const order = [...(members[LEAD] ? [LEAD] : []), ...ordered(members)];
    const holder = !members[LEAD] ? this.pmPlaceholder(t) : null;
    return v_flex().id("members").flex_1().min_h(0).p(16).gap(10).overflow_y_scrollbar()
      .when(!!holder, (el) => el.child(holder)).children(order.map(card));
  }

  async loadSkills(cx, args = []) {
    if (this.skillBusy) return;
    this.skillBusy = true;
    this.skillAsk = null;
    this.skillMessage = "";
    cx.notify();
    try {
      const r = await exec(this.swarm, ["skills", ...args], {timeout:30000});
      if (r.code !== 0) throw new Error(r.stderr || "無法讀取技能");
      this.skills = JSON.parse(r.stdout);
      if (args.length) {
        this.skillMessage = "已更新，請在新對話確認生效";
        this.skillSource = this.skillState = null;
        this.skillOpen = null;
      }
    } catch (e) { this.skillMessage = String(e); }
    finally { this.skillBusy = false; cx.notify(); }
  }

  skillsTab(t) {
    const states = {active:"啟用",plugin:"外掛快取",disabled:"已停用",removed:"已移除"};
    const items = (this.skills ?? []).filter(i => (!this.skillSource || i.source === this.skillSource) &&
      (this.skillState ? i.state === this.skillState : i.state !== "removed"));
    const btn = (id,label,fn,on=false) => div().id("skill-"+id).px(6).py(4).rounded(5).text_size(12)
      .text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.hover))
      .cursor_pointer().hover(s => s.bg(t.selected)).on_click((_,cx) => {
        if (!this.skillBusy) { fn(cx); cx.notify(); }
      }).child(label);
    const filter = (key, choices) => h_flex().flex_wrap().gap(2).children(
      Object.entries(choices).map(([v,label]) => btn(key+v,label,() => {
        this[key] = v; this.skillOpen = this.skillAsk = null;
      }, (this[key] || "") === v)));
    const ask = this.skillAsk;
    const actions = {active:[["disable","停用"],["remove","移除"]],disabled:[["enable","啟用"],["remove","移除"]],removed:[["restore","還原為停用"]]};
    return v_flex().flex_1().min_h(0).gap(8).p(12)
      .child(h_flex().items_center()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("本機技能 · "+items.length))
        .child(div().flex_1())
        .child(btn("reload","重新整理",cx => this.loadSkills(cx)))
        .child(btn("install","＋ 安裝",async cx => {
          try {
            const folder = await pickFolder({prompt:"選取包含 SKILL.md 的資料夾"});
            if (folder) this.skillAsk = {folder};
          } catch(e) { this.skillMessage=String(e); }
          cx.notify();
        },true)))
      .child(filter("skillSource",{"":"全部","Claude":"Claude","Codex":"Codex","agy":"agy","共用":"共用",...Object.fromEntries(["Gemini","agy CLI"].filter(k => this.skills?.some(i => i.source === k)).map(k=>[k,k]))}))
      .child(filter("skillState",{"":"現有",...states}))
      .when(!!ask, el => el.child(v_flex().gap(6).p(8).rounded(6).bg(t.hover)
        .child(div().text_size(12).text_color(t.foreground).child(ask.folder ? "安裝到哪裡？ "+ask.folder :
          ask.label+" "+ask.item.name+"（"+ask.item.source+"）？"+(ask.action==="remove" ? "可從已移除還原。" : "")))
        .child(h_flex().flex_wrap().gap(5)
          .children(ask.folder ? ["Claude","Codex","agy","共用"].map(k=>btn("to"+k,k,cx=>this.loadSkills(cx,["install",k,ask.folder]))) :
            [btn("confirm","確認"+ask.label,cx=>this.loadSkills(cx,[ask.action,ask.item.source,ask.item.folder,ask.item.state]),true)])
          .child(btn("cancel","取消",()=>{this.skillAsk=null;})))))
      .when(!!this.skillMessage || !!this.skillBusy, el=>el.child(div().text_size(12).text_color(t.muted).child(this.skillBusy?"載入中…":this.skillMessage)))
      .child(v_flex().id("skills-list").flex_1().min_h(0).overflow_y_scrollbar()
        .when(!items.length && !this.skillBusy,el=>el.child(div().py(12).text_size(13).text_color(t.muted).child("沒有符合的技能")))
        .children(items.map((item,i)=>{
          const open = this.skillOpen === item.path;
          return v_flex().flex_none().gap(5).border_b(1).border_color(t.border).py(5)
            .child(h_flex().id("skill-row-"+i).items_center().py(4).gap(6).cursor_pointer().hover(s=>s.bg(t.hover))
              .on_click((_,cx)=>{this.skillOpen=open?null:item.path;this.skillAsk=null;cx.notify();})
              .child(svg("mods/workspace-chrome/chevron-"+(open?"down":"right")+".svg").size(12).text_color(t.muted))
              .child(div().flex_1().min_w(0).text_size(13).text_color(t.foreground).child(item.name))
              .child(div().text_size(11).text_color(t.muted).child(item.source+(item.plugin?" · "+item.plugin:item.locked?" · 唯讀":item.state==="active"?"":" · "+states[item.state]))))
            .when(open,el=>el.child(div().text_size(12).text_color(t.muted).child((item.plugin?"外掛快取 · 由外掛管理。 ":"")+(item.description||"尚無說明")))
              .child(h_flex().flex_wrap().gap(4)
                .child(btn("open","開啟資料夾",async cx=>{
                  try { const r=await exec("/usr/bin/open",[item.path]); if(r.code) throw new Error(r.stderr); }
                  catch(e){ this.skillMessage=String(e);cx.notify(); }
                }))
                .when(!item.locked,row=>row.children(actions[item.state].map(([action,label])=>
                  btn(action,label,()=>{this.skillAsk={action,label,item};}))))));
        })));
  }

  overviewTab(t, b, posts, live, tint) {
    const members = b?.members ?? {};
    const replay = this.cursor != null;
    const tasks = requests(posts, b?.tasks, replay);
    const closed = closedRun(posts) && !tasks.some(row => row.count < row.total);
    const pm = members[LEAD];
    const sent = this.wrapSent || posts.slice(posts.reduce((last,p,i) => p.from === LEAD && p.done ? i+1 : last, 0)).some(p => p.from === "boss" && p.text.includes(WRAP_UP_MARK));
    const canWrap = !replay && !closed && pm && pm.state !== "killed" && posts.length > 0;
    const title = text => div().text_size(13).font_semibold().text_color(t.foreground).child(text);
    const rule = () => div().flex_none().w_full().h(1).bg(t.border);
    const chevron = open => svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.muted);

    // An assignment is a better description of ongoing work than a member's last reply.
    const assigned = new Map();
    for (const p of posts) {
      if (p.done) {
        if (p.from === LEAD) assigned.clear();
        else assigned.delete(p.from);
      } else if (p.from === LEAD) {
        for (const n of p.to ?? []) assigned.set(n, p);
      }
    }
    const active = [];
    const needs = [];
    for (const [n, m] of Object.entries(members)) {
      const state = replay ? null : this.liveState(m, live);
      if (state === "blocked") {
        needs.push(h_flex().id(`ov-wait-${n}`).items_center().gap(8).px(10).py(8).rounded(7)
          .bg(AMBER_FILL).cursor_pointer().hover(s => s.bg("#FFEFCC")).on_click(() => this.goTo(m.terminal))
          .child(this.icon(m.agent, 16))
          .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(INK).child(`${roleOf(members, n)} 正在等你確認`))
          .child(div().text_size(12).text_color(AMBER_INK).child("前往處理 →")));
        continue;
      }
      const task = assigned.get(n);
      if (state !== "working" && !task) continue;
      const working = state === "working";
      const away = state === "gone" || state === "killed";
      active.push(v_flex().id(`ov-${n}`).gap(3).py(3)
        .when(!replay && !!m.terminal && !away, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.goTo(m.terminal)))
        .child(h_flex().gap(7).items_center()
          .child(this.icon(m.agent, 15))
          .child(n === LEAD ? this.pmBadge() : title(roleOf(members, n)))
          .child(div().flex_1())
          .child(div().text_size(11.5).text_color(working ? tint.context : t.muted)
            .child(working ? "處理中" : away ? "已離開，任務未結" : "待回報")))
        .when(!!task, el => el.child(div().text_size(12.5).text_color(t.muted).child(headline(task.text, 54)))));
    }

    const visible = this.showHistory ? tasks : tasks.slice(0, Math.max(5, tasks.filter(row => row.count < row.total).length));
    const taskRow = row => {
      const key = "task-" + (row.id ? "id-" + row.id : row.start);
      const open = this.openPosts.has(key);
      const pct = row.count / row.total;
      const color = pct === 1 ? tint.ok : tint.context;
      return v_flex().id(key).gap(6).py(8).flex_none().cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_, cx) => { if (open) this.openPosts.delete(key); else this.openPosts.add(key); cx.notify(); })
        .child(h_flex().gap(7).items_center()
          .child(div().flex_1().min_w(0).text_size(13).text_color(t.foreground).child(row.title))
          .child(div().flex_none().text_size(12).text_color(color).child(row.count + " / " + row.total))
          .child(chevron(open)))
        .child(h_flex().w_full().h(4).rounded(2).bg(t.border)
          .child(div().h_full().rounded(2).bg(color).flex_grow(pct)).child(div().h_full().flex_grow(1-pct)))
        .when(open, el => el.children(row.steps.length ? row.steps.map(s =>
          div().text_size(12).text_color(t.muted).child("#" + s.post.seq + " " + roleOf(members, s.name) + " · " +
            strip((s.reply ?? s.post).text).replace(TAG,"").trim()))
          : [div().text_size(12).text_color(t.muted).child(row.complete ? "已結案" : "尚未分派")]));
    };
    return v_flex().id("overview").flex_1().min_h(0).p(14).gap(10).overflow_y_scrollbar()
      .when(needs.length > 0, el => el.child(v_flex().gap(6).children(needs)))
      .child(v_flex().gap(5).flex_none()
        .child(h_flex().items_center().child(title(tasks.length ? "任務進度" : "尚無任務")).child(div().flex_1())
          .child(h_flex().id("ov-all").gap(3).items_center().cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_, cx) => { this.tab = "board"; cx.notify(); })
            .child(div().text_size(11.5).text_color(t.muted).child("全部貼文")).child(chevron(false))))
        .when(canWrap, el => el.child(h_flex().items_center().gap(6)
          .when(!!pm.terminal && live.has(pm.terminal), row => row.child(h_flex().id("ov-pm-chat").items_center().gap(5).py(3)
            .cursor_pointer().hover(s => s.bg(t.hover)).on_click(() => this.goTo(pm.terminal))
            .child(this.pmBadge()).child(div().text_size(12).text_color(t.muted).child("查看對話")).child(chevron(false))))
          .child(div().flex_1())
          .child(div().id("wrap-up").flex_none().px(8).py(3).rounded(5).text_size(12).text_color(sent ? t.muted : t.foreground)
            .when(!sent, btn => btn.bg(t.hover).cursor_pointer().hover(s => s.bg(t.selected))
              .on_click((_, cx) => { this.wrapSent = true; cx.notify(); this.act(["post", WRAP_UP_TEXT], cx); }))
            .child(sent ? "已請 PM 收工" : "請 PM 收工")))))
      .when(active.length > 0, el => el.child(rule()).child(v_flex().gap(6).child(title("目前工作")).children(active)))
      .child(v_flex().flex_none().children(visible.map(taskRow)))
      .when(visible.length < tasks.length || !!this.showHistory, el => el.child(
        div().id("task-history").flex_none().py(5).text_color(t.muted).text_size(12).cursor_pointer()
          .hover(s => s.bg(t.hover)).on_click((_,cx) => {this.showHistory = !this.showHistory; cx.notify();})
          .child(this.showHistory ? "收起較早的任務" : "顯示較早的任務")));
  }

  render(cx) {
    const t = theme();
    const b = this.board;
    const members = b?.members ?? {};
    const live = new Map(terminals().map((x) => [x.address, x]));
    for (const m of Object.values(members)) this.liveState(m, live);
    const all = b?.posts ?? [];
    const posts = this.cursor == null ? all : all.slice(0, this.cursor);
    const banner = this.tab === "overview" ? null : this.waiting(t, members, live); // the overview shows its own
    const waiters = Object.entries(members).filter(([, m]) => !!m.terminal && live.has(m.terminal) && this.liveState(m, live) === "blocked"); // shown on every tab, even in history
    this.banner = !!banner;
    const dock = this.dock(t, members, live, cx.theme().is_dark);
    let body;
    if (this.error) body = div().p(20).text_size(13).text_color(AMBER).child(`讀不到看板：${this.error}`);
    else if (this.tab === "board") body = this.boardTab(t, b, posts);
    else if (this.tab === "members") body = this.membersTab(t, b, posts, live);
    else if (this.tab === "skills") body = this.skillsTab(t);
    else if (this.tab === "models") body = this.modelsTab(t);
    else if (this.tab === "overview") body = this.overviewTab(t, b, posts, live, cx.theme().is_dark ? USAGE_DARK : USAGE_LIGHT);
    else body = this.graph(t, b, posts, live);
    return v_flex().id("swarm-root").size_full().bg(t.surface ?? t.background)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); } })
      .child(this.header(t, b, waiters))
      .child(this.tabs(t, all.length, Object.keys(members).length))
      .when(!!banner, (el) => el.child(banner))
      .when(!!this.offer && this.cursor == null, (el) => el.child(this.adoptBanner(t)))
      .when(!!this.note, (el) => el.child(div().px(16).pt(8).text_size(12.5).text_color(AMBER).child(`操作失敗：${this.note}`)))
      .child(body)
      .when(!!dock, (el) => el.child(dock));
  }
}
