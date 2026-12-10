import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDesk } from '../dispatch/store.js';
import { exportEvidence, dossier } from '../dispatch/evidence.js';
import { createSchedule } from '../network/schedule.js';
import { baseline, book, deck, leg, move, pick, preview } from './cases.js';

test('晚点签收保留实际使用但释放后续占用，从最后签收站重新办理至实收', (t) => {
  const db = deck(t);
  const first = book(db);
  assert.equal(leg(db, 'T11').freeMass, 280);
  assert.equal(leg(db, 'S31').freeSlots, 2);
  const loaded = move(db, first, 'load', 450, '库区装载');
  assert.equal(loaded.state, 'in_transit');
  assert.equal(leg(db, 'T11').references[0].status, 'in_transit');
  const missed = move(db, loaded, 'receive', 565, '双湾到货');
  assert.equal(missed.state, 'needs_replan');
  assert.equal(missed.version, 3);
  assert.equal(leg(db, 'T11').freeMass, 280);
  assert.equal(leg(db, 'T11').references[0].status, 'received');
  assert.equal(leg(db, 'R21').freeSlots, 3);
  assert.equal(leg(db, 'S31').freeSlots, 3);
  assert.deepEqual(dossier(missed).connections, [{
    sequence: 4, type: 'missed_transfer', at: 565, facility: 'river', ready: 590, cutoff: 575,
    released: ['R21', 'S31'],
  }]);
  const choices = db.preview({ id: first.id });
  assert.deepEqual(choices.start, { from: 'river', ready: 565, incoming: true });
  assert.equal(choices.version, 3);
  assert.equal(pick(choices, 'R21 S31'), undefined);
  const replacement = pick(choices, 'R22 S32');
  assert.equal(replacement.arrival, 900);
  const replanned = db.action('rebook', first.id, 'resume', { version: missed.version, route: replacement.key });
  assert.deepEqual(replanned.moves.map(move => move.status), ['received', 'released', 'released', 'planned', 'planned']);
  assert.equal(leg(db, 'R22').freeMass, 1720);
  const riverLoad = move(db, replanned, 'load', 610, '江运装载');
  const riverDone = move(db, riverLoad, 'receive', 760, '北堤实际签收');
  assert.equal(riverDone.state, 'booked');
  const seaLoad = move(db, riverDone, 'load', 790, '外海接驳装载');
  const delivered = move(db, seaLoad, 'receive', 1051, '最终签收');
  assert.equal(delivered.state, 'delivered');
  assert.equal(dossier(delivered).delivery.late, true);
  assert.equal(db.board()[0].next, null);
  assert.equal(db.board()[0].at, 'wind');
  assert.equal(leg(db, 'S32').freeSlots, 3);
  const csv = exportEvidence(delivered, db.schedule());
  assert.ok(csv.includes('北堤实际签收'));
  assert.ok(csv.includes('"R21 S31"'));
  assert.ok(csv.includes('"T11","澄江备件库","双湾中转站","470","490","550","已签收","450","565"'));
});

test('装载与签收的先后、版本和当次班次受同一事务保护', (t) => {
  const db = deck(t);
  const row = book(db);
  assert.throws(() => move(db, row, 'receive', 550, '过早登记'), { code: 'load_required' });
  assert.throws(() => move(db, row, 'load', 471, '已过截止'), { code: 'loading_window' });
  assert.deepEqual(db.get(row.id), row);
  const loaded = move(db, row, 'load', 470, '截止时锁定');
  assert.throws(() => db.action('handover', row.id, 'out-of-order', {
    kind: 'receive', leg: 'S31', at: 800, evidence: '越站签收', version: loaded.version,
  }), { code: 'leg_changed' });
  assert.throws(() => move(db, loaded, 'receive', 489, '早于出发'), { code: 'receive_window' });
  assert.throws(() => move(db, loaded, 'load', 470, '重复装载'), { code: 'already_loaded' });
  assert.throws(() => db.action('cancel', row.id, 'cancel-after-load', {
    version: row.version, reason: '当班撤回',
  }), { code: 'version_changed' });
  assert.throws(() => db.action('cancel', row.id, 'cancel-after-load', {
    version: loaded.version, reason: '当班撤回',
  }), { code: 'already_started' });
  assert.throws(() => db.preview({ id: row.id }), { code: 'journey_active' });
  assert.equal(db.get(row.id).events.length, 2);
  assert.equal(leg(db, 'T11').usedMass, 480);
});

