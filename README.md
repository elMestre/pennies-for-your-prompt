# pennies-for-your-prompt

[![Tests](https://github.com/elMestre/pennies-for-your-prompt/actions/workflows/test.yml/badge.svg)](https://github.com/elMestre/pennies-for-your-prompt/actions/workflows/test.yml)

A [Codex](https://github.com/openai/codex) plugin and [Claude Code](https://code.claude.com) mod that tell you what each response cost.

After every answer, you get a line like:

```
$0.342 this response · $0.476 session · 400K in (85% cached) · 3.1K out
```

These are estimates at API list prices: OpenAI's for Codex, Anthropic's for Claude Code. On a ChatGPT or Claude subscription you don't pay per token, so read them as "what this would have cost on the API".

**Status: v0.3, work in progress.** It rereads the whole transcript after every response.

## Install

The Codex plugin and the hooks need Node.js 20 or later. The Claude Code mod doesn't.

### Codex

Tested with Codex 0.167.0. In a terminal:

```sh
codex plugin marketplace add elMestre/pennies-for-your-prompt && codex plugin add pennies@pennies-for-your-prompt
```

The next time you start Codex, it says the new hook needs review: choose **Review hooks**, check that it runs `node "$PLUGIN_ROOT/pennies.mjs"`, and press `t` to trust it. Codex skips hooks you haven't trusted, and asks again after each update of the plugin. From then on, every answer ends with a line like:

```
↳ Hook · $0.342 this response · $0.476 session · 400K in (85% cached) · 3.1K out
```

#### The hook, without the plugin

You need a Codex release from September 2026 or later.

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

If you installed the hook below before, remove it from `~/.claude/settings.json` (the `Stop` hook whose command is `node "$HOME/.claude/pennies.mjs"`), or you'll get two lines. Then delete `~/.claude/pennies.mjs` and `~/.claude/pennies-prices.json`.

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

## Report

`/pennies` in Claude Code, with the mod, shows what Codex and Claude Code cost per model today, this week, last week, this month and last month, in local time, at the prices in `prices.json`:

```
At API list prices, in local time. Weeks start on Monday.

                   Today  This week  Last week  This month  Last month
Claude Code        $1.20      $3.20      $0.70       $3.40       $5.50
  claude-opus-5-5  $1.20      $3.20      $0.70       $3.40       $5.50
Codex              $0.08      $0.08          -       $0.08       $3.00
  gpt-5.5          $0.08      $0.08          -       $0.08       $3.00
Total              $1.28      $3.28      $0.70       $3.48       $8.50
```

From a terminal, it's `node pennies.mjs --report` with the script you installed:

```sh
node ~/.claude/pennies.mjs --report   # the Claude Code hook
node ~/.codex/pennies.mjs --report    # the Codex hook
node ~/.codex/plugins/cache/pennies-for-your-prompt/pennies/*/pennies.mjs --report   # the Codex plugin
```

On Windows (PowerShell), the Codex plugin's is:

```powershell
node (Resolve-Path "$HOME\.codex\plugins\cache\pennies-for-your-prompt\pennies\*\pennies.mjs") --report
```

Both need Node.js 20 or later. The report reads every Claude Code transcript and Codex session since the start of last month, subagents' included, and counts each response once, though resumed and forked sessions repeat some. It takes a second or two for hundreds of megabytes, and writes nothing.

Claude Code deletes transcripts after 30 days, so the report says when last month is incomplete; to keep them longer, raise `cleanupPeriodDays` in `~/.claude/settings.json`. Some calls of Claude Code never reach the transcript. When a session ends, though, Claude Code saves its own count, the one `/cost` totals, at the end of it, and the report scales that session's responses to match. So for ended sessions it agrees with `/cost`; a session still open is priced from its transcript alone.

## How it works

Codex and Claude Code write each session to a transcript file, including the token usage of every model response. When a response ends, they run this hook and pass it the transcript path and the id of the turn (Codex) or prompt (Claude Code). The script adds up that turn's usage, prices it, and hands back a message to display.

Claude Code runs the hook a moment before it writes the last message to the transcript, so the script waits for it: usually under a tenth of a second, a second at most.

No dependencies, and its only network request is the price download, at most every two hours (see [Prices](#prices)). Apart from that copy, it writes nothing. It's one file, so read it before you install it.

## Prices

Prices are in [`prices.json`](prices.json), in USD per million tokens: `codex` for Codex, `claude` for Claude Code. Each model has `input`, `cached` (cache reads) and `output`. Codex models may add `cacheWrite`; without it, cache writes cost the input price. `long` holds the rates for prompts over `above` input tokens, cache included. `priority` and `flex` hold OpenAI's rates for those tiers, each with its own `long` where there is one.

Codex's fast mode is OpenAI's priority tier. Codex records it, and flex, in the session, so those responses get their tier's rates. A tier OpenAI picks for a model by default isn't recorded, so it gets the standard rates. Not applied: the batch tier and the 12-hour cache-write rate (the 30-minute rate is used).

On top of that, Claude Code responses pay 1.25x the input price for 5-minute cache writes and 2x for 1-hour ones, 2x for fast mode, 1.1x for US-only inference, and $10 per 1K web searches.

### Staying up to date

The hook install saves the price list next to the script as `pennies-prices.json`; the Codex plugin keeps it in its data folder, `~/.codex/plugins/data/`, since Codex reviews a plugin's hook again when the plugin's files change. When that copy is two hours old, the script downloads `prices.json` from this repo again, so models released after you installed get a price too. It's a plain download from GitHub, like the install, and sends nothing from your sessions. Only data is downloaded, never code.

If a download fails, the script keeps the copy it has and tries again two hours later. With no copy yet, a plugin uses the price list it came with. Node doesn't go through proxies on its own, so behind one, the prices are the ones you installed: run the second install command of the hook again, or update the plugin, to refresh them.

### Missing prices

A model with no price shows `no price yet for <model>`, and the report leaves it out. Prices come from LiteLLM: a new model gets one here within two hours of LiteLLM adding it, and every install within two more, with nothing to do on your side. If it's been longer than a day, [open an issue](https://github.com/elMestre/pennies-for-your-prompt/issues) with the model's name.

### Updating prices.json

`update-prices.mjs` rebuilds `prices.json` from [LiteLLM's price list](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json): every OpenAI and Anthropic text model. A [workflow](.github/workflows/prices.yml) runs it every two hours, runs the tests, and pushes `prices.json` to `main` when a price changes. To try it by hand:

```sh
node update-prices.mjs
node test.mjs
git diff prices.json
```

A model LiteLLM doesn't have can go into `prices.json` by hand; the script keeps it until LiteLLM has it. Whatever reaches `main` is on every install within two hours, so a rate that moves more than 5x at once, likelier a mistake in LiteLLM than a new price, stops the script and the workflow fails instead; `node update-prices.mjs --accept` writes it anyway. LiteLLM's numbers matched every price this repo had taken from [OpenAI's](https://developers.openai.com/api/docs/pricing) and [Anthropic's](https://platform.claude.com/docs/en/about-claude/pricing) pricing pages in October 2026.

## Limitations

- The hooks don't count subagent work, since subagents keep their own transcripts. The Claude Code mod does.
- Some Claude Code calls never reach the transcript, such as the one WebFetch makes to read a page, so the hook's line comes out lower than `/cost`. Over 12 real sessions, the transcripts were 0 to 13% below `/cost`, 4% in all. The mod counts them, and the report makes up for them once a session ends.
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
