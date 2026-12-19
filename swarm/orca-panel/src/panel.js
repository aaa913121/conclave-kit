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

const ROLE_OPTIONS = [
  { value: 'code', label: 'code（寫碼）' },
  { value: 'architecture', label: 'architecture（架構）' },
  { value: 'review', label: 'review（審查）' },
  { value: 'tests', label: 'tests（測試）' },
  { value: 'docs', label: 'docs（文件）' },
  { value: 'design', label: 'design（設計）' },
  { value: 'visual', label: 'visual（視覺）' },
  { value: 'video', label: 'video（影片）' },
  { value: 'story', label: 'story（故事）' },
]

const SIZE_OPTIONS = [
  { value: 'small', label: 'small（小）' },
  { value: 'normal', label: 'normal（一般）' },
  { value: 'large', label: 'large（大）' },
  { value: 'critical', label: 'critical（關鍵）' },
]

const MATRIX_ROLES = ['code', 'review', 'tests', 'docs']
const SLOT_LABELS = ['主責', '複核', '驗證']
const STORAGE_KEY = 'conclave.panel.prefs.v2'
const VALID_TABS = ['overview', 'routing', 'quota']

function loadPrefs() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function savePrefs(prefs) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage unavailability inside restricted frames.
  }
}

const initialPrefs = loadPrefs()
const state = {
  tab: VALID_TABS.includes(initialPrefs.tab) ? initialPrefs.tab : 'overview',
  loading: false,
  dashboard: null,
  liveAgents: [],
  requestError: null,
  simOpen: false,
  simRole: ROLE_OPTIONS.some((o) => o.value === initialPrefs.simRole) ? initialPrefs.simRole : 'code',
  simSize: SIZE_OPTIONS.some((o) => o.value === initialPrefs.simSize) ? initialPrefs.simSize : 'normal',
  simPublic: Boolean(initialPrefs.simPublic),
  simLoading: false,
  simSnapshot: null,
  simError: null,
  manualSnapshot: null,
  manualDraft: '',
  manualError: null,
  copiedKey: null,
  routeDays: initialPrefs.routeDays === 30 ? 30 : 7,
}

let reqSeq = 0
let activeAbort = null
let simReqSeq = 0
let simAbort = null
let lastWorkspaceKey = null
let debounceTimer = null

function persistPrefs() {
  savePrefs({
    tab: state.tab,
    simRole: state.simRole,
    simSize: state.simSize,
    simPublic: state.simPublic,
    routeDays: state.routeDays,
  })
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function applyTheme(colorScheme) {
  const root = document.documentElement
  root.classList.toggle('light', colorScheme === 'light')
  root.classList.toggle('dark', colorScheme !== 'light')
}

function toneClassFromLevel(level) {
  if (level === 'warn') return 'is-warn'
  if (level === 'critical' || level === 'depleted') return 'is-crit'
  return 'is-ok'
}

function badgeClassFromReason(reason, minLeft) {
  if (!reason) {
    if (minLeft === null) return 'is-info'
    return toneClassFromLevel(levelFromRemaining(minLeft))
  }
  if (reason === '限公開低風險') return 'is-warn'
  if (reason === '候補') return 'is-info'
  if (reason.includes('政策')) return 'is-crit'
  return ''
}

function toEpochSec(ts) {
  const n = Number(ts)
  if (!Number.isFinite(n) || n <= 0) return null
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n)
}

function activeSnapshot() {
  return state.manualSnapshot ?? state.dashboard?.snapshot ?? null
}

function updateHeader() {
  const dot = document.getElementById('status-dot')
  const title = document.getElementById('workspace-title')
  const sub = document.getElementById('workspace-sub')
  const refreshBtn = document.getElementById('refresh-btn')
  if (!dot || !title || !sub || !refreshBtn) return

  const dash = state.dashboard
  const snap = activeSnapshot()
  const wsName = state.manualSnapshot
    ? state.manualSnapshot.project
    : dash?.workspaceName || snap?.project || 'Conclave'
  const branch = dash?.workspaceBranch
  title.textContent = branch && branch !== wsName ? `${wsName} · ${branch}` : wsName

  const hasMatrixSnapshot = Boolean(dash?.matrix?.some((m) => m.snapshot))
  const workingCount = state.liveAgents.filter((a) => a.state === 'working').length
  const waitingCount = state.liveAgents.filter(
    (a) => a.state === 'waiting' || a.state === 'blocked',
  ).length
  const otherAgents = Array.isArray(dash?.otherAgents) ? dash.otherAgents : []
  const otherWorking = otherAgents.filter((a) => a.state === 'working').length
  const otherWaiting = otherAgents.filter(
    (a) => a.state === 'waiting' || a.state === 'blocked',
  ).length

  if (state.loading && !dash) {
    dot.className = 'status-dot is-loading'
    sub.textContent = '正在同步動態與調度…'
  } else if (state.manualSnapshot) {
    dot.className = 'status-dot is-warn'
    sub.textContent = `手動快照 · ${formatRelativeAgo(state.manualSnapshot.ts)}`
  } else if (state.requestError || (dash?.snapshotError && !hasMatrixSnapshot && state.liveAgents.length === 0)) {
    dot.className = 'status-dot is-warn'
    sub.textContent = state.requestError || dash?.snapshotError || '無法取得工作區狀態'
  } else if (dash) {
    let activity = '待命中'
    if (workingCount > 0 && waitingCount > 0) {
      activity = `${workingCount} 運作中 · ${waitingCount} 待回覆`
    } else if (workingCount > 0) {
      activity = `${workingCount} 運作中`
    } else if (waitingCount > 0) {
      activity = `${waitingCount} 待你回覆`
    } else if (state.liveAgents.length > 0) {
      activity = `${state.liveAgents.length} 已完成`
    }

    if (state.loading) {
      dot.className = 'status-dot is-loading'
    } else if (waitingCount > 0 || otherWaiting > 0) {
      dot.className = 'status-dot is-warn'
    } else {
      dot.className = 'status-dot is-ready'
    }

    let suffix = ''
    if (otherWorking > 0) {
      suffix = `其他專案 ${otherWorking} 運作中`
    } else if (otherWaiting > 0) {
      suffix = `其他專案 ${otherWaiting} 待回覆`
    } else if (dash.fetchedAt) {
      suffix = `更新於 ${formatRelativeAgo(dash.fetchedAt)}`
    }
    sub.textContent = suffix ? `${activity} · ${suffix}` : activity
  } else {
    dot.className = 'status-dot'
    sub.textContent = '等待載入工作區資訊'
  }

  refreshBtn.disabled = state.loading
  refreshBtn.classList.toggle('is-spinning', state.loading)
}

function updateQuotaTabIndicator() {
  const tabBtn = document.querySelector('.tab-btn[data-tab="quota"]')
  const items = summarizeCoreQuotas(state.dashboard?.usage)

  if (tabBtn instanceof HTMLElement) {
    if (items.length > 0) {
      tabBtn.title = items
        .map((x) => `${x.shortName} ${x.worstLeft !== null ? `${x.worstLeft}%` : '未知'}`)
        .join(' · ')
    } else {
      tabBtn.removeAttribute('title')
    }
  }
}

