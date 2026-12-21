import { translator } from './i18n.js'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker'
import {
  parseRouteHistory,
  setOrcaCliRunnerForTest,
  setBudgetRunnerForTest,
  setRouteRunnerForTest,
  setSwarmRunnerForTest,
  setUsageRunnerForTest,
} from './worker.ts'

const zh = translator('zh-TW')

// Never reach the real agent-route (it would ask the live Orca) unless a test stubs it.
const ROUTE_NOT_STUBBED = async (): Promise<string> => {
  throw new Error('route runner not stubbed')
}
setRouteRunnerForTest(ROUTE_NOT_STUBBED)

const SAMPLE_SNAPSHOT = {
  schema: 'conclave.route/1',
  project: 'conclave-kit',
  ts: 1797500000,
  role: 'code',
  size: 'large',
  public: false,
  backend: 'orca',
  missing: 0,
  plan: ['codex'],
  rows: {
    codex: { windows: [{ left: 80 }], model: null, reason: '' },
  },
  attempts: [],
}

const SAMPLE_USAGE = {
  at: 1797529186,
  providers: [
    {
      id: 'claude',
      name: 'Claude',
      status: 'ok',
      windows: [{ label: '週', pct: 88, resets_at: 1797598800, level: 'critical' }],
      note: 'Claude Code 共用狀態列',
    },
    {
      id: 'codex',
      name: 'Codex',
      status: 'ok',
      windows: [{ label: '5 小時', pct: 72, resets_at: 1797529714, level: 'warn' }],
      note: 'Codex app-server',
    },
  ],
}

test('resolves local workspace and runs swarm route recommend with exact args', async () => {
  const cwd = process.cwd()
  const calls: { args: string[]; cwd: string }[] = []
  setSwarmRunnerForTest(async (args, runCwd) => {
    calls.push({ args, cwd: runCwd })
    return JSON.stringify(SAMPLE_SNAPSHOT)
  })

  try {
    const host = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_local',
          branch: 'main',
          displayName: 'conclave-kit',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_local',
              kind: 'worktree',
              name: 'conclave-kit',
              path: cwd,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    })

    const w = await mountWorker(worker, { host })
    const res = await w.request('route.recommend', {
      role: 'code',
      size: 'large',
      isPublic: false,
    })

    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].args, [
      'route',
      'recommend',
      'code',
      'large',
      '--backend',
      'orca',
      '--json',
    ])
    assert.equal(calls[0].cwd, cwd)
    assert.equal(res.error, undefined)
    assert.equal(res.workspacePath, cwd)
    assert.equal(res.snapshot?.project, 'conclave-kit')
    assert.deepEqual(w.refusals, [])
    await w.deactivate()
  } finally {
    setSwarmRunnerForTest(null)
  }
})

test('passes --public and --refresh flags when requested', async () => {
  const cwd = process.cwd()
  const calls: string[][] = []
  setSwarmRunnerForTest(async (args) => {
    calls.push(args)
    return JSON.stringify({ ...SAMPLE_SNAPSHOT, public: true, role: 'tests', size: 'small' })
  })

  try {
    const host = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': {
          branch: 'main',
          displayName: 'conclave-kit',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_folder',
              kind: 'folder',
              name: 'conclave-kit',
              path: cwd,
              branch: 'main',
              hostId: null,
            },
          ],
          truncated: false,
        },
      },
    })

    const w = await mountWorker(worker, { host })
    const res = await w.request('route.recommend', {
      role: 'tests',
      size: 'small',
      isPublic: true,
      refresh: true,
    })

    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], [
      'route',
      'recommend',
      'tests',
      'small',
      '--backend',
      'orca',
      '--public',
      '--refresh',
      '--json',
    ])
    assert.equal(res.snapshot?.public, true)
    await w.deactivate()
  } finally {
    setSwarmRunnerForTest(null)
  }
})

