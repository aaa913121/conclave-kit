import { dictionaries, selectLocale, translator, usageText } from './i18n.js'
import { assert, test } from 'orca/testing'
import {
  buildActivityFeed,
  cleanSnippet,
  computeRemainingPct,
  diagnoseGap,
  formatCountdown,
  formatElapsed,
  formatRelativeAgo,
  groupRouteRows,
  levelFromRemaining,
  parseSnapshotSafe,
  quotaTierLabel,
  sortCrossProjectAgents,
  sortLiveAgents,
  summarizeCoreQuotas,
  summarizeMatrixRow,
  formatTokens,
  summarizeRouteHistory,
  summarizeRouteTokens,
} from './panel-model.js'

test('computeRemainingPct, levelFromRemaining, and quotaTierLabel compute bounds accurately', () => {
  assert.equal(computeRemainingPct(0), 100)
  assert.equal(computeRemainingPct(72), 28)
  assert.equal(computeRemainingPct(100), 0)
  assert.equal(computeRemainingPct(120), 0)
  assert.equal(computeRemainingPct(-10), 100)
  assert.equal(computeRemainingPct(Number.NaN), 0)

  assert.equal(levelFromRemaining(5), 'depleted')
  assert.equal(levelFromRemaining(6), 'critical')
  assert.equal(levelFromRemaining(19), 'critical')
  assert.equal(levelFromRemaining(20), 'warn')
  assert.equal(levelFromRemaining(39), 'warn')
  assert.equal(levelFromRemaining(40), 'ok')

  assert.equal(quotaTierLabel(null), '未知')
  assert.equal(quotaTierLabel(5), '停派')
  assert.equal(quotaTierLabel(15), '僅關鍵')
  assert.equal(quotaTierLabel(35), '節用')
  assert.equal(quotaTierLabel(55), '正常')
  assert.equal(quotaTierLabel(80), '充裕')
})

test('formatCountdown and formatRelativeAgo format concise Traditional Chinese durations', () => {
  const nowSec = 1_800_000_000
  const nowMs = nowSec * 1000

  assert.equal(formatCountdown(null, nowMs), '無重置時間')
  assert.equal(formatCountdown(nowSec + 30, nowMs), '即將重置')
  assert.equal(formatCountdown(nowSec + 25 * 60, nowMs), '25 分後重置')
  assert.equal(formatCountdown(nowSec + (3 * 3600 + 12 * 60), nowMs), '3 小時 12 分後重置')
  assert.equal(formatCountdown(nowSec + (2 * 86400 + 4 * 3600), nowMs), '2 天 4 小時後重置')

  assert.equal(formatRelativeAgo(nowSec - 20, nowMs), '剛剛')
  assert.equal(formatRelativeAgo(nowSec - 5 * 60, nowMs), '5 分鐘前')
  assert.equal(formatRelativeAgo(nowSec - 2 * 3600, nowMs), '2 小時前')
  assert.equal(formatRelativeAgo(nowSec - 3 * 86400, nowMs), '3 天前')
})