function liveStateMeta(agentState) {
  if (agentState === 'working') {
    return { dotCls: 'is-loading', chipCls: 'is-info', label: '運作中' }
  }
  if (agentState === 'blocked' || agentState === 'waiting') {
    return { dotCls: 'is-warn', chipCls: 'is-warn', label: '等你回覆' }
  }
  return { dotCls: 'is-ready', chipCls: 'is-ok', label: '已完成' }
}

function renderLiveAgentsSection() {
  const sorted = sortLiveAgents(state.liveAgents)
  const workingCount = sorted.filter((a) => a.state === 'working').length
  const waitingCount = sorted.filter((a) => a.state === 'waiting' || a.state === 'blocked').length

  let headBadge = '<span class="chip">待命</span>'
  if (workingCount > 0) {
    headBadge = `<span class="chip is-info num">${workingCount} 運作中</span>`
  } else if (waitingCount > 0) {
    headBadge = `<span class="chip is-warn num">${waitingCount} 等你回覆</span>`
  } else if (sorted.length > 0) {
    headBadge = '<span class="chip is-ok">全部完成</span>'
  }

  const nowMs = Date.now()
  const bodyHtml = sorted.length
    ? `<div class="agent-list">
        ${sorted
          .map((a) => {
            const meta = liveStateMeta(a.state)
            const kindLabel = a.kind === 'chat' ? '聊天' : '終端'
            const name = a.agent || a.title || (a.kind === 'chat' ? '未命名聊天' : '未命名終端')
            const rawDesc = a.taskTitle || (a.title && a.title !== a.agent ? a.title : '')
            const desc = rawDesc || (a.kind === 'chat' ? '聊天分頁' : '終端機')
            const snippet = cleanSnippet(a.lastMessage)
            return `
              <div class="live-row">
                <div class="live-row-top">
                  <div class="agent-name-group">
                    <span class="status-dot ${meta.dotCls}" aria-hidden="true"></span>
                    <span class="agent-name">${esc(name)}</span>
                    <span class="kind-tag">${esc(kindLabel)}</span>
                  </div>
                  <span class="chip ${meta.chipCls}">${esc(meta.label)}</span>
                </div>
                <div class="live-row-sub">
                  <span class="live-task" title="${esc(desc)}">${esc(desc)}</span>
                  <span class="num" data-started-at="${esc(a.stateStartedAt)}">${esc(formatElapsed(a.stateStartedAt, nowMs))}</span>
                </div>
                ${snippet ? `<div class="live-snippet">${esc(snippet)}</div>` : ''}
              </div>
            `
          })
          .join('')}
      </div>`
    : `<div class="empty-box">目前此工作區沒有運作中的代理。開啟任意代理分頁後會自動顯示在這裡。</div>`

  return `
    <div id="live-agents-slot" class="section-block">
      <div class="section-head">
        <h2 class="section-title">本專案動態</h2>
        ${headBadge}
      </div>
      ${bodyHtml}
    </div>
  `
}

function renderCrossProjectRow(item, nowMs) {
  const meta = liveStateMeta(item.state)
  const kindLabel = item.kind === 'chat' ? '聊天' : '終端'
  const rawTitle =
    (item.title && item.title.trim()) ||
    (item.workspace && item.workspace.trim() ? `${item.workspace} 工作區` : '') ||
    (item.kind === 'chat' ? '聊天分頁' : '終端機')
  const updatedSec = toEpochSec(item.updatedAt)
  const whenText = updatedSec !== null ? formatRelativeAgo(updatedSec, nowMs) : '—'
  const snippet = cleanSnippet(item.lastMessage)
  return `
    <div class="live-row">
      <div class="live-row-top">
        <div class="agent-name-group">
          <span class="status-dot ${meta.dotCls}" aria-hidden="true"></span>
          <span class="repo-tag" title="${esc(item.repo)}">${esc(item.repo)}</span>
          ${item.agent ? `<span class="agent-muted">${esc(item.agent)}</span>` : ''}
          <span class="kind-tag">${esc(kindLabel)}</span>
        </div>
        <span class="chip ${meta.chipCls}">${esc(meta.label)}</span>
      </div>
      <div class="live-row-sub">
        <span class="live-task" title="${esc(rawTitle)}">${esc(rawTitle)}</span>
        <span class="num">${esc(whenText)}</span>
      </div>
      ${snippet ? `<div class="live-snippet">${esc(snippet)}</div>` : ''}
    </div>
  `
}

function renderCrossProjectSection() {
  const rawOther = state.dashboard?.otherAgents ?? []
  const sorted = sortCrossProjectAgents(rawOther)

  if (sorted.length === 0) {
    return `
      <div class="section-block">
        <div class="section-head">
          <h2 class="section-title">其他專案動態</h2>
          <span class="chip">0 個專案</span>
        </div>
        <div class="empty-box">目前沒有其他專案的代理動態。</div>
      </div>
    `
  }

  const workingCount = sorted.filter((a) => a.state === 'working').length
  const waitingCount = sorted.filter((a) => a.state === 'waiting' || a.state === 'blocked').length
  const activeCount = workingCount + waitingCount
  const repoCount = new Set(sorted.map((a) => a.repo)).size

  let headBadge = `<span class="chip num">${repoCount} 個專案</span>`
  if (workingCount > 0) {
    headBadge = `<span class="chip is-info num">${workingCount} 運作中</span>`
  } else if (waitingCount > 0) {
    headBadge = `<span class="chip is-warn num">${waitingCount} 等你回覆</span>`
  }

  const visibleLimit = Math.max(4, activeCount)
  const visibleItems = sorted.slice(0, visibleLimit)
  const extraItems = sorted.slice(visibleLimit)
  const nowMs = Date.now()

  const extraFold = extraItems.length
    ? `<details class="fold">
        <summary class="fold-summary">
          <span>展開其餘 ${extraItems.length} 筆動態</span>
          <span class="num">${extraItems.length} 項</span>
        </summary>
        <div class="agent-list">
          ${extraItems.map((item) => renderCrossProjectRow(item, nowMs)).join('')}
        </div>
      </details>`
    : ''

  return `
    <div class="section-block">
      <div class="section-head">
        <h2 class="section-title">其他專案動態</h2>
        ${headBadge}
      </div>
      <div class="agent-list">
        ${visibleItems.map((item) => renderCrossProjectRow(item, nowMs)).join('')}
      </div>
      ${extraFold}
    </div>
  `
}

