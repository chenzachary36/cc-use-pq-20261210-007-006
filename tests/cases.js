import { openDesk } from '../dispatch/store.js';

export const baseline = {
  label: '精密备件', origin: 'inland', destination: 'wind', freightClass: 'precision',
  units: 1, mass: 480, ready: 420, due: 1050,
};

export function deck(t, path = ':memory:', fixture) {
  const db = openDesk(path, fixture);
  t.after(() => db.close());
  return db;
}

export function preview(db, cargo = baseline) {
  return db.preview({ cargo });
}

export function pick(plan, identifiers) {
  return plan.routes.find(route => route.legs.map(leg => leg.id).join(' ') === identifiers);
}

export function book(db, key = 'first', cargo = baseline, route = 'T11 R21 S31') {
  return db.action('book', null, key, { cargo, route: pick(preview(db, cargo), route).key });
}

export function move(db, row, kind, at, evidence, key = row.id + '-' + row.version) {
  const leg = row.moves.find(item => item.status === 'planned' || item.status === 'in_transit').leg.id;
  return db.action('handover', row.id, key, { leg, kind, at, evidence, version: row.version });
}

export function leg(db, id) {
  return db.capacity().find(leg => leg.id === id);
}
