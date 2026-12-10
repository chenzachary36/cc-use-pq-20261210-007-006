import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDesk } from '../dispatch/store.js';
import { dossier, exportEvidence } from '../dispatch/evidence.js';
import { baseline, book, correct, deck, leg, move, pick, verifyOnSite } from './cases.js';

function started(db) {
  const row = book(db);
  const loaded = move(db, row, 'load', 450, '澄江出库');
  return move(db, loaded, 'receive', 550, '双湾原签收');
}

test('更正不影响接续时保留原签收证据，后程仍按原承诺办理', (t) => {
  const db = deck(t);
  let row = started(db);
  row = correct(db, row, 'T11', 548, '门卫到站单与实收复核');
  assert.equal(row.state, 'booked');
  assert.deepEqual(row.moves.map(item => item.status), ['received', 'planned', 'planned']);
  const event = row.events.find(item => item.type === 'receive_corrected');
  assert.equal(event.originalAt, 550);
  assert.equal(event.correctedAt, 548);
  assert.equal(event.evidence, '门卫到站单与实收复核');
  assert.deepEqual(event.released, []);
  assert.deepEqual(event.conflicts, []);
  // 原签收事件与凭证仍在证据流中
  assert.ok(row.events.some(item => item.type === 'received' && item.at === 550 && item.evidence === '双湾原签收'));
  assert.equal(row.moves[0].received, 548);
  assert.equal(leg(db, 'R21').usedSlots, 1);
  assert.deepEqual(dossier(row).correctable, ['T11']);
  assert.equal(dossier(row).openDispute, null);
});

test('更正后赶不上原窗口时释放待装舱位并可从最后签收站续派', (t) => {
  const db = deck(t);
  let row = started(db);
  row = correct(db, row, 'T11', 565, '手写凭证以实收时刻为准');
  assert.equal(row.state, 'needs_replan');
  assert.deepEqual(row.moves.map(item => [item.leg.id, item.status]), [
    ['T11', 'received'], ['R21', 'released'], ['S31', 'released'],
  ]);
  assert.deepEqual(row.events.at(-1).released, ['R21', 'S31']);
  assert.equal(leg(db, 'R21').usedSlots, 0);
  assert.equal(leg(db, 'S31').usedSlots, 0);
  // 前段实占不退
  assert.equal(leg(db, 'T11').references[0].status, 'received');
  const plan = db.preview({ id: row.id });
  assert.deepEqual(plan.start, { from: 'river', ready: 565, incoming: true });
  const replacement = pick(plan, 'R22 S32');
  row = db.action('rebook', row.id, 'resume', { version: row.version, route: replacement.key });
  assert.equal(row.state, 'booked');
  assert.deepEqual(row.moves.slice(-2).map(item => [item.leg.id, item.status]), [
    ['R22', 'planned'], ['S32', 'planned'],
  ]);
  assert.deepEqual(row.events.at(-1).legs, ['R22', 'S32']);
  // 新锁定的续派舱位重新计入台账
  assert.equal(leg(db, 'R22').usedSlots, 1);
});

test('后程已实装时占用不退，时间冲突的路段转入现场再核，其余接续保留', (t) => {
  const db = deck(t);
  let row = started(db);
  row = move(db, row, 'load', 575, '双湾江运实装');
  assert.equal(row.state, 'in_transit');
  row = correct(db, row, 'T11', 560, '到站与实收两个时刻，取实收');
  assert.equal(row.state, 'needs_verification');
  assert.equal(row.moves[1].status, 'in_transit');
  assert.deepEqual(row.moves[1].dispute, { foundAt: 585, knownAt: 575, recordedAt: row.version });
  assert.equal(row.moves[2].status, 'planned');
  assert.equal(dossier(row).openDispute.leg, 'R21');
  // 实装占用仍在台账，未退回可售
  assert.equal(leg(db, 'R21').references[0].status, 'in_transit');
  // 等待核对期间冻结后续办理
  assert.throws(() => move(db, row, 'receive', 700, '北堤签收'), { code: 'verification_open' });
  assert.throws(() => db.preview({ id: row.id }), { code: 'verification_open' });
  assert.throws(() => correct(db, row, 'T11', 562, '再次更正'), { code: 'verification_open' });
  row = verifyOnSite(db, row, 'R21', 590, '港调确认江运舱单实装有效');
  assert.equal(row.state, 'in_transit');
  assert.equal(row.moves[1].dispute, undefined);
  assert.equal(row.events.at(-1).type, 'verification');
  assert.equal(row.events.at(-1).evidence, '港调确认江运舱单实装有效');
  // 恢复正常交接
  row = move(db, row, 'receive', 650, '北堤签收');
  assert.equal(row.state, 'booked');
});

test('签收更正的输入、版本与路段范围受保护', (t) => {
  const db = deck(t);
  const row = started(db);
  assert.throws(() => correct(db, row, 'R21', 700, '未签收路段'), { code: 'leg_not_received' });
  assert.throws(() => correct(db, row, 'T11', 550, '相同时间'), { code: 'unchanged_correction' });
  assert.throws(() => correct(db, row, 'T11', 440, '早于实装'), { code: 'correction_window' });
  assert.throws(() => correct(db, row, 'T11', 560, ''), { code: 'invalid_note' });
  assert.throws(() => db.action('correct', row.id, 'stale', {
    leg: 'T11', at: 560, basis: '旧版本', version: row.version + 1,
  }), { code: 'version_changed' });
  assert.throws(() => db.action('verify', row.id, 'no-dispute', {
    leg: 'T11', at: 560, evidence: '无争议', version: row.version,
  }), { code: 'no_dispute' });
  assert.equal(db.get(row.id).events.length, row.events.length);
});

test('CSV 与 dossier 保留原签收、更正依据、再核说明和待再核状态', (t) => {
  const db = deck(t);
  let row = started(db);
  row = move(db, row, 'load', 575, '双湾江运实装');
  row = correct(db, row, 'T11', 560, '取实收时刻');
  const csv = exportEvidence(row, db.schedule());
  assert.ok(csv.includes('签收时间更正'));
  assert.ok(csv.includes('双湾原签收'));
  assert.ok(csv.includes('取实收时刻'));
  assert.ok(csv.includes('R21 需再核'));
  assert.match(csv, /在途（待再核）/);
  // 表头新增两列
  assert.ok(csv.includes('原签收分钟') && csv.includes('再核说明'));
  row = verifyOnSite(db, row, 'R21', 590, '现场核对通过凭证');
  const after = exportEvidence(row, db.schedule());
  assert.ok(after.includes('现场再核') && after.includes('现场核对通过凭证'));
  assert.ok(!after.includes('待再核'));
});

test('同一请求编号重放更正返回同一结果，不重复写入', (t) => {
  const db = deck(t);
  const row = started(db);
  const payload = { leg: 'T11', at: 565, basis: '手写凭证实收', version: row.version };
  const first = db.action('correct', row.id, 'same-key', payload);
  const again = db.action('correct', row.id, 'same-key', payload);
  assert.deepEqual(again, first);
  assert.equal(db.get(row.id).events.filter(e => e.type === 'receive_corrected').length, 1);
  void baseline;
});