function renderActivityFeedSection() {
  const dash = state.dashboard
  const items = buildActivityFeed(dash?.handoffs, dash?.checkpoints, dash?.recentRoutes)
  const nowMs = Date.now()

  const bodyHtml = items.length
    ? `<div class="agent-list">
        ${items
          .map((item) => {
            const whenText = item.at !== null ? formatRelativeAgo(item.at, nowMs) : '最近紀錄'
            let rightControl = ''
            if (item.copyCmd) {
              const isCopied = state.copiedKey === item.copyCmd
              rightControl = `<button type="button" class="btn is-compact" data-copy="${esc(item.copyCmd)}">${isCopied ? '已複製' : esc(item.copyLabel)}</button>`
            } else if (item.status) {
              const stCls = item.status === 'done' || item.status === 'accepted' ? 'is-ok' : 'is-info'
              rightControl = `<span class="chip ${stCls}">${esc(item.status === 'done' ? '已結案' : '待回報')}</span>`
            }
            return `
              <div class="feed-row">
                <div class="feed-top">
                  <div class="feed-title-wrap">
                    <span class="chip feed-kind-badge">${esc(item.badge)}</span>
                    <span class="feed-title" title="${esc(item.title)}">${esc(item.title)}</span>
                  </div>
                  ${rightControl}
                </div>
                <div class="feed-sub">
                  <span class="live-task">${esc(item.detail)}</span>
                  <span class="num">${esc(whenText)}</span>
                </div>
              </div>
            `
          })
          .join('')}
      </div>`
    : `<div class="empty-box">尚無交接、存檔或調度紀錄。</div>`

  return `
    <div class="section-block">
      <div class="section-head">
        <h2 class="section-title">近期動態</h2>
      </div>
      ${bodyHtml}
    </div>
  `
}

const DISPATCH_CHIPS = {
  verified: ['is-ok', 'Orca 已核實'],
  running: ['is-info', '派工進行中'],
  missing: ['is-warn', 'Orca 查無此派工'],
  failed: ['is-crit', 'Orca 派工失敗'],
  unknown: ['', '派工未核實'],
}

function renderRouteSceneRow(row, nowMs) {
  const title = `${row.scene} · ${row.project}`
  let chip
  if (!row.closed) chip = '<span class="chip">未結案</span>'
  else chip = `<span class="chip ${row.qaOk ? 'is-ok' : 'is-warn'}">${esc(row.qa)}</span>`
  let flowText
  if (row.closed) {
    flowText = row.delegated ? `${row.receiver} 交給 ${row.actual} 執行` : `${row.actual} 自己執行`
    if (row.reviewer) flowText += row.reviewer === '自驗' ? '・自驗' : `・${row.reviewer} 複核`
  } else {
    flowText = `${row.receiver} 收到・建議 ${row.suggested || '無'}`
  }
  const notes = []
  if (row.delegated) notes.push('<span class="chip is-info">交給其他代理</span>')
  if (row.mismatch) notes.push(`<span class="chip">與建議不同（建議 ${esc(row.suggested)}）</span>`)
  if (row.failed.length) notes.push(`<span class="chip is-warn">失敗換人 ${esc(row.failed.join('、'))}</span>`)
  if (row.tokens) notes.push(`<span class="chip num" title="這次請求的主對話與派工合計">${esc(formatTokens(row.tokens))} token</span>`)
  if (row.dispatch) {
    const [cls, label] = DISPATCH_CHIPS[row.dispatch] || DISPATCH_CHIPS.unknown
    notes.push(`<span class="chip ${cls}">${esc(label)}</span>`)
  }
  return `
    <div class="feed-row">
      <div class="feed-top">
        <div class="feed-title-wrap">
          <span class="feed-title" title="${esc(title)}">${esc(title)}</span>
        </div>
        ${chip}
      </div>
      <div class="feed-sub">
        <span class="live-task" title="${esc(flowText)}">${esc(flowText)}</span>
        <span class="num">${esc(formatRelativeAgo(row.at, nowMs))}</span>
      </div>
      ${notes.length ? `<div class="route-notes">${notes.join('')}</div>` : ''}
    </div>
  `
}

function renderWhoWorkedSection() {
  const dash = state.dashboard
  const days = state.routeDays
  const toggle = `
    <div class="route-days" role="group" aria-label="統計期間">
      ${[7, 30]
        .map(
          (d) =>
            `<button type="button" class="route-day-btn${d === days ? ' is-active' : ''}" data-action="route-days" data-days="${d}" aria-pressed="${d === days}">${d} 天</button>`,
        )
        .join('')}
    </div>`
  const head = `
    <div class="section-head">
      <h2 class="section-title">誰在做事</h2>
      ${toggle}
    </div>`

  if (!dash?.routeHistory) {
    const msg = dash?.routeHistoryError || '尚未載入調度紀錄。'
    return `<div class="section-block">${head}<div class="empty-box">${esc(msg)}</div></div>`
  }

  const summary = summarizeRouteHistory(dash.routeHistory, { days })
  const nowMs = Date.now()
  if (!summary.total) {
    return `<div class="section-block">${head}<div class="empty-box">${esc(summary.headline)}</div></div>`
  }

  const table = `
    <div class="who-table" role="table" aria-label="各代理參與次數">
      <div class="who-row is-head" role="row">
        <span role="columnheader">代理</span>
        <span role="columnheader" title="使用者直接對它下指令的次數">收到</span>
        <span role="columnheader" title="調度建議由它執行的次數">建議</span>
        <span role="columnheader" title="結案回報中由它實際執行的次數">執行</span>
        <span role="columnheader" title="擔任另一家的複核">複核</span>
        <span role="columnheader" title="回報失敗後換人">失敗</span>
      </div>
      ${summary.agents
        .map(
          (a) => `
        <div class="who-row" role="row">
          <span class="who-agent" role="cell">${esc(a.agent)}</span>
          <span class="num" role="cell">${a.received || '–'}</span>
          <span class="num" role="cell">${a.suggested || '–'}</span>
          <span class="num who-exec${a.executed ? '' : ' is-zero'}" role="cell">${a.executed || '–'}</span>
          <span class="num" role="cell">${a.reviewed || '–'}</span>
          <span class="num" role="cell">${a.failed || '–'}</span>
        </div>`,
        )
        .join('')}
    </div>`

  const closedRows = summary.rows.filter((r) => r.closed)
  const openRows = summary.rows.filter((r) => !r.closed)
  const visible = closedRows.slice(0, 4)
  const hiddenClosed = closedRows.slice(4)
  const closedFold = hiddenClosed.length
    ? `<details class="fold">
        <summary class="fold-summary"><span>其餘 ${hiddenClosed.length} 筆結案</span><span class="num">${hiddenClosed.length} 項</span></summary>
        <div class="agent-list">${hiddenClosed.map((r) => renderRouteSceneRow(r, nowMs)).join('')}</div>
      </details>`
    : ''
  const openFold = openRows.length
    ? `<details class="fold">
        <summary class="fold-summary"><span>未結案 ${openRows.length} 筆（問答或未回報，不計入執行）</span><span class="num">${openRows.length} 項</span></summary>
        <div class="agent-list">${openRows.slice(0, 20).map((r) => renderRouteSceneRow(r, nowMs)).join('')}</div>
      </details>`
    : ''
  const notes = [summary.orcaNote].filter(Boolean)

  return `
    <div class="section-block">
      ${head}
      <p class="who-headline">${esc(summary.headline)}</p>
      ${table}
      ${notes.map((n) => `<p class="who-note">${esc(n)}</p>`).join('')}
      ${visible.length ? `<div class="agent-list">${visible.map((r) => renderRouteSceneRow(r, nowMs)).join('')}</div>` : ''}
      ${closedFold}
      ${openFold}
    </div>
  `
}