test('rejects remote and missing workspaces without invoking swarm runner', async () => {
  let called = 0
  setSwarmRunnerForTest(async () => {
    called += 1
    return JSON.stringify(SAMPLE_SNAPSHOT)
  })

  try {
    const remoteHost = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_remote',
          branch: 'main',
          displayName: 'remote-repo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_remote',
              kind: 'worktree',
              name: 'remote-repo',
              path: '/srv/remote-repo',
              branch: 'main',
              hostId: 'ssh:box',
            },
          ],
          truncated: false,
        },
      },
    })

    const wRemote = await mountWorker(worker, { host: remoteHost })
    const rRemote = await wRemote.request('route.recommend', {
      role: 'code',
      size: 'normal',
      isPublic: false,
    })
    assert.equal(rRemote.snapshot, null)
    assert.match(zh(rRemote.error ?? ''), /遠端主機/)
    await wRemote.deactivate()

    const noFocusHost = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': null,
      },
    })
    const wNone = await mountWorker(worker, { host: noFocusHost })
    const rNone = await wNone.request('route.recommend', {
      role: 'code',
      size: 'normal',
      isPublic: false,
    })
    assert.equal(rNone.snapshot, null)
    assert.match(zh(rNone.error ?? ''), /沒有聚焦/)
    await wNone.deactivate()

    assert.equal(called, 0)
  } finally {
    setSwarmRunnerForTest(null)
  }
})

test('rejects invalid role or size without invoking swarm runner', async () => {
  let called = 0
  setSwarmRunnerForTest(async () => {
    called += 1
    return JSON.stringify(SAMPLE_SNAPSHOT)
  })

  try {
    const host = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
    })
    const w = await mountWorker(worker, { host })
    const res = await w.request('route.recommend', {
      role: 'invalid-role' as 'code',
      size: 'normal',
      isPublic: false,
    })
    assert.equal(res.snapshot, null)
    assert.match(zh(res.error ?? ''), /無效/)
    assert.equal(called, 0)
    await w.deactivate()
  } finally {
    setSwarmRunnerForTest(null)
  }
})

test('dashboard.load aggregates liveAgents, 4-role matrix, usage, handoffs, checkpoints, and insights', async () => {
  const cwd = process.cwd()
  const order: string[] = []
  setOrcaCliRunnerForTest(async () => JSON.stringify({ ok: true, result: { agents: [] } }))
  setUsageRunnerForTest(async (args) => {
    order.push(`usage:${args.join(' ')}`)
    return JSON.stringify(SAMPLE_USAGE)
  })
  setSwarmRunnerForTest(async (args) => {
    if (args[0] === 'route') {
      if (args[1] === 'status') {
        order.push('route:status')
        return JSON.stringify({
          recent: [{ id: 'r1', backend: 'orca', role: 'code', plan: ['codex'], result: 'codex pass' }],
        })
      }
      const role = args[2]
      const hasRefresh = args.includes('--refresh')
      order.push(`route:${role}:${hasRefresh ? 'refresh' : 'cached'}`)
      return JSON.stringify({ ...SAMPLE_SNAPSHOT, role, size: args[3] })
    }
    order.push(`swarm:${args[0]}`)
    if (args[0] === 'handoff') {
      return JSON.stringify({
        status: 'list',
        transfers: [{ key: 'abc123', at: 1797515993, agent: 'agy', model: 'gemini-4-neon', status: 'accepted', via: 'orca' }],
      })
    }
    if (args[0] === 'resume') {
      return JSON.stringify([{ key: 'cp123', at: 1797515969, agent: null, session: null }])
    }
    if (args[0] === 'insights') {
      return JSON.stringify({
        schema: 'conclave.insights/1',
        days: 30,
        counts: { tasks: 2, closed: 2 },
        failures: {},
        agents: [],
        decisions: [],
        tips: [],
      })
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })

  try {
    const host = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_local',
          branch: 'feat/panel',
          displayName: 'conclave-kit',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_local',
              kind: 'worktree',
              name: 'conclave-kit',
              path: cwd,
              branch: 'feat/panel',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
        'agents.list': {
          agents: [
            {
              terminalId: 'term_1',
              title: 'codex',
              agent: 'codex',
              state: 'working',
              stateStartedAt: 1797529000,
              sessionId: 'sess_1',
              task: { title: 'Refactor panel UI' },
            },
          ],
        },
      },
    })

    const w = await mountWorker(worker, { host })
    const res = await w.request('dashboard.load', { refresh: true })

    assert.equal(order[0], 'usage:--json')
    assert.equal(order[1], 'route:code:refresh')
    assert.ok(order.includes('route:review:cached'))
    assert.ok(order.includes('route:tests:cached'))
    assert.ok(order.includes('route:docs:cached'))
    assert.deepEqual(JSON.parse(JSON.stringify(res)), res)
    assert.equal(res.workspaceName, 'conclave-kit')
    assert.equal(res.workspaceBranch, 'feat/panel')
    assert.equal(res.liveAgents.length, 1)
    assert.equal(res.liveAgents[0].agent, 'codex')
    assert.equal(res.liveAgents[0].kind, 'terminal')
    assert.equal(res.liveAgents[0].taskTitle, 'Refactor panel UI')
    assert.deepEqual(
      res.matrix.map((m) => m.role),
      ['code', 'review', 'tests', 'docs'],
    )
    assert.equal(res.snapshot?.role, 'code')
    assert.equal(Object.prototype.hasOwnProperty.call(res, 'snapshotError'), false)
    assert.equal(res.usage?.providers.length, 2)
    assert.equal(res.handoffs.length, 1)
    assert.equal(res.checkpoints.length, 1)
    assert.equal(res.recentRoutes.length, 1)
    assert.equal(res.recentRoutes[0].id, 'r1')
    assert.deepEqual(res.otherAgents, [])
    assert.equal(res.insights?.counts.tasks, 2)
    await w.deactivate()
  } finally {
    setOrcaCliRunnerForTest(null)
    setSwarmRunnerForTest(null)
    setUsageRunnerForTest(null)
  }
})

