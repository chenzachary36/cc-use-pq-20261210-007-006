import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server/index.js';
import { baseline, pick } from './cases.js';

async function running(t, filesystem = false) {
  const root = filesystem ? await mkdtemp(join(tmpdir(), 'transfer-web-')) : process.cwd();
  if (filesystem) t.after(() => rm(root, { recursive: true, force: true }));
  const server = makeServer({ root });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const address = 'http://127.0.0.1:' + server.address().port;
  const get = path => fetch(address + path);
  const post = (path, key, payload) => fetch(address + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Request': key },
    body: JSON.stringify(payload),
  });
  return { get, post, address, root };
}

async function quote(http, cargo) {
  const response = await http.post('/api/preview', 'ignored', { cargo });
  assert.equal(response.status, 200);
  const payload = await response.json();
  return pick(payload, 'T11 R21 S31');
}

async function record(http, cargo, key = 'book_http') {
  const route = (await quote(http, cargo)).key;
  const response = await http.post('/api/journeys', key, { cargo, route });
  assert.equal(response.status, 201);
  return response.json();
}

test('并发提交的旧方案按真实舱位裁决，未办理请求不能消耗任何路段', async (t) => {
  const http = await running(t);
  const cargoA = { ...baseline, label: '甲路批次' };
  const cargoB = { ...baseline, label: '乙路批次' };
  const [planA, planB] = await Promise.all([quote(http, cargoA), quote(http, cargoB)]);
  assert.equal(planA.legs[0].free.mass, 760);
  assert.equal(planB.legs[0].free.mass, 760);
  const attempts = await Promise.all([
    http.post('/api/journeys', 'race-a', { cargo: cargoA, route: planA.key }),
    http.post('/api/journeys', 'race-b', { cargo: cargoB, route: planB.key }),
  ]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [201, 409]);
  const winner = await attempts.find(response => response.status === 201).json();
  const loser = await attempts.find(response => response.status === 409).json();
  assert.equal(loser.code, 'route_changed');
  assert.match(loser.details.notices.join(''), /剩余舱位或载重不足/);
  const board = await (await http.get('/api/board')).json();
  assert.deepEqual(board.jobs.map(job => job.id), [winner.id]);
  const river = await (await http.get('/api/capacity?place=river')).json();
  assert.ok(river.legs.every(leg => leg.from === 'river' || leg.to === 'river'));
  const used = river.legs.find(leg => leg.id === 'T11');
  assert.equal(used.freeMass, 280);
  assert.deepEqual(used.references, [{ id: winner.id, status: 'planned', units: 1, mass: 480 }]);
  const another = await http.post('/api/preview', 'fresh', { cargo: cargoB });
  const available = (await another.json()).routes;
  assert.equal(pick({ routes: available }, 'T11 R21 S31'), undefined);
  assert.ok(pick({ routes: available }, 'T13 S33'));
});

