// Run: node test.mjs. Feeds pennies.mjs made-up transcripts and checks the messages.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// prices.json: every rate pennies.mjs reads is a number, and none is negative.
const prices = JSON.parse(readFileSync(new URL('prices.json', import.meta.url), 'utf8'));
const numbers = (name, rates, keys) => keys.forEach((k) => assert.ok(typeof rates[k] === 'number' && rates[k] >= 0, `${name}.${k} is ${rates[k]}`));
for (const [model, p] of Object.entries({ ...prices.codex, ...prices.claude })) {
  numbers(model, p, ['input', 'cached', 'output', ...('cacheWrite' in p ? ['cacheWrite'] : [])]);
  if (p.long) numbers(`${model}.long`, p.long, ['above', 'input', 'cached', 'output', ...('cacheWrite' in p.long ? ['cacheWrite'] : [])]);
}

// The script runs from a copy next to its own price list, so it never downloads, and the
// workflow that updates prices.json can't break these tests. Real rates, as of 2026-11-07.
const dir = mkdtempSync(join(tmpdir(), 'pennies-'));
const fixed = join(dir, 'fixed'), script = join(fixed, 'pennies.mjs');
mkdirSync(fixed);
copyFileSync(new URL('pennies.mjs', import.meta.url), script);
writeFileSync(join(fixed, 'prices.json'), JSON.stringify({
  codex: {
    'gpt-5.5': { input: 5, cached: 0.5, output: 30, long: { above: 272000, input: 10, cached: 1, output: 45 } },
    'gpt-5.6-terra': { input: 2, cached: 0.2, cacheWrite: 2.5, output: 12, long: { above: 272000, input: 4, cached: 0.4, cacheWrite: 5, output: 18 } },
  },
  claude: {
    'claude-haiku-5-5': { input: 0.1, cached: 0.01, output: 0.5, long: { above: 100000, input: 0.5, cached: 0.05, output: 2.5 } },
    'claude-opus-5-5': { input: 4, cached: 0.2, output: 20 },
    'claude-sonnet-4-5': { input: 3, cached: 0.3, output: 15 },
  },
}));
const run = (hook, args = [script], env = {}) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, args, { env: { ...process.env, ...env } },
    (err, out) => (err ? reject(err) : resolve(out && JSON.parse(out).systemMessage)));
  child.stdin.end(JSON.stringify({ session_id: 's1', cwd: dir, hook_event_name: 'Stop', ...hook }));
});

// Codex
const usage = (input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens) => ({
  input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens,
  reasoning_output_tokens: 0, total_tokens: input_tokens + output_tokens,
});
const line = (type, payload) => JSON.stringify({ timestamp: '2026-10-22T10:00:00.000Z', type, payload });
const record = (turn_id, u) => line('token_usage_record', { turn_id, root_turn_id: turn_id, response_id: 'r', usage: u });

const codex = join(dir, 'rollout.jsonl');
writeFileSync(codex, [
  line('session_meta', { id: 's1' }),
  line('turn_context', { turn_id: 't1', model: 'gpt-5.5' }),
  record('t1', usage(10_000, 0, 0, 1_100)),            // $0.083
  record('t1', usage(20_000, 15_000, 0, 600)),         // $0.0505
  line('turn_context', { turn_id: 't2', model: 'gpt-5.6-terra' }),
  record('t2', usage(100_000, 60_000, 30_000, 2_100)), // $0.1322, with cache writes
  record('t2', usage(300_000, 280_000, 0, 1_000)),     // $0.21, long-context rates
  line('turn_context', { turn_id: 't3', model: 'gpt-9' }),
  record('t3', usage(1_000, 0, 0, 100)),               // no price
  '{"type":"token_usage_record","payload":{"turn_id":"t3","usage":{"input_tok', // half-written
].join('\n'));

assert.equal(await run({ turn_id: 't2', model: 'gpt-5.6-terra', transcript_path: codex }), '$0.342 this response · $0.476 session (without gpt-9) · 400K in (85% cached) · 3.1K out');
assert.equal(await run({ turn_id: 't3', model: 'gpt-9', transcript_path: codex }), 'no price for gpt-9 · $0.476 session (without gpt-9) · 1K in (0% cached) · 100 out');

