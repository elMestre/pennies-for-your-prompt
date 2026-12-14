// pennies-for-your-prompt: Codex, Claude Code and Antigravity hook that shows what each response
// cost. Reads the transcript the agent already keeps on disk. Its one network request fetches the
// price list, at most every two hours, and the only file it writes is its copy of that list.
// SPDX-License-Identifier: MIT-0
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// USD per 1M tokens, from prices.json in this repo; README (Prices) explains the format.
// The script keeps a copy, pennies-prices.json, and downloads prices.json again when the copy
// is two hours old. Only data, never code. As a plugin it keeps the copy in the plugin's data
// folder, $PLUGIN_DATA, since Codex reviews a plugin's hooks again when its files change, and
// falls back to the prices.json the plugin ships when it has no copy and can't download one.
const PRICES_URL = 'https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/prices.json';
const MISSING = 'github.com/elMestre/pennies-for-your-prompt#missing-prices'; // what to do about a model with no price
const VERSION = '1.0.0'; // also in .claude-plugin/plugin.json, .codex-plugin/plugin.json, .antigravity-plugin/plugin.json and CHANGELOG.md
// prices.json names the latest release, so an install that never gets new code still hears of it.
const outdated = () => {
  const [a, b] = [prices.latest ?? VERSION, VERSION].map((v) => String(v).split('.').map(Number));
  const i = a.findIndex((n, j) => n !== b[j]);
  return i >= 0 && a[i] > b[i];
};
const here = fileURLToPath(new URL('.', import.meta.url));
let prices;

async function loadPrices({ save = true } = {}) {
  const folder = process.env.PLUGIN_DATA || here, copy = join(folder, 'pennies-prices.json');
  const bundled = () => { try { return JSON.parse(readFileSync(join(here, 'prices.json'), 'utf8')); } catch {} };
  const mergePrices = (previous, data) => {
    if (!previous) return data;
    return {
      ...data,
      codex: { ...previous.codex, ...data.codex },
      claude: { ...previous.claude, ...data.claude },
      ...(previous.gemini || data.gemini ? { gemini: { ...previous.gemini, ...data.gemini } } : {}),
    };
  };
  const mergeBundled = (data) => mergePrices(bundled(), data);
  let text, age = Infinity;
  try { text = readFileSync(copy, 'utf8'); age = Date.now() - statSync(copy).mtimeMs; } catch {} // first run
  if (age < 2 * 36e5) return mergeBundled(JSON.parse(text)); // two hours
  try {
    const res = await fetch(PRICES_URL, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const latest = await res.text(), data = JSON.parse(latest);
    if (!data?.codex || !data.claude) throw new Error('not a price list');
    let previous;
    try { previous = JSON.parse(text); } catch {} // missing or damaged copy
    text = previous ? JSON.stringify(mergePrices(previous, data)) : latest;
  } catch (err) {
    try { text ??= readFileSync(join(here, 'prices.json'), 'utf8'); } catch {} // the list a plugin ships
    if (!text) throw new Error(`couldn't download prices from ${PRICES_URL} (${err.message})`);
  }
  // Saved even when the download failed, so the old copy counts as fresh and the next try is two hours later.
  const tmp = `${copy}.${process.pid}`; // renamed into place, so no run reads half a file
  if (save) try { mkdirSync(folder, { recursive: true }); writeFileSync(tmp, text); renameSync(tmp, copy); } catch {} // read-only folder: download again next time
  return mergeBundled(JSON.parse(text));
}

// One Codex model response. input_tokens already includes cached reads and cache writes.
function codexCost(price, u) {
  const write = u.cache_write_input_tokens ?? 0;
  const fresh = u.input_tokens - u.cached_input_tokens - write;
  const p = u.input_tokens > price.long?.above ? price.long : price;
  return (fresh * p.input + u.cached_input_tokens * p.cached + write * (p.cacheWrite ?? p.input) + u.output_tokens * p.output) / 1e6;
}

// One Claude model response. Here input_tokens leaves out cache reads and writes.
// Fast mode costs 2x on every model that has it, US-only inference 1.1x, web searches $10 per 1K.
function claudeCost(price, u) {
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const write1h = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, write);
  const p = u.input_tokens + read + write > price.long?.above ? price.long : price;
  const tokens = u.input_tokens * p.input + read * p.cached + (write - write1h) * 1.25 * p.input + write1h * 2 * p.input + u.output_tokens * p.output;
  const premium = (u.speed === 'fast' ? 2 : 1) * (u.inference_geo === 'us' ? 1.1 : 1);
  return (premium * tokens) / 1e6 + (u.server_tool_use?.web_search_requests ?? 0) * 0.01;
}

