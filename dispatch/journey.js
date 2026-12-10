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

function openDispute(row) {
  return row.moves.find(move => move.dispute) ?? null;
}

function deriveState(row) {
  if (openDispute(row)) return 'needs_verification';
  const live = row.moves.filter(move => move.status !== 'released');
  const active = live.some(move => move.status === 'in_transit');
  const planned = live.some(move => move.status === 'planned');
  const chainComplete = live.length > 0 && live.every(move => move.status === 'received')
    && live.at(-1).leg.to === row.cargo.destination;
  if (!active && !planned) {
    if (row.state === 'cancelled') return 'cancelled';
    if (chainComplete) return 'delivered';
    if (live.some(move => move.status === 'received')) return 'needs_replan';
    return row.state;
  }
  if (active) return 'in_transit';
  if (chainComplete) return 'delivered';
  return 'booked';
}

export function startOf(row) {
  if (!['booked', 'needs_replan'].includes(row.state)) {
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
  if (openDispute(row)) reject('verification_open', '存在待现场再核路段，须先登记现场核对结果', 409);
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
  if (openDispute(row)) reject('verification_open', '存在待现场再核路段，须先登记现场核对结果', 409);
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

// 更正某条已签收路段的实收时刻：原签收证据与时刻保留在事件流中，
// 随后逐段重放换装与接货窗口——待装段赶不上即释放，已实装段无法回退，
// 时间上不能同时成立的路段转入现场再核。
export function correctReceive(context, row, input) {
  verifyVersion(row, input);
  if (row.state === 'cancelled') reject('journey_cancelled', '已撤回的派运不能更正签收', 409);
  if (openDispute(row)) reject('verification_open', '存在待现场再核路段，须先登记现场核对结果', 409);
  const target = row.moves.find(move => move.status === 'received' && move.leg.id === input.leg);
  if (!target) reject('leg_not_received', '只能更正已签收路段的实收时间', 409);
  const correctedAt = integer(input.at, '更正实收时间', context.schedule.startsAt, 2879);
  const basis = note(input.basis);
  if (correctedAt === target.received) reject('unchanged_correction', '更正后的实收时间与当前记录相同', 400);
  if (correctedAt < target.leg.depart || correctedAt < target.loaded) {
    reject('correction_window', '更正的实收时间不得早于本班次出发与实际装载', 400);
  }
  const originalAt = target.received;
  target.received = correctedAt;

  const start = row.moves.indexOf(target);
  let ready = correctedAt;
  let place = target.leg.to;
  const released = [];
  const conflicts = [];
  for (let i = start + 1; i < row.moves.length; i++) {
    const move = row.moves[i];
    if (move.status === 'released') continue;
    const readyAt = earliestCutoff(context.index, place, ready, row.cargo.freightClass, true);
    if (move.status === 'planned') {
      if (readyAt > move.leg.cutoff) {
        // 待装段赶不上本站接货截止：该段及其后所有待装舱位释放。
        for (let j = i; j < row.moves.length; j++) {
          const pending = row.moves[j];
          if (pending.status === 'planned') {
            pending.status = 'released';
            released.push(pending.leg.id);
          }
        }
        break;
      }
      ready = move.leg.arrive;
      place = move.leg.to;
    } else {
      const known = move.status === 'received' ? move.received : move.loaded;
      if (known < readyAt) {
        move.dispute = { foundAt: readyAt, knownAt: known, recordedAt: row.version + 1 };
        conflicts.push({ leg: move.leg.id, status: move.status, ready: readyAt, known });
      }
      ready = move.status === 'received' ? move.received : move.leg.arrive;
      place = move.leg.to;
    }
  }

  append(row, 'receive_corrected', {
    at: correctedAt, leg: target.leg.id, facility: target.leg.to, evidence: basis,
    originalAt, correctedAt, released, conflicts,
  });

  const delivery = row.events.find(event => event.type === 'delivered');
  if (delivery && target === row.moves.findLast(move => move.status === 'received')) {
    delivery.at = correctedAt;
    delivery.late = correctedAt > row.cargo.due;
  }
  row.state = deriveState(row);
}

export function verifyOnSite(context, row, input) {
  verifyVersion(row, input);
  const disputed = openDispute(row);
  if (!disputed) reject('no_dispute', '当前没有待现场再核的路段', 409);
  if (input.leg !== undefined && input.leg !== disputed.leg.id) {
    reject('leg_changed', '请先核对被指明的争议路段', 409);
  }
  const at = integer(input.at, '现场核对时间', context.schedule.startsAt, 2879);
  const evidence = note(input.evidence);
  const detail = { ...disputed.dispute };
  delete disputed.dispute;
  append(row, 'verification', {
    at, leg: disputed.leg.id, facility: disputed.leg.from, evidence,
    ready: detail.foundAt, loaded: detail.knownAt,
  });
  row.state = deriveState(row);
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
