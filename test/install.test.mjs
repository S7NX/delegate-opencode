import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const install = path.join(here, '..', 'install.mjs');
const skillSrc = path.join(here, '..', 'skills', 'delegate-opencode');
const skillFiles = ['SKILL.md', 'oc.mjs', '.env.example'];

let seq = 0;
function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), `install-test-${process.pid}-${seq++}-`));
}
function cleanup(root, t) {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
}
function run(root, args) {
  const env = { ...process.env, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: path.join(root, '.config') };
  return spawnSync(process.execPath, [install, ...args], { env, encoding: 'utf8' });
}
const dests = (root) => [
  path.join(root, '.claude', 'skills', 'delegate-opencode'),
  path.join(root, '.agents', 'skills', 'delegate-opencode'),
];
const cfg = (root) => path.join(root, '.config', 'opencode');
const keys = (root) => path.join(cfg(root), 'delegate-opencode.env');
const worker = (root) => path.join(cfg(root), 'agents', 'oc-worker.md');

test('dry run writes nothing', (t) => {
  const root = temp(); cleanup(root, t);
  const r = run(root, ['--target', 'all', '--dry-run']);
  assert.equal(r.status, 0);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.ok(r.stdout.includes('created'));
});

test('fresh install with --target all creates all files', (t) => {
  const root = temp(); cleanup(root, t);
  const r = run(root, ['--target', 'all']);
  assert.equal(r.status, 0);
  for (const d of dests(root)) for (const f of skillFiles) assert.ok(fs.existsSync(path.join(d, f)), f);
  assert.ok(fs.existsSync(worker(root)));
  assert.ok(fs.existsSync(keys(root)));
  assert.equal(fs.readFileSync(keys(root), 'utf8'), fs.readFileSync(path.join(skillSrc, '.env.example'), 'utf8'));
  assert.equal(r.stdout.trim().split(/\r?\n/).length, 8);
  if (process.platform !== 'win32') assert.equal(fs.statSync(keys(root)).mode & 0o777, 0o600);
});

test('second run reports unchanged and exits 0', (t) => {
  const root = temp(); cleanup(root, t);
  run(root, ['--target', 'all']);
  const r = run(root, ['--target', 'all']);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('unchanged'));
  assert.ok(!r.stdout.includes('kept'));
});

test('modified file is kept with exit 2', (t) => {
  const root = temp(); cleanup(root, t);
  run(root, ['--target', 'all']);
  const target = path.join(dests(root)[0], 'SKILL.md');
  fs.writeFileSync(target, 'CUSTOM');
  const r = run(root, ['--target', 'all']);
  assert.equal(r.status, 2);
  assert.ok(r.stdout.includes('kept (differs, use --force)'));
  assert.equal(fs.readFileSync(target, 'utf8'), 'CUSTOM');
});

test('--force overwrites and makes .bak', (t) => {
  const root = temp(); cleanup(root, t);
  run(root, ['--target', 'all']);
  const target = path.join(dests(root)[0], 'SKILL.md');
  fs.writeFileSync(target, 'CUSTOM');
  const r = run(root, ['--target', 'all', '--force']);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes('overwritten'));
  assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(path.join(skillSrc, 'SKILL.md'), 'utf8'));
  assert.equal(fs.readFileSync(target + '.bak', 'utf8'), 'CUSTOM');
});

test('existing keys file and skill-folder .env are never changed', (t) => {
  const root = temp(); cleanup(root, t);
  fs.mkdirSync(cfg(root), { recursive: true });
  fs.writeFileSync(keys(root), 'MY_KEY=secret\n');
  const skillEnv = path.join(dests(root)[1], '.env');
  fs.mkdirSync(path.dirname(skillEnv), { recursive: true });
  fs.writeFileSync(skillEnv, 'DO_NOT_TOUCH=1\n');
  const r = run(root, ['--target', 'all', '--force']);
  assert.equal(r.status, 0);
  assert.equal(fs.readFileSync(keys(root), 'utf8'), 'MY_KEY=secret\n');
  assert.equal(fs.readFileSync(skillEnv, 'utf8'), 'DO_NOT_TOUCH=1\n');
  assert.ok(!fs.existsSync(skillEnv + '.bak'));
  assert.ok(!fs.existsSync(keys(root) + '.bak'));
});

test('bad argument exits 1', (t) => {
  const root = temp(); cleanup(root, t);
  const r = run(root, ['--bogus']);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.length > 0);
  const r2 = run(root, ['--target', 'nope']);
  assert.equal(r2.status, 1);
  assert.ok(r2.stderr.length > 0);
});
