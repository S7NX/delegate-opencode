#!/usr/bin/env node
// Picks OpenCode Go models from the live model list and runs workers with them.
// Two tiers, both chosen from live data: free (price 0) and budget (paid, cheap on allowance).
//
//   node oc.mjs list
//   node oc.mjs usage
//   node oc.mjs run [--budget] [--needs a,b] [--slot N] [--timeout minutes] -- <opencode run arguments>
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

const AGENT = 'oc-worker';
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
const AGENT_FILE = join(CONFIG_HOME, 'opencode', 'agents', `${AGENT}.md`);

const MODELS_URL = process.env.OC_MODELS_URL || 'https://opencode.ai/inference/go/v1/models';
// A test override is honoured only for this machine, so the key cannot be sent elsewhere.
const benchOverride = /^http:\/\/127\.0\.0\.1[:/]/.test(process.env.OC_BENCH_URL || '') ? process.env.OC_BENCH_URL : '';
const BENCH_URL = benchOverride || 'https://api.llm-stats.com/stats/v1/rankings?category=code&limit=50';

// Let Node exit by itself: process.exit() right after a request can crash Node on Windows.
class Stop extends Error {}
const die = (msg) => { throw new Stop(msg); };
process.on('uncaughtException', (e) => { console.error(e instanceof Stop ? `oc: ${e.message}` : e); process.exitCode = 2; });

async function liveModels() {
  try {
    const res = await fetch(MODELS_URL, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { data } = await res.json();
    if (!Array.isArray(data) || data.length === 0) throw new Error('empty model list');
    return data;
  } catch (e) {
    die(`cannot read live model list (${e.message}). No worker started.`);
  }
}

// Every price anywhere under cost (input, output, cache, tiers) and every multiplier factor.
function numbers(node, key, out = []) {
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key && v !== null && v !== '') out.push(Number(v));
      else numbers(v, key, out);
    }
  }
  return out;
}

const price = (m, side) => {
  const p = m.cost?.text?.[side]?.price;
  return p === undefined || p === null || p === '' ? NaN : Number(p);
};
const usable = (m) => m.type === 'chat' && m.capabilities?.tools?.supported === true;

// Input kinds a task may depend on, read from modalities.input. A model must have every kind asked for.
const ABILITIES = ['vision', 'pdf', 'video', 'audio'];
const ACCEPTS = {
  vision: (t) => t.startsWith('image/'),
  pdf: (t) => t === 'application/pdf',
  video: (t) => t.startsWith('video/'),
  audio: (t) => t.startsWith('audio/'),
};
// Missing modalities means no ability: a model never gets one it did not list.
const abilities = (m) => {
  const input = Array.isArray(m.modalities?.input) ? m.modalities.input.map(String) : [];
  return ABILITIES.filter((a) => input.some(ACCEPTS[a]));
};
const hasAbilities = (m, needs) => needs.every((a) => abilities(m).includes(a));
// A short context size such as 1M or 262K, or nothing when it is unknown.
const contextSize = (m) => {
  const n = m.limit?.context;
  if (typeof n !== 'number' || n <= 0) return '';
  return n >= 1e6 ? `${Math.round(n / 1e6)}M` : `${Math.round(n / 1e3)}K`;
};
// Strict: input and output must be listed as 0, and no other price may be above 0.
const isFree = (m) => price(m, 'input') === 0 && price(m, 'output') === 0
  && numbers(m.cost, 'price').every((p) => p === 0);
// Best benchmark score first; unscored models last.
const freeModels = (all, scores = new Map(), needs = []) => all.filter((m) => usable(m) && isFree(m) && hasAbilities(m, needs))
  .sort((a, b) => (scores.get(b.id) ?? -1) - (scores.get(a.id) ?? -1) || a.id.localeCompare(b.id));

