// Run: claude plugin test . (from the repo root)
import { expect, test } from 'claude-code/testing'

test("each answer costs what the session's counter went up by since the previous one", async ($, on) => {
  // These hooks stand for the engine: the cost counter, and the turn's own answer.
  let cost = 0.1
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits: [], cost: { usd: cost } } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  const usage = (model: string, input_tokens: number, cache_read_input_tokens: number, cache_creation_input_tokens: number, output_tokens: number) =>
    ({ model, input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens })
  const answer = (turnId: string, text: string, u: ReturnType<typeof usage>, agentId?: string) =>
    $.turn.complete({ answer: text, durationMs: 1, isAborted: false, turnId, reason: 'answer', usage: u, ...(agentId && { agentId }) })

  // The first answer launches a subagent in the background and ends.
  await $.turn.start({ text: 'refactor this', turnId: 't1' })
  cost = 0.2
  expect((await answer('t1', 'on it', usage('claude-opus-5-5', 2_000, 18_000, 0, 500))).text)
    .toBe('$0.100 this response · $0.200 session · 20K in (90% cached) · 500 out')

  // The subagent works between answers, and its report wakes the main loop again.
  await $.turn.start({ text: 'find the callers', turnId: 'a1', agentId: 'agent-1' })
  cost = 0.3
  expect((await answer('a1', 'three callers', usage('claude-haiku-5-5', 1_000, 9_000, 0, 100), 'agent-1')).text).toBe('three callers')
  await $.turn.start({ text: '', turnId: 't2' })
  cost = 0.442
  expect((await answer('t2', 'done', usage('claude-opus-5-5', 10, 380_000, 9_990, 3_000))).text)
    .toBe('$0.242 this response · $0.442 session · 400K in (97% cached) · 3.1K out')

  // After /clear, the next session counts from its own first turn.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  cost = 0
  await $.turn.start({ text: 'hi', turnId: 't3' })
  cost = 0.05
  expect((await answer('t3', 'hello', usage('claude-opus-5-5', 1_000, 0, 0, 10))).text)
    .toBe('$0.050 this response · $0.050 session · 1K in (0% cached) · 10 out')
})

test('/pennies shows the report of the pennies.mjs that comes with the mod', async ($, on) => {
  const ran: string[][] = []
  let hasNode = true
  on('command.register', () => ({ value: { command: 'pennies' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    if (!hasNode) throw new Error('node: not found')
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: 'the table\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const command = { command: 'pennies', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const
  expect((await $.command.run(command)).text).toBe('the table')
  expect(ran.map(([node, file, flag]) => [node, file?.endsWith('/pennies.mjs'), flag])).toEqual([['node', true, '--report']])

  hasNode = false
  expect((await $.command.run(command)).text).toBe('/pennies needs Node.js 20 or later.')
})