test('准点签收后按对应货型等待换装完成，已开始派运不能撤回', (t) => {
  const db = deck(t);
  const row = book(db);
  const loaded = move(db, row, 'load', 450, '澄江出库');
  const received = move(db, loaded, 'receive', 550, '双湾签收');
  assert.deepEqual(received.moves.map(move => move.status), ['received', 'planned', 'planned']);
  assert.throws(() => move(db, received, 'load', 574, '提早入闸'), { code: 'loading_window' });
  assert.throws(() => db.action('cancel', row.id, 'not-wholly-open', {
    version: received.version, reason: '已有部分交接',
  }), { code: 'already_started' });
  const exact = move(db, received, 'load', 575, '达到换装时间');
  assert.equal(exact.moves[1].loaded, 575);
  assert.equal(exact.state, 'in_transit');
  assert.equal(exact.events.at(-1).facility, 'river');
  assert.equal(leg(db, 'R21').references[0].status, 'in_transit');
});

test('撤回前原子释放原占用且保留原因，已释放舱位可复用', (t) => {
  const db = deck(t);
  const row = book(db);
  const cancelled = db.action('cancel', row.id, 'stop', { version: row.version, reason: '备件改由近岸库存提供' });
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.version, 2);
  assert.deepEqual(cancelled.events[1].released, ['T11', 'R21', 'S31']);
  assert.ok(cancelled.events[1].reason.includes('近岸'));
  assert.deepEqual(cancelled.moves.map(move => move.status), ['released', 'released', 'released']);
  assert.equal(leg(db, 'T11').freeMass, 760);
  assert.equal(leg(db, 'S31').usedSlots, 0);
  const replacement = book(db, 'replacement');
  assert.notEqual(replacement.id, row.id);
  assert.equal(leg(db, 'T11').freeMass, 280);
  assert.equal(db.board().length, 2);
});

test('新方案竞争失败不会释放旧舱位，成功切换只释放待装班次', (t) => {
  const db = deck(t);
  const row = book(db);
  let alternative = pick(db.preview({ id: row.id }), 'T13 S33');
  const other = book(db, 'another', { ...baseline, mass: 1100 }, 'T13 S33');
  assert.throws(() => db.action('rebook', row.id, 'attempt', { version: 1, route: alternative.key }),
    { code: 'route_changed' });
  assert.equal(db.get(row.id).state, 'booked');
  assert.equal(leg(db, 'T11').usedMass, 480);
  assert.equal(leg(db, 'S33').usedMass, 1100);
  db.action('cancel', other.id, 'remove', { version: 1, reason: '释放竞占' });
  alternative = pick(db.preview({ id: row.id }), 'T13 S33');
  const changed = db.action('rebook', row.id, 'attempt', { version: 1, route: alternative.key });
  assert.equal(changed.version, 2);
  assert.equal(changed.events.at(-1).type, 'rebooked');
  assert.deepEqual(changed.events.at(-1).released, ['T11', 'R21', 'S31']);
  assert.equal(leg(db, 'S33').usedMass, 480);
  assert.equal(leg(db, 'T11').usedMass, 0);
});

test('请求编号幂等，重启保留班次、状态和原始精确回执', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'transfer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbpath = join(dir, 'day.sqlite3');
  let before = openDesk(dbpath);
  const cargo = { ...baseline };
  const route = pick(preview(before, cargo), 'T11 R21 S31').key;
  const first = before.action('book', null, 'persistent', { cargo, route });
  const loaded = move(before, first, 'load', 455, '维修件装载');
  before.close();
  const otherSchedule = createSchedule();
  otherSchedule.day = '2028-06-30';
  const db = deck(t, dbpath, otherSchedule);
  assert.deepEqual(db.get(first.id), loaded);
  assert.equal(db.schedule().day, '2028-06-15');
  assert.deepEqual(db.action('book', null, 'persistent', { route, cargo: { ...cargo } }), first);
  assert.throws(() => db.action('book', null, 'persistent', { cargo: { ...cargo, mass: 100 }, route }),
    { code: 'receipt_conflict' });
  assert.equal(db.get(first.id).version, 2);
  assert.equal(db.board().length, 1);
  assert.equal(leg(db, 'T11').references[0].status, 'in_transit');
});

test('CSV 源保留值并安全引用会议凭证和包含符号的货件名', (t) => {
  const db = deck(t);
  const cargo = { ...baseline, label: '=外海, “备件”' };
  const row = book(db, 'csv', cargo);
  const loaded = move(db, row, 'load', 455, '@班次 "核验", 已装载');
  const current = exportEvidence(loaded, db.schedule());
  assert.equal(current.charCodeAt(0), 0xfeff);
  assert.ok(current.includes(`"'=外海, “备件”"`));
  assert.ok(current.includes(`"'@班次 ""核验"", 已装载"`));
  assert.equal(loaded.events.at(-1).evidence, '@班次 "核验", 已装载');
  assert.ok(current.endsWith('\r\n'));
});
