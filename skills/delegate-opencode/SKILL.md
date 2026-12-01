---
name: delegate-opencode
description: Delegate coding work to free or cheap OpenCode Go models through the `oc.mjs` worker script, then review the result. Use when you are about to fix a bug, implement a feature, refactor, add tests, write boilerplate or docs, explore a codebase, or review a large diff such as uncommitted work. Skip it for design decisions, security-sensitive code, edits of about 10 lines or fewer, and when you are yourself an oc-worker or a free model.
---

# Delegate coding to OpenCode workers

You plan and review. A cheaper OpenCode worker writes the code. If you are an `oc-worker`, or your own model is already free, skip this skill and do the work yourself.

## When to delegate

Delegate: bug fixes you have diagnosed, features, refactors, tests, boilerplate, docs, mechanical migrations, read-heavy work such as exploring code and finding files, and reviews of more than about 3 files or 300 lines of diff (workers report findings and edit nothing; you verify the important ones).

Do it yourself: architecture and design decisions, security-sensitive code, debugging that needs judgment, and edits of about 10 lines or fewer in one file.

## Commands

`<skill-dir>` is the folder that contains this file. Use its absolute path. Always start workers through the script. Calling `opencode run` directly skips the price, usage and permission checks.

```
node <skill-dir>/oc.mjs run [--budget] [--slot N] -- <opencode run arguments>
node <skill-dir>/oc.mjs list
node <skill-dir>/oc.mjs usage
```

- `run` picks the model from live data. Without `--budget` it uses a free model, best-ranked first.
- `--budget` uses a highly rated paid model that is cheap on the monthly allowance. All paid models share that allowance. It is blocked when 5-hour, weekly or monthly usage reaches 80%, or cannot be read.
- Use `--needs vision` (or `pdf`, `video`, `audio`) when the task depends on images or files like that, for example UI screenshots, and attach them with `-f`.
- Pick the tier by difficulty. Easy work goes to free workers: boilerplate, docs, simple tests, mechanical changes, exploring code, reviews. Medium and hard coding work goes to `--budget`: features, multi-file refactors, non-trivial bug fixes, tricky logic. Design decisions and security-sensitive code stay with you.
- A failed run retries on the next model in the same tier, except with `--continue` or `-s`. After a retry, check the diff for partial edits.
- Each attempt stops after 30 minutes unless you pass `--timeout <minutes>` or set `OC_TIMEOUT` (decimals allowed). A timed-out attempt is retried like a failed one, and the last one exits 124.
- `list` shows both tiers with their fallbacks. `usage` shows allowance use. `run` does not need them.
- The script needs network access. If your sandbox blocks it, ask the user to allow the command.

## Loop

1. Write a short spec to a temp file outside the repo: goal, exact files to create or change, conventions and constraints, acceptance command (tests, build, lint), what is out of scope, and a request for a short report.
2. Run from the repo root:

   ```
   node <skill-dir>/oc.mjs run -- --title "<short title>" -f <spec-file> "Implement the attached spec."
   ```

   Split large tasks into independent pieces and run them in parallel as background commands. Several workers can use the same model, so run them all on the best one (the default, `--slot 0`). Use `--slot 1`, `--slot 2` and so on only when that model fails, is rate limited or does poorly on the task. Parallel workers must not edit the same files. Run long jobs in the background so a command timeout does not kill them.

   **Name every worker task.** If your shell tool accepts a description, set it to `[Model Name] <task summary>`, for example `[Hy4 Flash] Review auth module`. Before the first run, call `list` once: `--slot N` uses the model at position N in that tier's line, counting from 0 (`--budget` runs use the `budget` line). Write the model id in readable form without the `-free` suffix. If the script retries on another model, say which model finished when you report the result.

3. Review yourself: `git status`, `git diff --stat`, then only the parts of the diff that matter. Run the acceptance command once. Do not trust the worker's report.
4. If it is wrong, send the exact failure output back with the same `--slot` and `--budget` flags:

   ```
   node <skill-dir>/oc.mjs run -- --continue "<what failed and what to change>"
   ```

   `--continue` resumes the last session in this directory. With several workers, use `-s ses_...` instead; the id is the `sessionID` field in `--format json` output. Do not use `--archived`, because `--continue` cannot see archived sessions.
5. Escalate in this order. Easy task: free worker, another free slot, `--budget`, then do it yourself. Medium or hard task: `--budget`, another budget slot, then do it yourself. Give each at most two rounds.
6. Commit only after review. Workers are told not to commit or push, and their agent rules deny git writes, deletes, downloads and `.env` access.

## Rules

- If the script says `BLOCKED` or cannot read the model list, tell the user the exact message, then continue with free workers or do the work yourself.
- If a budget run returns a usage-limit error, stop using `--budget`.
- Never put secrets in a spec or send them to any model. Free models may train on prompts. Do not delegate work in a repo the user marks as confidential.
- Never print, open or copy `.env` or `delegate-opencode.env`.
