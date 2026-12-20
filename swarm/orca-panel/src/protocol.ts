export const ROLES = [
  'code',
  'architecture',
  'design',
  'story',
  'docs',
  'visual',
  'video',
  'tests',
  'review',
] as const

export const SIZES = ['small', 'normal', 'large', 'critical'] as const

export const MATRIX_ROLES = ['code', 'review', 'tests', 'docs'] as const

export type Role = (typeof ROLES)[number]
export type Size = (typeof SIZES)[number]
export type MatrixRole = (typeof MATRIX_ROLES)[number]

export type EntryWindow = {
  left: number
  window?: string
  reset?: number | null
  at?: number
}

export type Entry = {
  lead?: boolean
  reason: string
  model: string | null
  windows: EntryWindow[]
  extra?: boolean
  provider?: string
  roles?: string[]
  tier?: number
}

export type Snapshot = {
  schema: string
  project: string
  ts: number
  backend: string
  public: boolean
  role: string
  size: string
  plan: string[]
  missing: number
  rows: Record<string, Entry>
  attempts: { agent: string; qa: string; review?: string }[]
  next?: string | null
  inventory_at?: number
}

export type RecommendInput = {
  role: Role
  size: Size
  isPublic: boolean
  refresh?: boolean
}

export type RecommendResult = {
  snapshot: Snapshot | null
  workspacePath: string | null
  workspaceName: string | null
  error?: string
}

export type UsageWindow = {
  label: string
  pct: number
  resets_at: number | null
  level: string
}

export type UsageProvider = {
  id: string
  name: string
  status: string
  windows: UsageWindow[]
  note?: string
}

export type UsageReport = {
  at: number
  providers: UsageProvider[]
}

export type HandoffTransfer = {
  key: string
  at: number
  agent: string
  model: string | null
  status: string
  handle?: string | null
  via?: string | null
}

export type CheckpointItem = {
  key: string
  at: number
  agent: string | null
  session: string | null
}

export type InsightsAgentRow = {
  backend: string
  role: string
  size: string
  agent: string
  model: string
  n: number
  pass_rate: number
  rework_rate: number
  first_pass: number | null
  first_samples: number
  mean_seconds: number
}

export type InsightsReport = {
  schema: string
  days: number
  counts: Record<string, number>
  failures: Record<string, number>
  agents: InsightsAgentRow[]
  decisions: Record<string, unknown>[]
  tips: string[]
}

/** One agent's current session size against the wrap-up thresholds (an estimate matched by working folder). */
export type SessionBudget = {
  tokens: number | null
  hours: number | null
  stage: number
  tokenSteps: number[]
  hourSteps: number[]
  /** Last write of the matched transcript, epoch ms; null when unknown. */
  updatedAt?: number | null
}

export type LiveAgentState = 'working' | 'blocked' | 'waiting' | 'done'
export type LiveAgentKind = 'chat' | 'terminal'

export type LiveAgent = {
  terminalId: string | null
  title: string | null
  agent: string | null
  kind: LiveAgentKind
  state: LiveAgentState
  stateStartedAt: number
  sessionId: string | null
  /** Orca's own session id (`orca agent list`); chats need it for `orca agent send`/launch actions. */
  orcaSessionId: string | null
  /** Key into `sessionBudgets` for this agent (its own workspace folder); null when no size applies. */
  budgetKey: string | null
  taskTitle: string | null
  lastMessage: string | null
}

export type FreshChatInput = { orcaSessionId: string }
export type FreshChatResult = { ok: true } | { ok: false; error: string }

export type CrossProjectAgent = {
  repo: string
  workspace: string
  agent: string | null
  kind: LiveAgentKind
  state: LiveAgentState
  title: string | null
  lastMessage: string | null
  updatedAt: number
}

export type RouteRecentItem = {
  id: string
  backend: string
  role: string
  plan: string[]
  result: string
}

export type RouteQa = 'pass' | 'partial' | 'failed' | 'untested'

export type RouteHistoryDone = {
  actual: string
  qa: RouteQa
  review: string
  rework: boolean
  dispatch: string[]
  at: number
}

export type RouteHistoryFail = {
  agent: string
  reason: string | null
  dispatch: string | null
  at: number | null
}

export type TokenUsage = {
  input: number
  cached: number
  output: number
  total: number
  models: string[]
  source: string
  /** USD the tool itself recorded (OpenCode, Kilo); absent when the source has no cost field. */
  cost?: number | null
}

