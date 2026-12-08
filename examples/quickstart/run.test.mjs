import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const script = new URL('./run.mjs', import.meta.url).pathname;
const run = (args, env = {}) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], {
  encoding: 'utf8', env: { ...process.env, STRIPE_SECRET_KEY: '', ...env },
});
const json = path => JSON.parse(readFileSync(path, 'utf8'));

test('offline quickstart: diagnostics, precise repair, one write per node, idempotent rerun', t => {
  const root = mkdtempSync(join(tmpdir(), 'sw-quickstart-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'state');

  const first = run(['--offline', `--state-dir=${dir}`]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /\[离线模式\]/);
  assert.match(first.stdout, /结果：blocked，诊断 2 条，目前向远端发出的写请求：0 个/);
  assert.match(first.stdout, /✗ catalog\.currency_mismatch {2}@ \/nodes\/[^/]+\/fields\/currency/);
  assert.match(first.stdout, /✗ catalog\.annual_discount_missing {2}@ \/nodes\/[^/]+\/fields\/amount/);
  assert.match(first.stdout, /set \/currency\s+= "usd"/);
  assert.match(first.stdout, /set \/amount\s+= 19000/);
  assert.match(first.stdout, /重新预检：passed，诊断 0 条/);
  assert.match(first.stdout, /新增远端请求 0 个/);

  const trace = json(join(dir, 'trace.json'));
  const posts = trace.http.filter(r => r.method === 'POST');
  assert.deepEqual(posts.map(r => r.path), ['/v1/products', '/v1/prices', '/v1/prices']);
  assert.ok(posts.every(r => r.status === 200));
  // The repaired values, not the model's original mistakes, reached the remote.
  const annual = posts.find(r => r.params['recurring[interval]'] === 'year');
  assert.equal(annual.params.currency, 'usd');
  assert.equal(annual.params.unit_amount, 19000);
  const draftId = json(join(dir, 'manifest.json')).draftId;
  assert.ok(draftId);
  const remote = json(join(dir, 'fake-stripe.json'));
  assert.equal(remote.objects.length, 3);

  const again = run(['--offline', `--state-dir=${dir}`]);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /已有，继续使用同一个 Draft/);
  assert.match(again.stdout, /本次运行写请求 0 个/);
  assert.equal(json(join(dir, 'fake-stripe.json')).objects.length, 3);
  assert.equal(json(join(dir, 'trace.json')).http.filter(r => r.method === 'POST').length, 3);
  assert.equal(json(join(dir, 'manifest.json')).draftId, draftId);
  assert.match(again.stdout, new RegExp(`打开已有 Draft ${draftId}`));
});

test('live mode without a key explains setup and sends nothing', () => {
  const result = run([`--state-dir=${join(tmpdir(), 'sw-quickstart-never-created')}`]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /STRIPE_SECRET_KEY/);
  assert.match(result.stdout, /npm run quickstart:offline/);
});

test('live mode refuses non-test keys before touching state', t => {
  const root = mkdtempSync(join(tmpdir(), 'sw-quickstart-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = run([`--state-dir=${join(root, 'live')}`], { STRIPE_SECRET_KEY: 'sk_live_not_a_real_key_0000000000' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /test secret\/restricted key is required/);
});

test('a state directory cannot switch between offline and live', t => {
  const root = mkdtempSync(join(tmpdir(), 'sw-quickstart-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'state');
  assert.equal(run(['--offline', `--state-dir=${dir}`]).status, 0);
  const result = run([`--state-dir=${dir}`], { STRIPE_SECRET_KEY: 'sk_test_' + 'a'.repeat(24) });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /属于另一种模式或另一把密钥/);
});