test('dashboard.load degrades gracefully on partial failures and returns usage and liveAgents when unfocused', async () => {
  const cwd = process.cwd()
  setOrcaCliRunnerForTest(async () => JSON.stringify({ ok: true, result: { agents: [] } }))
  setUsageRunnerForTest(async () => JSON.stringify(SAMPLE_USAGE))
  setSwarmRunnerForTest(async (args) => {
    if (args[0] === 'route' && args[1] === 'recommend' && args[2] !== 'docs') {
      return JSON.stringify({ ...SAMPLE_SNAPSHOT, role: args[2], size: args[3] })
    }
    throw new Error('subcommand error')
  })

  try {
    const partialHost = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_local',
          branch: 'main',
          displayName: 'conclave-kit',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_local',
              kind: 'worktree',
              name: 'conclave-kit',
              path: cwd,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    })
    const wPartial = await mountWorker(worker, { host: partialHost })
    const rPartial = await wPartial.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(rPartial)), rPartial)
    assert.deepEqual(rPartial.liveAgents, [])
    assert.equal(rPartial.matrix.length, 4)
    assert.equal(rPartial.matrix[0].snapshot?.role, 'code')
    assert.equal(rPartial.matrix[3].snapshot, null)
    assert.match(rPartial.matrix[3].error ?? '', /subcommand error/)
    assert.equal(rPartial.snapshot?.project, 'conclave-kit')
    assert.equal(rPartial.usage?.providers.length, 2)
    assert.deepEqual(rPartial.handoffs, [])
    assert.deepEqual(rPartial.checkpoints, [])
    assert.deepEqual(rPartial.recentRoutes, [])
    assert.deepEqual(rPartial.otherAgents, [])
    assert.equal(rPartial.insights, null)
    await wPartial.deactivate()

    setSwarmRunnerForTest(async () => {
      throw new Error('all routes failed')
    })
    const wAllFail = await mountWorker(worker, { host: partialHost })
    const rAllFail = await wAllFail.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(rAllFail)), rAllFail)
    assert.equal(rAllFail.snapshot, null)
    assert.match(zh(rAllFail.snapshotError ?? ''), /all routes failed/)
    await wAllFail.deactivate()

    const noFocusHost = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': null,
        'agents.list': {
          agents: [
            {
              terminalId: 't_free',
              title: 'claude',
              agent: 'claude',
              state: 'waiting',
              stateStartedAt: 1797529100,
            },
          ],
        },
      },
    })
    const wNoFocus = await mountWorker(worker, { host: noFocusHost })
    const rNoFocus = await wNoFocus.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(rNoFocus)), rNoFocus)
    assert.equal(rNoFocus.snapshot, null)
    assert.deepEqual(rNoFocus.matrix, [])
    assert.match(zh(rNoFocus.snapshotError ?? ''), /沒有聚焦/)
    assert.equal(rNoFocus.usage?.providers.length, 2)
    assert.equal(rNoFocus.liveAgents.length, 1)
    assert.equal(rNoFocus.liveAgents[0].state, 'waiting')
    assert.equal(rNoFocus.liveAgents[0].kind, 'terminal')
    await wNoFocus.deactivate()
  } finally {
    setOrcaCliRunnerForTest(null)
    setSwarmRunnerForTest(null)
    setUsageRunnerForTest(null)
  }
})

