import { createHash } from 'node:crypto';
import { canCarry, earliestCutoff, freight } from './schedule.js';
import { integer, reject } from '../dispatch/errors.js';

export function shipment(input, schedule) {
  if (typeof input.label !== 'string' || !input.label.trim() || input.label.length > 72
      || /[\u0000-\u001f\u007f]/.test(input.label)) {
    reject('invalid_label', '货件名称应为 1 至 72 个可见字符', 400);
  }
  if (!schedule.origins.includes(input.origin) || !schedule.destinations.includes(input.destination)) {
    reject('invalid_places', '请选择有效的起讫场站', 400);
  }
  if (!Object.hasOwn(freight, input.freightClass)) {
    reject('invalid_class', '选择有效的货件类型', 400);
  }
  const ready = integer(input.ready, '备妥时间', schedule.startsAt, 1439);
  return {
    label: input.label.trim(), origin: input.origin, destination: input.destination,
    freightClass: input.freightClass,
    units: integer(input.units, '货位', 1, 4),
    mass: integer(input.mass, '总重', 1, 3200),
    ready, due: integer(input.due, '要求到达', ready + 1, 1439),
  };
}

export function routeKey(cargo, start, stops) {
  const facts = [cargo, start, stops.map(({ id, cutoff, depart, arrive }) => [id, cutoff, depart, arrive])];
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

function optionsFor(legs, occupied, cargo) {
  return legs.map((leg) => {
    const taken = occupied.get(leg.id) ?? { slots: 0, mass: 0 };
    const free = { slots: leg.slots - taken.slots, mass: leg.mass - taken.mass };
    return { ...leg, free, fits: canCarry(leg, cargo, free) };
  });
}

function guidance(excluded) {
  const messages = {
    class: '有关班次的货型不适配。',
    capacity: '有班次剩余舱位或载重不足。',
    cutoff: '备妥或换装完成时已过接货截止。',
    due: '有班次晚于要求到达时间。',
  };
  return Object.keys(messages).filter(key => excluded.has(key)).map(key => messages[key]);
}

export function itineraries(index, occupied, cargo, start, limit = 8) {
  const result = [];
  const excluded = new Set();
  const legs = optionsFor([...index.legs.values()], occupied, cargo);
  const adjusted = new Map(legs.map(leg => [leg.id, leg]));

  function visit(from, ready, visited, path) {
    if (from === cargo.destination) {
      result.push({
        key: routeKey(cargo, start, path),
        arrival: ready,
        transfers: path.length - 1,
        legs: path,
      });
      return;
    }
    const receiveBy = earliestCutoff(index, from, ready, cargo.freightClass, start.incoming || path.length > 0);
    for (const original of index.departures.get(from)) {
      const leg = adjusted.get(original.id);
      if (visited.has(leg.to)) continue;
      if (!leg.types.includes(cargo.freightClass)) {
        excluded.add('class');
      } else if (!leg.fits) {
        excluded.add('capacity');
      } else if (receiveBy > leg.cutoff) {
        excluded.add('cutoff');
      } else if (leg.arrive > cargo.due) {
        excluded.add('due');
      } else {
        visit(leg.to, leg.arrive, new Set([...visited, leg.to]), [...path, leg]);
      }
    }
  }

  visit(start.from, start.ready, new Set([start.from]), []);
  result.sort((a, b) => a.arrival - b.arrival || a.transfers - b.transfers || a.key.localeCompare(b.key));
  return { start, routes: result.slice(0, limit), notices: guidance(excluded) };
}

export function originOf(cargo) {
  return { from: cargo.origin, ready: cargo.ready, incoming: false };
}