test('groupRouteRows and diagnoseGap classify real Orca routing output cleanly', () => {
  const liveSnapshot = {
    schema: 'conclave.route/1',
    ts: 1797528168,
    project: 'conclave-kit',
    role: 'code',
    size: 'normal',
    backend: 'orca',
    public: false,
    missing: 1,
    plan: [],
    attempts: [],
    rows: {
      claude: { extra: false, reason: 'Orca 政策排除', windows: [{ left: 10 }], model: null },
      codex: { extra: false, reason: '額度未知', windows: [], model: null },
      agy: { extra: false, reason: '', windows: [{ left: 39.08 }], model: null, lead: false },
      aider: { extra: true, reason: '待登記', windows: [], model: null, roles: [] },
      'claude-agent-teams': { extra: true, reason: 'Orca 政策排除', windows: [], model: null, roles: [] },
      opencode2: {
        extra: true,
        reason: '限公開低風險',
        windows: [],
        model: 'opencode/deepseek-v4.1-flash-free',
        roles: ['code', 'docs', 'tests', 'review'],
      },
      kilo: {
        extra: true,
        reason: '限公開低風險',
        windows: [],
        model: 'kilo/kilo-auto/free',
        roles: ['docs', 'tests', 'review'],
      },
      copilot: {
        extra: true,
        reason: '候補',
        windows: [],
        model: null,
        roles: ['code', 'review'],
      },
    },
  }

  const groups = groupRouteRows(liveSnapshot)
  assert.deepEqual(
    groups.core.map((x) => x.name),
    ['agy', 'claude', 'codex'],
  )
  assert.deepEqual(
    groups.freePool.map((x) => x.name),
    ['copilot', 'opencode2', 'kilo'],
  )
  assert.deepEqual(
    groups.inactive.map((x) => x.name),
    ['aider', 'claude-agent-teams'],
  )

  const diag = diagnoseGap(liveSnapshot)
  assert.equal(diag.hasUnknownCoreQuota, true)
  assert.equal(diag.canUnlockPublic, true)
  assert.deepEqual(diag.unlockableAgents, ['opencode2'])
  assert.ok(diag.summary.some((s) => s.includes('Orca 政策排除')))
  assert.ok(diag.summary.some((s) => s.includes('額度未知')))
  assert.ok(diag.summary.some((s) => s.includes('公開低風險')))

  const publicDiag = diagnoseGap({ ...liveSnapshot, public: true, missing: 0, plan: ['opencode2'] })
  assert.equal(publicDiag.canUnlockPublic, false)

  const geminiOnlyUnknown = diagnoseGap({
    ...liveSnapshot,
    rows: {
      ...liveSnapshot.rows,
      codex: { extra: false, reason: '保留給關鍵任務', windows: [{ left: 17 }], model: null },
      gemini: { extra: false, reason: '額度未知', windows: [], model: null },
    },
  })
  assert.equal(geminiOnlyUnknown.hasUnknownCoreQuota, false)
})

test('parseSnapshotSafe validates manual JSON safely', () => {
  const bad = parseSnapshotSafe('{}')
  assert.equal(bad.ok, false)

  const good = parseSnapshotSafe(
    JSON.stringify({
      schema: 'conclave.route/1',
      project: 'demo',
      ts: 1797500000,
      backend: 'orca',
      public: false,
      role: 'code',
      size: 'normal',
      plan: ['codex'],
      missing: 0,
      rows: {
        codex: { reason: '', model: null, windows: [{ left: 75 }] },
      },
      attempts: [],
    }),
  )
  assert.equal(good.ok, true)
  assert.equal(good.data.project, 'demo')
})

test('formatElapsed and sortLiveAgents handle timestamps and agent state ordering', () => {
  const nowSec = 1_800_000_000
  const nowMs = nowSec * 1000

  assert.equal(formatElapsed(null, nowMs), '—')
  assert.equal(formatElapsed(0, nowMs), '—')
  assert.equal(formatElapsed(nowSec - 30, nowMs), '剛剛')
  assert.equal(formatElapsed((nowSec - 12 * 60) * 1000, nowMs), '12 分')
  assert.equal(formatElapsed(nowSec - (2 * 3600 + 15 * 60), nowMs), '2 小時 15 分')
  assert.equal(formatElapsed(nowSec - 3 * 3600, nowMs), '3 小時')
  assert.equal(formatElapsed(nowSec - 2 * 86400, nowMs), '2 天')

  const unsorted = [
    { terminalId: 't1', state: 'done', stateStartedAt: nowSec - 10 },
    { terminalId: 't2', state: 'waiting', stateStartedAt: nowSec - 30 },
    { terminalId: 't3', state: 'working', stateStartedAt: nowSec - 60 },
    { terminalId: 't4', state: 'blocked', stateStartedAt: nowSec - 5 },
    { terminalId: 't5', state: 'working', stateStartedAt: nowSec - 15 },
  ]
  const sorted = sortLiveAgents(unsorted)
  assert.deepEqual(
    sorted.map((a) => a.terminalId),
    ['t5', 't3', 't4', 't2', 't1'],
  )
  assert.equal(unsorted[0].terminalId, 't1')
})