test('dashboard.load enriches chat and terminal liveAgents with titles and kind from orca agent list', async () => {
  const cwd = process.cwd()
  setUsageRunnerForTest(async () => JSON.stringify(SAMPLE_USAGE))
  setSwarmRunnerForTest(async (args) => {
    if (args[0] === 'route' && args[1] === 'status') return JSON.stringify({ recent: [] })
    if (args[0] === 'route') return JSON.stringify({ ...SAMPLE_SNAPSHOT, role: args[2], size: args[3] })
    if (args[0] === 'handoff') return JSON.stringify({ status: 'list', transfers: [] })
    if (args[0] === 'resume') return JSON.stringify([])
    if (args[0] === 'insights') {
      return JSON.stringify({
        schema: 'conclave.insights/1',
        days: 30,
        counts: { tasks: 0 },
        failures: {},
        agents: [],
        decisions: [],
        tips: [],
      })
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  setOrcaCliRunnerForTest(async () =>
    JSON.stringify({
      ok: true,
      result: {
        agents: [
          {
            orcaSessionId: 'a4745ba0-ef79-4bf8-be6c-fc0718426c88',
            kind: 'chat',
            agent: 'antigravity',
            state: 'working',
            worktreeId: `repo_conclave::${cwd}`,
            workspace: 'main',
            repo: 'conclave-kit',
            paneKey: 'structured-agent-session-a4745ba0-ef79-4bf8-be6c-fc0718426c88:36a471d5-8d9e-48b9-aab9-87564b26f05c',
            title: 'Omniroute Compatibility With Orca And Swarm',
            lastAssistantMessage: '已更新規則',
            updatedAt: 1797557597571,
          },
          {
            orcaSessionId: 'b0c2dfc5-d660-483b-ba05-df5fe218a776',
            kind: 'chat',
            agent: 'antigravity',
            state: 'done',
            worktreeId: `repo_conclave::${cwd}`,
            workspace: 'main',
            repo: 'conclave-kit',
            paneKey: 'structured-agent-session-b0c2dfc5-d660-483b-ba05-df5fe218a776:f14e3002-331e-414f-af64-58b6b9c17e63',
            title: 'Project Handoff And Initialization',
            lastAssistantMessage: null,
            updatedAt: 1797516053660,
          },
          {
            orcaSessionId: 'db84a24f-d527-4e2d-b681-55d6953988c9',
            kind: 'chat',
            agent: 'antigravity',
            state: 'done',
            worktreeId: 'repo_other::/tmp/memefy-agent',
            workspace: 'main',
            repo: 'memefy-agent',
            paneKey: 'structured-agent-session-db84a24f:5f738aff',
            title: 'Other Repo Chat',
            lastAssistantMessage: '已完成 GitHub 推送',
            updatedAt: 1797516050500,
          },
          {
            orcaSessionId: null,
            kind: 'terminal',
            agent: 'copilot',
            state: 'done',
            worktreeId: `repo_conclave::${cwd}`,
            workspace: 'main',
            repo: 'conclave-kit',
            paneKey: 'b9012c1b:921af45b',
            title: null,
            lastAssistantMessage: null,
            updatedAt: 1797529582354,
          },
        ],
      },
    }),
  )

  try {
    const host = mockHost({
      capabilities: ['workspace:read', 'agent:read'],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_local',
          branch: 'main',
          displayName: 'main',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_local',
              kind: 'worktree',
              name: 'main',
              project: 'conclave-kit',
              path: cwd,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
        'agents.list': {
          agents: [
            {
              terminalId: null,
              title: null,
              agent: 'antigravity',
              state: 'working',
              stateStartedAt: 1797557597,
              sessionId: '36a471d5-8d9e-48b9-aab9-87564b26f05c',
            },
            {
              terminalId: null,
              title: null,
              agent: 'antigravity',
              state: 'done',
              stateStartedAt: 1797516050,
              sessionId: null,
            },
            {
              terminalId: 'term_c1',
              title: 'GitHub Copilot',
              agent: 'copilot',
              state: 'done',
              stateStartedAt: 1797529582,
            },
          ],
        },
      },
    })

    const w = await mountWorker(worker, { host })
    const res = await w.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(res)), res)
    assert.equal(res.liveAgents.length, 3)
    assert.equal(res.liveAgents[0].kind, 'chat')
    assert.equal(res.liveAgents[0].title, 'Omniroute Compatibility With Orca And Swarm')
    assert.equal(res.liveAgents[0].lastMessage, '已更新規則')
    assert.equal(res.liveAgents[1].kind, 'chat')
    assert.equal(res.liveAgents[1].title, 'Project Handoff And Initialization')
    assert.equal(res.liveAgents[2].kind, 'terminal')
    assert.equal(res.liveAgents[2].title, 'GitHub Copilot')
    assert.equal(res.otherAgents.length, 1)
    assert.equal(res.otherAgents[0].repo, 'memefy-agent')
    assert.equal(res.otherAgents[0].kind, 'chat')
    assert.equal(res.otherAgents[0].state, 'done')
    assert.equal(res.otherAgents[0].title, 'Other Repo Chat')
    assert.equal(res.otherAgents[0].lastMessage, '已完成 GitHub 推送')
    assert.equal(res.otherAgents[0].updatedAt, 1797516050500)
    await w.deactivate()

    setOrcaCliRunnerForTest(async () => {
      throw new Error('cli failed')
    })
    const wFallback = await mountWorker(worker, { host })
    const resFallback = await wFallback.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(resFallback)), resFallback)
    assert.equal(resFallback.liveAgents[0].kind, 'chat')
    assert.equal(resFallback.liveAgents[0].title, null)
    assert.equal(resFallback.liveAgents[0].lastMessage, null)
    assert.equal(resFallback.liveAgents[1].kind, 'chat')
    assert.equal(resFallback.liveAgents[2].kind, 'terminal')
    assert.equal(resFallback.liveAgents[2].title, 'GitHub Copilot')
    assert.deepEqual(resFallback.otherAgents, [])
    await wFallback.deactivate()
  } finally {
    setOrcaCliRunnerForTest(null)
    setSwarmRunnerForTest(null)
    setUsageRunnerForTest(null)
  }
})

