import { minuteLabel } from '../network/schedule.js';
import { button, byPlace, el, field, notice, panel, withPending } from './ui.js';

function upcoming(row, move, layout) {
  if (move.status === 'in_transit') return move.leg.arrive;
  const last = row.moves.findLast(item => item.status === 'received');
  if (!last) return row.cargo.ready;
  return last.received + layout.facilities.find(f => f.id === move.leg.from).handling[row.cargo.freightClass];
}

export function handoffForm(row, move, layout, apply, messages) {
  const unloading = move.status === 'in_transit';
  const place = byPlace(layout)(unloading ? move.leg.to : move.leg.from);
  const at = el('input', {
    name: 'minute', type: 'number', value: upcoming(row, move, layout), min: layout.startsAt, max: 2879, required: true,
  });
  const evidence = el('input', { name: 'evidence', maxlength: '120', required: true });
  const submit = button(unloading ? '登记签收' : '登记装载', { type: 'submit' });
  const stamp = el('output', {}, minuteLabel(Number(at.value)));
  at.addEventListener('input', () => { stamp.textContent = at.value ? minuteLabel(Number(at.value)) : '—'; });
  const form = el('form', {},
    el('div', { class: 'form-grid' },
      field('实际时间（从当日零时起的分钟数）', at), field('交接凭证', evidence)),
    el('div', { class: 'form-actions' }, submit, stamp));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('handover', {
      leg: move.leg.id, kind: unloading ? 'receive' : 'load', at: Number(at.value), evidence: evidence.value,
    }, messages));
  });
  return panel(el('h2', {}, move.leg.id + ' · ' + place),
    notice(unloading ? '记录实际签收时间。延迟签收可能需重新安排后续班次。'
      : '接货截止 ' + minuteLabel(move.leg.cutoff) + '，请使用现场交接凭证。'), form, messages);
}
