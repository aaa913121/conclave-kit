export function computeRemainingPct(usedPct) {
  const n = Number(usedPct)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(100 - n)))
}

export function levelFromRemaining(leftPct) {
  const n = Number(leftPct)
  if (!Number.isFinite(n) || n <= 5) return 'depleted'
  if (n < 20) return 'critical'
  if (n < 40) return 'warn'
  return 'ok'
}

export function quotaTierLabel(leftPct) {
  if (leftPct === null || leftPct === undefined || !Number.isFinite(Number(leftPct))) {
    return '未知'
  }
  const n = Number(leftPct)
  if (n <= 5) return '停派'
  if (n < 20) return '僅關鍵'
  if (n < 40) return '節用'
  if (n < 70) return '正常'
  return '充裕'
}

export function formatCountdown(resetEpochSec, nowMs = Date.now()) {
  if (resetEpochSec === null || resetEpochSec === undefined || !Number.isFinite(Number(resetEpochSec))) {
    return '無重置時間'
  }
  const diffSec = Math.floor(Number(resetEpochSec) - nowMs / 1000)
  if (diffSec <= 60) return '即將重置'
  const totalMin = Math.floor(diffSec / 60)
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  if (days > 0) {
    return hours > 0 ? `${days} 天 ${hours} 小時後重置` : `${days} 天後重置`
  }
  if (hours > 0) {
    return mins > 0 ? `${hours} 小時 ${mins} 分後重置` : `${hours} 小時後重置`
  }
  return `${mins} 分後重置`
}