const NOW_SEC = Math.floor(Date.now() / 1000)
const SAMPLE_HISTORY = {
  schema: 'agent-route.history/1',
  generatedAt: NOW_SEC,
  days: 30,
  records: [
    {
      id: 'aaaaaaaaaaaa',
      ts: NOW_SEC - 600,
      host: 'claude',
      role: 'code',
      size: 'large',
      project: 'conclave-kit',
      source: 'hook',
      plan: ['codex'],
      done: { actual: 'codex', qa: 'pass', review: 'claude', rework: false, dispatch: ['ctx_1'], at: NOW_SEC - 60 },
      fails: [{ agent: 'kilo', reason: 'quota', dispatch: 'ctx_0', at: NOW_SEC - 300 }],
      tokens: { host: null, dispatch: { ctx_1: { input: 36436, cached: 161095, output: 1247, total: 1, models: ['m'], source: 'codex' } } },
    },
    { id: 'bbbbbbbbbbbb', ts: NOW_SEC - 30, host: 'claude', role: 'docs', size: 'small', project: 'x', source: 'hook', plan: ['claude'], done: null, fails: [] },
    { id: 'bad', host: 'claude' },
  ],
  orca: { checked: true, error: null, dispatches: { ctx_1: { status: 'completed', worker: 'succeeded', task: 't1' } }, unlinked: ['ctx_9'] },
}

