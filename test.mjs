// Run: node test.mjs. Feeds pennies.mjs made-up transcripts and checks the messages.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// prices.json: every rate pennies.mjs reads is a number, and none is negative.
const prices = JSON.parse(readFileSync(new URL('prices.json', import.meta.url), 'utf8'));
const numbers = (name, rates, keys) => keys.forEach((k) => assert.ok(typeof rates[k] === 'number' && rates[k] >= 0, `${name}.${k} is ${rates[k]}`));
for (const [model, p] of Object.entries({ ...prices.codex, ...prices.claude, ...prices.gemini })) {
  numbers(model, p, ['input', 'cached', 'output', ...('cacheWrite' in p ? ['cacheWrite'] : [])]);
  for (const [name, rates] of [['long', p.long], ['priority', p.priority], ['flex', p.flex], ['priority.long', p.priority?.long], ['flex.long', p.flex?.long]]) {
    if (rates) numbers(`${model}.${name}`, rates, [...(name.endsWith('long') ? ['above'] : []), 'input', 'cached', 'output', ...('cacheWrite' in rates ? ['cacheWrite'] : [])]);
  }
}

// The script runs offline from a copy next to its own price list, so it falls back to that
// list and the workflow that updates prices.json can't break these tests. Real rates, as of
// 2026-11-07. fetch is swapped before the script loads.
const dir = mkdtempSync(join(tmpdir(), 'pennies-'));
const fixed = join(dir, 'fixed'), script = join(fixed, 'pennies.mjs');
mkdirSync(fixed);
copyFileSync(new URL('pennies.mjs', import.meta.url), script);
writeFileSync(join(fixed, 'prices.json'), JSON.stringify({
  codex: {
    'gpt-5.5': { input: 5, cached: 0.5, output: 30, long: { above: 272000, input: 10, cached: 1, output: 45 },
      priority: { input: 12.5, cached: 1.25, output: 75 }, flex: { input: 2.5, cached: 0.25, output: 15 } },
    'gpt-5.6-terra': { input: 2, cached: 0.2, cacheWrite: 2.5, output: 12, long: { above: 272000, input: 4, cached: 0.4, cacheWrite: 5, output: 18 } },
  },
  claude: {
    'claude-haiku-5-5': { input: 0.1, cached: 0.01, output: 0.5, long: { above: 100000, input: 0.5, cached: 0.05, output: 2.5 } },
    'claude-opus-5-5': { input: 4, cached: 0.2, output: 20 },
    'claude-sonnet-4-5': { input: 3, cached: 0.3, output: 15 },
  },
  gemini: {
    'gemini-3.1-pro-preview': { input: 2, cached: 0.2, output: 12, long: { above: 200000, input: 4, cached: 0.4, output: 18 } },
    'gemini-4-hydrogen': { input: 1.5, cached: 0.075, output: 7.5 },
    'gemini-4-neon': { input: 3, cached: 0.15, output: 15 },
  },
}));
const withFetch = (js, file = script) => ['--import', 'data:text/javascript,' + encodeURIComponent(`globalThis.fetch = async () => ${js}`), file];
const OFFLINE = `{ throw new Error('offline'); }`;
const run = (hook, args = withFetch(OFFLINE), env = {}) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, args, { env: { ...process.env, PLUGIN_DATA: '', ...env } },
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
assert.equal(await run({ turn_id: 't3', model: 'gpt-9', transcript_path: codex }), 'no price yet for gpt-9, see github.com/elMestre/pennies-for-your-prompt#missing-prices · $0.476 session (without gpt-9) · 1K in (0% cached) · 100 out');

// Codex's fast mode is OpenAI's priority tier; Codex records it, and flex, in its settings events.
const tiers = join(dir, 'tiers.jsonl');
const settings = (service_tier) => line('event_msg', { type: 'thread_settings_applied', thread_settings: { model: 'gpt-5.5', service_tier } });
writeFileSync(tiers, [
  line('turn_context', { turn_id: 't1', model: 'gpt-5.5' }),
  settings('fast'), record('t1', usage(10_000, 0, 0, 1_000)), // $0.20 at priority rates
  settings('flex'), record('t1', usage(10_000, 0, 0, 1_000)), // $0.04 at flex rates
  settings(), record('t1', usage(10_000, 0, 0, 1_000)),       // $0.08 at standard rates
].join('\n'));
assert.equal(await run({ turn_id: 't1', model: 'gpt-5.5', transcript_path: tiers }), '$0.320 this response · $0.320 session · 30K in (0% cached) · 3K out');