export function formatRelativeAgo(epochSec, nowMs = Date.now()) {
  if (epochSec === null || epochSec === undefined || !Number.isFinite(Number(epochSec))) {
    return '時間未知'
  }
  const diffSec = Math.max(0, Math.floor(nowMs / 1000 - Number(epochSec)))
  if (diffSec < 60) return '剛剛'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins} 分鐘前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小時前`
  const days = Math.floor(hours / 24)
  return `${days} 天前`
}

export function minLeftOf(entry) {
  if (!entry || !Array.isArray(entry.windows) || entry.windows.length === 0) return null
  return Math.min(...entry.windows.map((w) => w.left))
}

export function groupRouteRows(snapshot) {
  const core = []
  const freePool = []
  const inactive = []
  if (!snapshot || !snapshot.rows || typeof snapshot.rows !== 'object') {
    return { core, freePool, inactive }
  }

  for (const [name, entry] of Object.entries(snapshot.rows)) {
    const item = { name, entry, minLeft: minLeftOf(entry) }
    if (!entry.extra) {
      core.push(item)
    } else if (entry.reason === '待登記' || entry.reason === 'Orca 政策排除') {
      inactive.push(item)
    } else {
      freePool.push(item)
    }
  }

  core.sort((a, b) => {
    const aOk = a.entry.reason ? 1 : 0
    const bOk = b.entry.reason ? 1 : 0
    if (aOk !== bOk) return aOk - bOk
    const aLeft = a.minLeft ?? -1
    const bLeft = b.minLeft ?? -1
    if (aLeft !== bLeft) return bLeft - aLeft
    return a.name.localeCompare(b.name)
  })

  freePool.sort((a, b) => {
    const aOk = a.entry.reason ? 1 : 0
    const bOk = b.entry.reason ? 1 : 0
    if (aOk !== bOk) return aOk - bOk
    const aMatch = !a.entry.roles?.length || a.entry.roles.includes(snapshot.role) ? 0 : 1
    const bMatch = !b.entry.roles?.length || b.entry.roles.includes(snapshot.role) ? 0 : 1
    if (aMatch !== bMatch) return aMatch - bMatch
    return a.name.localeCompare(b.name)
  })

  inactive.sort((a, b) => a.name.localeCompare(b.name))

  return { core, freePool, inactive }
}

export function diagnoseGap(snapshot) {
  if (!snapshot) {
    return {
      summary: [],
      canUnlockPublic: false,
      unlockableAgents: [],
      hasUnknownCoreQuota: false,
    }
  }

  const { core, freePool } = groupRouteRows(snapshot)
  const summary = []
  let hasUnknownCoreQuota = false

  const policyExcluded = core.filter((x) => x.entry.reason.includes('政策'))
  if (policyExcluded.length > 0) {
    summary.push(`${policyExcluded.map((x) => x.name).join('、')} 受 ${policyExcluded[0].entry.reason}`)
  }

  const unknownCore = core.filter((x) => x.entry.reason === '額度未知')
  if (unknownCore.length > 0) {
    hasUnknownCoreQuota = unknownCore.some((x) => x.name !== 'gemini')
    summary.push(`${unknownCore.map((x) => x.name).join('、')} 目前額度未知（尚未取得最新用量）`)
  }

  const reviewOnly = core.filter((x) => !x.entry.reason && x.entry.lead === false)
  if (reviewOnly.length > 0 && snapshot.missing > 0) {
    summary.push(`${reviewOnly.map((x) => x.name).join('、')} 在 ${snapshot.role} 職能僅支援複核，不任主責`)
  }

  const otherCoreBlocked = core.filter(
    (x) =>
      x.entry.reason &&
      !x.entry.reason.includes('政策') &&
      x.entry.reason !== '額度未知',
  )
  for (const x of otherCoreBlocked) {
    summary.push(`${x.name}：${x.entry.reason}`)
  }

  const unlockable = !snapshot.public
    ? freePool.filter(
        (x) =>
          x.entry.reason === '限公開低風險' &&
          (!Array.isArray(x.entry.roles) ||
            x.entry.roles.length === 0 ||
            x.entry.roles.includes(snapshot.role)),
      )
    : []

  const unlockableAgents = unlockable.map((x) => x.name)
  const canUnlockPublic = unlockableAgents.length > 0

  if (canUnlockPublic && snapshot.missing > 0) {
    summary.push(
      `目前為私有模式，免費池（${unlockableAgents.join('、')}）已上鎖；若此任務確定公開且不含機密，開啟「公開低風險」即可使用。`,
    )
  } else if (snapshot.missing > 0 && summary.length === 0) {
    summary.push('目前沒有符合此職能與額度門檻的可用代理，請由 PM 手動指派。')
  }

  return {
    summary,
    canUnlockPublic,
    unlockableAgents,
    hasUnknownCoreQuota,
  }
}

export function parseSnapshotSafe(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: '格式不符：不是有效的 JSON 物件。' }
    }
    if (
      parsed.schema !== 'conclave.route/1' ||
      typeof parsed.ts !== 'number' ||
      !Number.isFinite(new Date(parsed.ts * 1000).getTime()) ||
      ![parsed.project, parsed.backend, parsed.role, parsed.size].every(
        (x) => typeof x === 'string',
      ) ||
      typeof parsed.public !== 'boolean' ||
      typeof parsed.missing !== 'number' ||
      !Number.isInteger(parsed.missing) ||
      typeof parsed.rows !== 'object' ||
      parsed.rows === null ||
      Array.isArray(parsed.rows) ||
      Object.keys(parsed.rows).length > 100
    ) {
      return { ok: false, error: '格式不符：請貼上完整的調度快照 JSON。' }
    }

    const rowsValid = Object.values(parsed.rows).every((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
      return (
        typeof entry.reason === 'string' &&
        (entry.model === null || typeof entry.model === 'string') &&
        Array.isArray(entry.windows) &&
        entry.windows.every(
          (w) =>
            typeof w === 'object' &&
            w !== null &&
            typeof w.left === 'number' &&
            Number.isFinite(w.left) &&
            w.left >= 0 &&
            w.left <= 100,
        )
      )
    })
    if (!rowsValid) {
      return { ok: false, error: '格式不符：rows 欄位內容無效。' }
    }

    if (
      !Array.isArray(parsed.plan) ||
      parsed.plan.length > 3 ||
      !parsed.plan.every(
        (n) => typeof n === 'string' && Object.prototype.hasOwnProperty.call(parsed.rows, n),
      )
    ) {
      return { ok: false, error: '格式不符：plan 欄位無效。' }
    }

    if (
      !Array.isArray(parsed.attempts) ||
      !parsed.attempts.every(
        (a) =>
          typeof a === 'object' &&
          a !== null &&
          !Array.isArray(a) &&
          typeof a.agent === 'string' &&
          typeof a.qa === 'string' &&
          (!a.review || typeof a.review === 'string'),
      )
    ) {
      return { ok: false, error: '格式不符：attempts 欄位無效。' }
    }

    if (parsed.next != null && typeof parsed.next !== 'string') {
      return { ok: false, error: '格式不符：next 欄位無效。' }
    }

    return { ok: true, data: parsed }
  } catch {
    return { ok: false, error: '格式不符：無法解析 JSON。' }
  }
}

export function formatElapsed(startedAt, nowMs = Date.now()) {
  const n = Number(startedAt)
  if (startedAt === null || startedAt === undefined || !Number.isFinite(n) || n <= 0) {
    return '—'
  }
  const startMs = n > 1e12 ? n : n * 1000
  const diffSec = Math.max(0, Math.floor((nowMs - startMs) / 1000))
  if (diffSec < 60) return '剛剛'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins} 分`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) {
    return remMins > 0 ? `${hours} 小時 ${remMins} 分` : `${hours} 小時`
  }
  const days = Math.floor(hours / 24)
  return `${days} 天`
}