// Codex: one token_usage_record line per response; the model comes from the turn's turn_context.
// Its settings events say when it runs in fast mode, OpenAI's priority tier, or in flex.
function codexResponses(lines, hook) {
  const modelOf = new Map(); // turn_id -> model
  const responses = [];
  let tier;
  for (const line of lines) {
    if (!line.includes('"type":"turn_context"') && !line.includes('"type":"token_usage_record"') && !line.includes('"type":"thread_settings_applied"')) continue;
    let item;
    try { item = JSON.parse(line); } catch { continue; } // a line Codex is still writing
    const p = item.payload;
    if (p.type === 'thread_settings_applied') {
      tier = { fast: 'priority', priority: 'priority', flex: 'flex' }[p.thread_settings?.service_tier];
    } else if (item.type === 'turn_context') {
      if (p.turn_id) modelOf.set(p.turn_id, p.model);
    } else if (item.type === 'token_usage_record') {
      const model = modelOf.get(p.turn_id) ?? hook.model, u = p.usage, price = prices.codex[model];
      responses.push({
        id: p.response_id, time: Date.parse(item.timestamp), model, inTurn: p.turn_id === hook.turn_id, cost: price && codexCost(price[tier] ?? price, u),
        input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens,
      });
    }
  }
  return responses;
}

// Claude Code: one line per content block, and the last one has the final usage.
// User lines carry the promptId; the assistant lines after them answer that prompt.
function claudeResponses(lines, hook) {
  const byId = new Map(); // message id -> { message, prompt }
  let prompt;
  for (const line of lines) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let item;
    try { item = JSON.parse(line); } catch { continue; } // a line Claude Code is still writing
    if (item.type === 'user') prompt = item.promptId ?? prompt;
    else if (item.type === 'assistant' && item.message?.usage && item.message.model !== '<synthetic>') {
      byId.set(item.message.id, { message: item.message, prompt, time: Date.parse(item.timestamp) });
    }
  }
  return [...byId.values()].map(({ message: m, prompt: p, time }) => {
    const model = m.model.replace(/-\d{8}$/, ''), u = m.usage; // claude-haiku-4-5-20251001
    const read = u.cache_read_input_tokens ?? 0;
    return {
      id: m.id, time, model, inTurn: p !== undefined && p === hook.prompt_id, cost: prices.claude[model] && claudeCost(prices.claude[model], u),
      input: u.input_tokens + read + (u.cache_creation_input_tokens ?? 0), cached: read, output: u.output_tokens,
      done: m.stop_reason != null && m.stop_reason !== 'tool_use',
    };
  });
}

// Antigravity runs Gemini (and sometimes Claude or OpenAI) models, often with an effort or tier
// suffix like -high, -xhigh or -tiered-high. Look up the raw id first, then without those suffixes.
function antigravityModel(raw) {
  if (!raw) return { model: undefined, price: undefined };
  const find = (m) => prices.gemini?.[m] ?? prices.claude?.[m] ?? prices.codex?.[m];
  if (find(raw)) return { model: raw, price: find(raw) };
  const clean = raw.replace(/-(?:tiered-)?(?:minimal|low|medium|high|xhigh|max|thinking)$/, '').replace(/-\d{8}$/, '');
  return { model: clean, price: find(clean) };
}

