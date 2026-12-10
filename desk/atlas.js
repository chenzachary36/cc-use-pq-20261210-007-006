import { minuteLabel, modes } from '../network/schedule.js';
import { read } from './client.js';
import { drawNetwork, tones } from './map-canvas.js';
import { byPlace, el, field, heading, link, notice, panel, select, table } from './ui.js';

function references(leg) {
  if (!leg.references.length) return '—';
  return el('div', { class: 'stack' }, leg.references.map(ref =>
    el('div', {}, link(ref.id.slice(0, 8), '#journey/' + ref.id), ' · ' + ref.units + ' 位 / ' + ref.mass + ' kg')));
}

export async function show({ layout, signal }) {
  const canvas = el('canvas', { width: '640', height: '320', 'aria-hidden': true });
  const place = select('place', layout.facilities.map(f => [f.id, f.label]), '', '全部场站');
  const data = el('div', { class: 'stack', 'aria-live': 'polite' });
  const names = byPlace(layout);
  const legend = el('div', { class: 'legend', 'aria-hidden': true },
    Object.entries(tones).map(([mode, hue]) => el('span', { style: '--mode:' + hue }, modes[mode])));
  const initial = await read('capacity', { signal });
  let generation = 0;

  function render(legs, selected) {
    drawNetwork(canvas, layout, legs, selected);
    data.replaceChildren(table('班次及共享舱位', ['班次', '衔接区间', '截止', '计划', '可用', '凭据'], legs.map(leg => [
      leg.id + ' · ' + modes[leg.mode], names(leg.from) + ' → ' + names(leg.to),
      minuteLabel(leg.cutoff), minuteLabel(leg.depart) + ' – ' + minuteLabel(leg.arrive),
      leg.freeSlots + '/' + leg.slots + ' 位 · ' + leg.freeMass + '/' + leg.mass + ' kg', references(leg),
    ])));
  }

  render(initial.legs, '');
  place.addEventListener('change', async () => {
    const selected = place.value;
    const stamp = ++generation;
    data.replaceChildren(notice('正在查看该场站班次…'));
    try {
      const payload = await read('capacity?place=' + encodeURIComponent(selected), { signal });
      if (!signal.aborted && stamp === generation) render(payload.legs, selected);
    } catch (error) {
      if (!signal.aborted && stamp === generation) data.replaceChildren(notice(error.message, true));
    }
  });

  return [heading('班次网络', null, layout.day + ' · 点击占用编号可查交接凭据'),
    panel(el('div', { class: 'atlas' }, el('div', {}, canvas, legend), field('按场站查看', place)), data)];
}