test('浏览器可用的载荷、详情与原始导出均反映同一次晚点释放', async (t) => {
  const http = await running(t);
  const layout = await http.get('/api/layout');
  assert.equal(layout.status, 200);
  assert.equal(layout.headers.get('cache-control'), 'no-store');
  const compact = await layout.json();
  assert.equal(compact.legs, undefined);
  assert.ok(compact.facilities.some(facility => facility.id === 'river' && facility.handling.precision === 25));
  const row = await record(http, baseline);
  const endpoint = '/api/journeys/' + row.id;
  const loaded = await http.post(endpoint + '/handover', 'load_http',
    { leg: 'T11', version: 1, kind: 'load', at: 440, evidence: '出库签字' });
  assert.equal(loaded.status, 200);
  assert.equal((await loaded.json()).state, 'in_transit');
  const received = await http.post(endpoint + '/handover', 'receive_http',
    { leg: 'T11', version: 2, kind: 'receive', at: 580, evidence: '晚点记录' });
  assert.equal(received.status, 200);
  const changed = await received.json();
  assert.equal(changed.state, 'needs_replan');
  const detail = await (await http.get(endpoint)).json();
  assert.equal(detail.events[2].evidence, '晚点记录');
  assert.deepEqual(detail.connections[0].released, ['R21', 'S31']);
  assert.equal(detail.delivery, null);
  const cached = await http.post(endpoint + '/handover', 'receive_http',
    { leg: 'T11', version: 2, kind: 'receive', at: 580, evidence: '晚点记录' });
  assert.deepEqual(await cached.json(), changed);
  const evidence = await http.get(endpoint + '/evidence.csv');
  assert.equal(evidence.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(evidence.headers.get('content-disposition'), 'attachment; filename="transfer-' + row.id + '.csv"');
  const csv = await evidence.text();
  assert.match(csv, /晚点记录/);
  assert.match(csv, /"R21 S31"/);
  assert.match(csv, /"已释放"/);
  const board = await (await http.get('/api/board')).json();
  assert.equal(board.jobs[0].moves, undefined);
  assert.equal(board.jobs[0].events, undefined);
  assert.equal(board.jobs[0].at, 'river');
});

test('签收时间更正与现场再核走同一事务入口，旧查询与 CSV 继续有效', async (t) => {
  const http = await running(t);
  const row = await record(http, baseline);
  const endpoint = '/api/journeys/' + row.id;
  await (await http.post(endpoint + '/handover', 'h-load',
    { leg: 'T11', version: 1, kind: 'load', at: 450, evidence: '出库签字' })).json();
  await (await http.post(endpoint + '/handover', 'h-recv',
    { leg: 'T11', version: 2, kind: 'receive', at: 550, evidence: '双湾原签收' })).json();

  // 更正后赶不上窗口：待装段释放
  const corrected = await http.post(endpoint + '/correct', 'h-correct',
    { leg: 'T11', version: 3, at: 565, basis: '手写凭证实收时刻' });
  assert.equal(corrected.status, 200);
  const correctedBody = await corrected.json();
  assert.equal(correctedBody.state, 'needs_replan');
  assert.deepEqual(correctedBody.events.at(-1).released, ['R21', 'S31']);

  // 原 GET 详情查询方式不变，且带回更正与可更正信息
  const detail = await (await http.get(endpoint)).json();
  assert.equal(detail.events.find(e => e.type === 'received').evidence, '双湾原签收');
  assert.equal(detail.events.at(-1).evidence, '手写凭证实收时刻');
  assert.deepEqual(detail.correctable, ['T11']);

  // 旧 CSV 导出地址仍可打开，并包含更正依据
  const csv = await (await http.get(endpoint + '/evidence.csv')).text();
  assert.match(csv, /签收时间更正/);
  assert.match(csv, /手写凭证实收时刻/);

  // 幂等重放
  const replay = await http.post(endpoint + '/correct', 'h-correct',
    { leg: 'T11', version: 3, at: 565, basis: '手写凭证实收时刻' });
  assert.deepEqual(await replay.json(), correctedBody);

  // 续派后制造已实装冲突，转入现场再核
  const plan = await (await http.post('/api/preview', 'h-plan', { id: row.id })).json();
  const route = plan.routes.find(r => r.legs.map(l => l.id).join(' ') === 'R22 S32').key;
  let current = await (await http.post(endpoint + '/rebook', 'h-rebook',
    { version: correctedBody.version, route })).json();
  current = await (await http.post(endpoint + '/handover', 'h-load2',
    { leg: 'R22', version: current.version, kind: 'load', at: 610, evidence: '江运实装' })).json();
  // 将 T11 实收再改晚，使 R22 实装时刻早于换装就绪
  const disputed = await http.post(endpoint + '/correct', 'h-correct2',
    { leg: 'T11', version: current.version, at: 590, basis: '二次实收更正' });
  const disputedBody = await disputed.json();
  assert.equal(disputedBody.state, 'needs_verification');
  const disputedDossier = await (await http.get(endpoint)).json();
  assert.equal(disputedDossier.openDispute.leg, 'R22');
  // 等待核对期间冻结交接
  const blocked = await http.post(endpoint + '/handover', 'h-blocked',
    { leg: 'R22', version: disputedBody.version, kind: 'receive', at: 760, evidence: 'x' });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'verification_open');
  // 现场再核解除
  const verified = await http.post(endpoint + '/verify', 'h-verify', {
    leg: 'R22', version: disputedBody.version, at: 620, evidence: '港调舱单确认',
  });
  assert.equal(verified.status, 200);
  const verifiedBody = await verified.json();
  assert.equal(verifiedBody.state, 'in_transit');
  // 无争议时再核被拒
  const noDispute = await http.post(endpoint + '/verify', 'h-verify2', {
    leg: 'R22', version: verifiedBody.version, at: 620, evidence: 'x',
  });
  assert.equal((await noDispute.json()).code, 'no_dispute');
});