test('parseRouteHistory keeps valid records and rejects unknown schemas', () => {
  const h = parseRouteHistory(JSON.stringify(SAMPLE_HISTORY))
  assert.ok(h)
  assert.equal(h!.records.length, 2)
  assert.equal(h!.records[0].done?.actual, 'codex')
  assert.deepEqual(h!.records[0].done?.dispatch, ['ctx_1'])
  assert.equal(h!.records[0].fails[0].agent, 'kilo')
  assert.equal(h!.records[1].done, null)
  assert.equal(h!.records[0].tokens.dispatch.ctx_1?.total, 198778)
  assert.equal(h!.records[0].tokens.host, null)
  assert.deepEqual(h!.records[1].tokens, { host: null, dispatch: {} })
  assert.equal(h!.orcaChecked, true)
  assert.equal(h!.unlinkedDispatches, 1)
  assert.equal(h!.dispatches.ctx_1.status, 'completed')
  assert.equal(parseRouteHistory(JSON.stringify({ ...SAMPLE_HISTORY, schema: 'other' })), null)
  assert.equal(parseRouteHistory('not json'), null)
  const badQa = parseRouteHistory(
    JSON.stringify({ ...SAMPLE_HISTORY, records: [{ ...SAMPLE_HISTORY.records[0], done: { actual: 'codex', qa: 'great' } }] }),
  )
  assert.equal(badQa!.records[0].done, null)
})

test('dashboard.load attaches global route history, caches it and reports failures', async () => {
  const calls: string[][] = []
  setOrcaCliRunnerForTest(async () => JSON.stringify({ ok: true, result: { agents: [] } }))
  setUsageRunnerForTest(async () => JSON.stringify(SAMPLE_USAGE))
  setSwarmRunnerForTest(async () => {
    throw new Error('no swarm here')
  })
  setRouteRunnerForTest(async (args) => {
    calls.push(args)
    return JSON.stringify(SAMPLE_HISTORY)
  })
  const host = mockHost({ capabilities: ['workspace:read', 'agent:read'], results: { 'workspace.readContext': null } })
  try {
    const w = await mountWorker(worker, { host })
    const first = await w.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(first)), first)
    assert.equal(first.routeHistory?.records.length, 2)
    assert.deepEqual(calls[0], ['history', '--days', '30', '--verify'])
    await w.request('dashboard.load', {})
    assert.equal(calls.length, 1)
    await w.request('dashboard.load', { refresh: true })
    assert.equal(calls.length, 2)
    await w.deactivate()

    // A refresh that fails must not leave the old copy to be served afterwards.
    let failNext = false
    setRouteRunnerForTest(async (args) => {
      calls.push(args)
      if (failNext) {
        failNext = false
        throw new Error('refresh broke')
      }
      return JSON.stringify(SAMPLE_HISTORY)
    })
    const wStale = await mountWorker(worker, { host })
    await wStale.request('dashboard.load', {})
    const seeded = calls.length
    failNext = true
    const broken = await wStale.request('dashboard.load', { refresh: true })
    assert.equal(broken.routeHistory, null)
    const after = await wStale.request('dashboard.load', {})
    assert.equal(after.routeHistory?.records.length, 2)
    assert.equal(calls.length, seeded + 2) // failed refresh, then a fresh fetch instead of the old copy
    await wStale.deactivate()

    setRouteRunnerForTest(async () => {
      throw new Error('agent-route missing')
    })
    const wFail = await mountWorker(worker, { host })
    const failed = await wFail.request('dashboard.load', {})
    assert.equal(failed.routeHistory, null)
    assert.match(failed.routeHistoryError ?? '', /agent-route missing/)
    await wFail.deactivate()
  } finally {
    setOrcaCliRunnerForTest(null)
    setSwarmRunnerForTest(null)
    setUsageRunnerForTest(null)
    setRouteRunnerForTest(ROUTE_NOT_STUBBED)
  }
})

