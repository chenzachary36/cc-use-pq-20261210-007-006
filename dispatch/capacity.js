import { reject } from './errors.js';

export function usage(rows, exempt = null) {
  const total = new Map();
  for (const row of rows) {
    for (const move of row.moves) {
      if (move.status === 'released' || (row.id === exempt && move.status === 'planned')) continue;
      const prior = total.get(move.leg.id) ?? { slots: 0, mass: 0, references: [] };
      prior.slots += row.cargo.units;
      prior.mass += row.cargo.mass;
      prior.references.push({ id: row.id, status: move.status, units: row.cargo.units, mass: row.cargo.mass });
      total.set(move.leg.id, prior);
    }
  }
  return total;
}

export function inventory(schedule, rows, at = '') {
  const occupied = usage(rows);
  return schedule.legs
    .filter(leg => !at || at === leg.from || at === leg.to)
    .map((leg) => {
      const booked = occupied.get(leg.id) ?? { slots: 0, mass: 0, references: [] };
      return { ...leg, freeSlots: leg.slots - booked.slots, freeMass: leg.mass - booked.mass, references: booked.references,
        usedSlots: booked.slots, usedMass: booked.mass };
    });
}

export function allocate(context, cargo, start, key, exempt) {
  const availability = usage(context.rows, exempt);
  const { routes, notices } = context.planner(context.index, availability, cargo, start, Infinity);
  const route = routes.find(item => item.key === key);
  if (!route) reject('route_changed', '所选班次已无法办理，请重新检查联运方案', 409, { notices });
  return route.legs.map(({ id, from, to, mode, cutoff, depart, arrive }) => ({
    leg: { id, from, to, mode, cutoff, depart, arrive }, status: 'planned',
  }));
}

export function releasePending(row) {
  const released = [];
  for (const move of row.moves) {
    if (move.status !== 'planned') continue;
    move.status = 'released';
    released.push(move.leg.id);
  }
  return released;
}

export function assertCapacity(index, rows) {
  for (const [id, used] of usage(rows)) {
    const bound = index.legs.get(id);
    if (!bound || used.slots > bound.slots || used.mass > bound.mass) {
      throw new Error('舱位台账越界：' + id);
    }
  }
}
