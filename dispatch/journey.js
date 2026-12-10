import { randomUUID } from 'node:crypto';
import { allocate, releasePending } from './capacity.js';
import { integer, note, reject, revision } from './errors.js';
import { originOf, shipment } from '../network/itinerary.js';
import { earliestCutoff } from '../network/schedule.js';

function append(row, type, facts) {
  row.events.push({ sequence: row.events.length + 1, type, ...facts });
}

export function nextMove(row) {
  return row.moves.find(move => move.status === 'in_transit' || move.status === 'planned');
}

export function startOf(row) {
  if (row.state !== 'booked' && row.state !== 'needs_replan') {
    reject('journey_active', '在途、完成或撤回的任务不能生成续派方案');
  }
  const last = row.moves.findLast(move => move.status === 'received');
  if (last) {
    return { from: last.leg.to, ready: last.received, incoming: true };
  }
  return originOf(row.cargo);
}

function verifyVersion(row, input) {
  if (row.version !== revision(input.version)) {
    reject('version_changed', '此记录已有更新，请查看当前交接状态');
  }
}

export function book(context, input) {
  const cargo = shipment(input.cargo ?? {}, context.schedule);
  const start = originOf(cargo);
  const moves = allocate(context, cargo, start, input.route);
  const row = { id: randomUUID(), version: 1, state: 'booked', cargo, moves, events: [] };
  append(row, 'booked', { at: start.ready, legs: moves.map(move => move.leg.id), facility: start.from });
  return row;
}

export function rebook(context, row, input) {
  verifyVersion(row, input);
  const start = startOf(row);
  const moves = allocate(context, row.cargo, start, input.route, row.id);
  const released = releasePending(row);
  row.moves.push(...moves);
  row.state = 'booked';
  append(row, 'rebooked', { at: start.ready, legs: moves.map(move => move.leg.id), released, facility: start.from });
}

function load(context, row, move, at, evidence) {
  if (move.status !== 'planned') reject('already_loaded', '该班次已装载，请登记签收');
  const start = startOf(row);
  const ready = earliestCutoff(context.index, move.leg.from, start.ready, row.cargo.freightClass, start.incoming);
  if (at < ready || at > move.leg.cutoff) {
    reject('loading_window', '装载登记须在备妥并完成换装后、接货截止前');
  }
  move.status = 'in_transit';
  move.loaded = at;
  row.state = 'in_transit';
  append(row, 'loaded', { at, leg: move.leg.id, facility: move.leg.from, evidence });
}

function receive(context, row, move, at, evidence) {
  if (move.status !== 'in_transit') reject('load_required', '签收前需有本班装载凭证');
  if (at < move.leg.depart || at < move.loaded) {
    reject('receive_window', '签收时间不得早于班次出发');
  }
  move.status = 'received';
  move.received = at;
  append(row, 'received', { at, leg: move.leg.id, facility: move.leg.to, evidence });
  const next = nextMove(row);
  if (!next) {
    row.state = 'delivered';
    append(row, 'delivered', { at, facility: move.leg.to, late: at > row.cargo.due });
    return;
  }
  const ready = earliestCutoff(context.index, move.leg.to, at, row.cargo.freightClass, true);
  if (ready > next.leg.cutoff) {
    const released = releasePending(row);
    row.state = 'needs_replan';
    append(row, 'missed_transfer', { at, facility: move.leg.to, ready, cutoff: next.leg.cutoff, released });
  } else {
    row.state = 'booked';
  }
}

export function handover(context, row, input) {
  verifyVersion(row, input);
  const move = nextMove(row);
  if (!move || input.leg !== move.leg.id) reject('leg_changed', '请按当前班次办理交接');
  const at = integer(input.at, '证据时间', context.schedule.startsAt, 2879);
  const evidence = note(input.evidence);
  if (input.kind === 'load') {
    load(context, row, move, at, evidence);
  } else if (input.kind === 'receive') {
    receive(context, row, move, at, evidence);
  } else {
    reject('invalid_kind', '请选择装载或签收', 400);
  }
}

export function cancel(_context, row, input) {
  verifyVersion(row, input);
  if (row.state !== 'booked' || row.moves.some(move => move.status === 'received')) {
    reject('already_started', '已启程的任务须保留实际交接，不可撤回');
  }
  const released = releasePending(row);
  row.state = 'cancelled';
  append(row, 'cancelled', { at: row.cargo.ready, released, reason: note(input.reason) });
}