function renderTokenSection() {
  const dash = state.dashboard
  if (!dash?.routeHistory) return ''
  const days = state.routeDays
  const t = summarizeRouteTokens(dash.routeHistory, { days })
  const head = `
    <div class="section-head">
      <h2 class="section-title">Token 消耗</h2>
      <span class="chip num" title="有 token 資料的請求數／全部請求數">${t.measured}/${t.records} 筆有資料</span>
    </div>`
  if (!t.rows.length) {
    return `<div class="section-block">${head}<div class="empty-box">${esc(t.headline)}</div></div>`
  }
  const notes = []
  if (t.unmeasuredDispatches) notes.push(`${t.unmeasuredDispatches} 次派工找不到 worker 的本機紀錄（其他機器上的 worker，或 Cursor 這類不留本機用量的工具），未計入。`)
  const priced = t.rows.filter((g) => typeof g.cost === 'number')
  if (priced.length) {
    notes.push(`工具自報費用：${priced.map((g) => `${g.agent} ${g.count} 次 $${g.cost.toFixed(2)}`).join('、')}。`)
  }
  notes.push('數字來自本機對話紀錄，OpenCode 與 Kilo 讀各自的本機資料庫。快取讀取通常計價較低，訂閱方案不另計費。')
  return `
    <div class="section-block">
      ${head}
      <p class="who-headline">${esc(t.headline)}</p>
      <div class="who-table" role="table" aria-label="各代理 token 用量">
        <div class="tok-row is-head" role="row">
          <span role="columnheader">對象</span>
          <span role="columnheader" title="未命中快取的輸入，含快取寫入">新輸入</span>
          <span role="columnheader" title="從快取讀取的輸入，通常計價較低">快取</span>
          <span role="columnheader">輸出</span>
          <span role="columnheader">合計</span>
        </div>
        ${t.rows
          .map(
            (g) => `
          <div class="tok-row" role="row">
            <span class="who-agent" role="cell" title="${esc(`${g.agent}・${g.kind}・${g.count} 次`)}">${esc(g.agent)}<span class="tok-kind">${esc(g.kind)}</span></span>
            <span class="num" role="cell">${esc(formatTokens(g.input))}</span>
            <span class="num" role="cell">${esc(formatTokens(g.cached))}</span>
            <span class="num" role="cell">${esc(formatTokens(g.output))}</span>
            <span class="num tok-total" role="cell">${esc(formatTokens(g.total))}</span>
          </div>`,
          )
          .join('')}
      </div>
      ${notes.map((n) => `<p class="who-note">${esc(n)}</p>`).join('')}
    </div>
  `
}

function renderOverviewTab() {
  const host = document.getElementById('tab-overview')
  if (!host) return

  if (state.loading && !state.dashboard) {
    host.innerHTML = `
      <div class="stack-md">
        <div class="skeleton-block is-tall"></div>
        <div class="skeleton-block is-tall"></div>
      </div>
    `
    return
  }

  host.innerHTML = `
    <div class="stack-md">
      ${renderLiveAgentsSection()}
      ${renderWhoWorkedSection()}
      ${renderTokenSection()}
      ${renderCrossProjectSection()}
      ${renderActivityFeedSection()}
    </div>
  `
}

function renderAutoMatrixSection() {
  const dash = state.dashboard
  const matrixList = Array.isArray(dash?.matrix) ? dash.matrix : []
  const hasAnySnap = matrixList.some((m) => m.snapshot !== null)

  if (state.loading && !hasAnySnap) {
    return `
      <div class="section-block">
        <div class="section-head">
          <h2 class="section-title">四職能自動派工</h2>
        </div>
        <div class="skeleton-block is-tall"></div>
      </div>
    `
  }

  if (!hasAnySnap) {
    const errMsg = state.requestError || dash?.snapshotError || '尚未載入目前工作區的自動派工。'
    return `
      <div class="section-block">
        <div class="section-head">
          <h2 class="section-title">四職能自動派工</h2>
          <span class="chip is-crit">未連線</span>
        </div>
        <div class="empty-box">
          <div>${esc(errMsg)}</div>
          <div class="actions-row">
            <button type="button" class="btn is-accent" data-action="refresh">重新整理</button>
            <button type="button" class="btn" data-action="goto-manual">改用 JSON 匯入</button>
          </div>
        </div>
      </div>
    `
  }

  const byRole = new Map(matrixList.map((m) => [m.role, m]))
  const rowsHtml = MATRIX_ROLES.map((role) => {
    const entry = byRole.get(role) ?? { role, snapshot: null }
    const row = summarizeMatrixRow(role, entry.snapshot)

    let rightHtml = `<span class="chip">${esc(row.badgeText)}</span>`
    if (row.statusKind === 'ready' && row.primary) {
      const chipCls =
        row.primaryLeft !== null ? toneClassFromLevel(levelFromRemaining(row.primaryLeft)) : 'is-info'
      rightHtml = `
        <span class="matrix-agent">${esc(row.primary)}</span>
        <span class="chip ${chipCls} num">${esc(row.badgeText)}</span>
      `
    } else if (row.statusKind === 'critical-only') {
      rightHtml = `<span class="chip is-warn">${esc(row.badgeText)}</span>`
    } else if (row.statusKind === 'error') {
      rightHtml = `<span class="chip is-crit">${esc(row.badgeText)}</span>`
    }

    const publicHtml = row.publicAgents.length
      ? `<span class="matrix-public">${esc(row.publicScopeLabel)}：${esc(row.publicAgents.join(' / '))}</span>`
      : ''

    return `
      <div class="matrix-row">
        <div class="matrix-top">
          <div class="matrix-role-group">
            <span class="matrix-role-label">${esc(row.roleLabel)}</span>
            <span class="matrix-role-code">${esc(row.role)}</span>
          </div>
          <div class="matrix-rec">${rightHtml}</div>
        </div>
        <div class="matrix-sub">
          <span class="matrix-detail">${esc(row.detailText)}</span>
          ${publicHtml}
        </div>
      </div>
    `
  }).join('')

  const diag = diagnoseGap(dash?.snapshot)
  const headAction = diag.hasUnknownCoreQuota
    ? '<button type="button" class="btn is-compact" data-action="refresh">重新偵測額度</button>'
    : '<span class="chip">預設私有</span>'

  return `
    <div class="section-block">
      <div class="section-head">
        <h2 class="section-title">四職能自動派工</h2>
        ${headAction}
      </div>
      <div class="agent-list">${rowsHtml}</div>
    </div>
  `
}

