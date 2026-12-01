import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const oc = path.join(here, '..', 'skills', 'delegate-opencode', 'oc.mjs');
// Every test runs the real script a few times; a hang fails instead of blocking the suite.
const LIMIT = 60000;

let seq = 0;
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), `oc-test-${process.pid}-${seq++}-`));

// Fake worker. OC_BIN is node, so node runs this file with the remaining arguments,
// an extensionless script name resolving against the child's cwd. It records the chosen
// model; a "bad" model fails, a "slow" one hangs, and a normal one exits only once stdin
// reaches EOF, so a worker that inherited an open stdin pipe stays alive and exits 42.
const WORKER = `
const fs = require('node:fs');
const args = process.argv.slice(2);
const at = args.indexOf('-m');
const model = at >= 0 ? String(args[at + 1]).replace('opencode-go/', '') : 'none';
fs.appendFileSync('tried.log', model + '\\n');
if (model.includes('bad')) process.exit(1);
if (model.includes('slow')) { setTimeout(() => {}, 600000); return; }
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
setTimeout(() => process.exit(42), 3000);
`;

const model = (id, extra = {}) => ({
  id,
  type: 'chat',
  capabilities: { tools: { supported: true } },
  modalities: { input: ['text'] },
  limit: { context: 1000000 },
  cost: { text: { input: { price: 0 }, output: { price: 0 } } },
  go: { monthly_usage: { go: 60 }, training: false },
  ...extra,
});
const paid = (id, input, output, extra = {}) => model(id, {
  cost: { text: { input: { price: input }, output: { price: output } } },
  ...extra,
});

const meter = (percent) => ({ percent, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' });
const usageReply = (percent = 10) => ({ usage: { rolling: meter(percent), weekly: meter(percent), monthly: meter(percent) } });

// One local server for models, usage and ranking. `usage: null` answers with HTTP 500.
function serve(t, { models = [], ranking = [], usage = usageReply() } = {}) {
  const server = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/models') return send(200, { data: models });
    if (req.url === '/bench') return send(200, { models: ranking });
    if (req.url === '/usage') return usage === null ? send(500, { error: 'down' }) : send(200, usage);
    send(404, {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      t.after(() => { server.closeAllConnections(); server.close(); });
      resolve({ models: `${base}/models`, usage: `${base}/usage`, bench: `${base}/bench` });
    });
  });
}

// A copy of the script, a fake worker and a private config home, so no cache file
// lands in the repo and no real key or agent file is ever read.
function workspace(t, { keys = 'OC_USAGE_KEY=usage-key\nOC_BENCH_KEY=bench-key\n', agent = true } = {}) {
  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.copyFileSync(oc, path.join(root, 'oc.mjs'));
  fs.writeFileSync(path.join(root, 'run'), WORKER);
  const config = path.join(root, 'config');
  fs.mkdirSync(config, { recursive: true });
  if (agent) {
    fs.mkdirSync(path.join(config, 'opencode', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(config, 'opencode', 'agents', 'oc-worker.md'), '# fake worker\n');
  }
  fs.writeFileSync(path.join(root, 'keys.env'), keys);
  fs.writeFileSync(path.join(root, 'tried.log'), '');
  return { root, config, keys: path.join(root, 'keys.env') };
}

// spawn, not spawnSync: the fake servers live in this process. stdin is left open on
// purpose, so an oc.mjs worker that inherited it would hang instead of exiting.
function run(ws, urls, args, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('OC_')) env[k] = v;
  Object.assign(env, {
    XDG_CONFIG_HOME: ws.config,
    OC_KEYS_FILE: ws.keys,
    OC_BIN: process.execPath,
    OC_MODELS_URL: urls.models,
    OC_USAGE_URL: urls.usage,
    OC_BENCH_URL: urls.bench,
  }, extra);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ws.root, 'oc.mjs'), ...args], { cwd: ws.root, env });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => resolve({ status: null, stdout, stderr: e.message }));
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

const tried = (ws) => fs.readFileSync(path.join(ws.root, 'tried.log'), 'utf8').split(/\r?\n/).filter(Boolean);
const reset = (ws) => fs.writeFileSync(path.join(ws.root, 'tried.log'), '');
const RUN = ['run', '--', '--title', 'test', 'do the thing'];

test('free tier picks a free model, --budget picks a paid one', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, {
    models: [model('free-b'), model('free-a'), paid('paid-x', 0.1, 0.1)],
    ranking: [{ model_id: 'paid-x', conservative_rating: 10 }],
  });

  const free = await run(ws, urls, RUN);
  assert.equal(free.status, 0, free.stderr);
  assert.match(free.stderr, /model opencode-go\/free-a/);
  assert.deepEqual(tried(ws), ['free-a']);

  reset(ws);
  const budget = await run(ws, urls, ['run', '--budget', '--', '--title', 'test', 'do the thing']);
  assert.equal(budget.status, 0, budget.stderr);
  assert.deepEqual(tried(ws), ['paid-x']);
});