test('summarizeCoreQuotas extracts provider minimums and concise labels', () => {
  const items = summarizeCoreQuotas({
    at: 1_800_000_000,
    providers: [
      {
        id: 'claude',
        name: 'Claude',
        status: 'ok',
        windows: [
          { label: '5h', pct: 20, resets_at: null, level: 'ok' },
          { label: '週', pct: 88, resets_at: 1_800_050_000, level: 'critical' },
        ],
      },
      {
        id: 'codex',
        name: 'Codex',
        status: 'ok',
        windows: [{ label: '週', pct: 35, resets_at: null, level: 'ok' }],
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        status: 'unknown',
        windows: [],
      },
    ],
  })

  assert.deepEqual(items, [
    { id: 'claude', shortName: 'Claude', worstLeft: 12, level: 'critical', tierLabel: '僅關鍵' },
    { id: 'codex', shortName: 'Codex', worstLeft: 65, level: 'ok', tierLabel: '正常' },
    { id: 'antigravity', shortName: 'AGY', worstLeft: null, level: 'unknown', tierLabel: '未知' },
  ])
})

test('summarizeMatrixRow handles ready, critical-only, gap, and null snapshots', () => {
  const errRow = summarizeMatrixRow('code', null)
  assert.equal(errRow.statusKind, 'error')
  assert.equal(errRow.roleLabel, '寫碼')
  assert.equal(errRow.badgeText, '無法讀取')

  const readyRow = summarizeMatrixRow('code', {
    schema: 'conclave.route/1',
    ts: 1_800_000_000,
    project: 'demo',
    backend: 'orca',
    public: false,
    role: 'code',
    size: 'normal',
    plan: ['codex'],
    missing: 0,
    attempts: [],
    rows: {
      codex: { extra: false, reason: '', model: null, windows: [{ left: 78.4 }] },
      opencode2: {
        extra: true,
        reason: '限公開低風險',
        model: 'opencode/deepseek-v4.1-flash-free',
        windows: [],
        roles: ['code', 'docs'],
      },
      kilo: {
        extra: true,
        reason: '限公開低風險',
        model: 'kilo/kilo-auto/free',
        windows: [],
        roles: ['docs'],
      },
    },
  })
  assert.equal(readyRow.statusKind, 'ready')
  assert.equal(readyRow.primary, 'codex')
  assert.equal(readyRow.primaryLeft, 78)
  assert.equal(readyRow.badgeText, '剩 78%')
  assert.deepEqual(readyRow.publicAgents, ['opencode2'])
  assert.equal(readyRow.publicScopeLabel, '公開小改')

  const criticalRow = summarizeMatrixRow('review', {
    schema: 'conclave.route/1',
    ts: 1_800_000_000,
    project: 'demo',
    backend: 'orca',
    public: false,
    role: 'review',
    size: 'normal',
    plan: [],
    missing: 1,
    attempts: [],
    rows: {
      codex: { extra: false, reason: '保留給關鍵任務', model: null, windows: [{ left: 17 }] },
      agy: { extra: false, reason: '保留給關鍵任務', model: null, windows: [{ left: 9.69 }] },
      cursor: { extra: true, reason: '限公開低風險', model: 'composer-2.5', windows: [], roles: ['review', 'docs'] },
      opencode2: { extra: true, reason: '限公開低風險', model: 'opencode/deepseek-v4.1-flash-free', windows: [], roles: ['review'] },
    },
  })
  assert.equal(criticalRow.statusKind, 'critical-only')
  assert.equal(criticalRow.badgeText, '僅關鍵')
  assert.match(criticalRow.detailText, /codex 17%/)
  assert.match(criticalRow.detailText, /agy 10%/)
  assert.deepEqual(criticalRow.publicAgents, ['cursor', 'opencode2'])
  assert.equal(criticalRow.publicScopeLabel, '公開可用')

  const gapUnknownRow = summarizeMatrixRow('tests', {
    schema: 'conclave.route/1',
    ts: 1_800_000_000,
    project: 'demo',
    backend: 'orca',
    public: false,
    role: 'tests',
    size: 'normal',
    plan: [],
    missing: 1,
    attempts: [],
    rows: {
      codex: { extra: false, reason: '額度未知', model: null, windows: [] },
      gemini: { extra: false, reason: '額度未知', model: null, windows: [] },
    },
  })
  assert.equal(gapUnknownRow.statusKind, 'gap')
  assert.equal(gapUnknownRow.badgeText, '待偵測')

  const gapManualRow = summarizeMatrixRow('docs', {
    schema: 'conclave.route/1',
    ts: 1_800_000_000,
    project: 'demo',
    backend: 'orca',
    public: false,
    role: 'docs',
    size: 'normal',
    plan: [],
    missing: 1,
    attempts: [],
    rows: {
      claude: { extra: false, reason: 'Orca 政策排除', model: null, windows: [] },
      gemini: { extra: false, reason: '額度未知', model: null, windows: [] },
    },
  })
  assert.equal(gapManualRow.statusKind, 'gap')
  assert.equal(gapManualRow.badgeText, '手動指派')
})