function renderSimulatorControls() {
  const roleOptions = ROLE_OPTIONS.map(
    (o) =>
      `<option value="${esc(o.value)}"${o.value === state.simRole ? ' selected' : ''}>${esc(o.label)}</option>`,
  ).join('')
  const sizeOptions = SIZE_OPTIONS.map(
    (o) =>
      `<option value="${esc(o.value)}"${o.value === state.simSize ? ' selected' : ''}>${esc(o.label)}</option>`,
  ).join('')

  return `
    <div class="controls-grid">
      <label class="field">
        <span class="field-label">任務角色</span>
        <select id="sim-role-select" class="select-input">${roleOptions}</select>
      </label>
      <label class="field">
        <span class="field-label">任務規模</span>
        <select id="sim-size-select" class="select-input">${sizeOptions}</select>
      </label>
    </div>
    <div class="toggle-strip">
      <div class="toggle-copy">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          ${
            state.simPublic
              ? '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>'
              : '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'
          }
        </svg>
        <div class="toggle-text">
          <div class="toggle-title">公開低風險模式</div>
          <div class="toggle-desc">${
            state.simPublic
              ? '已開放免費與本機模型參與低風險任務'
              : '僅限私有訂閱代理，免費池維持鎖定'
          }</div>
        </div>
      </div>
      <button
        id="sim-public-switch"
        type="button"
        role="switch"
        class="switch-btn"
        aria-checked="${state.simPublic ? 'true' : 'false'}"
        aria-label="試算公開低風險模式"
      ></button>
    </div>
  `
}

function renderVerdict(snap, snapError) {
  if (!snap) {
    const errMsg = snapError || '尚未取得試算結果。'
    return `
      <div class="verdict is-error">
        <div class="verdict-head">
          <h2 class="verdict-title">無法完成情境試算</h2>
          <span class="chip is-crit">失敗</span>
        </div>
        <div class="diag-list">${esc(errMsg)}</div>
      </div>
    `
  }

  const diag = diagnoseGap(snap)
  const isReady = snap.missing === 0 && snap.plan.length > 0
  const verdictTone = isReady ? 'is-ready' : 'is-gap'
  const badgeText = isReady ? '人選齊備' : `缺 ${snap.missing} 位`
  const badgeClass = isReady ? 'is-ok' : 'is-warn'

  const slotsHtml =
    snap.plan.length > 0
      ? `<div class="verdict-slots">
          ${snap.plan
            .map((name, idx) => {
              const entry = snap.rows[name]
              const mins = entry?.windows?.length
                ? Math.min(...entry.windows.map((w) => w.left))
                : null
              const rightMeta = entry?.model
                ? `<span class="code-tag">${esc(entry.model)}</span>`
                : mins !== null
                  ? `<span class="chip is-ok num">剩 ${esc(Math.round(mins))}%</span>`
                  : '<span class="chip is-info">已就緒</span>'
              return `
                <div class="slot-row">
                  <span class="slot-role">${esc(SLOT_LABELS[idx] || '支援')}</span>
                  <div class="slot-agent">
                    <span>${esc(name)}</span>
                    ${rightMeta}
                  </div>
                </div>
              `
            })
            .join('')}
        </div>`
      : ''

  const diagHtml =
    diag.summary.length > 0
      ? `<ul class="diag-list">
          ${diag.summary.map((line) => `<li>${esc(line)}</li>`).join('')}
        </ul>`
      : ''

  const simActionButtons = []
  if (diag.canUnlockPublic && !state.manualSnapshot) {
    simActionButtons.push(
      `<button type="button" class="btn is-accent" data-action="sim-unlock-public">試算公開低風險（解鎖 ${esc(diag.unlockableAgents.join(' / '))}）</button>`,
    )
  }

  return `
    <div class="verdict ${verdictTone}">
      <div class="verdict-head">
        <h2 class="verdict-title">${isReady ? '試算人選就緒' : '此情境尚缺人選'}</h2>
        <span class="chip ${badgeClass} num">${esc(badgeText)}</span>
      </div>
      ${slotsHtml}
      ${diagHtml}
      ${simActionButtons.length ? `<div class="actions-row">${simActionButtons.join('')}</div>` : ''}
    </div>
  `
}

function renderCoreRows(core) {
  if (!core.length) return ''
  const rowsHtml = core
    .map(({ name, entry, minLeft }) => {
      const pct = minLeft !== null ? Math.round(minLeft) : null
      const level = pct !== null ? levelFromRemaining(pct) : 'unknown'
      const fillCls = pct !== null ? toneClassFromLevel(level) : 'is-unknown'
      const widthStyle = pct !== null ? `width:${pct}%` : 'width:100%'
      const statusText = entry.reason
        ? entry.reason
        : entry.lead === false
          ? '僅複核'
          : '可主責'
      const chipCls = badgeClassFromReason(entry.reason, pct)
      const rightLabel = pct !== null ? `剩 ${pct}%` : '額度未知'
      return `
        <div class="agent-row">
          <div class="agent-row-top">
            <div class="agent-name-group">
              <span class="status-dot ${pct !== null && !entry.reason ? 'is-ready' : 'is-warn'}" aria-hidden="true"></span>
              <span class="agent-name">${esc(name)}</span>
              <span class="chip ${chipCls}">${esc(statusText)}</span>
            </div>
            <span class="num">${esc(rightLabel)}</span>
          </div>
          <div class="energy-track">
            <div class="energy-fill ${fillCls}" style="${widthStyle}"></div>
          </div>
        </div>
      `
    })
    .join('')

  return `
    <div class="section-block">
      <div class="section-head">
        <h2 class="section-title">主力訂閱</h2>
      </div>
      <div class="agent-list">${rowsHtml}</div>
    </div>
  `
}

function renderFreePoolRows(freePool) {
  if (!freePool.length) return ''
  const rowsHtml = freePool
    .map(({ name, entry }) => {
      const isPublicLock = entry.reason === '限公開低風險'
      const isReady = !entry.reason || isPublicLock
      const badgeCls = isPublicLock
        ? 'is-info'
        : badgeClassFromReason(entry.reason, null)
      const statusLabel = !entry.reason
        ? '可用'
        : isPublicLock
          ? '公開低風險就緒'
          : entry.reason
      const rolesHtml =
        Array.isArray(entry.roles) && entry.roles.length
          ? `<div class="role-tags">${entry.roles.map((r) => `<span class="role-tag">${esc(r)}</span>`).join('')}</div>`
          : ''
      return `
        <div class="agent-row">
          <div class="agent-row-top">
            <div class="agent-name-group">
              <span class="status-dot ${isReady ? 'is-ready' : ''}" aria-hidden="true"></span>
              <span class="agent-name">${esc(name)}</span>
            </div>
            <span class="chip ${badgeCls}">${esc(statusLabel)}</span>
          </div>
          <div class="agent-row-meta">
            ${entry.model ? `<span class="code-tag">${esc(entry.model)}</span>` : '<span>使用預設模型</span>'}
            ${rolesHtml}
          </div>
        </div>
      `
    })
    .join('')

  return `
    <div class="section-block">
      <div class="section-head">
        <h2 class="section-title">免費與備援池</h2>
      </div>
      <div class="agent-list">${rowsHtml}</div>
    </div>
  `
}