const LIVE_STATE_ORDER = {
  working: 0,
  blocked: 1,
  waiting: 1,
  done: 2,
}

export function sortLiveAgents(agents) {
  if (!Array.isArray(agents)) return []
  return [...agents].sort((a, b) => {
    const pa = LIVE_STATE_ORDER[a?.state] ?? 3
    const pb = LIVE_STATE_ORDER[b?.state] ?? 3
    if (pa !== pb) return pa - pb
    const ta = Number(a?.stateStartedAt) || 0
    const tb = Number(b?.stateStartedAt) || 0
    return tb - ta
  })
}

const SHORT_PROVIDER_NAMES = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'AGY',
  antigravity: 'AGY',
}

export function summarizeCoreQuotas(usage) {
  const providers = Array.isArray(usage?.providers) ? usage.providers : []
  return providers.map((p) => {
    const windows = Array.isArray(p?.windows) ? p.windows : []
    const worstLeft = windows.length
      ? Math.min(...windows.map((w) => computeRemainingPct(w.pct)))
      : null
    const level = worstLeft !== null ? levelFromRemaining(worstLeft) : 'unknown'
    const tierLabel = quotaTierLabel(worstLeft)
    const idKey = String(p?.id ?? '').toLowerCase()
    const shortName = SHORT_PROVIDER_NAMES[idKey] || String(p?.name ?? p?.id ?? '未知')
    return {
      id: p?.id ?? idKey,
      shortName,
      worstLeft,
      level,
      tierLabel,
    }
  })
}

const MATRIX_ROLE_LABELS = {
  code: '寫碼',
  review: '審查',
  tests: '測試',
  docs: '文件',
}

export function summarizeMatrixRow(role, snapshot) {
  const roleLabel = MATRIX_ROLE_LABELS[role] || role
  if (!snapshot) {
    return {
      role,
      roleLabel,
      statusKind: 'error',
      primary: null,
      primaryLeft: null,
      primaryModel: null,
      badgeText: '無法讀取',
      detailText: '請重新整理',
      publicAgents: [],
      publicScopeLabel: '',
    }
  }

  const groups = groupRouteRows(snapshot)
  const publicAgents = groups.freePool
    .filter(
      (x) =>
        x.entry.reason === '限公開低風險' &&
        (!Array.isArray(x.entry.roles) ||
          x.entry.roles.length === 0 ||
          x.entry.roles.includes(role)),
    )
    .map((x) => x.name)
    .sort((a, b) => a.localeCompare(b))
  const publicScopeLabel = role === 'code' ? '公開小改' : '公開可用'

  if (Array.isArray(snapshot.plan) && snapshot.plan.length > 0) {
    const primary = snapshot.plan[0]
    const entry = snapshot.rows?.[primary]
    const rawLeft = minLeftOf(entry)
    const primaryLeft = rawLeft !== null ? Math.round(rawLeft) : null
    const primaryModel = entry?.model ?? null
    return {
      role,
      roleLabel,
      statusKind: 'ready',
      primary,
      primaryLeft,
      primaryModel,
      badgeText: primaryLeft !== null ? `剩 ${primaryLeft}%` : '可用',
      detailText: primaryModel
        ? primaryModel
        : primaryLeft !== null
          ? `主力訂閱（${quotaTierLabel(primaryLeft)}）`
          : '主力訂閱已就緒',
      publicAgents,
      publicScopeLabel,
    }
  }

  const conserved = groups.core.filter((x) => x.entry.reason === '保留給關鍵任務')
  if (conserved.length > 0) {
    const conservedText = conserved
      .map((x) => (x.minLeft !== null ? `${x.name} ${Math.round(x.minLeft)}%` : x.name))
      .join(' / ')
    return {
      role,
      roleLabel,
      statusKind: 'critical-only',
      primary: null,
      primaryLeft: null,
      primaryModel: null,
      badgeText: '僅關鍵',
      detailText: `主力保留給關鍵（${conservedText}）`,
      publicAgents,
      publicScopeLabel,
    }
  }

  if (groups.core.some((x) => x.entry.reason === '額度未知' && x.name !== 'gemini')) {
    return {
      role,
      roleLabel,
      statusKind: 'gap',
      primary: null,
      primaryLeft: null,
      primaryModel: null,
      badgeText: '待偵測',
      detailText: '尚未取得主力訂閱最新額度',
      publicAgents,
      publicScopeLabel,
    }
  }

  return {
    role,
    roleLabel,
    statusKind: 'gap',
    primary: null,
    primaryLeft: null,
    primaryModel: null,
    badgeText: '手動指派',
    detailText: '目前無符合額度門檻的主力代理',
    publicAgents,
    publicScopeLabel,
  }
}

