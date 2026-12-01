# delegate-opencode

An [agent skill](https://agentskills.io) that lets your expensive coding agent hand the typing to a cheap one.

Your agent (Claude Code, Codex or Cursor) plans the work and reviews the result. [OpenCode](https://opencode.ai) workers, running free or low-cost OpenCode Go models, write the code.

```
you ──> your agent ──> spec ──> oc.mjs ──> OpenCode worker (free or budget model)
              ^                                     │
              └──────── git diff, tests <───────────┘
```

## Why a script sits in the middle

Telling an agent to "use a cheap model" goes wrong quietly. A model that was free last week gets a price. A paid one eats the monthly allowance that every other paid model shares. A hardcoded model name keeps working long after it stopped being a good idea.

Work is split by difficulty. Easy work (boilerplate, docs, simple tests, exploring code, reviews) goes to free models. Medium and hard coding work goes to the budget tier. Design decisions and security-sensitive code stay with your agent, which also reviews every diff.

The agent picks the tier, but never names a model. `oc.mjs` decides at run time:

| Tier | What qualifies | Order |
|---|---|---|
| free (default) | every listed price is 0 right now | DeepSWE 1.1 score from LLM Stats, if you add a key |
| budget (`--budget`) | paid, not flagged for training, LLM Stats coding rating within 90% of the best, and at most 2% of the monthly allowance per 1M tokens | cheapest first |

- A model that stops being free drops out of the free tier on the next run.
- A model that gets expensive drops out of the budget tier.
- Budget runs are refused once the 5-hour, weekly or monthly meter reaches 80%. If usage cannot be read, they are refused too.
- A failed run is retried on the next model in the same tier. It never moves from free to paid by itself.

## Requirements

- Node.js 20 or newer
- OpenCode **V2**: `npm i -g @opencode/cli`
- An OpenCode Go subscription, connected in OpenCode
- An agent that reads `SKILL.md` skills

## Install

### Let your agent do it

Paste this into your coding agent:

```
Install the delegate-opencode skill by following
https://raw.githubusercontent.com/S7NX/delegate-opencode/main/INSTALL.md
```

### By hand

```sh
git clone https://github.com/S7NX/delegate-opencode
cd delegate-opencode
node install.mjs --dry-run
node install.mjs
```

The installer picks folders based on what it finds in your home directory. To choose yourself, pass `--target claude`, `--target agents` or `--target all`.

| Agent | Skill folder | Target |
|---|---|---|
| Claude Code | `~/.claude/skills` | `claude` |
| Codex CLI | `~/.agents/skills` | `agents` |
| Cursor | `~/.agents/skills` | `agents` |

It also adds a restricted worker agent at `~/.config/opencode/agents/oc-worker.md`. It does not overwrite files you have changed unless you pass `--force`, and then it keeps a `.bak` copy.

Start a new agent session afterwards.

The folders above come from each tool's documentation. Day-to-day use has been on Windows with Claude Code; if something breaks elsewhere, please open an issue.

## Keys (optional)

Free workers run without any key. Add keys to `~/.config/opencode/delegate-opencode.env` yourself:

| Variable | What it is | What it unlocks |
|---|---|---|
| `OC_USAGE_KEY` | OpenCode Go read-only key | `usage` and `--budget` |
| `OC_BENCH_KEY` | [LLM Stats](https://llm-stats.com) API key | model ranking and `--budget` |

Without `OC_BENCH_KEY`, free models are used in alphabetical order. Rankings are cached for 24 hours to stay inside the free API quota.

## Use

Ask for work as you normally would:

> Add pagination to the users endpoint and cover it with tests.

> Review my uncommitted changes.

If the agent does the work itself, say "use the delegate-opencode skill". To make delegation the default, copy the block in [rules.md](rules.md) into your agent's global instructions file.

You can run the script directly too. Replace the path with wherever the skill was installed.

```sh
node ~/.claude/skills/delegate-opencode/oc.mjs list
node ~/.claude/skills/delegate-opencode/oc.mjs usage
node ~/.claude/skills/delegate-opencode/oc.mjs run -- --title "Fix typo" "Fix the typo in README.md"
node ~/.claude/skills/delegate-opencode/oc.mjs run --budget --slot 1 -- -f spec.md "Implement the attached spec."
```

Everything after `--` goes to `opencode run`.

Add `--needs vision` (or `pdf`, `video`, `audio`) to keep only models that accept that kind of input, and attach the file with `-f`:

```sh
node ~/.claude/skills/delegate-opencode/oc.mjs run --needs vision -- -f screenshot.png "Match this UI."
```

Add `--timeout <minutes>` (decimals allowed) to change the 30-minute limit for each attempt.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OC_MAX_USAGE` | `80` | refuse budget runs at this usage percentage |
| `OC_MAX_PCT` | `2` | most of the monthly allowance 1M tokens may cost in the budget tier |
| `OC_BIN` | found automatically | path to the `opencode` binary |
| `OC_KEYS_FILE` | see above | a different keys file |
| `OC_TIMEOUT` | `30` | minutes before a worker attempt is stopped; `--timeout` overrides it |

## Read this before you trust it

- **The worker is restricted, not sandboxed.** It runs with `--auto`, so anything not denied is approved. The [agent file](agents/oc-worker.md) denies git writes, delete and download commands, reading or editing `.env` files, loading skills, and access outside the project. Those rules match tool calls and command text. A shell command such as `cat .env`, or a delete wrapped in another program, can get past them. Use it in repos where that risk is acceptable, and commit or stash first.
- **Your code leaves your machine.** Workers send file contents to the model provider. Free models may train on them. Do not use this on private or client code unless you are allowed to.
- **Cheap models make mistakes.** The skill tells your agent to read the diff and run the checks itself. Keep that step.
- **Savings depend on the task.** Writing a spec and reviewing a diff cost tokens too. Delegating pays off on larger tasks, which is why the skill keeps small edits local.

The script refuses to start a worker if the restricted agent file is missing.

## Update and remove

Update:

```sh
git pull
node install.mjs --force
```

Remove: delete the `delegate-opencode` folder from your skill directory, `~/.config/opencode/agents/oc-worker.md`, `~/.config/opencode/delegate-opencode.env`, and any block you copied from `rules.md`.

## License

[MIT](LICENSE). Not affiliated with OpenCode or LLM Stats.