test('cleanSnippet strips markdown syntax and truncates cleanly', () => {
  assert.equal(cleanSnippet(null), '')
  assert.equal(cleanSnippet('   '), '')
  const raw = '已完成 ### 重點整理\n- 更新 [README.md](file:///tmp/README.md) 與 **關鍵字** `test_ok`'
  assert.equal(cleanSnippet(raw), '已完成 重點整理 - 更新 README.md 與 關鍵字 test_ok')
  const truncated = cleanSnippet('a'.repeat(50), 20)
  assert.equal(truncated, `${'a'.repeat(20)}…`)
})

test('sortCrossProjectAgents orders by state priority and updatedAt descending', () => {
  const input = [
    { repo: 'done-old', state: 'done', updatedAt: 100 },
    { repo: 'wait-new', state: 'waiting', updatedAt: 300 },
    { repo: 'work-old', state: 'working', updatedAt: 150 },
    { repo: 'done-new', state: 'done', updatedAt: 500 },
    { repo: 'work-new', state: 'working', updatedAt: 400 },
  ]
  const sorted = sortCrossProjectAgents(input)
  assert.deepEqual(
    sorted.map((x) => x.repo),
    ['work-new', 'work-old', 'wait-new', 'done-new', 'done-old'],
  )
  assert.equal(input[0].repo, 'done-old')
})

test('buildActivityFeed merges handoffs, checkpoints, and routes ordered and capped to 8', () => {
  const handoffs = [
    { key: 'h1234567890', at: 1000, agent: 'agy', model: 'gemini-4', status: 'accepted' },
  ]
  const checkpoints = [
    { key: 'cp1234567890ab', at: 2000, agent: 'claude', session: 's1' },
  ]
  const routes = Array.from({ length: 8 }, (_, idx) => ({
    id: `r${idx}`,
    backend: 'orca',
    role: 'code',
    plan: idx === 0 ? ['codex'] : [],
    result: idx === 0 ? 'codex pass' : '尚無回報',
  }))

  const feed = buildActivityFeed(handoffs, checkpoints, routes)
  assert.equal(feed.length, 8)
  assert.equal(feed[0].kind, 'checkpoint')
  assert.equal(feed[0].copyCmd, 'swarm resume cp1234567890ab --here')
  assert.equal(feed[1].kind, 'handoff')
  assert.equal(feed[1].copyCmd, 'swarm handoff status h1234567890')
  assert.equal(feed[2].kind, 'route')
  assert.equal(feed[2].at, null)
  assert.match(feed[2].title, /codex/)
  assert.equal(feed[2].status, 'done')
  assert.equal(feed[3].status, 'pending')
})