test('budget never picks a model that trains on prompts', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, {
    models: [
      paid('paid-train', 0.05, 0.05, { go: { monthly_usage: { go: 60 }, training: true } }),
      paid('paid-clean', 0.1, 0.1),
    ],
    ranking: [{ model_id: 'paid-train', conservative_rating: 10 }, { model_id: 'paid-clean', conservative_rating: 9.5 }],
  });
  const r = await run(ws, urls, ['run', '--budget', '--', '--title', 'test', 'do the thing']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tried(ws), ['paid-clean']);
});

test('budget drops models over the price cap', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, {
    models: [paid('paid-cheap', 0.1, 0.1), paid('paid-pricey', 1, 2)],
    ranking: [{ model_id: 'paid-cheap', conservative_rating: 9.5 }, { model_id: 'paid-pricey', conservative_rating: 10 }],
  });
  const r = await run(ws, urls, ['run', '--budget', '--', '--title', 'test', 'do the thing']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tried(ws), ['paid-cheap']);
});

test('budget is blocked at 80% usage', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, {
    models: [paid('paid-x', 0.1, 0.1)],
    ranking: [{ model_id: 'paid-x', conservative_rating: 10 }],
    usage: usageReply(85),
  });
  const r = await run(ws, urls, ['run', '--budget', '--', '--title', 'test', 'do the thing']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /budget BLOCKED/);
  assert.deepEqual(tried(ws), []);
});

test('budget is blocked when usage cannot be read', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, {
    models: [paid('paid-x', 0.1, 0.1)],
    ranking: [{ model_id: 'paid-x', conservative_rating: 10 }],
    usage: null,
  });
  const r = await run(ws, urls, ['run', '--budget', '--', '--title', 'test', 'do the thing']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /budget BLOCKED/);
  assert.match(r.stderr, /cannot read usage/);
  assert.deepEqual(tried(ws), []);
});

test('budget is blocked without a ranking key', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t, { keys: 'OC_USAGE_KEY=usage-key\n' });
  const urls = await serve(t, {
    models: [paid('paid-x', 0.1, 0.1)],
    ranking: [{ model_id: 'paid-x', conservative_rating: 10 }],
  });
  const r = await run(ws, urls, ['run', '--budget', '--', '--title', 'test', 'do the thing']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /no ranking key/);
  assert.deepEqual(tried(ws), []);
});

test('--needs vision keeps only models that accept images', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, {
    models: [model('free-text'), model('free-vision', { modalities: { input: ['text', 'image/png'] } })],
  });
  const plain = await run(ws, urls, RUN);
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual(tried(ws), ['free-text']);

  reset(ws);
  const vision = await run(ws, urls, ['run', '--needs', 'vision', '--', '--title', 'test', 'do the thing']);
  assert.equal(vision.status, 0, vision.stderr);
  assert.deepEqual(tried(ws), ['free-vision']);
});

test('a failed run is retried on the next model', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, { models: [model('free-a-bad'), model('free-b-good')] });
  const r = await run(ws, urls, RUN);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tried(ws), ['free-a-bad', 'free-b-good']);
  assert.match(r.stderr, /previous model failed \(exit 1\)/);
});

test('--continue is never retried on another model', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, { models: [model('free-a-bad'), model('free-b-good')] });
  const r = await run(ws, urls, ['run', '--', '--continue', 'try again']);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(tried(ws), ['free-a-bad']);
});

test('a timeout exits 124', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, { models: [model('free-slow')] });
  const r = await run(ws, urls, RUN, { OC_TIMEOUT: '0.05' });
  assert.equal(r.status, 124, r.stderr);
  assert.match(r.stderr, /model timed out after 0\.05 min/);
  assert.deepEqual(tried(ws), ['free-slow']);
});

test('a timeout moves to the next model', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, { models: [model('free-a-slow'), model('free-b-good')] });
  const r = await run(ws, urls, ['run', '--timeout', '0.05', '--', '--title', 'test', 'do the thing']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(tried(ws), ['free-a-slow', 'free-b-good']);
  assert.match(r.stderr, /model timed out after 0\.05 min/);
  assert.match(r.stderr, /previous model failed \(exit 124\)/);
});

test('a bad --timeout is rejected and no worker starts', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t);
  const urls = await serve(t, { models: [model('free-a')] });
  for (const bad of [['--timeout', '0'], ['--timeout', 'abc'], ['--timeout', '-1'], ['--timeout', '40000'], ['--timeout']]) {
    const r = await run(ws, urls, ['run', ...bad, '--', 'hi']);
    assert.equal(r.status, 2, `${bad.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /timeout/);
    assert.deepEqual(tried(ws), [], bad.join(' '));
  }
  const env = await run(ws, urls, RUN, { OC_TIMEOUT: '0' });
  assert.equal(env.status, 2, env.stderr);
  assert.match(env.stderr, /timeout/);
  assert.deepEqual(tried(ws), []);
});

test('a missing agent file refuses to start', { timeout: LIMIT }, async (t) => {
  const ws = workspace(t, { agent: false });
  const urls = await serve(t, { models: [model('free-a')] });
  const r = await run(ws, urls, RUN);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /worker agent not installed/);
  assert.deepEqual(tried(ws), []);
});
