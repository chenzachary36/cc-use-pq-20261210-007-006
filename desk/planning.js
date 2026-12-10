import { freight, minuteLabel } from '../network/schedule.js';
import { routeList } from './route-cards.js';
import { commit, read } from './client.js';
import { button, byPlace, el, field, heading, notice, panel, select, withPending } from './ui.js';

function minutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function number(name, value, min, max) {
  return el('input', { name, type: 'number', value, min, max, required: true });
}

export function show({ layout, signal }) {
  const names = byPlace(layout);
  const input = {
    label: el('input', { name: 'label', required: true, maxlength: '72', placeholder: '例如：偏航驱动备件' }),
    origin: select('origin', layout.origins.map(id => [id, names(id)]), layout.origins[0]),
    destination: select('destination', layout.destinations.map(id => [id, names(id)]), layout.destinations[0]),
    freightClass: select('freightClass', Object.entries(freight), 'precision'),
    units: number('units', 1, 1, 4),
    mass: number('mass', 480, 1, 3200),
    ready: el('input', { type: 'time', name: 'ready', value: minuteLabel(layout.startsAt), required: true }),
    due: el('input', { type: 'time', name: 'due', value: '17:30', required: true }),
  };
  const search = button('核对班次', { type: 'submit' });
  const message = el('div', { 'aria-live': 'polite' });
  const results = el('section', { 'aria-label': '可办理方案' });
  const fields = el('fieldset', { class: 'form-grid' },
    field('货件名称', input.label), field('起运场站', input.origin), field('目的场站', input.destination),
    field('货件类型', input.freightClass), field('所需货位', input.units), field('总重（kg）', input.mass),
    field('备妥时间', input.ready), field('最晚抵达', input.due));
  const form = el('form', {}, fields, search);
  let generation = 0;

  form.addEventListener('input', () => {
    generation++;
    results.replaceChildren();
    message.replaceChildren();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const request = ++generation;
    const cargo = Object.fromEntries(Object.entries(input).map(([key, field]) => [key, field.value]));
    cargo.units = Number(cargo.units);
    cargo.mass = Number(cargo.mass);
    cargo.ready = minutes(cargo.ready);
    cargo.due = minutes(cargo.due);
    message.replaceChildren(notice('正在核对班次和可用舱位…'));
    results.replaceChildren();
    withPending(search, async () => {
      try {
        const preview = await read('preview', { signal, payload: { cargo } });
        if (signal.aborted || request !== generation) return;
        message.replaceChildren();
        results.replaceChildren(...routeList(preview, layout, async (route) => {
          fields.disabled = true;
          search.disabled = true;
          for (const choice of results.querySelectorAll('button')) choice.disabled = true;
          try {
            const booked = await commit('journeys', { cargo, route: route.key });
            if (!signal.aborted) location.hash = 'journey/' + booked.id;
          } catch (error) {
            if (!signal.aborted) {
              message.replaceChildren(notice(error.message, true));
              if (error.code === 'route_changed') results.replaceChildren();
              else for (const choice of results.querySelectorAll('button')) choice.disabled = false;
            }
          } finally {
            fields.disabled = false;
            search.disabled = false;
          }
        }, '锁定此方案'));
      } catch (error) {
        if (!signal.aborted && request === generation) message.replaceChildren(notice(error.message, true));
      }
    });
  });
  return [heading('新建派运', null, '根据货件、交接时间和剩余舱位核对联运。'), panel(form, message), results];
}
