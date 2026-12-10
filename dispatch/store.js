import { DatabaseSync } from 'node:sqlite';
import { assertCapacity, inventory, usage } from './capacity.js';
import { identifier, reject } from './errors.js';
import { verifyJourney } from './invariants.js';
import { book, rebook, handover, cancel, correctReceive, verifyOnSite, nextMove, startOf } from './journey.js';
import { itineraries, originOf, shipment } from '../network/itinerary.js';
import { createSchedule, indexSchedule } from '../network/schedule.js';

const transitions = { rebook, handover, cancel, correct: correctReceive, verify: verifyOnSite };

function operationSignature(action, id, input) {
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    }
    return value;
  }
  return JSON.stringify([action, id, canonical(input)]);
}

export function openDesk(path, fixture = createSchedule()) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS journeys (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS actions (receipt TEXT PRIMARY KEY, signature TEXT NOT NULL, response TEXT NOT NULL)
  `);
  db.prepare('INSERT OR IGNORE INTO catalog VALUES (1, ?)').run(JSON.stringify(fixture));
  const schedule = JSON.parse(db.prepare('SELECT body FROM catalog WHERE id = 1').get().body);
  const index = indexSchedule(schedule);
  const readAll = db.prepare('SELECT body FROM journeys ORDER BY rowid DESC');
  const readOne = db.prepare('SELECT body FROM journeys WHERE id = ?');
  const write = db.prepare('INSERT INTO journeys VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body');
  const receipt = db.prepare('SELECT signature, response FROM actions WHERE receipt = ?');
  const record = db.prepare('INSERT INTO actions VALUES (?, ?, ?)');

  function rows() {
    return readAll.all().map(({ body }) => JSON.parse(body));
  }

  function get(id) {
    const current = readOne.get(id);
    if (!current) reject('unknown_journey', '查不到该派运记录', 404);
    return JSON.parse(current.body);
  }

  function preview(input) {
    const row = input.id ? get(identifier(input.id, '派运编号')) : null;
    if (row?.moves.some(move => move.dispute)) {
      reject('verification_open', '存在待现场再核路段，须先登记现场核对结果', 409);
    }
    const cargo = row ? row.cargo : shipment(input.cargo ?? {}, schedule);
    const start = row ? startOf(row) : originOf(cargo);
    return {
      ...itineraries(index, usage(rows(), row?.id), cargo, start),
      ...(row && { version: row.version }),
    };
  }

  function action(actionName, id, key, input) {
    identifier(key, '请求编号');
    const signature = operationSignature(actionName, id, input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const known = receipt.get(key);
      if (known) {
        if (known.signature !== signature) reject('receipt_conflict', '该请求编号已绑定另一笔办理');
        db.exec('COMMIT');
        return JSON.parse(known.response);
      }
      const context = { schedule, index, rows: rows(), planner: itineraries };
      let row;
      if (actionName === 'book') {
        row = book(context, input);
      } else {
        row = get(identifier(id, '派运编号'));
        transitions[actionName](context, row, input);
        row.version++;
      }
      verifyJourney(row);
      write.run(row.id, JSON.stringify(row));
      assertCapacity(index, rows());
      const response = JSON.stringify(row);
      record.run(key, signature, response);
      db.exec('COMMIT');
      return row;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function board() {
    return rows().map(({ id, version, state, cargo, moves, events }) => ({
      id, version, state, cargo,
      next: nextMove({ moves })?.leg.id ?? null,
      at: events.at(-1)?.facility ?? null,
      dispute: moves.find(move => move.dispute)?.leg.id ?? null,
    }));
  }

  return {
    schedule: () => structuredClone(schedule), preview, action, get, board,
    capacity: at => inventory(schedule, rows(), at),
    close: () => db.close(),
  };
}
