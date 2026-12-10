import { minuteLabel, modes } from '../network/schedule.js';
import { button, byPlace, el, notice, panel, withPending } from './ui.js';

export function routeList(preview, layout, confirm, label) {
  const display = byPlace(layout);
  return [
    el('h2', {}, '可办理方案'),
    preview.routes.length ? el('p', {}, '起点：' + display(preview.start.from) + ' · ' + minuteLabel(preview.start.ready))
      : notice('没有满足当前交接与舱位条件的方案。', true),
    ...preview.notices.map(text => el('p', { class: 'subtle' }, text)),
    ...preview.routes.map((route, index) => {
      const control = button(label, { 'data-route': index, 'data-legs': route.legs.map(x => x.id).join(' ') });
      control.addEventListener('click', () => withPending(control, () => confirm(route)));
      return panel(el('h3', {}, minuteLabel(route.arrival) + ' 到达 · ' + route.transfers + ' 次换装'),
        el('ol', { class: 'route-stops' }, route.legs.map(leg => el('li', {},
          el('strong', {}, leg.id + ' · ' + modes[leg.mode]),
          el('p', {}, display(leg.from) + ' → ' + display(leg.to)),
          el('p', {}, '接货截止 ' + minuteLabel(leg.cutoff)),
          el('p', {}, '计划 ' + minuteLabel(leg.depart) + ' – ' + minuteLabel(leg.arrive)),
          el('p', {}, '剩 ' + leg.free.slots + ' 位 / ' + leg.free.mass + ' kg')))), control);
    }),
  ];
}

