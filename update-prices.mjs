// Run: node update-prices.mjs. Rebuilds prices.json from LiteLLM's price list: every OpenAI and
// Anthropic text model, at LiteLLM's prices. A model LiteLLM doesn't have keeps the prices it has.
// .github/workflows/prices.yml runs it every two hours and pushes prices.json when it changes.
import { readFileSync, writeFileSync } from 'node:fs';

const LITELLM = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const file = new URL('prices.json', import.meta.url);
const prices = JSON.parse(readFileSync(file, 'utf8'));
const res = await fetch(LITELLM);
if (!res.ok) throw new Error(`HTTP ${res.status} from ${LITELLM}`);
const litellm = await res.json();

// LiteLLM has USD per token. Claude's cache writes stay out: pennies.mjs prices them from input.
const perM = (usd) => (usd === undefined ? undefined : +(usd * 1e6).toPrecision(6));
for (const [model, e] of Object.entries(litellm)) {
  const section = { openai: 'codex', anthropic: 'claude' }[e.litellm_provider];
  if (!section || !['chat', 'responses'].includes(e.mode) || /[/:]/.test(model)) continue; // provider/model and ft:model are copies
  if (e.input_cost_per_token === undefined || e.output_cost_per_token === undefined) continue;
  const id = section === 'claude' ? model.replace(/-\d{8}$/, '') : model; // pennies.mjs reads Claude ids without the date
  if (id !== model && litellm[id]) continue;
  const rates = (suffix = '') => ({
    input: perM(e[`input_cost_per_token${suffix}`]),
    cached: perM(e[`cache_read_input_token_cost${suffix}`] ?? e[`input_cost_per_token${suffix}`]), // no cache discount
    cacheWrite: section === 'codex' ? perM(e[`cache_creation_input_token_cost${suffix}`]) : undefined,
    output: perM(e[`output_cost_per_token${suffix}`]),
  });
  const k = Object.keys(e).map((key) => key.match(/^input_cost_per_token_above_(\d+)k_tokens$/)?.[1]).find(Boolean);
  prices[section][id] = { ...rates(), long: k && { above: k * 1000, ...rates(`_above_${k}k_tokens`) } };
}

// One model per line, so a price change is a one-line diff. JSON.stringify leaves out undefined fields.
const lines = (models) => Object.keys(models).sort().map((m) => `    ${JSON.stringify(m)}: ${JSON.stringify(models[m]).replace(/[:,]/g, '$& ')}`).join(',\n');
writeFileSync(file, `{\n  "codex": {\n${lines(prices.codex)}\n  },\n  "claude": {\n${lines(prices.claude)}\n  }\n}\n`);
