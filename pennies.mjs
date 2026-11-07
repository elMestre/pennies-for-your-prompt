// pennies-for-your-prompt: Codex and Claude Code Stop hook that shows what each response cost.
// Reads the transcript the agent already keeps on disk. Its one network request fetches the
// price list, at most every two hours, and it writes nothing else except the Omarchy record that --omarchy asks for.
// SPDX-License-Identifier: MIT-0
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// USD per 1M tokens, from prices.json in this repo; README (Prices) explains the format.
// A prices.json next to this script is used as is. Otherwise the script keeps its own copy,
// pennies-prices.json, and downloads it again when it's two hours old. Only data, never code.
const PRICES_URL = 'https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/prices.json';
let prices;

async function loadPrices() {
  try { return JSON.parse(readFileSync(new URL('prices.json', import.meta.url), 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const copy = new URL('pennies-prices.json', import.meta.url);
  let text, age = Infinity;
  try { text = readFileSync(copy, 'utf8'); age = Date.now() - statSync(copy).mtimeMs; } catch {} // first run
  if (age < 2 * 36e5) return JSON.parse(text); // two hours
  try {
    const res = await fetch(PRICES_URL, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const latest = await res.text(), { codex, claude } = JSON.parse(latest);
    if (!codex || !claude) throw new Error('not a price list');
    text = latest;
  } catch (err) {
    if (!text) throw new Error(`couldn't download prices from ${PRICES_URL} (${err.message})`);
  }
  // Saved even when the download failed, so the old copy counts as fresh and the next try is two hours later.
  const tmp = new URL(`pennies-prices.json.${process.pid}`, import.meta.url); // renamed into place, so no run reads half a file
  try { writeFileSync(tmp, text); renameSync(tmp, copy); } catch {} // read-only folder: download again next time
  return JSON.parse(text);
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
function codexResponses(lines, hook) {
  const modelOf = new Map(); // turn_id -> model
  const responses = [];
  for (const line of lines) {
    if (!line.includes('"type":"turn_context"') && !line.includes('"type":"token_usage_record"')) continue;
    let item;
    try { item = JSON.parse(line); } catch { continue; } // a line Codex is still writing
    const p = item.payload;
    if (item.type === 'turn_context') {
      if (p.turn_id) modelOf.set(p.turn_id, p.model);
    } else if (item.type === 'token_usage_record') {
      const model = modelOf.get(p.turn_id) ?? hook.model, u = p.usage;
      responses.push({
        model, inTurn: p.turn_id === hook.turn_id, cost: prices.codex[model] && codexCost(prices.codex[model], u),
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

// --omarchy: prices the Claude plan windows (5-hour session, week) that Omarchy's Agents
// panel shows, and writes them as one more record for that panel. Only Claude Code on this
// machine counts, while the plan's percentages count every Claude app and device.
function writeOmarchy() {
  const dir = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'omarchy/agents/usage');
  let claude;
  try { claude = JSON.parse(readFileSync(join(dir, 'claude.json'), 'utf8')); } catch { return; } // no Omarchy, or no Claude record yet
  const now = Date.now(), checked = Date.parse(claude.updatedAt);
  const windows = (claude.limits ?? []).map((limit) => {
    const hours = { 'Session (5-hour)': 5, 'Weekly (7-day)': 168 }[limit.label];
    const reset = Date.parse(limit.resetsAt);
    // A window that already reset starts again with the next message, so count from the reset.
    return { limit, hours, live: reset > now, start: reset > now ? reset - hours * 36e5 : reset };
  });

  const from = Math.min(...windows.filter((w) => w.hours).map((w) => w.start));
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  const byId = new Map(); // resumed sessions repeat messages across transcripts; subagents have their own
  for (const name of readdirSync(projects, { recursive: true })) {
    const file = join(projects, name);
    if (!name.endsWith('.jsonl') || statSync(file).mtimeMs < from) continue;
    for (const r of claudeResponses(readFileSync(file, 'utf8').split('\n'), {})) byId.set(r.id, r);
  }

  const limits = windows.map(({ limit, hours, live, start }) => {
    if (!hours) return limit;
    let spent = 0, spentByCheck = 0;
    for (const r of byId.values()) {
      if (r.time < start || r.cost === undefined) continue;
      spent += r.cost;
      if (r.time <= checked) spentByCheck += r.cost;
    }
    // The percentage is as of claude.json's updatedAt, so extrapolate from what was spent by then.
    const full = live && limit.percent >= 0.05 ? spentByCheck / limit.percent : 0;
    return { ...limit, title: `${hours === 5 ? 'Session' : 'Weekly'} · ${usd(spent)}` + (full ? ` of ≈$${Math.round(full)}` : '') };
  });

  const record = {
    schemaVersion: 1, id: 'pennies', name: 'Claude Code $', ready: true, hasLocalStats: false,
    tierLabel: `${claude.tierLabel || 'Plan'} at API prices`, updatedAt: new Date(now).toISOString(), limits,
  };
  const tmp = join(dir, `.pennies.${process.pid}`); // renamed into place, so the panel never reads half a file
  writeFileSync(tmp, JSON.stringify(record));
  renameSync(tmp, join(dir, 'pennies.json'));
}

const usd = (x) => '$' + x.toFixed(x < 1 ? 3 : 2);
const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format;

try {
  const hook = JSON.parse(readFileSync(0, 'utf8'));
  if (!hook.transcript_path) process.exit(0);
  prices = await loadPrices();

  // Codex sends a turn_id, Claude Code a prompt_id. Rereads the whole transcript; fine up to tens of MB.
  const read = () => (hook.turn_id ? codexResponses : claudeResponses)(readFileSync(hook.transcript_path, 'utf8').split('\n'), hook);
  let responses = read();
  // Claude Code runs Stop just before the turn's last message reaches the transcript
  // (it writes every 100 ms), so wait up to a second for it.
  for (let i = 0; hook.prompt_id && !responses.findLast((r) => r.inTurn)?.done && i < 20; i++) {
    await sleep(50);
    responses = read();
  }
  if (process.argv[2] === '--omarchy') {
    writeOmarchy();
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
      unpriced.has(turn.model) ? `no price for ${turn.model}` : `${usd(turn.cost)} this response`,
      `${usd(session)} session` + (unpriced.size ? ` (without ${[...unpriced].join(', ')})` : ''),
      `${count(turn.input)} in (${cachedPct}% cached)`,
      `${count(turn.output)} out`,
    ].join(' · ');
  }
  if (msg) process.stdout.write(JSON.stringify({ systemMessage: msg }));
} catch (err) {
  process.stdout.write(JSON.stringify({ systemMessage: `pennies-for-your-prompt failed: ${err.message}` }));
}
