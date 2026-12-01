# Install instructions for AI agents

You are installing `delegate-opencode` for the person you are working with. Follow these steps in order. If a step fails, stop and show them the error.

1. Check the requirements: `node --version` (20 or newer), `git --version` and `opencode --version` (2.x). If OpenCode is missing or is version 1, ask before running `npm i -g @opencode/cli`.
2. Clone the repository into a new folder in a temporary directory:
   `git clone https://github.com/S7NX/delegate-opencode`
3. Inside it, run `node install.mjs --dry-run` and show the person what would be written. Add `--target claude` if you are Claude Code, or `--target agents` if you are Codex or Cursor. Use `--target all` if they use both kinds.
4. When they agree, run the same command without `--dry-run`. Exit code 2 means a file already exists with different content. Ask before using `--force`.
5. Tell them that keys are optional and where they go: `~/.config/opencode/delegate-opencode.env`. They must add the keys themselves. Do not ask them to paste a key into the chat, and do not open, print or copy that file.
6. Verify with `node <installed-skill-folder>/oc.mjs list`. A `free:` line with at least one model means it works. A `budget: BLOCKED` line is expected without keys.
7. Ask whether delegation should be the default. Only if they say yes, append the block from `rules.md` to your global instructions file (`~/.claude/CLAUDE.md` for Claude Code, `~/.codex/AGENTS.md` for Codex, or the User Rules in Cursor's settings). Do not replace anything already in it.
8. Before finishing, tell them:
   - Workers send code to the model provider, and free models may train on it.
   - The worker's permission rules reduce risk but are not a sandbox.
   - The skill is picked up in a new session.
