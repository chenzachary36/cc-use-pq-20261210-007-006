import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocate } from '../dispatch/capacity.js';
import { itineraries, originOf, shipment } from '../network/itinerary.js';
import { createSchedule, earliestCutoff, indexSchedule, minuteLabel } from '../network/schedule.js';
import { baseline, book, deck, pick, preview } from './cases.js';

test('标准精密件先到路线必须穿过三个方式各自的接货窗口', (t) => {
  const db = deck(t);
  const plans = preview(db);
  assert.deepEqual(plans.start, { from: 'inland', ready: 420, incoming: false });
  const first = plans.routes[0];
  assert.equal(first.arrival, 780);
  assert.equal(first.transfers, 2);
  assert.deepEqual(first.legs.map(({ id, mode }) => [id, mode]), [
    ['T11', 'road'], ['R21', 'river'], ['S31', 'sea'],
  ]);
  assert.deepEqual(first.legs.map(leg => leg.cutoff), [470, 575, 690]);
  const south = pick(plans, 'T13 S33');
  assert.equal(south.arrival, 820);
  assert.equal(south.transfers, 1);
  assert.ok(plans.routes.every(route => route.legs.every(leg => leg.fits)));
});

test('同一分钟完成换装允许接力，超过接货分界则返回清晰原因', (t) => {
  const schedule = createSchedule();
  const index = indexSchedule(schedule);
  assert.equal(earliestCutoff(index, 'river', 550, 'precision', true), 575);
  assert.equal(earliestCutoff(index, 'river', 550, 'precision', false), 550);
  const original = deck(t);
  assert.ok(pick(preview(original), 'T11 R21 S31'));
  schedule.legs.find(leg => leg.id === 'T11').arrive = 551;
  const db = deck(t, ':memory:', schedule);
  const now = preview(db, { ...baseline, due: 800 });
  assert.equal(pick(now, 'T11 R21 S31'), undefined);
  assert.deepEqual(now.routes, []);
  assert.match(now.notices.join(''), /已过接货截止/);
  assert.match(now.notices.join(''), /晚于要求到达/);
});

test('两类容量各自约束，不接收该货型的船也无法用余量替代', (t) => {
  const db = deck(t);
  const overweight = preview(db, { ...baseline, mass: 761 });
  assert.ok(overweight.routes.every(route => !route.legs.some(leg => leg.id === 'T11')));
  const requiresThree = preview(db, { ...baseline, units: 3, mass: 200 });
  assert.ok(requiresThree.routes.every(route => !route.legs.some(leg => leg.slots < 3)));
  const oversized = preview(db, { ...baseline, freightClass: 'oversize', due: 850 });
  assert.deepEqual(oversized.routes, []);
  assert.match(oversized.notices.join(''), /货型不适配/);
  assert.ok(preview(db, { ...baseline, freightClass: 'oversize' }).routes.length > 0);
});

test('截单边界按备妥时间与站点来源处理，晚到工作日切换有可读时间', (t) => {
  const db = deck(t);
  const accepted = preview(db, { ...baseline, ready: 470 });
  assert.ok(pick(accepted, 'T11 R21 S31'));
  const missed = preview(db, { ...baseline, ready: 471 });
  assert.equal(pick(missed, 'T11 R21 S31'), undefined);
  const port = preview(db, { ...baseline, origin: 'outer', ready: 690 });
  assert.deepEqual(port.routes[0].legs.map(leg => leg.id), ['S31']);
  assert.equal(port.routes[0].transfers, 0);
  assert.equal(minuteLabel(450), '07:30');
  assert.equal(minuteLabel(1440 + 67), '次日 01:07');
});

test('不相干班次的占用不修改既有报价标识，剩余量改变的同路线仍可办', (t) => {
  const db = deck(t);
  const firstPreview = pick(preview(db), 'T11 R21 S31');
  const otherCargo = { ...baseline, mass: 180, label: '同线标准件' };
  book(db, 'neighbor', otherCargo);
  const current = pick(preview(db), 'T11 R21 S31');
  assert.equal(current.key, firstPreview.key);
  assert.equal(current.legs[0].free.mass, 580);
  const retained = db.action('book', null, 'second', { cargo: baseline, route: firstPreview.key });
  assert.deepEqual(retained.moves.map(move => move.leg.id), ['T11', 'R21', 'S31']);
  assert.notEqual(retained.id, db.board()[1].id);
});

test('货件身份、需求和换装起点均绑定路线预览', (t) => {
  const db = deck(t);
  const original = pick(preview(db), 'T11 R21 S31');
  const relabeled = { ...baseline, label: '另一件货' };
  const changed = pick(preview(db, relabeled), 'T11 R21 S31');
  assert.notEqual(original.key, changed.key);
  assert.throws(() => db.action('book', null, 'modified', { cargo: relabeled, route: original.key }),
    { code: 'route_changed' });
  assert.deepEqual(db.board(), []);
  for (const [patch, code] of [
    [{ label: ' \t' }, 'invalid_label'],
    [{ origin: 'wind' }, 'invalid_places'],
    [{ destination: 'outer' }, 'invalid_places'],
    [{ freightClass: 'hasOwnProperty' }, 'invalid_class'],
    [{ mass: 0 }, 'invalid_number'],
    [{ units: 1.5 }, 'invalid_number'],
    [{ ready: '420' }, 'invalid_number'],
    [{ due: 411 }, 'invalid_number'],
  ]) assert.throws(() => preview(db, { ...baseline, ...patch }), { code });
});

test('排序界面只显示八条，但已展示方案经再次核验仍按实际班次确认', () => {
  const schedule = createSchedule();
  const template = schedule.legs.find(leg => leg.id === 'S31');
  for (let i = 0; i < 10; i++) {
    schedule.legs.push({ ...template, id: 'A' + i, arrive: 760 + i });
  }
  const index = indexSchedule(schedule);
  const cargo = shipment({ ...baseline, origin: 'outer' }, schedule);
  const start = originOf(cargo);
  const occupied = new Map();
  const displayed = itineraries(index, occupied, cargo, start);
  assert.equal(displayed.routes.length, 8);
  assert.equal(pick(displayed, 'S31'), undefined);
  const complete = itineraries(index, occupied, cargo, start, Infinity);
  const original = pick(complete, 'S31');
  const result = allocate({ rows: [], planner: itineraries, index }, cargo, start, original.key);
  assert.equal(result[0].leg.id, 'S31');
  assert.equal(result[0].status, 'planned');
});

test('非法班次图会在索引阶段阻止启动', () => {
  const duplicate = createSchedule();
  duplicate.legs.push(duplicate.legs[0]);
  assert.throws(() => indexSchedule(duplicate), /班次定义无效/);
  const unknown = createSchedule();
  unknown.legs[0].to = 'unknown';
  assert.throws(() => indexSchedule(unknown), /班次定义无效/);
  const reversed = createSchedule();
  reversed.legs[0].cutoff = reversed.legs[0].depart;
  assert.throws(() => indexSchedule(reversed), /班次定义无效/);
});