export type RouteTokens = {
  host: TokenUsage | null
  dispatch: Record<string, TokenUsage | null>
}

/** One global agent-route record: which assistant got the request, what was suggested, who actually did it. */
export type RouteHistoryRecord = {
  id: string
  ts: number
  host: string
  role: string
  size: string
  project: string
  source: string
  plan: string[]
  done: RouteHistoryDone | null
  fails: RouteHistoryFail[]
  tokens: RouteTokens
}

export type OrcaDispatchState = {
  status: string | null
  worker: string | null
  task: string | null
}

export type RouteHistory = {
  generatedAt: number
  days: number
  records: RouteHistoryRecord[]
  orcaChecked: boolean
  orcaError: string | null
  dispatches: Record<string, OrcaDispatchState>
  unlinkedDispatches: number
}

export type MatrixEntry = {
  role: MatrixRole
  snapshot: Snapshot | null
  error?: string
}

export type DashboardInput = {
  refresh?: boolean
}

export type DashboardResult = {
  workspacePath: string | null
  workspaceName: string | null
  workspaceBranch: string | null
  liveAgents: LiveAgent[]
  otherAgents: CrossProjectAgent[]
  matrix: MatrixEntry[]
  snapshot: Snapshot | null
  snapshotError?: string
  usage: UsageReport | null
  usageError?: string
  handoffs: HandoffTransfer[]
  checkpoints: CheckpointItem[]
  recentRoutes: RouteRecentItem[]
  insights: InsightsReport | null
  routeHistory: RouteHistory | null
  routeHistoryError?: string
  /** Keyed by agent name ("codex", "claude"); empty when no log could be matched. */
  sessionBudgets?: Record<string, SessionBudget>
  fetchedAt: number
}

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v)
}

export function isSize(v: unknown): v is Size {
  return typeof v === 'string' && (SIZES as readonly string[]).includes(v)
}

export function parseSnapshot(raw: string): Snapshot {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid snapshot object')
  }
  const d = parsed as Record<string, unknown>
  if (
    d.schema !== 'conclave.route/1' ||
    typeof d.ts !== 'number' ||
    !Number.isFinite(new Date(d.ts * 1000).getTime()) ||
    ![d.project, d.backend, d.role, d.size].every((x) => typeof x === 'string') ||
    typeof d.public !== 'boolean' ||
    typeof d.missing !== 'number' ||
    !Number.isInteger(d.missing) ||
    typeof d.rows !== 'object' ||
    d.rows === null ||
    Array.isArray(d.rows) ||
    Object.keys(d.rows).length > 100
  ) {
    throw new Error('Invalid snapshot shape')
  }

  const rows = d.rows as Record<string, unknown>
  const rowsValid = Object.values(rows).every((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
    const r = entry as Record<string, unknown>
    return (
      typeof r.reason === 'string' &&
      (r.model === null || typeof r.model === 'string') &&
      Array.isArray(r.windows) &&
      r.windows.every(
        (w) =>
          typeof w === 'object' &&
          w !== null &&
          typeof (w as Record<string, unknown>).left === 'number' &&
          Number.isFinite((w as Record<string, unknown>).left as number) &&
          ((w as Record<string, unknown>).left as number) >= 0 &&
          ((w as Record<string, unknown>).left as number) <= 100,
      )
    )
  })
  if (!rowsValid) throw new Error('Invalid snapshot rows')

  if (
    !Array.isArray(d.plan) ||
    d.plan.length > 3 ||
    !d.plan.every(
      (n) => typeof n === 'string' && Object.prototype.hasOwnProperty.call(rows, n),
    )
  ) {
    throw new Error('Invalid snapshot plan')
  }

  if (
    !Array.isArray(d.attempts) ||
    !d.attempts.every((a) => {
      if (typeof a !== 'object' || a === null || Array.isArray(a)) return false
      const item = a as Record<string, unknown>
      return (
        typeof item.agent === 'string' &&
        typeof item.qa === 'string' &&
        (!item.review || typeof item.review === 'string')
      )
    })
  ) {
    throw new Error('Invalid snapshot attempts')
  }

  if (d.next != null && typeof d.next !== 'string') {
    throw new Error('Invalid snapshot next')
  }

  return parsed as Snapshot
}

declare module 'orca' {
  interface PluginRequests {
    'route.recommend': {
      input: RecommendInput
      output: RecommendResult
    }
    'dashboard.load': {
      input: DashboardInput
      output: DashboardResult
    }
  }
}