// Installed on its own, the script downloads prices.json and keeps the copy for two hours.
// The list it downloads only has gpt-5.5, at `output` per 1M.
const app = join(dir, 'app'), copy = join(app, 'pennies-prices.json');
mkdirSync(app);
copyFileSync(script, join(app, 'pennies.mjs'));
const list = (output) => JSON.stringify({ codex: { 'gpt-5.5': { input: 0, cached: 0, output } }, claude: {} });
const online = (output, file = join(app, 'pennies.mjs')) => withFetch(`new Response('${list(output)}')`, file);
const offline = withFetch(OFFLINE, join(app, 'pennies.mjs'));
const t1 = { turn_id: 't1', transcript_path: codex };
const t1Cost = (usd) => `${usd} this response · ${usd} session (without gpt-5.6-terra, gpt-9) · 30K in (50% cached) · 1.7K out`;
const age = (hours) => { const t = new Date(Date.now() - hours * 36e5); utimesSync(copy, t, t); };
assert.match(await run(t1, offline), /failed: couldn't download prices from https:.* \(offline\)$/);
assert.equal(await run(t1, online(1000)), t1Cost('$1.70'));
age(1.5);
assert.equal(await run(t1, online(2000)), t1Cost('$1.70')); // under two hours old, so no download
age(2.5);
assert.equal(await run(t1, withFetch(`new Response('{}')`, join(app, 'pennies.mjs'))), t1Cost('$1.70')); // not a price list: keeps the old copy...
assert.equal(await run(t1, online(2000)), t1Cost('$1.70'));                    // ...and tries again two hours later
// A refresh replaces each model it includes and keeps rates for omitted models.
const cached = JSON.parse(readFileSync(copy, 'utf8'));
cached.codex['gpt-cached-only'] = { input: 8, cached: 0.4, output: 40 };
cached.claude['claude-cached-only'] = { input: 4, cached: 0.2, output: 20 };
cached.gemini = { 'gemini-cached-only': { input: 3, cached: 0.15, output: 15 } };
writeFileSync(copy, JSON.stringify(cached));
age(2.5);
assert.equal(await run(t1, online(2000)), t1Cost('$3.40'));
cached.codex['gpt-5.5'].output = 2000;
assert.deepEqual(JSON.parse(readFileSync(copy, 'utf8')), cached);

// As a plugin, the copy goes to the plugin's data folder and the plugin's own files stay as
// they were. The prices.json it ships is only for when it has no copy and can't download one.
const plugin = join(dir, 'plugin'), pluginScript = join(plugin, 'pennies.mjs');
mkdirSync(plugin);
copyFileSync(script, pluginScript);
writeFileSync(join(plugin, 'prices.json'), list(1000));
assert.equal(await run(t1, online(2000, pluginScript), { PLUGIN_DATA: join(dir, 'data') }), t1Cost('$3.40'));
assert.ok(existsSync(join(dir, 'data', 'pennies-prices.json')));
assert.deepEqual(readdirSync(plugin).sort(), ['pennies.mjs', 'prices.json']);
assert.equal(await run(t1, withFetch(OFFLINE, pluginScript), { PLUGIN_DATA: join(dir, 'data2') }), t1Cost('$1.70'));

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

// Antigravity: PostInvocation fires after every model call and uses injectSteps/user_markdown.
const runAgy = (hook, args = withFetch(OFFLINE), env = {}) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, args, { env: { ...process.env, PLUGIN_DATA: '', ...env } },
    (err, out) => (err ? reject(err) : resolve(out && JSON.parse(out))));
  child.stdin.end(JSON.stringify({ conversationId: 'c1', rootConversationId: 'c1', cwd: dir, hookEventName: 'PostInvocation', ...hook }));
});
const agyStep = (step_index, type, fields = {}) => JSON.stringify({ step_index, type, status: 'DONE', created_at: '2026-10-22T10:00:00Z', ...fields });
const agy = join(dir, 'transcript.jsonl');
writeFileSync(agy, [
  agyStep(0, 'USER_INPUT', { source: 'USER_EXPLICIT', content: 'hi' }),
  agyStep(1, 'PLANNER_RESPONSE', { model: 'gemini-4-neon-high', input_tokens: 10_000, cache_read_tokens: 0, output_tokens: 1_000, tool_calls: [{ name: 'read_file' }] }), // $0.045
  agyStep(2, 'GENERIC', { content: 'file' }),
].join('\n') + '\n');
// Mid-turn (last step has tool_calls): emits {} and injects nothing.
assert.deepEqual(await runAgy({ transcriptPath: agy, initialNumSteps: 1 }), {});
// Subagent (rootConversationId !== conversationId): emits {} and injects nothing.
assert.deepEqual(await runAgy({ transcriptPath: agy, conversationId: 'sub1', rootConversationId: 'c1', initialNumSteps: 1 }), {});
// Late flush of the turn's final response: waits until step >= initialNumSteps appears.
const agyLate = runAgy({ transcriptPath: agy, initialNumSteps: 3 });
setTimeout(() => appendFileSync(agy, agyStep(3, 'PLANNER_RESPONSE', { model: 'gemini-4-neon-xhigh', input_tokens: 2_000, cache_read_tokens: 10_000, output_tokens: 500, content: 'done' }) + '\n'), 150); // $0.015
assert.deepEqual(await agyLate, {
  injectSteps: [{ systemMessage: { systemMessage: '', metadata: { user_markdown: '$0.060 this response · $0.060 session · 22K in (45% cached) · 1.5K out' } } }],
});
// Second turn: tiered suffix, Claude model in Antigravity, and long-context (>200K) rates.
appendFileSync(agy, [
  agyStep(4, 'USER_INPUT', { source: 'USER_EXPLICIT', content: 'next' }),
  agyStep(5, 'PLANNER_RESPONSE', { model: 'gemini-4-hydrogen-tiered-high', input_tokens: 10_000, cache_read_tokens: 100_000, output_tokens: 2_000, tool_calls: [{ name: 'run_command' }] }), // $0.0375
  agyStep(6, 'PLANNER_RESPONSE', { model: 'gemini-3.1-pro-preview-high', input_tokens: 50_000, cache_read_tokens: 200_000, output_tokens: 1_000, tool_calls: [{ name: 'read_file' }] }), // $0.298 (>200K)
  agyStep(7, 'PLANNER_RESPONSE', { model: 'claude-opus-5-5-high', input_tokens: 5_000, cache_read_tokens: 10_000, output_tokens: 500, content: 'all set' }), // $0.032
].join('\n') + '\n');
assert.equal((await runAgy({ transcriptPath: agy, initialNumSteps: 7 })).injectSteps[0].systemMessage.metadata.user_markdown,
  '$0.367 this response · $0.427 session · 375K in (83% cached) · 3.5K out');

