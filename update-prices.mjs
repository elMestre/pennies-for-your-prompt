// Run: node update-prices.mjs [litellm.json] [--accept]. Rebuilds prices.json from LiteLLM's price
// list, or from that file: every OpenAI, Anthropic and Gemini text model, at LiteLLM's prices. A
// model LiteLLM doesn't have keeps the prices it has. .github/workflows/prices.yml runs it on a
// schedule and pushes prices.json when it changes.
// A rate that moves more than 5x at once is likelier a mistake in LiteLLM than a new price, and
// would reach every install within two hours, so the script then leaves prices.json as it is and
// fails; --accept writes it anyway.
import { readFileSync, writeFileSync } from 'node:fs';

const LITELLM = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const file = new URL('prices.json', import.meta.url);
const prices = JSON.parse(readFileSync(file, 'utf8')), before = structuredClone(prices);
prices.gemini ??= {};
const [source] = process.argv.slice(2).filter((arg) => arg !== '--accept');
let litellm;
if (source) litellm = JSON.parse(readFileSync(source, 'utf8'));
else {
  const res = await fetch(LITELLM);
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${LITELLM}`);
  litellm = await res.json();
}

// LiteLLM has USD per token. Claude's cache writes stay out: pennies.mjs prices them from input.
const perM = (usd) => (usd === undefined ? undefined : +(usd * 1e6).toPrecision(6));
for (const [model, e] of Object.entries(litellm)) {
  const section = { openai: 'codex', anthropic: 'claude', gemini: 'gemini', vertex_ai: 'gemini' }[e.litellm_provider];
  const bare = section === 'gemini' ? model.replace(/^(?:gemini|vertex_ai)\//, '') : model;
  if (!section || !['chat', 'responses'].includes(e.mode) || /[/:]/.test(bare)) continue; // provider/model and ft:model are copies
  if (section === 'gemini' && !bare.startsWith('gemini-')) continue;
  if (e.input_cost_per_token === undefined || e.output_cost_per_token === undefined) continue;
  const id = section === 'claude' ? bare.replace(/-\d{8}$/, '') : bare; // pennies.mjs reads Claude ids without the date
  if (id !== bare && litellm[id]) continue;
  if (section === 'gemini' && model !== `gemini/${bare}` && litellm[`gemini/${bare}`]) continue; // prefer gemini/<model> over unprefixed or vertex_ai copy
  const rates = (suffix = '') => ({
    input: perM(e[`input_cost_per_token${suffix}`]),
    cached: perM(e[`cache_read_input_token_cost${suffix}`] ?? e[`input_cost_per_token${suffix}`]), // no cache discount
    cacheWrite: section === 'codex' ? perM(e[`cache_creation_input_token_cost${suffix}`]) : undefined,
    output: perM(e[`output_cost_per_token${suffix}`]),
  });
  const k = Object.keys(e).map((key) => key.match(/^input_cost_per_token_above_(\d+)k_tokens$/)?.[1]).find(Boolean);
  const long = (tier = '') => k && e[`input_cost_per_token_above_${k}k_tokens${tier}`] !== undefined ? { above: k * 1000, ...rates(`_above_${k}k_tokens${tier}`) } : undefined;
  // OpenAI's priority tier (Codex's fast mode) and flex tier, which pennies.mjs uses when Codex records them.
  const tier = (name) => (section === 'codex' && e[`input_cost_per_token_${name}`] !== undefined ? { ...rates(`_${name}`), long: long(`_${name}`) } : undefined);
  prices[section][id] = { ...rates(), long: long(), priority: tier('priority'), flex: tier('flex') };
}

const jumps = [];
for (const section of ['codex', 'claude', 'gemini']) {
  for (const [model, was] of Object.entries(before[section] ?? {})) {
    const now = prices[section][model];
    for (const part of [[], ['long'], ['priority'], ['flex'], ['priority', 'long'], ['flex', 'long']]) {
      const a = part.reduce((r, key) => r?.[key], was), b = part.reduce((r, key) => r?.[key], now);
      for (const rate of ['input', 'cached', 'cacheWrite', 'output']) {
        if (a?.[rate] > 0 && b?.[rate] !== undefined && (b[rate] / a[rate] > 5 || a[rate] / b[rate] > 5)) jumps.push(`${[model, ...part, rate].join('.')}: ${a[rate]} -> ${b[rate]}`);
      }
    }
  }
}
if (jumps.length && !process.argv.includes('--accept')) {
  console.error(`Rates moved more than 5x, so prices.json stays as it was (--accept writes them anyway):\n${jumps.join('\n')}`);
  process.exit(1);
}

// One model per line, so a price change is a one-line diff. JSON.stringify leaves out undefined fields.
const lines = (models) => Object.keys(models).sort().map((m) => `    ${JSON.stringify(m)}: ${JSON.stringify(models[m]).replace(/[:,]/g, '$& ')}`).join(',\n');
// "latest" names the newest release of pennies.mjs, for the installs that never get new code.
const latest = prices.latest ? `  "latest": ${JSON.stringify(prices.latest)},\n` : '';
writeFileSync(file, `{\n${latest}  "codex": {\n${lines(prices.codex)}\n  },\n  "claude": {\n${lines(prices.claude)}\n  },\n  "gemini": {\n${lines(prices.gemini)}\n  }\n}\n`);