// LLM Stats coding ranking. The free plan has a small daily quota, so a reply is cached for 24 hours.
// Ranking is advisory only: if it cannot be read, workers still run.
const norm = (s) => String(s || '').split('/').pop().replace(/:.*$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const names = (...ids) => ids.filter(Boolean).flatMap((id) => {
  const base = String(id).split('/').pop().replace(/:.*$/, '');
  return [norm(base), norm(base.replace(/-(\d{8}|\d{4})$/, ''))];
});

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH_CACHE = join(HERE, 'bench-cache.json');
const DAY = 24 * 60 * 60 * 1000;

// Some agents run commands in a sandbox where this folder is read-only. A cache is optional.
function save(file, data) {
  try { writeFileSync(file, JSON.stringify(data)); } catch { /* run without a cache */ }
}

function readCache() {
  if (benchOverride || !existsSync(BENCH_CACHE)) return null;
  try { return JSON.parse(readFileSync(BENCH_CACHE, 'utf8')); } catch { return null; }
}

async function ranking() {
  const cache = readCache();
  if (cache && Date.now() - cache.at < DAY) return cache.models;
  try {
    const key = apiKey('OC_BENCH_KEY');
    if (!key) throw new Error(`no key: add OC_BENCH_KEY to ${KEYS_FILE}`);
    const res = await fetch(BENCH_URL, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { models } = await res.json();
    if (!Array.isArray(models) || !models.length) throw new Error('empty ranking');
    if (!benchOverride) save(BENCH_CACHE, { at: Date.now(), models });
    return models;
  } catch (e) {
    console.error(`oc: benchmark ranking ${cache ? 'is out of date' : 'unavailable'} (${e.message})`);
    return cache?.models ?? [];
  }
}

async function benchmarkScores(all) {
  const scores = new Map();
  const table = new Map();
  for (const r of await ranking()) {
    // The ranking is ordered by conservative_rating. Its `score` field mixes scales, so it is not used.
    if (typeof r.conservative_rating !== 'number') continue;
    for (const n of names(r.model_id, r.model_name)) table.set(n, Math.max(r.conservative_rating, table.get(n) ?? -Infinity));
  }
  // Exact name matches only, so a model never borrows a sibling's score.
  for (const m of all) {
    const hit = names(m.canonical_id, m.id).find((n) => table.has(n));
    if (hit) scores.set(m.id, table.get(hit));
  }
  return scores;
}
// Free models are rarely in the top 50, so they are compared on one benchmark from their own pages.
// It is mostly self-reported by the model makers and is not comparable with the paid rating.
const FREE_BENCH = 'deepswe-1.1';
const FREE_CACHE = join(HERE, 'bench-cache-free.json');

async function freeScores(all) {
  const scores = new Map();
  let cache = {};
  try { cache = JSON.parse(readFileSync(FREE_CACHE, 'utf8')); } catch { /* no cache yet */ }
  const key = apiKey('OC_BENCH_KEY');
  let changed = false;
  for (const m of all.filter((x) => usable(x) && isFree(x) && x.canonical_id)) {
    const id = m.canonical_id.split('/').pop();
    let entry = cache[id];
    if (key && !(entry && Date.now() - entry.at < DAY)) {
      try {
        const res = await fetch(`https://api.llm-stats.com/stats/v1/models/${encodeURIComponent(id)}`,
          { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20000) });
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        const found = res.ok ? (await res.json()).scores?.find((s) => s.benchmark_id === FREE_BENCH) : null;
        entry = cache[id] = { at: Date.now(), score: found?.normalized_score ?? null };
        changed = true;
      } catch (e) {
        console.error(`oc: no fresh benchmark for ${m.id} (${e.message})`);
      }
    }
    if (typeof entry?.score === 'number') scores.set(m.id, entry.score);
  }
  if (changed) save(FREE_CACHE, cache);
  return scores;
}

// Percent of the monthly allowance used by 1M tokens (3 input : 1 output).
const allowancePct = (m) => (3 * price(m, 'input') + price(m, 'output')) / 4 / Number(m.go?.monthly_usage?.go) * 100;

// A budget model may use at most this percent of the month per 1M tokens, so a model that
// becomes expensive drops out by itself. It must also rate within 90% of the best paid model.
const MAX_PCT = Number(process.env.OC_MAX_PCT || 2);
const worstPct = (m) => allowancePct(m) * Math.max(1, ...numbers(m.cost, 'factor'));

// The rating bar is set by every ranked paid model, so an ability filter cannot lower it.
// Cheapest first. Models that train on prompts are never chosen.
function budgetModels(all, scores, needs = []) {
  const paid = all.filter((m) => usable(m) && !isFree(m) && !m.go?.training && scores.has(m.id));
  const bar = 0.9 * Math.max(...paid.map((m) => scores.get(m.id)));
  return paid.filter((m) => hasAbilities(m, needs) && scores.get(m.id) >= bar && worstPct(m) > 0 && worstPct(m) <= MAX_PCT)
    .sort((a, b) => worstPct(a) - worstPct(b)).slice(0, 3);
}
// Both API keys live in one file shared by every agent, or in .env next to this script.
// An environment variable wins over the file.
const LOCAL_KEYS = join(HERE, '.env');
const KEYS_FILE = process.env.OC_KEYS_FILE
  || (existsSync(LOCAL_KEYS) ? LOCAL_KEYS : join(CONFIG_HOME, 'opencode', 'delegate-opencode.env'));
// \s also matches the byte order mark some Windows editors add.
function apiKey(name) {
  if (process.env[name]?.trim()) return process.env[name].trim();
  if (!existsSync(KEYS_FILE)) return '';
  const line = new RegExp(`^\\s*(?:export\\s+)?${name}[ \\t]*=(.*)$`, 'm').exec(readFileSync(KEYS_FILE, 'utf8'));
  return line ? line[1].trim().replace(/^(["'])(.*)\1$/, '$2') : '';
}
// Budget runs stop when any allowance window reaches this percentage.
const MAX_USAGE = Number(process.env.OC_MAX_USAGE || 80);
const USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';
// A test override is honoured only for this machine, so the key cannot be sent elsewhere.
const usageUrl = /^http:\/\/127\.0\.0\.1[:/]/.test(process.env.OC_USAGE_URL || '') ? process.env.OC_USAGE_URL : USAGE_URL;
const usageKey = () => apiKey('OC_USAGE_KEY');
// Fails closed: if usage cannot be confirmed, no budget model runs.
async function checkUsage() {
  const key = usageKey();
  if (!key) return { lines: [], problems: [`no usage key: add OC_USAGE_KEY to ${KEYS_FILE}`] };
  try {
    const res = await fetch(usageUrl, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { usage } = await res.json();
    const lines = [], problems = [];
    for (const [name, label] of [['rolling', '5-hour'], ['weekly', 'weekly'], ['monthly', 'monthly']]) {
      const w = usage?.[name];
      if (typeof w?.percent !== 'number') throw new Error(`no ${label} meter in reply`);
      lines.push(`${label} ${w.percent}% (resets ${w.resetsAt})`);
      if (w.status !== 'ok' || w.percent >= MAX_USAGE) problems.push(`${label} usage is ${w.percent}% (limit ${MAX_USAGE}%, resets ${w.resetsAt})`);
    }
    return { lines, problems };
  } catch (e) {
    return { lines: [], problems: [`cannot read usage (${e.message})`] };
  }
}

const [cmd, ...rest] = process.argv.slice(2);
if (!['list', 'run', 'usage'].includes(cmd)) die('use: list | run | usage');
const all = cmd === 'usage' ? [] : await liveModels();
const freeList = async (needs = []) => freeModels(all, await freeScores(all), needs);
// Returns the budget fallbacks, or the reason none may run.
async function budgetList(needs = []) {
  if (!apiKey('OC_BENCH_KEY')) return { problem: `no ranking key: add OC_BENCH_KEY to ${KEYS_FILE}` };
  const models = budgetModels(all, await benchmarkScores(all), needs);
  if (!models.length) {
    return { problem: needs.length
      ? `no ranked model within the price cap has ${needs.join(', ')}`
      : 'no ranked model within the price cap' };
  }
  const { problems } = await checkUsage();
  return problems.length ? { problem: problems.join('; ') } : { models };
}

if (cmd === 'usage') {
  const { lines, problems } = await checkUsage();
  // A window over the limit is still shown; the exit code is 2 when budget runs are blocked.
  console.log(lines.length ? lines.join('\n') : `unknown: ${problems.join('; ')}`);
  if (problems.length) {
    if (lines.length) console.log(`budget BLOCKED: ${problems.join('; ')}`);
    process.exitCode = 2;
  }
} else if (cmd === 'list') {
  // Read by the orchestrating agent, so it stays short: best choice first, then fallbacks in order.
  // Abilities and context sit beside each id, such as model[vision,1M]; every model takes text.
  const label = (m) => {
    const tags = [...abilities(m), contextSize(m)].filter(Boolean).join(',');
    return tags ? `${m.id}[${tags}]` : m.id;
  };
  const free = await freeList();
  console.log(`free: ${free.map(label).join(' > ') || 'none'}`);
  const { models, problem } = await budgetList();
  console.log(`budget: ${problem ? `BLOCKED: ${problem}` : models.map(label).join(' > ')}`);
} else {
  const split = rest.indexOf('--');
  if (split < 0) die('put opencode arguments after --');
  const opts = rest.slice(0, split);
  const args = rest.slice(split + 1);
  if (args.some((a) => /^(-m|--model)(=|$)/.test(a))) die('do not pass a model; this script picks it');
  const budget = opts.includes('--budget');
  if (opts.some((a) => a.startsWith('--') && !['--budget', '--needs', '--slot', '--timeout'].includes(a))) die(`unknown option: ${opts.join(' ')}`);
  // --needs filters both tiers; nothing falls back to a model without the ability.
  const needsAt = opts.indexOf('--needs');
  const needs = needsAt >= 0 ? opts[needsAt + 1]?.split(',').map((a) => a.trim()).filter(Boolean) ?? [] : [];
  if (needsAt >= 0 && (!needs.length || needs.some((a) => !ABILITIES.includes(a)))) {
    die(`--needs wants a comma separated list from: ${ABILITIES.join(', ')}`);
  }
  // One limit for every attempt. spawnSync takes milliseconds and cannot take more than 2^31-1.
  const timeoutAt = opts.indexOf('--timeout');
  const rawTimeout = timeoutAt >= 0 ? opts[timeoutAt + 1] : process.env.OC_TIMEOUT || '30';
  const timeoutMin = Number(rawTimeout);
  if (rawTimeout === undefined || !Number.isFinite(timeoutMin) || timeoutMin <= 0) {
    die(`bad timeout: "${rawTimeout ?? ''}" is not a number of minutes above 0`);
  }
  if (timeoutMin * 60000 > 2147483647) die(`bad timeout: ${rawTimeout} min is too large for a worker`);
  const timeoutMs = Math.round(timeoutMin * 60000);
  // Fails closed: --auto must never run under an agent without these permission rules.
  if (!existsSync(AGENT_FILE)) die(`worker agent not installed: ${AGENT_FILE} is missing. Run install.mjs. No worker started.`);
  let list;
  if (budget) {
    const result = await budgetList(needs);
    if (result.problem) die(`budget BLOCKED: ${result.problem}. Tell the user.`);
    list = result.models.map((m) => m.id);
  } else {
    list = (await freeList(needs)).map((m) => m.id);
    if (!list.length) {
      die(needs.length
        ? `no free model has ${needs.join(', ')}; try --budget. No worker started.`
        : 'no free model available. No worker started.');
    }
  }
  const at = opts.indexOf('--slot');
  const slot = (at >= 0 ? Math.abs(parseInt(opts[at + 1], 10) || 0) : 0) % list.length;
  let models = [...list.slice(slot), ...list.slice(0, slot)];
  // A follow-up belongs to an existing session, so it is never retried on another model.
  if (args.some((a) => /^(-c|--continue|-s|--session)(=|$)/.test(a))) models = models.slice(0, 1);
  // On Windows a global npm install exposes a .cmd shim that cannot be spawned, so use the real binary.
  const npmExe = process.env.APPDATA
    ? join(process.env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe') : '';
  const exe = process.env.OC_BIN || (npmExe && existsSync(npmExe) ? npmExe : 'opencode');
  let status = 1;
  for (const [i, model] of models.entries()) {
    if (i) console.error(`oc: previous model failed (exit ${status}); trying the next model. It may find partial edits.`);
    console.error(`oc: model opencode-go/${model}`);
    const r = spawnSync(exe,
      ['run', '--agent', AGENT, '-m', `opencode-go/${model}`, '--auto', ...args],
      { stdio: ['ignore', 'inherit', 'inherit'], timeout: timeoutMs });
    // A timed-out attempt is killed by Node, which also sets r.signal. Treat it as a failed run.
    if (r.error?.code === 'ETIMEDOUT') {
      status = 124;
      console.error(`oc: model timed out after ${timeoutMin} min`);
      continue;
    }
    if (r.error) die(r.error.code === 'ENOENT' ? 'opencode not found. Install OpenCode V2 or set OC_BIN to its binary.' : r.error.message);
    // Stop on success, or when the run was interrupted rather than failed.
    if (r.signal) { status = 1; break; }
    status = r.status ?? 1;
    if (status === 0) break;
  }
  process.exitCode = status;
}
