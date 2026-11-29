#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = 'Usage: node install.mjs [--target claude|agents|all] [--dry-run] [--force]';
const fail = (msg) => { console.error(msg); process.exit(1); };

let target = null, dryRun = false, force = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  else if (a === '--dry-run') dryRun = true;
  else if (a === '--force') force = true;
  else if (a === '--target' || a.startsWith('--target=')) {
    const v = a === '--target' ? argv[++i] : a.slice('--target='.length);
    if (!['claude', 'agents', 'all'].includes(v)) fail(`bad --target value: ${v}`);
    target = v;
  } else fail(`unknown argument: ${a}`);
}

const home = os.homedir();
const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
const exists = (p) => fs.existsSync(p);
if (target === null) {
  if (exists(path.join(home, '.claude'))) target = 'claude';
  else if (['.agents', '.codex', '.gemini', '.cursor', '.copilot'].some((d) => exists(path.join(home, d))) || exists(path.join(cfg, 'opencode'))) target = 'agents';
  else target = 'agents';
}

const skillSrc = path.join(here, 'skills', 'delegate-opencode');
const skillFiles = ['SKILL.md', 'oc.mjs', '.env.example'];
const dirs = [];
if (target === 'claude' || target === 'all') dirs.push(path.join(home, '.claude', 'skills', 'delegate-opencode'));
if (target === 'agents' || target === 'all') dirs.push(path.join(home, '.agents', 'skills', 'delegate-opencode'));

const tasks = [];
for (const d of dirs) for (const f of skillFiles) tasks.push({ src: path.join(skillSrc, f), dest: path.join(d, f) });
tasks.push({ src: path.join(here, 'agents', 'oc-worker.md'), dest: path.join(cfg, 'opencode', 'agents', 'oc-worker.md') });
tasks.push({ src: path.join(skillSrc, '.env.example'), dest: path.join(cfg, 'opencode', 'delegate-opencode.env'), keys: true });

let conflict = false;
for (const t of tasks) {
  const data = fs.readFileSync(t.src);
  const present = exists(t.dest);
  let status = 'created', write = true;
  if (t.keys && present) { status = 'unchanged'; write = false; }
  else if (present) {
    if (fs.readFileSync(t.dest).equals(data)) { status = 'unchanged'; write = false; }
    else if (force) status = 'overwritten';
    else { status = 'kept (differs, use --force)'; write = false; conflict = true; }
  }
  if (!dryRun && write) {
    fs.mkdirSync(path.dirname(t.dest), { recursive: true });
    if (present) fs.copyFileSync(t.dest, t.dest + '.bak');
    fs.writeFileSync(t.dest, data, t.keys ? { mode: 0o600 } : undefined);
  }
  console.log(`${status} ${t.dest}`);
}

if (!dryRun) {
  // One fixed command string: the shell is needed to find the npm shim on Windows.
  const probe = spawnSync('opencode --version', { shell: true, stdio: 'ignore' });
  if (probe.error || probe.status !== 0) console.warn('Warning: OpenCode V2 is required. Install with: npm i -g @opencode/cli');
}
process.exitCode = conflict ? 2 : 0;