test('版本冲突、重复编号和错误入口保留可区分的业务返回', async (t) => {
  const http = await running(t);
  const row = await record(http, baseline);
  const endpoint = '/api/journeys/' + row.id;
  const cancel = await http.post(endpoint + '/cancel', 'cancel_http', { version: 1, reason: '备件撤单' });
  assert.equal(cancel.status, 200);
  const reuse = await http.post(endpoint + '/cancel', 'cancel_http', { version: 1, reason: '改写原因' });
  assert.equal(reuse.status, 409);
  assert.equal((await reuse.json()).code, 'receipt_conflict');
  const stale = await http.post(endpoint + '/handover', 'new_http',
    { version: 1, leg: 'T11', kind: 'load', at: 440, evidence: '晚到操作' });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'version_changed');
  const method = await http.get(endpoint + '/cancel');
  assert.equal(method.status, 405);
  const invalidTrack = await http.get('/api/journeys/' + '0'.repeat(36));
  assert.equal(invalidTrack.status, 404);
  assert.equal((await invalidTrack.json()).code, 'unknown_journey');
  const unknownPlace = await http.get('/api/capacity?place=none');
  assert.equal(unknownPlace.status, 404);
  assert.equal((await unknownPlace.json()).code, 'unknown_facility');
  const persisted = await (await http.get(endpoint)).json();
  assert.equal(persisted.events.length, 2);
  assert.equal(persisted.events[1].reason, '备件撤单');
});

test('错误正文、媒体类型和超出负载上限的请求返回明确协议状态', async (t) => {
  const http = await running(t);
  for (const [body, type, status, code] of [
    ['{broken', 'application/json', 400, 'invalid_json'],
    ['[]', 'application/json', 400, 'invalid_json'],
    ['null', 'application/json', 400, 'invalid_json'],
    ['{}', 'text/plain', 415, 'json_required'],
    [JSON.stringify({ cargo: 'a'.repeat(18000) }), 'application/json', 413, 'too_large'],
  ]) {
    const response = await fetch(http.address + '/api/preview', {
      method: 'POST', body, headers: { 'Content-Type': type },
    });
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  }
  const board = await (await http.get('/api/board')).json();
  assert.deepEqual(board.jobs, []);
});

test('服务只开放构建入口、样式和哈希脚本，页面可直接打开片段链接', async (t) => {
  const http = await running(t, true);
  await mkdir(join(http.root, 'assets'));
  await Promise.all([
    writeFile(join(http.root, 'index.html'), '<main>联运</main>'),
    writeFile(join(http.root, 'desk.css'), 'main { display: block }'),
    writeFile(join(http.root, 'assets', 'desk-abi123.js'), 'document.title = "交接"'),
    writeFile(join(http.root, 'journal.sqlite3'), 'local only'),
  ]);
  const home = await http.get('/#atlas');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('cache-control'), 'no-cache');
  assert.match(await home.text(), /联运/);
  const styles = await http.get('/desk.css');
  assert.match(styles.headers.get('content-type'), /^text\/css/);
  const script = await http.get('/assets/desk-abi123.js');
  assert.match(script.headers.get('cache-control'), /immutable/);
  assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await http.get('/journal.sqlite3')).status, 404);
  assert.equal((await http.get('/assets/missing.js')).status, 404);
  assert.equal((await http.get('/assets/..%2fjournal.sqlite3')).status, 404);
});