function renderInactiveFold(inactive) {
  if (!inactive.length) return ''
  const items = inactive
    .map(
      ({ name, entry }) => `
        <div class="agent-row">
          <div class="agent-row-top">
            <span class="agent-name">${esc(name)}</span>
            <span class="chip">${esc(entry.reason || '未啟用')}</span>
          </div>
        </div>
      `,
    )
    .join('')
  return `
    <details class="fold">
      <summary class="fold-summary">
        <span>未登記或受政策排除</span>
        <span class="num">${inactive.length} 項</span>
      </summary>
      <div class="agent-list">${items}</div>
    </details>
  `
}

function renderInsightsSection() {
  const insights = state.dashboard?.insights ?? null
  const counts = insights?.counts ?? {}
  const tasks = counts.tasks ?? 0
  let insightsHtml = ''
  if (tasks > 0) {
    const closed = counts.closed ?? 0
    const adopted = counts.adopted ?? 0
    const comparable = counts.comparable ?? 0
    const adoptText = comparable > 0 ? `${Math.round((adopted / comparable) * 100)}%` : '—'
    const agentRows = (insights.agents ?? [])
      .slice(0, 5)
      .map((a) => {
        const passPct = `${Math.round(a.pass_rate * 100)}%`
        const reworkPct = `${Math.round(a.rework_rate * 100)}%`
        return `
          <div class="agent-row">
            <div class="agent-row-top">
              <span class="agent-name">${esc(a.agent)} · ${esc(a.role)}</span>
              <span class="chip is-ok num">通過 ${passPct}</span>
            </div>
            <div class="agent-row-meta num">
              <span>${esc(a.model || a.backend)} · ${a.n} 次</span>
              <span>返工 ${reworkPct}</span>
            </div>
          </div>
        `
      })
      .join('')
    insightsHtml = `
      <div class="metrics-grid">
        <div class="metric-cell"><span class="metric-label">近 ${insights.days} 天任務</span><span class="metric-val num">${tasks}</span></div>
        <div class="metric-cell"><span class="metric-label">已結案</span><span class="metric-val num">${closed}</span></div>
        <div class="metric-cell"><span class="metric-label">首選採用率</span><span class="metric-val num">${esc(adoptText)}</span></div>
        <div class="metric-cell"><span class="metric-label">異常派送</span><span class="metric-val num">${counts.delivery_issues ?? 0}</span></div>
      </div>
      ${agentRows ? `<div class="agent-list">${agentRows}</div>` : ''}
    `
  } else {
    const tip =
      insights?.tips?.[0] ||
      '在專案終端機使用 swarm route begin 與 done 結案後，會累積通過率與返工統計。'
    insightsHtml = `<div class="empty-box"><div>近 30 天尚無驗收成效樣本。</div><div class="toggle-desc">${esc(tip)}</div></div>`
  }

  return `
    <div class="section-block">
      <div class="section-head"><h2 class="section-title">近 30 天調度成效</h2></div>
      ${insightsHtml}
    </div>
  `
}

function renderSimulatorFold() {
  let resultHtml = '<div class="toggle-desc">調整上方條件後，會自動試算該情境的推薦人選。</div>'
  if (state.simLoading) {
    resultHtml = '<div class="skeleton-block"></div>'
  } else if (state.simError) {
    resultHtml = `<div class="error-text">${esc(state.simError)}</div>`
  } else if (state.simSnapshot) {
    resultHtml = renderVerdict(state.simSnapshot, null)
  }

  return `
    <details id="sim-fold" class="fold"${state.simOpen ? ' open' : ''}>
      <summary class="fold-summary">
        <span>進階情境試算</span>
        <span class="toggle-desc">自訂職能 / 規模 / 公開</span>
      </summary>
      <div class="fold-body">
        <div class="sim-controls">${renderSimulatorControls()}</div>
        ${resultHtml}
      </div>
    </details>
  `
}

function renderManualImportFold() {
  return `
    <details id="manual-fold" class="fold"${state.manualError || state.manualSnapshot ? ' open' : ''}>
      <summary class="fold-summary">
        <span>手動匯入快照 JSON（離線備用）</span>
      </summary>
      <div class="fold-body">
        <div class="code-block">swarm route recommend tests large --backend orca --json</div>
        <textarea id="manual-json" class="textarea-input" placeholder="貼上完整的調度快照 JSON…">${esc(state.manualDraft)}</textarea>
        ${state.manualError ? `<div class="error-text">${esc(state.manualError)}</div>` : ''}
        <div class="actions-row">
          <button type="button" class="btn is-accent" data-action="apply-manual">檢視快照</button>
          ${state.manualSnapshot ? '<button type="button" class="btn" data-action="clear-manual">切回自動更新</button>' : ''}
        </div>
      </div>
    </details>
  `
}

function renderRoutingTab() {
  const host = document.getElementById('tab-routing')
  if (!host) return

  if (state.manualSnapshot) {
    const groups = groupRouteRows(state.manualSnapshot)
    host.innerHTML = `
      <div class="stack-md">
        <div class="manual-banner">
          <span>目前檢視手動匯入快照（${esc(state.manualSnapshot.role)} · ${esc(state.manualSnapshot.size)}）</span>
          <button type="button" class="btn is-compact" data-action="clear-manual">切回自動更新</button>
        </div>
        ${renderVerdict(state.manualSnapshot, null)}
        ${renderCoreRows(groups.core)}
        ${renderFreePoolRows(groups.freePool)}
        ${renderInactiveFold(groups.inactive)}
        ${renderManualImportFold()}
      </div>
    `
    return
  }

  const snap = state.dashboard?.snapshot ?? null
  const groups = groupRouteRows(snap)
  host.innerHTML = `
    <div class="stack-md">
      ${renderAutoMatrixSection()}
      ${renderFreePoolRows(groups.freePool)}
      ${renderInactiveFold(groups.inactive)}
      ${renderInsightsSection()}
      ${renderSimulatorFold()}
      ${renderManualImportFold()}
    </div>
  `

  const simFold = document.getElementById('sim-fold')
  if (simFold instanceof HTMLDetailsElement) {
    simFold.addEventListener('toggle', () => {
      if (simFold.open === state.simOpen) return
      state.simOpen = simFold.open
      if (state.simOpen && !state.simSnapshot && !state.simLoading) {
        void fetchSimulatorRecommend()
      }
    })
  }
}

function updateLiveAgentsSlotOnly() {
  const slot = document.getElementById('live-agents-slot')
  if (!slot) {
    renderOverviewTab()
    return
  }
  const wrapper = document.createElement('div')
  wrapper.innerHTML = renderLiveAgentsSection()
  const nextSlot = wrapper.firstElementChild
  if (nextSlot) {
    slot.replaceWith(nextSlot)
  }
}