test('summarizeRouteHistory counts only closed reports as work and is honest when nobody else worked', () => {
  const now = 1_800_000_000
  const rec = (id, ago, extra = {}) => ({
    id, ts: now - ago, host: 'claude', role: 'code', size: 'normal', project: 'p', source: 'hook',
    plan: ['claude'], done: null, fails: [], ...extra,
  })
  const base = { generatedAt: now, days: 30, orcaChecked: true, orcaError: null, dispatches: {}, unlinkedDispatches: 0 }

  const solo = summarizeRouteHistory(
    { ...base, records: [
      rec('a', 100, { done: { actual: 'claude', qa: 'pass', review: 'self', rework: false, dispatch: [], at: now - 50 } }),
      rec('b', 200),
      rec('old', 40 * 86400, { done: { actual: 'codex', qa: 'pass', review: 'none', rework: false, dispatch: [], at: now } }),
    ] },
    { days: 7, nowSec: now },
  )
  assert.equal(solo.total, 2)
  assert.equal(solo.closed, 1)
  assert.equal(solo.unclosed, 1)
  assert.equal(solo.delegated, 0)
  assert.match(solo.headline, /全部由 claude 自己完成/)
  assert.equal(solo.agents.find((a) => a.agent === 'codex'), undefined)
  assert.equal(solo.rows[0].closed, true)
  assert.equal(solo.rows[0].reviewer, '自驗')

  const mixed = summarizeRouteHistory(
    { ...base, unlinkedDispatches: 2, dispatches: { ctx_1: { status: 'completed', worker: 'succeeded', task: 't' } },
      records: [
        rec('a', 100, { plan: ['claude'], done: { actual: 'codex', qa: 'pass', review: 'claude', rework: false, dispatch: ['ctx_1'], at: now - 10 } }),
        rec('b', 300, { done: { actual: 'claude', qa: 'partial', review: 'none', rework: false, dispatch: ['ctx_2'], at: now - 20 },
          fails: [{ agent: 'kilo', reason: 'quota', dispatch: 'ctx_3', at: now - 250 }] }),
        rec('c', 400, { host: 'codex', plan: ['codex'] }),
      ] },
    { days: 7, nowSec: now },
  )
  assert.equal(mixed.closed, 2)
  assert.equal(mixed.delegated, 1)
  assert.equal(mixed.crossReviewed, 1)
  assert.match(mixed.headline, /1 次交給其他代理/)
  const codex = mixed.agents.find((a) => a.agent === 'codex')
  assert.deepEqual([codex.received, codex.executed], [1, 1])
  const claude = mixed.agents.find((a) => a.agent === 'claude')
  assert.deepEqual([claude.received, claude.suggested, claude.executed, claude.reviewed], [2, 2, 1, 1])
  assert.equal(mixed.agents.find((a) => a.agent === 'kilo').failed, 1)
  const delegated = mixed.rows.find((r) => r.id === 'a')
  assert.equal(delegated.delegated, true)
  assert.equal(delegated.mismatch, true)
  assert.equal(delegated.dispatch, 'verified')
  assert.equal(mixed.rows.find((r) => r.id === 'b').dispatch, 'missing')
  assert.match(mixed.orcaNote, /2 筆不在近 30 天的調度紀錄/)

  const offline = summarizeRouteHistory({ ...base, orcaChecked: false, records: [rec('a', 10, { done: { actual: 'codex', qa: 'pass', review: 'none', rework: false, dispatch: ['ctx_1'], at: now } })] }, { days: 7, nowSec: now })
  assert.equal(offline.rows[0].dispatch, 'unknown')
  assert.match(offline.orcaNote, /未核實/)

  assert.match(summarizeRouteHistory(null).headline, /尚無/)
  assert.match(summarizeRouteHistory({ ...base, records: [rec('z', 9 * 86400)] }, { days: 7, nowSec: now }).headline, /近 7 天沒有/)
})

test('summarizeRouteHistory separates failed hand-offs from the delivering dispatch', () => {
  const now = 1_800_000_000
  const base = { generatedAt: now, days: 30, orcaChecked: true, orcaError: null, unlinkedDispatches: 0 }
  const rec = (done, fails = []) => ({
    id: 'a', ts: now - 100, host: 'claude', role: 'code', size: 'normal', project: 'p', source: 'hook',
    plan: ['kilo'], done, fails,
  })
  const doneBy = (dispatch) => ({ actual: 'codex', qa: 'pass', review: 'none', rework: false, dispatch, at: now })
  const dispatches = {
    ok: { status: 'completed', worker: 'succeeded', task: 't1' },
    bad: { status: 'failed', worker: 'failed', task: 't2' },
  }
  // The kilo attempt failed, codex then delivered: the delivery is still verified.
  const recovered = summarizeRouteHistory(
    { ...base, dispatches, records: [rec(doneBy(['ok']), [{ agent: 'kilo', reason: 'quota', dispatch: 'bad', at: now - 50 }])] },
    { days: 7, nowSec: now },
  )
  assert.equal(recovered.rows[0].dispatch, 'verified')
  assert.deepEqual(recovered.rows[0].failed, ['kilo'])
  // A report that names a failed dispatch is never shown as verified.
  const claimed = summarizeRouteHistory({ ...base, dispatches, records: [rec(doneBy(['ok', 'bad']))] }, { days: 7, nowSec: now })
  assert.equal(claimed.rows[0].dispatch, 'failed')
})

