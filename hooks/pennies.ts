// pennies-for-your-prompt as a Claude Code mod: after each answer, what it cost. That's how
// much Claude Code's own cost counter, the one /cost totals, went up since the previous
// answer, so subagents (background ones too) and calls that never reach the transcript
// count, the lines add up to /cost, and no price list is needed.
// SPDX-License-Identifier: MIT-0
import type { Register } from 'claude-code'

const usd = (x: number) => '$' + x.toFixed(x < 1 ? 3 : 2)
const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format
const none = () => ({ input: 0, cached: 0, output: 0 })

export const register: Register = on => {
  let last: number | undefined // the session's cost at the previous answer
  let tokens = none() // since then, every turn's: the main loop's and its subagents'

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'pennies', description: 'What Codex, Claude Code and Antigravity cost today, this week and this month', immediate: true })
    return next(e)
  })

  // /pennies is the report of pennies.mjs, which comes with the mod, so it needs Node.js.
  on('command.run', { command: 'pennies' }, async $ => {
    try {
      const { exitCode, stdout, stderr } = await $.process.run(['node', `${$.plugin.root}/pennies.mjs`, '--report'], { timeoutMs: 60_000 })
      return { text: exitCode === 0 ? stdout.trimEnd() : stderr.trim() || `pennies.mjs --report failed with exit code ${exitCode}` }
    } catch {
      return { text: '/pennies needs Node.js 20 or later.' }
    }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined && last === undefined) last = (await $.session.usage()).cost?.usd
    return next(e)
  })

  // /clear and /resume carry on under another session: count from its first turn.
  on('session.end', ($, e, next) => {
    last = undefined
    tokens = none()
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.usage) {
      const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens } = e.usage
      tokens.input += input_tokens + cache_read_input_tokens + cache_creation_input_tokens
      tokens.cached += cache_read_input_tokens
      tokens.output += output_tokens
    }
    if (e.agentId !== undefined) return done // a subagent's answer goes back to its spawner untouched
    const now = (await $.session.usage()).cost?.usd
    const spent = now !== undefined && last !== undefined ? now - last : undefined
    const { input, cached, output } = tokens
    last = now
    tokens = none()
    if (spent === undefined) return done // no counter, or this module loaded mid-turn
    const line = `${usd(spent)} this response · ${usd(now!)} session · ${count(input)} in (${input ? Math.round((100 * cached) / input) : 0}% cached) · ${count(output)} out`
    // A text other than the answer shows beneath it; keep one another plugin left there.
    return { ...done, text: done.text === e.answer ? line : `${done.text}\n${line}` }
  })
}