// One Antigravity model response. input_tokens leaves out cache_read_tokens.
function antigravityCost(price, fresh, cached, output) {
  const p = fresh + cached > price.long?.above ? price.long : price;
  return (fresh * p.input + cached * p.cached + output * p.output) / 1e6;
}

// Antigravity: one line per step in transcript.jsonl. USER_INPUT starts a turn; PLANNER_RESPONSE
// carries the model and token counts. A step can appear more than once as it finishes, so keep
// the last line for each step_index.
function antigravityResponses(lines, hook) {
  const steps = new Map(); // step_index -> item
  for (const line of lines) {
    if (!line.includes('"USER_INPUT"') && !line.includes('"PLANNER_RESPONSE"')) continue;
    let item;
    try { item = JSON.parse(line); } catch { continue; } // a line Antigravity is still writing
    if (item.step_index !== undefined) steps.set(item.step_index, item);
  }
  const ordered = [...steps.values()].sort((a, b) => a.step_index - b.step_index);
  let lastUser = -1;
  for (const s of ordered) if (s.type === 'USER_INPUT') lastUser = s.step_index;
  const responses = [];
  for (const s of ordered) {
    if (s.type !== 'PLANNER_RESPONSE' || s.input_tokens === undefined) continue;
    const { model, price } = antigravityModel(s.model ?? hook.modelName);
    const fresh = s.input_tokens ?? 0, cached = s.cache_read_tokens ?? 0, output = s.output_tokens ?? 0;
    const hasTools = s.tool_calls?.length > 0;
    responses.push({
      id: `${hook.conversationId ?? ''}:${s.step_index}`, step: s.step_index, time: Date.parse(s.created_at), model,
      inTurn: s.step_index > lastUser, cost: price && antigravityCost(price, fresh, cached, output),
      input: fresh + cached, cached, output, done: s.status === 'DONE' && !hasTools, hasTools,
    });
  }
  return responses;
}