// Versions: --version, all plugin manifests and the changelog's newest entry agree. When
// prices.json names a newer release, the line says so; installs by hand never get new code.
const version = await new Promise((resolve) => execFile(process.execPath, [script, '--version'], (err, out) => resolve(out.trim().split(' ')[1])));
for (const manifest of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.antigravity-plugin/plugin.json']) {
  assert.equal(JSON.parse(readFileSync(new URL(manifest, import.meta.url), 'utf8')).version, version, manifest);
}
assert.equal(readFileSync(new URL('CHANGELOG.md', import.meta.url), 'utf8').match(/^## (\d+\.\d+\.\d+)/m)[1], version);
const latest = (release) => {
  const folder = join(dir, `latest-${release}`);
  mkdirSync(folder);
  copyFileSync(script, join(folder, 'pennies.mjs'));
  writeFileSync(join(folder, 'prices.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(fixed, 'prices.json'), 'utf8')), latest: release }));
  return withFetch(OFFLINE, join(folder, 'pennies.mjs'));
};
const t2 = { turn_id: 't2', model: 'gpt-5.6-terra', transcript_path: codex }, t2Line = '$0.342 this response · $0.476 session (without gpt-9) · 400K in (85% cached) · 3.1K out';
const next = version.replace(/\d+$/, (patch) => +patch + 1);
assert.equal(await run(t2, latest(next)), `${t2Line} · pennies ${next} is out`);
assert.equal(await run(t2, latest('0.9.9')), t2Line);

// --report: every transcript of both tools, subagents included, each response once, in local
// time. The clock is fixed at Saturday 7 November 2026, 14:00 in Madrid.
const rep = join(dir, 'rep'), repScript = join(rep, 'pennies.mjs'); // a fresh copy, to see that the report writes nothing
mkdirSync(rep);
copyFileSync(script, repScript);
copyFileSync(join(fixed, 'prices.json'), join(rep, 'prices.json'));
const report = (env) => new Promise((resolve, reject) => execFile(process.execPath, [
  '--import', 'data:text/javascript,' + encodeURIComponent(`const D = Date, t = new D('2026-11-07T14:00:00+01:00').getTime();
    globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } };
    globalThis.fetch = async () => ${OFFLINE};`),
  repScript, '--report',
], { env: { ...process.env, TZ: 'Europe/Madrid', PLUGIN_DATA: '', ...env } }, (err, out) => (err ? reject(err) : resolve(out))));
const homes = join(dir, 'homes'), projects = join(homes, 'claude/projects'), sessions = join(homes, 'codex/sessions/2026/11/07');
const agyLogs = join(homes, 'gemini/antigravity-cli/brain/conv-1/.system_generated/logs');
for (const folder of [join(projects, 'p/s1/subagents'), sessions, join(homes, 'codex/archived_sessions'), agyLogs]) mkdirSync(folder, { recursive: true });
const when = (local, text) => text.replace('2026-10-22T10:00:00.000Z', new Date(local).toISOString());
const opus = (id, local, output_tokens, model = 'claude-opus-5-5') => when(local, answer(id, model, 'end_turn', 0, 0, 0, 0, output_tokens)); // $20 per 1M out
writeFileSync(join(projects, 'p/s1.jsonl'), [
  opus('m1', '2026-11-07T10:00+01:00', 50_000),       // $1.00 today
  opus('m2', '2026-11-03T09:00+01:00', 100_000),      // $2.00 this week
  opus('m3', '2026-10-30T09:00+01:00', 25_000),       // $0.50 last week, last month
  opus('m4', '2026-10-10T09:00+02:00', 250_000),      // $5.00 last month
  opus('m7', '2026-11-07T00:30+01:00', 5_000),        // $0.10 today, though still yesterday in UTC
  opus('m8', '2026-11-01T12:00+01:00', 10_000),       // $0.20 on Sunday: last week, this month
  opus('m5', '2026-09-20T09:00+02:00', 500_000),      // before the report
  opus('x1', '2026-11-07T11:00+01:00', 10, 'claude-x'), // no price
].join('\n'));
writeFileSync(join(projects, 'p/s2.jsonl'), opus('m1', '2026-11-07T10:00+01:00', 50_000));                  // a resumed session repeats m1
writeFileSync(join(projects, 'p/s3.jsonl'), [ // an ended session: its cost-state counts calls the transcript doesn't have
  opus('m9', '2026-11-07T12:00+01:00', 100_000), // $2.00 here, $2.50 by Claude Code's own count
  JSON.stringify({ type: 'cost-state', sessionId: 's3', totalCostUSD: 2.5 }),
].join('\n') + '\n');
writeFileSync(join(projects, 'p/s1/subagents/agent-a.jsonl'), opus('m6', '2026-11-07T11:30+01:00', 5_000)); // $0.10 today
const rollout = (turn_id, local, response_id, u) => [line('turn_context', { turn_id, model: 'gpt-5.5' }),
  when(local, line('token_usage_record', { turn_id, response_id, usage: u }))].join('\n');
writeFileSync(join(sessions, 'rollout-a.jsonl'), rollout('t1', '2026-11-07T09:00+01:00', 'r1', usage(10_000, 0, 0, 1_000))); // $0.08 today
writeFileSync(join(sessions, 'rollout-b.jsonl'), rollout('t1', '2026-11-07T09:00+01:00', 'r1', usage(10_000, 0, 0, 1_000))); // a fork repeats r1
writeFileSync(join(homes, 'codex/archived_sessions/rollout-c.jsonl'), rollout('t2', '2026-10-15T09:00+02:00', 'r2', usage(0, 0, 0, 100_000))); // $3.00 last month
const agyTranscript = [
  agyStep(0, 'USER_INPUT', { created_at: new Date('2026-11-07T08:00+01:00').toISOString() }),
  agyStep(1, 'PLANNER_RESPONSE', { created_at: new Date('2026-11-07T08:00+01:00').toISOString(), model: 'gemini-4-neon-high', input_tokens: 0, cache_read_tokens: 0, output_tokens: 100_000 }), // $1.50 today
].join('\n');
writeFileSync(join(agyLogs, 'transcript.jsonl'), agyTranscript);
writeFileSync(join(agyLogs, 'transcript_full.jsonl'), agyTranscript); // ignored so responses aren't doubled
const table = (await report({ CLAUDE_CONFIG_DIR: join(homes, 'claude'), CODEX_HOME: join(homes, 'codex'), GEMINI_HOME: join(homes, 'gemini') })).split('\n');
assert.deepEqual(table.map((row) => row.trim().split(/\s{2,}/)), [
  ['At API list prices, in local time. Weeks start on Monday.'], [''],
  ['Today', 'This week', 'Last week', 'This month', 'Last month'],
  ['Antigravity', '$1.50', '$1.50', '-', '$1.50', '-'],
  ['gemini-4-neon', '$1.50', '$1.50', '-', '$1.50', '-'],
  ['Claude Code', '$3.70', '$5.70', '$0.70', '$5.90', '$5.50'],
  ['claude-opus-5-5', '$3.70', '$5.70', '$0.70', '$5.90', '$5.50'],
  ['Codex', '$0.08', '$0.08', '-', '$0.08', '$3.00'],
  ['gpt-5.5', '$0.08', '$0.08', '-', '$0.08', '$3.00'],
  ['Total', '$5.28', '$7.28', '$0.70', '$7.48', '$8.50'],
  [''],
  ["No price yet for claude-x (1 response), so it's left out: see github.com/elMestre/pennies-for-your-prompt#missing-prices"],
  ["Claude Code deletes transcripts after 30 days, so Last month may lack Claude Code responses from before Oct 8, 2026. To keep them longer, raise cleanupPeriodDays in Claude Code's settings.json."],
  [''],
]);
assert.equal(new Set(table.slice(2, 10).map((row) => row.length)).size, 1); // the columns line up
assert.deepEqual(readdirSync(rep).sort(), ['pennies.mjs', 'prices.json']);

// update-prices.mjs, here with LiteLLM's list from a file: it rebuilds each model's entry, priority
// and flex rates included, and won't write a rate that moves more than 5x unless told to.
const up = join(dir, 'update'), upScript = join(up, 'update-prices.mjs');
mkdirSync(up);
copyFileSync(new URL('update-prices.mjs', import.meta.url), upScript);
writeFileSync(join(up, 'prices.json'), JSON.stringify({ latest: '1.2.3', codex: { 'gpt-x': { input: 1, cached: 0.1, output: 8 } }, claude: {} }));
const update = (input, ...flags) => {
  writeFileSync(join(up, 'litellm.json'), JSON.stringify({
    'gpt-x': {
      litellm_provider: 'openai', mode: 'responses', input_cost_per_token: input / 1e6, cache_read_input_token_cost: 1e-7, output_cost_per_token: 8e-6,
      input_cost_per_token_priority: (2 * input) / 1e6, cache_read_input_token_cost_priority: 2e-7, output_cost_per_token_priority: 16e-6,
    },
    'gemini/gemini-4-neon': {
      litellm_provider: 'gemini', mode: 'chat', input_cost_per_token: 3e-6, cache_read_input_token_cost: 1.5e-7, output_cost_per_token: 1.5e-5,
    },
  }));
  return new Promise((resolve) => execFile(process.execPath, [upScript, join(up, 'litellm.json'), ...flags],
    (err, out, stderr) => {
      const p = JSON.parse(readFileSync(join(up, 'prices.json'), 'utf8'));
      resolve({ err: err && stderr, gptX: p.codex['gpt-x'], gemini: p.gemini['gemini-4-neon'] });
    }));
};
assert.deepEqual(await update(2), {
  err: null,
  gptX: { input: 2, cached: 0.1, output: 8, priority: { input: 4, cached: 0.2, output: 16 } },
  gemini: { input: 3, cached: 0.15, output: 15 },
});
assert.equal(JSON.parse(readFileSync(join(up, 'prices.json'), 'utf8')).latest, '1.2.3'); // it keeps the release it names
const jump = await update(20);
assert.match(jump.err, /moved more than 5x.*\ngpt-x\.input: 2 -> 20\ngpt-x\.priority\.input: 4 -> 40\n$/s);
assert.equal(jump.gptX.input, 2);
assert.equal((await update(20, '--accept')).gptX.input, 20);

rmSync(dir, { recursive: true });
console.log('ok');
