// Quickstart: one command from an initial intent to diagnostics, a precise repair and a
// real Stripe test-mode write. `--offline` swaps in a local imitation of Stripe.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { createStagedWrite, createSqliteBackend } from 'stagedwrite';
import { definition, selector, catalogRefs } from '../stripe/schema.mjs';
import { createCatalogExecutor } from '../stripe/adapter.mjs';
import { assertTestKey, createTransport, listAll, requestKey } from '../stripe/transport.mjs';
import { createFakeStripe } from './fake-stripe.mjs';
import { rules, money } from './rules.mjs';

const argv = process.argv.slice(2);
const offline = argv.includes('--offline');
if (argv.includes('--help') || argv.some(arg => arg !== '--offline' && !/^--state-dir=.+/.test(arg))) {
  console.log(`用法：
  npm run quickstart              真实写入 Stripe 测试环境（需要 .env.stripe 里的 STRIPE_SECRET_KEY）
  npm run quickstart:offline      离线演示，模拟 Stripe，不联网
  追加 -- --state-dir=PATH        指定状态目录；同一目录再次运行会打开同一个 Draft，不重复创建`);
  process.exit(argv.includes('--help') ? 0 : 1);
}

const USER_REQUEST = '帮我上架 Team 套餐：每月 19 美元，年付送两个月。';
// What a model might plausibly produce from USER_REQUEST: right shape, two business mistakes.
const modelIntent = tag => ({ roots: [{ nodeType: 'product', fields: { name: `Team plan (${tag})` }, relations: { pricedBy: [
  { nodeType: 'price', fields: { currency: 'usd', amount: 1900, interval: 'month' } },
  { nodeType: 'price', fields: { currency: 'eur', amount: 22800, interval: 'year' } },
] } }] });

const secret = process.env.STRIPE_SECRET_KEY;
if (!offline && !secret) {
  console.log(`真实模式需要 Stripe 测试密钥（sk_test_ 或 rk_test_ 开头），不会动真实资金：
  1. 登录 https://dashboard.stripe.com ，切到测试模式或沙盒，复制 Secret key；
     也可以创建只有 Products / Prices 写权限的受限密钥。
  2. cp examples/stripe/.env.example .env.stripe，把密钥填进 STRIPE_SECRET_KEY。
  3. 重新运行 npm run quickstart。

没有密钥也可以先看离线演示：npm run quickstart:offline（模拟 Stripe，不联网）。`);
  process.exit(1);
}
if (!offline) assertTestKey(secret);

const directory = resolve(argv.find(arg => arg.startsWith('--state-dir='))?.slice(12) ?? `.quickstart/${offline ? 'offline' : 'live'}`);
const shown = relative(process.cwd(), directory) || '.';
const manifestPath = join(directory, 'manifest.json'), tracePath = join(directory, 'trace.json');
const reopening = existsSync(manifestPath);
if (!reopening && existsSync(directory)) throw new Error(`${shown} 已存在但没有 manifest.json；请检查或换一个 --state-dir，不要覆盖未知状态。`);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const writeJson = (path, value) => { writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); renameSync(path + '.tmp', path); };
const target = offline ? 'offline:fake-stripe' : `stripe-test:${requestKey(secret).slice(0, 16)}`;
const manifest = reopening ? JSON.parse(readFileSync(manifestPath, 'utf8'))
  : { formatVersion: 1, mode: offline ? 'offline' : 'live', experiment: randomUUID(), target, createdAt: new Date().toISOString() };
if (manifest.mode !== (offline ? 'offline' : 'live') || manifest.target !== target) {
  throw new Error(`${shown} 属于另一种模式或另一把密钥（${manifest.mode} / ${manifest.target}）；请使用原来的配置，或换一个 --state-dir。`);
}
writeJson(manifestPath, manifest);

const trace = existsSync(tracePath) ? JSON.parse(readFileSync(tracePath, 'utf8')) : { mode: manifest.mode, http: [], sessions: [] };
trace.sessions.push({ startedAt: new Date().toISOString(), runtime: process.version, httpFrom: trace.http.length });
const saveTrace = () => writeJson(tracePath, trace);
const record = response => { trace.http.push(response); saveTrace(); };
const request = offline ? createFakeStripe(join(directory, 'fake-stripe.json'), record) : createTransport(secret, record);
const executor = createCatalogExecutor({ request, experiment: manifest.experiment, target });
const open = () => createStagedWrite({ definitions: [definition], rules, executors: [executor], ...createSqliteBackend(join(directory, 'state.sqlite')) });
let engine = open();