export function cleanSnippet(raw, maxLen = 110) {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen).trimEnd()}…`
}

export function sortCrossProjectAgents(agents) {
  if (!Array.isArray(agents)) return []
  return [...agents].sort((a, b) => {
    const pa = LIVE_STATE_ORDER[a?.state] ?? 3
    const pb = LIVE_STATE_ORDER[b?.state] ?? 3
    if (pa !== pb) return pa - pb
    const ta = Number(a?.updatedAt) || 0
    const tb = Number(b?.updatedAt) || 0
    return tb - ta
  })
}

export function buildActivityFeed(handoffs, checkpoints, recentRoutes) {
  const timed = []
  if (Array.isArray(handoffs)) {
    for (const h of handoffs) {
      if (!h || typeof h.key !== 'string') continue
      timed.push({
        kind: 'handoff',
        badge: '交接',
        at: typeof h.at === 'number' ? h.at : 0,
        title: `交給 ${h.agent || '外部代理'}`,
        detail: h.model || h.key.slice(0, 8),
        status: h.status || null,
        copyCmd: `swarm handoff status ${h.key}`,
        copyLabel: '複製查詢',
      })
    }
  }
  if (Array.isArray(checkpoints)) {
    for (const cp of checkpoints) {
      if (!cp || typeof cp.key !== 'string') continue
      timed.push({
        kind: 'checkpoint',
        badge: '存檔',
        at: typeof cp.at === 'number' ? cp.at : 0,
        title: `Checkpoint ${cp.key.slice(0, 10)}`,
        detail: cp.agent || '工作現場快照',
        status: null,
        copyCmd: `swarm resume ${cp.key} --here`,
        copyLabel: '複製續作',
      })
    }
  }
  timed.sort((a, b) => b.at - a.at)

  const routes = Array.isArray(recentRoutes)
    ? recentRoutes
        .filter((r) => r && typeof r.role === 'string')
        .map((r) => ({
          kind: 'route',
          badge: '調度',
          at: null,
          title: `${r.role} → ${Array.isArray(r.plan) && r.plan.length ? r.plan.join(' / ') : '無自動人選'}`,
          detail: `${r.backend} · ${r.result}`,
          status: r.result === '尚無回報' ? 'pending' : 'done',
          copyCmd: null,
          copyLabel: null,
        }))
    : []

  return [...timed, ...routes].slice(0, 8)
}

const ROUTE_ROLE_LABELS = {
  code: '寫碼',
  architecture: '架構',
  visual: '視覺',
  video: '影片',
  design: '設計',
  story: '文案',
  review: '審查',
  tests: '測試',
  docs: '文件',
}
const ROUTE_SIZE_LABELS = { small: '小', normal: '一般', large: '大', critical: '重大' }
const QA_LABELS = { pass: '通過', partial: '部分', failed: '未過', untested: '未驗' }

const DISPATCH_FAILED = new Set(['failed', 'cancelled', 'canceled', 'abandoned', 'lost', 'timed_out'])

/** Orca's view of the dispatches a closing report names. Failed hand-offs are reported separately. */
function dispatchState(ids, history) {
  if (!ids.length) return null
  if (!history.orcaChecked) return 'unknown'
  const found = ids.map((id) => history.dispatches?.[id]).filter(Boolean)
  if (found.length < ids.length) return 'missing'
  if (found.some((d) => DISPATCH_FAILED.has(d.status) || DISPATCH_FAILED.has(d.worker))) return 'failed'
  const ok = found.every((d) => d.status === 'completed' && (d.worker == null || d.worker === 'succeeded'))
  return ok ? 'verified' : 'running'
}

/**
 * Who actually did the work, from the global agent-route records.
 * Only closed records (a `done` report) count as work; a suggestion is never treated as execution.
 */
export function summarizeRouteHistory(history, { days = 7, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const empty = {
    days,
    total: 0,
    closed: 0,
    unclosed: 0,
    delegated: 0,
    crossReviewed: 0,
    agents: [],
    rows: [],
    headline: '尚無調度紀錄。',
    orcaNote: null,
  }
  if (!history || !Array.isArray(history.records)) return empty
  const cutoff = nowSec - days * 86400
  const records = history.records.filter((r) => r && typeof r.ts === 'number' && r.ts >= cutoff)
  if (!records.length) return { ...empty, headline: `近 ${days} 天沒有調度紀錄。` }

  const agents = new Map()
  const bump = (name, key) => {
    if (!name) return
    const row = agents.get(name) || { agent: name, received: 0, suggested: 0, executed: 0, reviewed: 0, failed: 0 }
    row[key] += 1
    agents.set(name, row)
  }
  let closed = 0
  let delegated = 0
  let crossReviewed = 0
  const rows = []
  for (const r of records) {
    bump(r.host, 'received')
    const suggested = Array.isArray(r.plan) && r.plan.length ? r.plan[0] : null
    bump(suggested, 'suggested')
    for (const f of Array.isArray(r.fails) ? r.fails : []) bump(f.agent, 'failed')
    const done = r.done || null
    if (done) {
      closed += 1
      bump(done.actual, 'executed')
      if (done.actual !== r.host) delegated += 1
      if (done.review && done.review !== 'self' && done.review !== 'none') {
        bump(done.review, 'reviewed')
        crossReviewed += 1
      }
    }
    const ids = done ? done.dispatch : []
    rows.push({
      id: r.id,
      at: done ? done.at : r.ts,
      project: r.project,
      scene: `${ROUTE_ROLE_LABELS[r.role] || r.role}・${ROUTE_SIZE_LABELS[r.size] || r.size}`,
      receiver: r.host,
      suggested,
      actual: done ? done.actual : null,
      reviewer: done && done.review !== 'none' ? (done.review === 'self' ? '自驗' : done.review) : null,
      qa: done ? QA_LABELS[done.qa] || done.qa : null,
      qaOk: done ? done.qa === 'pass' : null,
      closed: Boolean(done),
      delegated: Boolean(done && done.actual !== r.host),
      mismatch: Boolean(done && suggested && done.actual !== suggested),
      failed: (r.fails || []).map((f) => f.agent),
      dispatch: dispatchState(ids, history),
      tokens: recordTokenTotal(r),
    })
  }

  const agentRows = [...agents.values()].sort(
    (a, b) => b.executed - a.executed || b.received - a.received || a.agent.localeCompare(b.agent),
  )
  const executors = agentRows.filter((a) => a.executed > 0)
  let headline
  if (!closed) {
    headline = `近 ${days} 天 ${records.length} 次請求，沒有結案回報，無法確認誰實際執行。`
  } else if (!delegated && executors.length === 1) {
    headline = `近 ${days} 天結案 ${closed} 次，全部由 ${executors[0].agent} 自己完成，沒有交給其他代理。`
  } else {
    const parts = executors.map((a) => `${a.agent} ${a.executed}`).join('、')
    headline = `近 ${days} 天結案 ${closed} 次：${parts}；其中 ${delegated} 次交給其他代理執行。`
  }

  let orcaNote = null
  if (!history.orcaChecked) orcaNote = '無法連線 Orca，派工未核實。'
  else if (history.unlinkedDispatches > 0)
    orcaNote = `Orca 最近 100 筆派工中，有 ${history.unlinkedDispatches} 筆不在近 ${history.days} 天的調度紀錄裡（例如手動測試）。`

  // Closed records first: they are the ones that say who worked.
  rows.sort((a, b) => Number(b.closed) - Number(a.closed) || b.at - a.at)
  return {
    days,
    total: records.length,
    closed,
    unclosed: records.length - closed,
    delegated,
    crossReviewed,
    agents: agentRows,
    rows,
    headline,
    orcaNote,
  }
}

function scaledTokens(v, suffix) {
  let s = v.toFixed(v >= 10 ? 0 : 1)
  if (s.includes('.') && Number(s) >= 10) s = v.toFixed(0) // 9.96 rounds to "10.0"; show "10"
  return s + suffix
}

/** Rounds before picking a unit, so 999,999 reads "1.0M" rather than "1000k". */
export function formatTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0'
  if (Math.round(n) < 1e3) return String(Math.round(n))
  if (n < 1e6) {
    const k = scaledTokens(n / 1e3, 'k')
    if (parseFloat(k) < 1000) return k
  }
  return scaledTokens(n / 1e6, 'M')
}

const SOURCE_AGENT = { claude: 'claude', codex: 'codex' }

/**
 * Token use tied to routing, from transcripts on this machine.
 * "主對話" is the assistant the user talked to, per request; "派工" is a worker Orca ran for a closing report.
 */
export function summarizeRouteTokens(history, { days = 7, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const out = {
    days,
    rows: [],
    total: 0,
    fresh: 0,
    dispatchTotal: 0,
    dispatchCount: 0,
    measured: 0,
    records: 0,
    unmeasuredDispatches: 0,
    headline: '尚無 token 紀錄。',
  }
  if (!history || !Array.isArray(history.records)) return out
  const cutoff = nowSec - days * 86400
  const groups = new Map()
  const add = (agent, kind, u) => {
    const key = `${agent}|${kind}`
    const g = groups.get(key) || { agent, kind, input: 0, cached: 0, output: 0, total: 0, count: 0, cost: null }
    if (typeof u.cost === 'number') g.cost = (g.cost || 0) + u.cost
    g.input += u.input
    g.cached += u.cached
    g.output += u.output
    g.total += u.total
    g.count += 1
    groups.set(key, g)
  }
  for (const r of history.records) {
    if (!r || typeof r.ts !== 'number' || r.ts < cutoff) continue
    out.records += 1
    const tk = r.tokens || { host: null, dispatch: {} }
    if (tk.host) {
      out.measured += 1
      add(r.host, '主對話', tk.host)
    }
    for (const id of (r.done && r.done.dispatch) || []) {
      const u = tk.dispatch ? tk.dispatch[id] : null
      if (!u) {
        out.unmeasuredDispatches += 1
        continue
      }
      add(SOURCE_AGENT[u.source] || u.source, '派工', u)
      out.dispatchTotal += u.total
      out.dispatchCount += 1
    }
  }
  out.rows = [...groups.values()].sort((a, b) => b.total - a.total)
  out.total = out.rows.reduce((s, g) => s + g.total, 0)
  out.fresh = out.rows.reduce((s, g) => s + g.input + g.output, 0)
  if (!out.rows.length) {
    out.headline = out.records
      ? `近 ${days} 天的 ${out.records} 筆紀錄都沒有 token 資料（只有 2026-12-19 起的新紀錄會記錄）。`
      : `近 ${days} 天沒有調度紀錄。`
    return out
  }
  const share = out.total ? Math.round((out.dispatchTotal / out.total) * 100) : 0
  out.headline =
    `近 ${days} 天共 ${formatTokens(out.total)} token，扣掉快取讀取後 ${formatTokens(out.fresh)}` +
    (out.dispatchCount
      ? `，其中派給其他代理 ${out.dispatchCount} 次、${formatTokens(out.dispatchTotal)}（${share}%）。`
      : '，沒有派給其他代理。')
  return out
}

/** Total tokens one scene used: the receiving turn plus its reported dispatches. */
export function recordTokenTotal(record) {
  const tk = record && record.tokens
  if (!tk) return null
  let sum = 0
  let any = false
  if (tk.host) {
    sum += tk.host.total
    any = true
  }
  for (const u of Object.values(tk.dispatch || {})) {
    if (u) {
      sum += u.total
      any = true
    }
  }
  return any ? sum : null
}
