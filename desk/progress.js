import { eventNames } from '../dispatch/evidence.js';
import { minuteLabel, modes } from '../network/schedule.js';
import { commit, read } from './client.js';
import { handoffForm } from './handoff-form.js';
import { routeList } from './route-cards.js';
import { button, byPlace, el, field, heading, link, notice, panel, status, table, withPending } from './ui.js';

const movements = { planned: '待装载', in_transit: '在途', received: '已签收', released: '已释放' };
const timeOrEmpty = value => value == null ? '—' : minuteLabel(value);

export function evidenceTables(row, layout) {
  const place = byPlace(layout);
  const events = row.events.map(event => [
    event.sequence, eventNames[event.type], timeOrEmpty(event.at), place(event.facility),
    event.leg ?? event.legs?.join(' / '), event.evidence ?? event.reason, event.released?.join(' / '),
  ]);
  const legs = row.moves.map(move => [
    move.leg.id, modes[move.leg.mode], place(move.leg.from) + ' → ' + place(move.leg.to),
    timeOrEmpty(move.leg.cutoff), timeOrEmpty(move.leg.arrive), movements[move.status],
    timeOrEmpty(move.loaded), timeOrEmpty(move.received),
  ]);
  return [
    panel(table('班次及实际交接', ['班次', '方式', '区间', '接货截止', '计划到达', '状态', '实装', '实收'], legs)),
    panel(table('现场证据', ['顺序', '办理', '时间', '场站', '班次', '凭证', '已释放'], events)),
  ];
}

function replanning(row, context, apply) {
  const region = el('div', { class: 'stack' });
  const feedback = el('div', { 'aria-live': 'polite' });
  const setup = button('检查可接续班次', { class: 'secondary' });
  setup.addEventListener('click', () => withPending(setup, async () => {
    region.replaceChildren(notice('正在核对可接续班次…'));
    feedback.replaceChildren();
    try {
      const preview = await read('preview', { signal: context.signal, payload: { id: row.id } });
      if (context.signal.aborted) return;
      if (preview.version !== row.version) {
        feedback.replaceChildren(notice('办理记录已经更新，请刷新后继续。', true));
        region.replaceChildren();
        return;
      }
      region.replaceChildren(...routeList(preview, context.layout, async (route) => {
        await apply('rebook', { route: route.key }, feedback);
        region.replaceChildren();
      }, '确认接续'));
    } catch (error) {
      if (!context.signal.aborted) feedback.replaceChildren(notice(error.message, true));
      region.replaceChildren();
    }
  }));
  const missed = row.connections.at(-1);
  const explanatory = row.state === 'needs_replan'
    ? '本站换装完成时间为 ' + minuteLabel(missed.ready) + '，已超过原接货截止 ' + minuteLabel(missed.cutoff) + '。原后续舱位已释放。'
    : '调整方案时，原待装载舱位会在新方案锁定后释放。';
  return panel(el('h2', {}, '调整联运'), notice(explanatory), setup, feedback, region);
}

function cancellation(apply, messages) {
  const input = el('input', { name: 'reason', required: true, maxlength: '120' });
  const submit = button('释放待装舱位', { type: 'submit', class: 'secondary' });
  const form = el('form', {}, field('撤回说明', input), el('div', { class: 'form-actions' }, submit));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('cancel', { reason: input.value }, messages));
  });
  return panel(el('details', {}, el('summary', {}, '撤回此派运'), form), messages);
}

export async function show(context) {
  const { layout, id, signal, refresh } = context;
  const row = await read('journeys/' + id, { signal });
  const messages = el('div', { 'aria-live': 'polite' });
  const move = row.moves.find(item => item.status === 'in_transit' || item.status === 'planned');
  const firstMove = !row.moves.some(item => item.status === 'received');
  let locked = false;

  async function apply(command, body, channel) {
    if (locked) return;
    locked = true;
    try {
      await commit('journeys/' + id + '/' + command, { version: row.version, ...body });
      if (!signal.aborted) await refresh({ focus: true });
    } catch (error) {
      if (signal.aborted) return;
      const reload = button('读取当前状态', { class: 'secondary' });
      reload.addEventListener('click', () => refresh({ focus: true }));
      channel.replaceChildren(notice(error.message, true), reload);
    } finally {
      locked = false;
    }
  }

  const actions = [
    move && handoffForm(row, move, layout, apply, messages),
    ['booked', 'needs_replan'].includes(row.state) && replanning(row, context, apply),
    row.state === 'booked' && firstMove && cancellation(apply, el('div')),
  ].filter(Boolean);
  const names = byPlace(layout);
  const delivered = row.delivery
    ? notice('实际送达 ' + minuteLabel(row.delivery.at) + (row.delivery.late ? '，已超最晚抵达时间。' : '，在要求时间内。'))
    : null;
  return [
    heading(row.cargo.label, status(row.state),
      names(row.cargo.origin) + ' → ' + names(row.cargo.destination) + ' · 最晚抵达 ' + minuteLabel(row.cargo.due)),
    ...(delivered ? [delivered] : []),
    ...actions,
    ...evidenceTables(row, layout),
    el('div', { class: 'form-actions' }, link('下载交接证据 CSV', '/api/journeys/' + id + '/evidence.csv', 'button secondary'),
      link('返回交接记录', '#')),
  ];
}