const sessionStart = trace.http.length;
const writes = () => trace.http.slice(sessionStart).filter(r => r.method === 'POST').length;
const say = text => console.log(`   ${text}`);
let sectionNumber = 0;
const section = title => console.log(`\n${++sectionNumber}. ${title}`);
class Stop extends Error {}
const ROLE = { product: 'Product  ', monthly: '月付 Price', annual: '年付 Price' };
function describe(draft) {
  const refs = catalogRefs(draft), field = role => draft.graph.nodes[refs[role]].fields;
  say(`${ROLE.product}  name = ${field('product').name}`);
  for (const role of ['monthly', 'annual']) say(`${ROLE[role]}  ${money(field(role).amount, field(role).currency)} / ${field(role).interval}`);
}
function showDiagnostics(diagnostics) {
  for (const d of diagnostics) {
    say(`✗ ${d.code}  @ ${d.path}`);
    say(`  ${d.message}`);
    if (d.hint) say(`  提示：${d.hint}`);
    for (const c of d.candidates ?? []) say(`  候选值：${c.label ?? JSON.stringify(c.value)}${c.message ? `（${c.message}）` : ''}`);
    for (const r of d.repairs ?? []) say(`  可选修复：${r.message}`);
  }
}
// The script stands in for the user/model and picks known suggestions explicitly.
// The library never applies a suggestion on its own.
function chooseRepairs(diagnostics) {
  const patches = diagnostics.flatMap(d => {
    if (d.code === 'catalog.currency_mismatch') return d.candidates[0].repairOps.patches;
    if (d.code === 'catalog.annual_discount_missing') return d.repairs.find(r => r.id === 'two-months-free').ops.patches;
    throw new Stop(`遇到脚本没有预设选择的诊断 ${d.code}；请根据上面的 message 自行 edit 后重新运行。`);
  });
  return { patches };
}

console.log(offline
  ? '\n[离线模式] 远端是本地模拟的 Stripe（fake-stripe.json），不联网；它不能证明真实 API 的行为。'
  : '\n[真实模式] 会在你的 Stripe 测试环境创建 1 个 Product 和 2 个 Price，不涉及真实资金。');
console.log(`状态目录：${shown}${reopening ? '（已有，继续使用同一个 Draft）' : ''}`);