// --report: what Antigravity, Codex and Claude Code cost per model today, this week (from Monday),
// last week, this month and last month, in local time, at the prices of the hook's line. Each
// response counts once, however many transcripts repeat it (resumed and forked sessions do), and
// subagents count: their transcripts sit in the same folders.
function report() {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const day = (month, date) => new Date(y, month, date).getTime(); // local midnight; day 0 is the month before's last
  const monday = d - ((now.getDay() + 6) % 7);
  const periods = [
    ['Today', day(m, d), Infinity], ['This week', day(m, monday), Infinity], ['Last week', day(m, monday - 7), day(m, monday)],
    ['This month', day(m, 1), Infinity], ['Last month', day(m - 1, 1), day(m, 1)],
  ];
  const from = Math.min(...periods.map(([, start]) => start));
  const date = (t) => new Date(t).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const geminiHome = process.env.GEMINI_HOME || join(homedir(), '.gemini');

  // A session of Claude Code that has ended keeps the cost /cost totals as its last line, a
  // cost-state. That one counts the calls that never reach the transcript too, so the session's
  // responses are scaled up to it. Subagents' transcripts sit in a folder named after the session.
  const sessions = new Map(); // tool and session -> { responses, saved }
  for (const [tool, folder, parse] of [
    ['Antigravity', join(geminiHome, 'antigravity-cli', 'brain'), antigravityResponses],
    ['Antigravity', join(geminiHome, 'antigravity', 'brain'), antigravityResponses],
    ['Antigravity', join(geminiHome, 'antigravity-ide', 'brain'), antigravityResponses],
    ['Claude Code', join(claudeHome, 'projects'), claudeResponses],
    ['Codex', join(codexHome, 'sessions'), codexResponses],
    ['Codex', join(codexHome, 'archived_sessions'), codexResponses],
  ]) {
    let names = [];
    try { names = readdirSync(folder, { recursive: true }); } catch {} // not installed
    for (const name of names) {
      const match = tool === 'Antigravity' ? /(?:^|[\\/])transcript\.jsonl$/.test(name) : name.endsWith('.jsonl');
      const file = join(folder, name);
      if (!match || statSync(file).mtimeMs < from) continue; // transcripts only grow
      const lines = readFileSync(file, 'utf8').split('\n'), key = `${tool} ${name.split(/[\\/]/).slice(0, 2).join('/').replace(/\.jsonl$/, '')}`;
      const session = sessions.get(key) ?? sessions.set(key, { responses: [] }).get(key);
      const ctx = tool === 'Antigravity' ? { conversationId: name.split(/[\\/]/)[0] } : {};
      session.responses.push(...parse(lines, ctx).map((r) => ({ ...r, tool })));
      const last = lines.findLast((l) => l.trim());
      if (last?.includes('"type":"cost-state"')) try { session.saved = JSON.parse(last).totalCostUSD; } catch {}
    }
  }
  const responses = new Map(); // tool and response id -> response
  for (const { responses: list, saved } of sessions.values()) {
    const priced = list.reduce((sum, r) => sum + (r.cost ?? 0), 0), scale = saved > priced && priced > 0 ? saved / priced : 1;
    for (const r of list) if (r.time >= from) responses.set(`${r.tool} ${r.id}`, { ...r, cost: r.cost && r.cost * scale });
  }

  const rows = new Map(), unpriced = new Map(); // tool -> model -> cost per period; model -> responses
  for (const { tool, model, time, cost } of responses.values()) {
    if (cost === undefined) { unpriced.set(model, (unpriced.get(model) ?? 0) + 1); continue; }
    const models = rows.get(tool) ?? rows.set(tool, new Map()).get(tool);
    const row = models.get(model) ?? models.set(model, periods.map(() => 0)).get(model);
    periods.forEach(([, start, end], i) => { if (time >= start && time < end) row[i] += cost; });
  }
  if (!rows.size && !unpriced.size) return `No Antigravity, Codex or Claude Code responses since ${date(from)}.`;

  const sum = (list) => periods.map((_, i) => list.reduce((s, row) => s + row[i], 0));
  const table = [['', ...periods.map(([name]) => name)]];
  for (const [tool, models] of [...rows].sort()) {
    table.push([tool, ...sum([...models.values()])]);
    for (const [model, row] of [...models].sort((a, b) => b[1].at(-1) + b[1][3] - a[1].at(-1) - a[1][3])) table.push([`  ${model}`, ...row]);
  }
  table.push(['Total', ...sum([...rows.values()].flatMap((models) => [...models.values()]))]);
  const cells = table.map((row) => row.map((c) => (typeof c === 'string' ? c : !c ? '-' : c < 0.01 ? '<$0.01' : '$' + c.toFixed(2))));
  const widths = cells[0].map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  const out = cells.map((row) => row.map((c, i) => (i ? c.padStart(widths[i]) : c.padEnd(widths[0]))).join('  ').trimEnd());

  const notes = [...unpriced].map(([model, n]) => `No price yet for ${model} (${n} response${n > 1 ? 's' : ''}), so it's left out: see ${MISSING}`);
  if (outdated()) notes.push(`pennies ${prices.latest} is out: see github.com/elMestre/pennies-for-your-prompt#updating`);
  let days = 30; // Claude Code deletes older transcripts
  try { days = JSON.parse(readFileSync(join(claudeHome, 'settings.json'), 'utf8')).cleanupPeriodDays ?? days; } catch {}
  const kept = Date.now() - days * 864e5, short = periods.filter(([, start]) => start < kept).map(([name]) => name);
  if (rows.has('Claude Code') && short.length) {
    notes.push(`Claude Code deletes transcripts after ${days} days, so ${short.join(' and ')} may lack Claude Code responses from before ${date(kept)}. To keep them longer, raise cleanupPeriodDays in Claude Code's settings.json.`);
  }
  return ['At API list prices, in local time. Weeks start on Monday.', '', ...out, ...(notes.length ? ['', ...notes] : [])].join('\n');
}

const usd = (x) => '$' + x.toFixed(x < 1 ? 3 : 2);
const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format;