function renderGaugeSvg(leftPct, level) {
  const r = 25
  const c = 2 * Math.PI * r
  const safePct = leftPct === null ? 0 : Math.max(0, Math.min(100, leftPct))
  const offset = c * (1 - safePct / 100)
  const arcCls = leftPct === null ? '' : toneClassFromLevel(level)
  const centerLabel = leftPct === null ? '未知' : `${safePct}%`
  return `
    <div class="gauge-wrap">
      <svg class="gauge-svg" width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
        <circle class="gauge-track" cx="32" cy="32" r="${r}" />
        <circle
          class="gauge-arc ${arcCls}"
          cx="32"
          cy="32"
          r="${r}"
          stroke-dasharray="${c.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
        />
      </svg>
      <div class="gauge-center">
        <span class="gauge-pct num">${esc(centerLabel)}</span>
        <span class="gauge-sub">${leftPct === null ? '狀態' : '最低剩餘'}</span>
      </div>
    </div>
  `
}

function renderQuotaTab() {
  const host = document.getElementById('tab-quota')
  if (!host) return

  const usage = state.dashboard?.usage
  if (state.loading && !usage) {
    host.innerHTML = `
      <div class="stack-md">
        <div class="skeleton-block is-tall"></div>
        <div class="skeleton-block is-tall"></div>
      </div>
    `
    return
  }

  if (!usage || !Array.isArray(usage.providers) || usage.providers.length === 0) {
    host.innerHTML = `
      <div class="empty-box">
        <div>${esc(state.dashboard?.usageError || '尚無三家訂閱額度快取。')}</div>
        <div><button type="button" class="btn is-accent" data-action="refresh">立即檢查額度</button></div>
      </div>
    `
    return
  }

  const nowMs = Date.now()
  const blocks = usage.providers
    .map((p) => {
      const windows = Array.isArray(p.windows) ? p.windows : []
      const leftList = windows.map((w) => computeRemainingPct(w.pct))
      const worstLeft = leftList.length ? Math.min(...leftList) : null
      const worstLevel = worstLeft !== null ? levelFromRemaining(worstLeft) : 'ok'
      const tierLabel = worstLeft !== null ? quotaTierLabel(worstLeft) : p.status
      const chipCls = worstLeft !== null ? toneClassFromLevel(worstLevel) : ''

      const winRows = windows.length
        ? windows
            .map((w) => {
              const left = computeRemainingPct(w.pct)
              const lvl = levelFromRemaining(left)
              const fillCls = toneClassFromLevel(lvl)
              const resetText = w.resets_at ? formatCountdown(w.resets_at, nowMs) : '未觸發或無重置時間'
              return `
                <div class="window-row">
                  <div class="window-labels">
                    <span class="window-name">${esc(w.label)}</span>
                    <span class="num">剩 ${left}%</span>
                  </div>
                  <div class="energy-track">
                    <div class="energy-fill ${fillCls}" style="width:${left}%"></div>
                  </div>
                  <div class="window-meta">
                    <span class="num" data-reset-at="${w.resets_at ?? ''}">${esc(resetText)}</span>
                    <span class="num">已用 ${Math.round(w.pct)}%</span>
                  </div>
                </div>
              `
            })
            .join('')
        : '<div class="toggle-desc">目前沒有可讀取的額度窗口</div>'

      return `
        <div class="quota-block">
          <div class="quota-top">
            ${renderGaugeSvg(worstLeft, worstLevel)}
            <div class="quota-windows">
              <div class="quota-provider-head">
                <span class="agent-name">${esc(p.name)}</span>
                <span class="chip ${chipCls}">${esc(tierLabel)}</span>
              </div>
              ${winRows}
            </div>
          </div>
          ${p.note ? `<div class="provider-note">${esc(p.note)}</div>` : ''}
        </div>
      `
    })
    .join('')

  host.innerHTML = `
    <div class="stack-md">
      ${blocks}
      <div class="legend-strip num">≥70% 充裕 · ≥40% 正常 · ≥20% 節用 · &lt;20% 僅關鍵 · ≤5% 停派</div>
    </div>
  `
}

function renderAll() {
  updateHeader()
  updateQuotaTabIndicator()
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === state.tab
    btn.classList.toggle('is-active', active)
    btn.setAttribute('aria-selected', active ? 'true' : 'false')
  })
  for (const id of VALID_TABS) {
    const el = document.getElementById(`tab-${id}`)
    if (el) el.classList.toggle('is-hidden', state.tab !== id)
  }
  renderOverviewTab()
  renderRoutingTab()
  renderQuotaTab()
}

function switchTab(nextTab) {
  if (!VALID_TABS.includes(nextTab)) return
  state.tab = nextTab
  persistPrefs()
  renderAll()
  const main = document.getElementById('panel-main')
  if (main) main.scrollTop = 0
}

async function fetchDashboard(refresh = false) {
  const orcaApi = globalThis.orca
  if (!orcaApi?.plugin?.request) {
    state.requestError = '目前環境未提供 Orca 外掛橋接介面。'
    renderAll()
    return
  }

  reqSeq += 1
  const seq = reqSeq
  activeAbort?.abort()
  const ac = new AbortController()
  activeAbort = ac

  state.loading = true
  state.requestError = null
  renderAll()

  try {
    const res = await orcaApi.plugin.request(
      'dashboard.load',
      { refresh },
      { signal: ac.signal, timeoutMs: 30_000 },
    )
    if (seq !== reqSeq) return
    state.dashboard = res
    state.liveAgents = Array.isArray(res?.liveAgents) ? res.liveAgents : []
    state.manualSnapshot = null
    state.manualError = null
    if (state.simOpen) {
      void fetchSimulatorRecommend(refresh)
    }
  } catch (err) {
    if (seq !== reqSeq) return
    if (err && typeof err === 'object' && (err.name === 'AbortError' || err.code === 'cancelled')) {
      return
    }
    state.requestError = err instanceof Error && err.message ? err.message : '無法讀取動態資料。'
  } finally {
    if (seq === reqSeq) {
      state.loading = false
      if (activeAbort === ac) activeAbort = null
      renderAll()
    }
  }
}

async function fetchSimulatorRecommend(refresh = false) {
  const orcaApi = globalThis.orca
  if (!orcaApi?.plugin?.request) {
    state.simError = '目前環境未提供 Orca 外掛橋接介面。'
    if (state.tab === 'routing') renderRoutingTab()
    return
  }

  simReqSeq += 1
  const seq = simReqSeq
  simAbort?.abort()
  const ac = new AbortController()
  simAbort = ac

  state.simLoading = true
  state.simError = null
  if (state.tab === 'routing') renderRoutingTab()

  try {
    const res = await orcaApi.plugin.request(
      'route.recommend',
      {
        role: state.simRole,
        size: state.simSize,
        isPublic: state.simPublic,
        refresh,
      },
      { signal: ac.signal, timeoutMs: 30_000 },
    )
    if (seq !== simReqSeq) return
    if (res?.snapshot) {
      state.simSnapshot = res.snapshot
      state.simError = null
    } else {
      state.simSnapshot = null
      state.simError = res?.error || '無法取得此情境的調度建議。'
    }
  } catch (err) {
    if (seq !== simReqSeq) return
    if (err && typeof err === 'object' && (err.name === 'AbortError' || err.code === 'cancelled')) {
      return
    }
    state.simError = err instanceof Error && err.message ? err.message : '試算時發生錯誤。'
  } finally {
    if (seq === simReqSeq) {
      state.simLoading = false
      if (simAbort === ac) simAbort = null
      if (state.tab === 'routing') renderRoutingTab()
    }
  }
}