// Installed on its own, the script downloads prices.json and keeps the copy for two hours.
// fetch is swapped before the script loads; the copy only has gpt-5.5, at `output` per 1M.
const app = join(dir, 'app'), copy = join(app, 'pennies-prices.json');
mkdirSync(app);
copyFileSync(script, join(app, 'pennies.mjs'));
const withFetch = (js) => ['--import', 'data:text/javascript,' + encodeURIComponent(`globalThis.fetch = async () => ${js}`), join(app, 'pennies.mjs')];
const online = (output) => withFetch(`new Response('${JSON.stringify({ codex: { 'gpt-5.5': { input: 0, cached: 0, output } }, claude: {} })}')`);
const offline = withFetch(`{ throw new Error('offline'); }`);
const t1 = { turn_id: 't1', transcript_path: codex };
const t1Cost = (usd) => `${usd} this response · ${usd} session (without gpt-5.6-terra, gpt-9) · 30K in (50% cached) · 1.7K out`;
const age = (hours) => { const t = new Date(Date.now() - hours * 36e5); utimesSync(copy, t, t); };
assert.match(await run(t1, offline), /failed: couldn't download prices from https:.* \(offline\)$/);
assert.equal(await run(t1, online(1000)), t1Cost('$1.70'));
age(1.5);
assert.equal(await run(t1, online(2000)), t1Cost('$1.70')); // under two hours old, so no download
age(2.5);
assert.equal(await run(t1, withFetch(`new Response('{}')`)), t1Cost('$1.70')); // not a price list: keeps the old copy...
assert.equal(await run(t1, online(2000)), t1Cost('$1.70'));                    // ...and tries again two hours later
age(2.5);
assert.equal(await run(t1, online(2000)), t1Cost('$3.40'));

// Claude Code
const claudeLine = (type, fields) => JSON.stringify({ timestamp: '2026-10-22T10:00:00.000Z', type, ...fields });
const answer = (id, model, stop_reason, input_tokens, cache_read_input_tokens, write5m, write1h, output_tokens, extra) => claudeLine('assistant', {
  message: { id, model, stop_reason, usage: {
    input_tokens, cache_read_input_tokens, cache_creation_input_tokens: write5m + write1h,
    cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h }, output_tokens, ...extra,
  } },
});

const claude = join(dir, 'session.jsonl');
writeFileSync(claude, [
  claudeLine('user', { promptId: 'p1' }),
  answer('m1', 'claude-sonnet-4-5-20250929', null, 2, 20_000, 0, 10_000, 8),         // written mid-stream
  answer('m1', 'claude-sonnet-4-5-20250929', 'tool_use', 2, 20_000, 0, 10_000, 300), // $0.0705, 1-hour cache write
  claudeLine('user', { promptId: 'p1' }),                                              // tool result
  answer('m2', 'claude-opus-5-5', 'end_turn', 2, 30_000, 1_000, 0, 500, { inference_geo: 'us' }), // $0.0231
  claudeLine('user', { promptId: 'p2' }),
  answer('m3', 'claude-haiku-5-5', 'tool_use', 20_000, 130_000, 0, 0, 100, { server_tool_use: { web_search_requests: 2 } }), // $0.0368, over 100K
  answer('x', '<synthetic>', 'end_turn', 0, 0, 0, 0, 0),
].join('\n') + '\n');

// Claude Code runs Stop before it writes the turn's last message.
const late = run({ prompt_id: 'p2', transcript_path: claude });
setTimeout(() => appendFileSync(claude, answer('m4', 'claude-opus-5-5', 'end_turn', 2, 40_000, 0, 0, 1_000, { speed: 'fast' })), 150); // $0.056
assert.equal(await late, '$0.093 this response · $0.186 session · 190K in (89% cached) · 1.1K out');
assert.equal(await run({ prompt_id: 'p1', transcript_path: claude }), '$0.094 this response · $0.186 session · 61K in (82% cached) · 800 out');

// Omarchy: its Claude record gives the plan windows, every transcript gives the spend.
const home = join(dir, 'home'), hour = 36e5, now = Date.now();
const usageDir = join(home, '.local/state/omarchy/agents/usage');
const projects = join(home, '.claude/projects');
mkdirSync(usageDir, { recursive: true });
mkdirSync(join(projects, 'p/s1/subagents'), { recursive: true });
const ago = (hours) => new Date(now - hours * hour).toISOString();
const at = (hours, line) => line.replace('2026-10-22T10:00:00.000Z', ago(hours));
const opus = (id, output_tokens) => answer(id, 'claude-opus-5-5', 'end_turn', 0, 0, 0, 0, output_tokens); // $20 per 1M out
writeFileSync(join(usageDir, 'claude.json'), JSON.stringify({ id: 'claude', tierLabel: 'Pro', updatedAt: ago(0.5), limits: [
  { label: 'Session (5-hour)', percent: 0.5, resetsAt: ago(-2) }, // started 3 hours ago
  { label: 'Weekly (7-day)', percent: 0.25, resetsAt: ago(-24) }, // started 6 days ago
] }));
writeFileSync(join(projects, 'p/s1.jsonl'), [
  at(2, opus('m1', 50_000)),    // $1.00
  at(4, opus('m2', 100_000)),   // $2.00, before the session
  at(0.2, opus('m4', 50_000)),  // $1.00, after Omarchy last checked
  at(192, opus('m5', 500_000)), // $10, before the week
].join('\n'));
writeFileSync(join(projects, 'p/s2.jsonl'), at(2, opus('m1', 50_000)));                     // resumed session repeating m1
writeFileSync(join(projects, 'p/s1/subagents/agent-a.jsonl'), at(1, opus('m3', 25_000))); // $0.50
await run({ transcript_path: join(projects, 'p/s1.jsonl') }, [script, '--omarchy'], { HOME: home, USERPROFILE: home, XDG_STATE_HOME: '', CLAUDE_CONFIG_DIR: '' }); // Windows reads USERPROFILE
const panel = JSON.parse(readFileSync(join(usageDir, 'pennies.json'), 'utf8'));
assert.deepEqual(panel.limits.map((l) => l.title), ['Session · $2.50 of ≈$3', 'Weekly · $4.50 of ≈$14']);

rmSync(dir, { recursive: true });
console.log('ok');
