const classes = ['sealed', 'precision', 'oversize'];

export const freight = Object.freeze({
  sealed: '密封标准件',
  precision: '精密部件',
  oversize: '超规部件',
});

export const modes = Object.freeze({
  road: '短驳',
  river: '江运',
  sea: '海上接驳',
});

export const day = '2028-06-15';
export const planningStart = 420;

const places = [
  ['inland', '澄江备件库', 'warehouse', 10, 52, [0, 10, 10]],
  ['river', '双湾中转站', 'transfer', 32, 36, [20, 25, 35]],
  ['outer', '北堤联运港', 'port', 68, 28, [20, 25, 45]],
  ['south', '南湾联运港', 'port', 63, 76, [20, 30, 40]],
  ['wind', '外海检修站', 'offshore', 90, 46, [0, 0, 0]],
];

function window(id, from, to, mode, cutoff, depart, arrive, slots, mass, types = classes) {
  return { id, from, to, mode, cutoff, depart, arrive, slots, mass, types };
}

const runs = [
  window('T11', 'inland', 'river', 'road', 470, 490, 550, 2, 760),
  window('T12', 'inland', 'river', 'road', 545, 565, 620, 3, 2400),
  window('T13', 'inland', 'south', 'road', 500, 530, 640, 2, 1700),
  window('T14', 'inland', 'outer', 'road', 640, 665, 745, 2, 1800),
  window('R21', 'river', 'outer', 'river', 575, 590, 650, 3, 2400),
  window('R22', 'river', 'outer', 'river', 670, 690, 760, 3, 2200),
  window('R23', 'river', 'south', 'river', 725, 740, 810, 3, 2200),
  window('S31', 'outer', 'wind', 'sea', 690, 720, 780, 3, 2100),
  window('S32', 'outer', 'wind', 'sea', 805, 840, 900, 4, 3200),
  window('S33', 'south', 'wind', 'sea', 670, 705, 820, 2, 1300, ['sealed', 'precision']),
  window('S34', 'south', 'wind', 'sea', 865, 900, 1000, 3, 2700),
  window('S35', 'outer', 'wind', 'sea', 1090, 1130, 1220, 3, 2600),
  window('S36', 'south', 'wind', 'sea', 1160, 1210, 1300, 4, 3200),
];

export function createSchedule() {
  const facilities = places.map(([id, label, role, x, y, delays]) => ({
    id, label, role, x, y,
    handling: Object.fromEntries(classes.map((type, index) => [type, delays[index]])),
  }));
  return {
    day, startsAt: planningStart, facilities,
    legs: structuredClone(runs),
    origins: facilities.filter(({ role }) => role !== 'offshore').map(({ id }) => id),
    destinations: facilities.filter(({ role }) => role === 'offshore').map(({ id }) => id),
  };
}

export function indexSchedule(schedule) {
  const facilities = new Map(schedule.facilities.map(row => [row.id, row]));
  const legs = new Map();
  const departures = new Map(schedule.facilities.map(({ id }) => [id, []]));
  for (const leg of schedule.legs) {
    if (legs.has(leg.id) || !facilities.has(leg.to) || !departures.has(leg.from)
        || leg.cutoff >= leg.depart || leg.depart >= leg.arrive) {
      throw new Error('班次定义无效：' + leg.id);
    }
    legs.set(leg.id, leg);
    departures.get(leg.from).push(leg);
  }
  for (const rows of departures.values()) {
    rows.sort((a, b) => a.depart - b.depart || a.id.localeCompare(b.id));
  }
  return { facilities, legs, departures };
}

export function earliestCutoff(index, from, ready, freightClass, incoming) {
  return incoming ? ready + index.facilities.get(from).handling[freightClass] : ready;
}

export function canCarry(leg, cargo, free) {
  return leg.types.includes(cargo.freightClass)
    && free.slots >= cargo.units
    && free.mass >= cargo.mass;
}

export function minuteLabel(value) {
  const nextDay = Math.floor(value / 1440);
  const hour = String(Math.floor(value % 1440 / 60)).padStart(2, '0');
  const minute = String(value % 60).padStart(2, '0');
  return [nextDay ? '次日 ' : '', hour, ':', minute].join('');
}