test('summarizeRouteTokens splits the main conversation from dispatched workers', () => {
  const now = 1_800_000_000
  const u = (source, input, cached, output) => ({ input, cached, output, total: input + cached + output, models: [], source })
  const rec = (id, extra) => ({
    id, ts: now - 100, host: 'claude', role: 'code', size: 'normal', project: 'p', source: 'hook', plan: ['claude'],
    done: null, fails: [], tokens: { host: null, dispatch: {} }, ...extra,
  })
  const history = {
    generatedAt: now, days: 30, orcaChecked: true, orcaError: null, dispatches: {}, unlinkedDispatches: 0,
    records: [
      rec('a', { tokens: { host: u('claude', 1000, 9000, 500), dispatch: { ctx_1: u('codex', 30000, 160000, 1200) } },
        done: { actual: 'codex', qa: 'pass', review: 'none', rework: false, dispatch: ['ctx_1', 'ctx_2'], at: now } }),
      rec('b', { tokens: { host: u('claude', 200, 800, 100), dispatch: {} } }),
      rec('c', {}),
      rec('old', { ts: now - 30 * 86400, tokens: { host: u('claude', 9e9, 0, 0), dispatch: {} } }),
    ],
  }
  const t = summarizeRouteTokens(history, { days: 7, nowSec: now })
  assert.equal(t.records, 3)
  assert.equal(t.measured, 2)
  assert.equal(t.unmeasuredDispatches, 1)
  assert.equal(t.dispatchCount, 1)
  assert.deepEqual(t.rows.map((g) => [g.agent, g.kind, g.total, g.count]), [
    ['codex', '派工', 191200, 1],
    ['claude', '主對話', 11600, 2],
  ])
  assert.equal(t.total, 202800)
  assert.equal(t.fresh, 1000 + 500 + 30000 + 1200 + 200 + 100)
  assert.match(t.headline, /派給其他代理 1 次/)
  const row = summarizeRouteHistory(history, { days: 7, nowSec: now }).rows.find((r) => r.id === 'a')
  assert.equal(row.tokens, 10500 + 191200)
  assert.match(summarizeRouteTokens({ ...history, records: [rec('c', {})] }, { days: 7, nowSec: now }).headline, /沒有 token 資料/)
  assert.deepEqual([formatTokens(0), formatTokens(950), formatTokens(1234), formatTokens(198778), formatTokens(6979605)], ['0', '950', '1.2k', '199k', '7.0M'])
  // Unit boundaries: round first, then pick the unit.
  assert.deepEqual([999.6, 9960, 999_999, 9_960_000, 12_400_000].map(formatTokens), ['1.0k', '10k', '1.0M', '10M', '12M'])
})

test('saved language overrides the browser and dictionaries cover both locales', () => {
  assert.equal(selectLocale('en', 'zh-TW'), 'en')
  assert.equal(selectLocale('zh-TW', 'en'), 'zh-TW')
  assert.equal(selectLocale(null, 'zh-CN'), 'zh-TW')
  assert.equal(selectLocale('invalid', 'de'), 'en')
  const zh = dictionaries['zh-TW']
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(dictionaries.en).sort())
  for (const dict of Object.values(dictionaries)) {
    for (const value of Object.values(dict)) assert.ok(value.trim())
  }
})

test('the same dashboard data renders in either language', () => {
  const zh = translator('zh-TW')
  const en = translator('en')
  const usage = { input: 5, cached: 0, output: 2, total: 7, source: 'claude' }
  const history = { records: [{
    host: 'codex', ts: 100, role: 'code', size: 'normal', plan: ['claude'],
    done: { actual: 'claude', qa: 'pass', review: 'self', dispatch: ['worker'] },
    tokens: { host: usage, dispatch: { worker: usage } },
  }] }
  const options = { nowSec: 101, days: 7 }
  assert.match(summarizeRouteHistory(history, options, zh).headline, /近 7 天結案/)
  const summary = summarizeRouteHistory(history, options, en)
  assert.match(summary.headline, /Last 7 days/)
  assert.equal(summary.rows[0].qa, 'Passed')
  assert.match(summary.orcaNote, /unverified/)
  const labels = (t: typeof en) => summarizeRouteTokens(history, options, t).rows.map((r) => r.kind)
  assert.deepEqual(labels(zh), ['主對話', '派工'])
  assert.deepEqual(labels(en), ['Main chat', 'Dispatch'])
  assert.equal(usageText('Claude Code 共用狀態列（剛剛）', en), 'Shared Claude Code status line (just now)')
  assert.equal(en('worker.missingDir:/a:b'), 'Workspace directory not found locally: /a:b')
})
