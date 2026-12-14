# Changelog

Versions follow [Semantic Versioning](https://semver.org).

## 1.0.0 - 2026-12-15

The first release for everyone: a plugin for each tool, installed in one line.

### Added

- A Claude Code mod: `/plugin install pennies --marketplace elMestre/pennies-for-your-prompt`. Its line comes from Claude Code's own cost counter, the one `/cost` totals, so subagents count, background ones too, as do the calls that never reach the transcript. It needs no price list.
- A Codex plugin: `codex plugin marketplace add elMestre/pennies-for-your-prompt && codex plugin add pennies@pennies-for-your-prompt`.
- An Antigravity plugin: `agy plugin install https://github.com/elMestre/pennies-for-your-prompt`. It prices Gemini, Claude and OpenAI models, long prompts included, and its line comes up under the final answer of each turn.
- `/pennies` and `--report`: what Codex, Claude Code and Antigravity cost per model today, this week, last week, this month and last month. Ended Claude Code sessions match `/cost`.
- Codex's fast mode (OpenAI's priority tier) and flex, at their own rates.
- Every OpenAI, Anthropic and Gemini text model, at LiteLLM's prices, in `prices.json`. Installs fetch it every two hours, and a workflow rebuilds it every two hours, but stops when a rate moves more than 5x at once.
- `--version`, and a note in the line when a newer release is out.

### Changed

- A model with no price says `no price yet` and links to what to do.

### Removed

- The Omarchy panel (`--omarchy`).

## 0.2.0 - 2026-10-23

- Claude Code support, as a Stop hook.
- `--omarchy`: prices the Claude plan's windows in Omarchy's Agents panel.

## 0.1.0 - 2026-10-22

- A Codex Stop hook that shows what each response cost.
