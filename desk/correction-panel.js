import { minuteLabel } from '../network/schedule.js';
import { button, byPlace, el, field, notice, panel, withPending } from './ui.js';

// 签收时间更正与现场再核面板。仅在经办人展开办理时按需加载，
// 冷开核对页不付出这段脚本。
export function correctionPanel(row, layout, apply, messages) {
  const place = byPlace(layout);
  const received = row.moves.filter(move => move.status === 'received');
  const dispute = row.openDispute;
  const at = el('input', {
    name: 'correctedAt', type: 'number',
    value: dispute ? dispute.ready : received.at(-1)?.received ?? layout.startsAt,
    min: layout.startsAt, max: 2879, required: true,
  });
  const stamp = el('output', {}, minuteLabel(Number(at.value)));
  at.addEventListener('input', () => { stamp.textContent = at.value ? minuteLabel(Number(at.value)) : '—'; });

  if (dispute) {
    const move = row.moves.find(item => item.leg.id === dispute.leg);
    const evidence = el('input', { name: 'verifyEvidence', maxlength: '120', required: true });
    const submit = button('登记现场核对结果', { type: 'submit' });
    const form = el('form', {},
      el('div', { class: 'form-grid' },
        field('现场核对时间（从当日零时起的分钟数）', at),
        field('现场核对凭证', evidence)),
      el('div', { class: 'form-actions' }, submit, stamp));
    form.addEventListener('submit', event => {
      event.preventDefault();
      withPending(submit, () => apply('verify', {
        leg: dispute.leg, at: Number(at.value), evidence: evidence.value,
      }, messages));
    });
    return panel(el('h2', {}, '现场再核 · ' + dispute.leg),
      notice(place(move.leg.from) + ' 换装最早就绪 ' + minuteLabel(dispute.ready)
        + '，但该段登记的' + (dispute.status === 'received' ? '实收' : '实装')
        + '为 ' + minuteLabel(dispute.known) + '，两份正式凭证在时间上不能同时成立。'
        + '请现场核对舱单与交接记录后登记结果。', true), form, messages);
  }

  const leg = el('select', { name: 'correctLeg' },
    ...received.map(move => el('option', { value: move.leg.id },
      move.leg.id + ' · 当前实收 ' + minuteLabel(move.received))));
  const basis = el('input', { name: 'basis', maxlength: '120', required: true,
    placeholder: '例如：手写凭证以实收时刻为准，附到站单编号' });
  const submit = button('提交签收时间更正', { type: 'submit', class: 'secondary' });
  const form = el('form', {},
    el('div', { class: 'form-grid' },
      field('选择需更正的签收路段', leg),
      field('更正后的实收时间（分钟数）', at)),
    field('更正依据', basis),
    el('div', { class: 'form-actions' }, submit, stamp));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('correct', {
      leg: leg.value, at: Number(at.value), basis: basis.value,
    }, messages));
  });
  return panel(el('h2', {}, '签收时间更正'),
    notice('原签收时刻与凭证会完整保留。提交后系统重新核对后续换装窗口：'
      + '不受影响的接续仍按原承诺办理，赶不上的待装舱位将释放，已实装路段不会退回可售。'),
    form, messages);
}