test('dashboard.load reports session budgets per codex/claude agent and survives failures', async () => {
  const cwd = process.cwd()
  const calls: string[][] = []
  setUsageRunnerForTest(async () => JSON.stringify(SAMPLE_USAGE))
  setOrcaCliRunnerForTest(async () => JSON.stringify({ ok: true, result: { agents: [] } }))
  setSwarmRunnerForTest(async (args) => {
    if (args[0] === 'route' && args[1] === 'status') return JSON.stringify({ recent: [] })
    if (args[0] === 'route') return JSON.stringify({ ...SAMPLE_SNAPSHOT, role: args[2], size: args[3] })
    if (args[0] === 'handoff') return JSON.stringify({ status: 'list', transfers: [] })
    if (args[0] === 'resume') return JSON.stringify([])
    if (args[0] === 'insights') {
      return JSON.stringify({ schema: 'conclave.insights/1', days: 30, counts: { tasks: 0 }, failures: {}, agents: [], decisions: [], tips: [] })
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  const row = (agent: string) => ({
    agent,
    cwd,
    tokens: 42_000_000,
    hours: 4.5,
    stage: 1,
    tokenSteps: [30_000_000, 60_000_000],
    hourSteps: [3, 6],
  })
  setBudgetRunnerForTest(async (args) => {
    calls.push(args)
    return JSON.stringify([row('codex'), { ...row('claude'), tokens: null, hours: null, stage: 0 }])
  })
  const host = mockHost({
    capabilities: ['workspace:read', 'agent:read'],
    results: {
      'workspace.readContext': { workspaceId: 'ws_local', branch: 'main', displayName: 'main', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws_local', kind: 'worktree', name: 'main', project: 'conclave-kit', path: cwd, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
      'agents.list': {
        agents: [
          { terminalId: null, title: null, agent: 'codex', state: 'working', stateStartedAt: 1797557597, sessionId: null },
          { terminalId: null, title: null, agent: 'codex', state: 'done', stateStartedAt: 1797516050, sessionId: null },
          { terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: 1797516050, sessionId: null },
          { terminalId: null, title: null, agent: 'antigravity', state: 'done', stateStartedAt: 1797516050, sessionId: null },
        ],
      },
    },
  })
  try {
    const w = await mountWorker(worker, { host })
    const res = await w.request('dashboard.load', {})
    assert.deepEqual(JSON.parse(JSON.stringify(res)), res)
    assert.equal(calls.length, 1)
    const asked = JSON.parse(calls[0][1])
    assert.deepEqual(asked, [{ agent: 'codex', cwd }, { agent: 'claude', cwd }]) // one per agent, antigravity skipped
    assert.equal(res.sessionBudgets?.codex?.tokens, 42_000_000)
    assert.equal(res.sessionBudgets?.codex?.stage, 1)
    assert.equal(res.sessionBudgets?.claude, undefined) // no matching log: no meter
    await w.deactivate()

    setBudgetRunnerForTest(async () => {
      throw new Error('session-budget missing')
    })
    const wFail = await mountWorker(worker, { host })
    const failed = await wFail.request('dashboard.load', {})
    assert.deepEqual(failed.sessionBudgets, {})
    assert.equal(failed.liveAgents.length, 4)
    await wFail.deactivate()
  } finally {
    setBudgetRunnerForTest(null)
    setOrcaCliRunnerForTest(null)
    setSwarmRunnerForTest(null)
    setUsageRunnerForTest(null)
  }
})

test('session.fresh opens a new chat of the same agent in the same workspace', async () => {
  const calls: string[][] = []
  const list = JSON.stringify({
    ok: true,
    result: {
      agents: [
        { orcaSessionId: 'chat-claude-0001', kind: 'chat', agent: 'claude', state: 'done', worktreeId: 'repo1::/tmp/proj' },
        { orcaSessionId: 'term-copilot-01', kind: 'terminal', agent: 'copilot', state: 'done', worktreeId: 'repo1::/tmp/proj' },
      ],
    },
  })
  setOrcaCliRunnerForTest(async (args) => {
    calls.push(args)
    return args[1] === 'list' ? list : JSON.stringify({ ok: true, result: {} })
  })
  try {
    const w = await mountWorker(worker, { host: mockHost({ capabilities: ['workspace:read', 'agent:read'] }) })
    assert.deepEqual(await w.request('session.fresh', { orcaSessionId: 'chat-claude-0001' }), { ok: true })
    assert.deepEqual(calls[1], [
      'agent', 'launch', '--agent', 'claude', '--surface', 'chat', '--worktree', 'id:repo1::/tmp/proj', '--prompt', worker.FRESH_CHAT_PROMPT, '--focus', '--json',
    ])
    calls.length = 0
    assert.deepEqual(await w.request('session.fresh', { orcaSessionId: 'term-copilot-01' }), {
      ok: false,
      error: 'worker.freshNotFound',
    })
    assert.deepEqual(await w.request('session.fresh', { orcaSessionId: 'x; rm -rf' }), {
      ok: false,
      error: 'worker.freshInvalid',
    })
    assert.equal(calls.some((c) => c[1] === 'launch'), false)
    await w.deactivate()
  } finally {
    setOrcaCliRunnerForTest(null)
  }
})