async function refreshLiveAgentsOnly() {
  const orcaApi = globalThis.orca
  if (!orcaApi?.host?.call) return
  try {
    const res = await orcaApi.host.call('agents.list')
    const list = Array.isArray(res?.agents) ? res.agents : []
    const prevList = state.liveAgents
    state.liveAgents = list.map((a) => {
      const prev = prevList.find(
        (p) =>
          (a.sessionId && p.sessionId === a.sessionId) ||
          (a.terminalId && p.terminalId === a.terminalId) ||
          (a.agent && p.agent === a.agent && p.stateStartedAt === a.stateStartedAt),
      )
      const rawTitle = typeof a.title === 'string' && a.title.trim() ? a.title.trim() : null
      return {
        terminalId: a.terminalId ?? null,
        title: rawTitle ?? prev?.title ?? null,
        agent: a.agent ?? null,
        kind: prev?.kind ?? (a.terminalId ? 'terminal' : 'chat'),
        state: a.state,
        stateStartedAt: typeof a.stateStartedAt === 'number' ? a.stateStartedAt : 0,
        sessionId: a.sessionId ?? null,
        taskTitle: a.task?.title ?? null,
        lastMessage: prev?.lastMessage ?? null,
      }
    })
    updateHeader()
    if (state.tab === 'overview' && !state.manualSnapshot) {
      updateLiveAgentsSlotOnly()
    }
  } catch {
    // Ignore transient host query failure; next dashboard refresh will sync.
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    state.copiedKey = text
    renderOverviewTab()
    setTimeout(() => {
      if (state.copiedKey === text) {
        state.copiedKey = null
        renderOverviewTab()
      }
    }, 1800)
  } catch {
    // Fallback ignored cleanly when clipboard permission is unavailable.
  }
}

function wireStaticListeners() {
  document.getElementById('refresh-btn')?.addEventListener('click', () => {
    void fetchDashboard(true)
  })

  document.querySelector('.tab-bar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn')
    if (!btn?.dataset.tab) return
    switchTab(btn.dataset.tab)
  })

  const main = document.getElementById('panel-main')
  main?.addEventListener('change', (e) => {
    const target = e.target
    if (!(target instanceof HTMLElement)) return
    if (target.id === 'sim-role-select' && target instanceof HTMLSelectElement) {
      state.simRole = target.value
      persistPrefs()
      void fetchSimulatorRecommend(false)
    } else if (target.id === 'sim-size-select' && target instanceof HTMLSelectElement) {
      state.simSize = target.value
      persistPrefs()
      void fetchSimulatorRecommend(false)
    }
  })

  main?.addEventListener('input', (e) => {
    const target = e.target
    if (target instanceof HTMLTextAreaElement && target.id === 'manual-json') {
      state.manualDraft = target.value
    }
  })

  main?.addEventListener('click', (e) => {
    const target = e.target
    if (!(target instanceof Element)) return

    const sw = target.closest('#sim-public-switch')
    if (sw) {
      state.simPublic = !state.simPublic
      persistPrefs()
      void fetchSimulatorRecommend(false)
      return
    }

    const copyBtn = target.closest('[data-copy]')
    if (copyBtn) {
      const cmd = copyBtn.getAttribute('data-copy')
      if (cmd) void copyText(cmd)
      return
    }

    const actionEl = target.closest('[data-action]')
    if (!actionEl) return
    const action = actionEl.getAttribute('data-action')
    if (action === 'refresh') {
      void fetchDashboard(true)
    } else if (action === 'sim-unlock-public') {
      state.simPublic = true
      persistPrefs()
      void fetchSimulatorRecommend(false)
    } else if (action === 'route-days') {
      const days = Number(actionEl.getAttribute('data-days'))
      if (days === 7 || days === 30) {
        state.routeDays = days
        persistPrefs()
        renderAll()
      }
    } else if (action === 'goto-quota') {
      switchTab('quota')
    } else if (action === 'goto-manual') {
      switchTab('routing')
      const fold = document.getElementById('manual-fold')
      if (fold instanceof HTMLDetailsElement) fold.open = true
    } else if (action === 'apply-manual') {
      const parsed = parseSnapshotSafe(state.manualDraft)
      if (!parsed.ok) {
        state.manualError = parsed.error
        renderAll()
        return
      }
      state.manualSnapshot = parsed.data
      state.manualError = null
      switchTab('routing')
    } else if (action === 'clear-manual') {
      state.manualSnapshot = null
      state.manualError = null
      void fetchDashboard(false)
    }
  })
}

function wireOrcaEvents() {
  const orcaApi = globalThis.orca
  if (!orcaApi?.on) return

  orcaApi.on('theme', (t) => {
    if (t && typeof t.colorScheme === 'string') {
      applyTheme(t.colorScheme)
    }
  })

  orcaApi.on('workspace.changed', (ev) => {
    const ctx = ev?.context
    const key = ctx ? `${ctx.workspaceId ?? ''}|${ctx.displayName}|${ctx.branch}` : 'none'
    const firstEvent = lastWorkspaceKey === null
    const changed = key !== lastWorkspaceKey
    lastWorkspaceKey = key
    if (!changed) return
    if (firstEvent && state.loading) return
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    state.simSnapshot = null
    void fetchDashboard(false)
  })

  orcaApi.on('agent.status.changed', (ev) => {
    void refreshLiveAgentsOnly()
    if (!ev || ev.state !== 'done' || state.manualSnapshot) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (!state.manualSnapshot) void fetchDashboard(false)
    }, 1500)
  })
}

function startCountdownTicker() {
  setInterval(() => {
    const nowMs = Date.now()
    updateHeader()
    if (state.tab === 'quota') {
      document.querySelectorAll('[data-reset-at]').forEach((el) => {
        const raw = el.getAttribute('data-reset-at')
        if (!raw) return
        const sec = Number(raw)
        if (Number.isFinite(sec)) {
          el.textContent = formatCountdown(sec, nowMs)
        }
      })
    } else if (state.tab === 'overview') {
      document.querySelectorAll('[data-started-at]').forEach((el) => {
        const raw = el.getAttribute('data-started-at')
        if (!raw) return
        const started = Number(raw)
        if (Number.isFinite(started)) {
          el.textContent = formatElapsed(started, nowMs)
        }
      })
    }
  }, 30_000)
}

applyTheme(document.documentElement.classList.contains('light') ? 'light' : 'dark')
wireStaticListeners()
wireOrcaEvents()
startCountdownTicker()
renderAll()
const mainEl = document.getElementById('panel-main')
if (mainEl) mainEl.scrollTop = 0
void fetchDashboard(false)
