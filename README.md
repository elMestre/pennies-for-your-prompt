# pennies-for-your-prompt

[![Tests](https://github.com/elMestre/pennies-for-your-prompt/actions/workflows/test.yml/badge.svg)](https://github.com/elMestre/pennies-for-your-prompt/actions/workflows/test.yml)

A [Codex](https://github.com/openai/codex) hook and [Claude Code](https://code.claude.com) mod that tell you what each response cost.

After every answer, you get a line like:

```
$0.342 this response · $0.476 session · 400K in (85% cached) · 3.1K out
```

These are estimates at API list prices: OpenAI's for Codex, Anthropic's for Claude Code. On a ChatGPT or Claude subscription you don't pay per token, so read them as "what this would have cost on the API".

**Status: v0.3, work in progress.** It rereads the whole transcript after every response.

## Install

The hooks need Node.js 20 or later. The Claude Code mod doesn't.

### Codex

You also need a Codex release from September 2026 or later.

1. Save `pennies.mjs` and the price list in your Codex folder.

   macOS / Linux:

   ```sh
   curl -fsSLo ~/.codex/pennies.mjs https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/pennies.mjs
   curl -fsSLo ~/.codex/pennies-prices.json https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/prices.json
   ```

   Windows (PowerShell):

   ```powershell
   iwr https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/pennies.mjs -OutFile "$HOME\.codex\pennies.mjs"
   iwr https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/prices.json -OutFile "$HOME\.codex\pennies-prices.json"
   ```

2. Add the hook to `~/.codex/hooks.json` (create the file if it doesn't exist, or merge into the one you have):

   ```json
   {
     "hooks": {
       "Stop": [
         {
           "hooks": [
             {
               "type": "command",
               "command": "node \"$HOME/.codex/pennies.mjs\"",
               "commandWindows": "node \"%USERPROFILE%\\.codex\\pennies.mjs\"",
               "timeout": 10
             }
           ]
         }
       ]
     }
   }
   ```

3. Start Codex, run `/hooks` and trust the new hook. Codex skips hooks you haven't trusted, and asks again if the hook changes.

If you set `CODEX_HOME`, use that folder instead of `~/.codex`.

### Claude Code

You need Claude Code 2.1.287 or later. At the prompt of a Claude Code session:

```
/plugin install pennies --marketplace elMestre/pennies-for-your-prompt
```

Answer `y` to add the marketplace, then pick the user scope. From then on, every answer ends with a line like:

```
pennies: $0.342 this response · $0.476 session · 400K in (85% cached) · 3.1K out
```

The cost comes from Claude Code's own counter, the one `/cost` totals: how much it went up since the previous answer. So subagents count, background ones too, and so do calls that never reach the transcript, and the lines add up to `/cost`. It needs no price list. The tokens are those of the turn and its subagents.

From a shell, Claude Code 2.1.292 or later: `claude plugin install pennies --marketplace elMestre/pennies-for-your-prompt`.

#### Coming from the hook

If you installed the hook below before, remove it from `~/.claude/settings.json` (the `Stop` hook whose command is `node "$HOME/.claude/pennies.mjs"`), or you'll get two lines. Then delete `~/.claude/pennies.mjs` and `~/.claude/pennies-prices.json`, unless the Omarchy panel hook still uses them.

#### The hook, without the mod

The hook prices the transcript with this repo's price list instead, so it leaves out subagents and calls that never reach the transcript.

1. Save `pennies.mjs` and the price list in your Claude folder.

   macOS / Linux:

   ```sh
   curl -fsSLo ~/.claude/pennies.mjs https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/pennies.mjs
   curl -fsSLo ~/.claude/pennies-prices.json https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/prices.json
   ```

   Windows (PowerShell):

   ```powershell
   iwr https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/pennies.mjs -OutFile "$HOME\.claude\pennies.mjs"
   iwr https://raw.githubusercontent.com/elMestre/pennies-for-your-prompt/main/prices.json -OutFile "$HOME\.claude\pennies-prices.json"
   ```

2. Add the hook to `~/.claude/settings.json` (merge it into the `hooks` you already have):

   ```json
   {
     "hooks": {
       "Stop": [
         {
           "hooks": [
             {
               "type": "command",
               "command": "node \"$HOME/.claude/pennies.mjs\"",
               "timeout": 10
             }
           ]
         }
       ]
     }
   }
   ```

   The same command works on Windows, where Claude Code runs hooks with Git Bash or PowerShell.

3. Start a new Claude Code session.

If you set `CLAUDE_CONFIG_DIR`, use that folder instead of `~/.claude`.

### Omarchy panel (optional)

On [Omarchy](https://omarchy.org), the Agents panel shows how much of your Claude plan's 5-hour session and week you have used. pennies can put a price on both, with the mod or with the hook. Save the two files of step 1 of the hook, then add this to the `Stop` hooks in `~/.claude/settings.json`:

```json
{
  "type": "command",
  "command": "node \"$HOME/.claude/pennies.mjs\" --omarchy",
  "async": true,
  "timeout": 30
}
```

It runs in the background after each response and writes `~/.local/state/omarchy/agents/usage/pennies.json`, which the panel shows as a "Claude Code $" tab: what each window has cost so far at API prices, and about what it would cost at 100%. The tab appears at the panel's next refresh (press `r` in the panel to see it now).

Only Claude Code on this machine counts, while the plan's percentages count every Claude app and device, so the 100% figure runs low if you also use claude.ai.

## How it works

Codex and Claude Code write each session to a transcript file, including the token usage of every model response. When a response ends, they run this hook and pass it the transcript path and the id of the turn (Codex) or prompt (Claude Code). The script adds up that turn's usage, prices it, and hands back a message to display.

Claude Code runs the hook a moment before it writes the last message to the transcript, so the script waits for it: usually under a tenth of a second, a second at most.

No dependencies, and its only network request is the price download, at most every two hours (see [Prices](#prices)). Apart from that copy, it writes nothing unless you turn on the Omarchy panel. It's one file, so read it before you install it.

## Prices

Prices are in [`prices.json`](prices.json), in USD per million tokens: `codex` for Codex, `claude` for Claude Code. Each model has `input`, `cached` (cache reads) and `output`. Codex models may add `cacheWrite`; without it, cache writes cost the input price. `long` holds the rates for prompts over `above` input tokens, cache included.

On top of that, Claude Code responses pay 1.25x the input price for 5-minute cache writes and 2x for 1-hour ones, 2x for fast mode, 1.1x for US-only inference, and $10 per 1K web searches. Not applied: OpenAI's priority, flex and batch tiers, and its 12-hour cache-write rate (the 30-minute rate is used).

### Staying up to date

The install saves the price list next to the script as `pennies-prices.json`. When that copy is two hours old, the script downloads `prices.json` from this repo again, so models released after you installed get a price too. It's a plain download from GitHub, like the install, and sends nothing from your sessions. Only data is downloaded, never code.

If a download fails, the script keeps the copy it has and tries again two hours later. Node doesn't go through proxies on its own, so behind one, run the second install command again to refresh the prices.

To set your own prices and never download anything, put a `prices.json` next to `pennies.mjs`. The script then uses that file as it is.

If your model is missing, you'll see `no price for <model>`. Prices come from LiteLLM, so it gets one within a few hours of LiteLLM adding it. To add it sooner, see below.

### Updating prices.json

`update-prices.mjs` rebuilds `prices.json` from [LiteLLM's price list](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json): every OpenAI and Anthropic text model. A [workflow](.github/workflows/prices.yml) runs it every two hours, runs the tests, and pushes `prices.json` to `main` when a price changes. To try it by hand:

```sh
node update-prices.mjs
node test.mjs
git diff prices.json
```

A model LiteLLM doesn't have can go into `prices.json` by hand; the script keeps it until LiteLLM has it. Whatever reaches `main` is on every install within two hours. LiteLLM's numbers matched every price this repo had taken from [OpenAI's](https://developers.openai.com/api/docs/pricing) and [Anthropic's](https://platform.claude.com/docs/en/about-claude/pricing) pricing pages in October 2026.

## Limitations

- The hooks don't count subagent work, since subagents keep their own transcripts. The Claude Code mod does.
- Some Claude Code calls never reach the transcript, such as the one WebFetch makes to read a page, so with the hook `/cost` can come out slightly higher. The mod counts them.
- The transcript formats are internal to Codex and Claude Code and may change between releases. The mod API is early access and may change too.

## Test

```sh
node test.mjs
claude plugin test .
```

The first tests the hooks, the second the Claude Code mod. GitHub runs `node test.mjs` on Linux, macOS and Windows, with Node 20 and 24, on every push.

## License

[MIT No Attribution](LICENSE): no credit needed. Claude Code wrote most of it, and it didn't ask for any either.

<img src="i-made-this.jpg" width="220" alt="Three-panel comic. One character holds out an object and says 'I made this'. The other asks 'You made this?', takes it, and says 'I made this'.">

<sub>Comic: [The Internet](https://nedroidcomics.tumblr.com/post/41879001445/the-internet) by Nedroid (Anthony Clark), 2013. Not covered by the license.</sub>

---

Not affiliated with or endorsed by OpenAI or Anthropic. Codex is a trademark of OpenAI; Claude is a trademark of Anthropic.