try {
  if (!manifest.draftId) {
    section('创建 Draft：用模型生成的初始意图');
    say(`用户需求：“${USER_REQUEST}”`);
    const { draft } = await engine.create(selector, modelIntent(manifest.experiment.slice(0, 8)));
    manifest.draftId = draft.id; writeJson(manifestPath, manifest);
    say(`draftId = ${draft.id}，version = ${draft.version}`);
    describe(draft);
  } else {
    section(`打开已有 Draft ${manifest.draftId}`);
  }

  let draft = await engine.getDraft(manifest.draftId);
  let run = draft.currentRunId ? await engine.getRun(draft.currentRunId) : undefined;
  if (!run) {
    section('预检（preflight）：写入之前检查业务规则');
    let check = await engine.preflight(draft.id);
    say(`结果：${check.status}，诊断 ${check.diagnostics.length} 条，目前向远端发出的写请求：${writes()} 个`);
    if (check.status === 'blocked') {
      showDiagnostics(check.diagnostics);
      section('精确修复：只改出错的字段，不重新生成整份请求');
      const batch = chooseRepairs(check.diagnostics);
      say('脚本代替模型/用户选了规则给出的建议（本示例没有调用大模型）：');
      for (const p of batch.patches) say(`${p.op} ${p.path.padEnd(10, ' ')} = ${JSON.stringify(p.value)}   (node ${p.ref})`);
      const receipt = await engine.edit(draft.id, draft.version, batch);
      say(`edit 完成：version ${draft.version} → ${receipt.version}`);
      draft = await engine.getDraft(draft.id);
      describe(draft);
      check = await engine.preflight(draft.id);
      say(`重新预检：${check.status}，诊断 ${check.diagnostics.length} 条`);
    }
    if (check.status !== 'passed') { showDiagnostics(check.diagnostics); throw new Stop(`预检状态 ${check.status}，未发布。`); }
    manifest.certificate = check.certificate; writeJson(manifestPath, manifest);

    section(`发布（publish）：${offline ? '写入模拟 Stripe' : '真实写入 Stripe 测试环境'}`);
    run = await engine.publish(draft.id, check.certificate);
  } else {
    section(`已有执行 Run ${run.id}，状态 ${run.state}`);
  }

  for (let turn = 0; turn < 3 && run.state !== 'published'; turn++) {
    if (run.state === 'blocked') {
      showDiagnostics(run.diagnostics ?? []);
      throw new Stop('远端拒绝了请求。按上面的诊断 edit 后 resume 同一个 Run；完整的修复演示见 examples/stripe。');
    }
    say(`Run 状态 ${run.state}，用同一个 Run 继续（resume）…`);
    await engine.close(); engine = open();
    run = await engine.resume(run.id);
  }
  if (run.state !== 'published') throw new Stop(`结果仍是 ${run.state}；状态已保存，稍后再次运行同一命令继续查证，不要换目录重来。`);
  say(`Run ${run.id}：${run.state}，${run.steps.map(s => `${s.id}=${s.status}`).join('，')}`);

  section('重复发布防护：同一 Draft 再 publish 一次');
  const before = trace.http.length;
  const again = await engine.publish(draft.id, manifest.certificate);
  if (again.id !== run.id || trace.http.length !== before) throw new Error('Repeated publish must only observe the existing Run');
  say(`返回同一个 Run ${again.id}，新增远端请求 0 个`);

  section('关闭并重新打开存储，查看结果');
  await engine.close(); engine = open();
  draft = await engine.getDraft(manifest.draftId);
  const bindings = Object.values(await engine.getBindings(draft.id));
  const refs = catalogRefs(draft);
  const roleOf = nodeId => Object.keys(refs).find(role => refs[role] === nodeId);
  say(`Draft 状态：${draft.status}，version ${draft.version}`);
  for (const role of Object.keys(ROLE)) say(`${ROLE[role]}  → ${bindings.find(b => roleOf(b.nodeId) === role)?.remoteId ?? '(无 Binding)'}`);

  const products = (await listAll(request, '/v1/products', {})).filter(p => p.metadata?.experiment === manifest.experiment);
  const prices = products.length === 1 ? await listAll(request, '/v1/prices', { product: products[0].id }) : [];
  if (products.length !== 1 || prices.length !== 2 || bindings.length !== 3 || !bindings.every(b => [...products, ...prices].some(o => o.id === b.remoteId))) {
    throw new Stop(`远端核对不一致：Product ${products.length} 个，Price ${prices.length} 个，Binding ${bindings.length} 个。状态已保存，请检查 trace.json。`);
  }
  say(`远端核对（只读 GET）：Product 1 个，Price 2 个，与 Binding 一致`);
  if (!offline) say(`在 Stripe Dashboard（测试模式）搜索 ${products[0].id} 可以看到这个商品`);

  const all = trace.http, posts = all.filter(r => r.method === 'POST').length;
  console.log(`\n完成。本次运行写请求 ${writes()} 个；这个状态目录累计写请求 ${posts} 个、读请求 ${all.length - posts} 个。`);
  console.log(`再次运行同一命令会打开同一个 Draft，不会重复创建${offline ? '；想从头再演示一遍，删掉该目录即可' : ''}。`);
  console.log(`完整请求记录：${relative(process.cwd(), tracePath)}`);
  trace.sessions.at(-1).finishedAt = new Date().toISOString(); saveTrace();
} catch (error) {
  trace.sessions.at(-1).failure = error.message; saveTrace();
  console.error(`\n停止：${error.message}\n状态已保存在 ${shown}；再次运行同一命令会从这里继续。`);
  if (!(error instanceof Stop)) console.error(error.stack);
  process.exitCode = 1;
} finally {
  await engine.close();
}