if (process.argv[2] === '--version') {
  process.stdout.write(`pennies-for-your-prompt ${VERSION}\n`);
} else if (process.argv[2] === '--report') {
  try {
    prices = await loadPrices({ save: false }); // run by hand, maybe from inside a plugin's folder, which must stay as installed
    process.stdout.write(report() + '\n');
  } catch (err) {
    process.stderr.write(`pennies-for-your-prompt: ${err.message}\n`);
    process.exitCode = 1;
  }
} else {
  let isAntigravity = false;
  const emit = (text) => process.stdout.write(JSON.stringify(
    isAntigravity
      ? (text ? { injectSteps: [{ systemMessage: { systemMessage: '', metadata: { user_markdown: text } } }] } : {})
      : { systemMessage: text },
  ));
  try {
    const hook = JSON.parse(readFileSync(0, 'utf8'));
    isAntigravity = Boolean(hook.transcriptPath && !hook.transcript_path);
    const rawPath = hook.transcript_path ?? hook.transcriptPath;
    if (!rawPath || (isAntigravity && hook.rootConversationId && hook.rootConversationId !== hook.conversationId)) {
      if (isAntigravity) emit('');
      process.exit(0);
    }
    const transcriptPath = rawPath.startsWith('~/') ? join(homedir(), rawPath.slice(2)) : rawPath;
    prices = await loadPrices();

    // Codex sends a turn_id, Claude Code a prompt_id, Antigravity a camelCase transcriptPath.
    // Rereads the whole transcript; fine up to tens of MB.
    const parser = isAntigravity ? antigravityResponses : hook.turn_id ? codexResponses : claudeResponses;
    const read = () => parser(readFileSync(transcriptPath, 'utf8').split('\n'), hook);
    let responses = read();
    // Claude Code runs Stop just before the turn's last message reaches the transcript
    // (it writes every 100 ms), and Antigravity's PostInvocation may also race the flush,
    // so wait up to a second for it.
    if (hook.prompt_id) {
      for (let i = 0; !responses.findLast((r) => r.inTurn)?.done && i < 20; i++) {
        await sleep(50);
        responses = read();
      }
    } else if (isAntigravity && hook.initialNumSteps !== undefined) {
      for (let i = 0; !responses.some((r) => r.step >= hook.initialNumSteps && (r.done || r.hasTools)) && i < 20; i++) {
        await sleep(50);
        responses = read();
      }
    }
    // Antigravity's PostInvocation fires after every model call; only print on the final response.
    if (isAntigravity && !responses.findLast((r) => r.inTurn)?.done) {
      emit('');
      process.exit(0);
    }

    const unpriced = new Set();
    const turn = { found: false, model: undefined, cost: 0, input: 0, cached: 0, output: 0 };
    let session = 0;
    for (const r of responses) {
      if (r.cost === undefined) unpriced.add(r.model);
      session += r.cost ?? 0;
      if (!r.inTurn) continue;
      turn.found = true;
      turn.model = r.model;
      turn.cost += r.cost ?? 0;
      turn.input += r.input;
      turn.cached += r.cached;
      turn.output += r.output;
    }

    let msg;
    if (!responses.length) {
      msg = 'pennies-for-your-prompt: no token usage in this transcript' + (hook.turn_id ? ' (needs Codex from September 2026 or later)' : '');
    } else if (turn.found) {
      const cachedPct = turn.input ? Math.round((100 * turn.cached) / turn.input) : 0;
      msg = [
        unpriced.has(turn.model) ? `no price yet for ${turn.model}, see ${MISSING}` : `${usd(turn.cost)} this response`,
        `${usd(session)} session` + (unpriced.size ? ` (without ${[...unpriced].join(', ')})` : ''),
        `${count(turn.input)} in (${cachedPct}% cached)`,
        `${count(turn.output)} out`,
        ...(outdated() ? [`pennies ${prices.latest} is out`] : []),
      ].join(' · ');
    }
    if (msg || isAntigravity) emit(msg ?? '');
  } catch (err) {
    emit(`pennies-for-your-prompt failed: ${err.message}`);
  }
}
