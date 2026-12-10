import { eventNames } from '../dispatch/evidence.js';
import { minuteLabel, modes } from '../network/schedule.js';
import { commit, read } from './client.js';
import { button, byPlace, el, heading, link, notice, panel, status, table, withPending } from './ui.js';

const movements = { planned: '待装载', in_transit: '在途', received: '已签收', released: '已释放' };
const timeOrEmpty = value => value == null ? '—' : minuteLabel(value);

// 动态加载的办理面板：冷开核对页只渲染只读骨架与入口，不携带表单脚本。
const actionLoaders = {
  handoff: () => import('./handoff-form.js').then(module => module.handoffForm),
  replanning: () => import('./replanning.js').then(module => module.replanning),
  correction: () => import('./correction-panel.js').then(module => module.correctionPanel),
  cancellation: () => import('./cancellation.js').then(module => module.cancellation),
};

function hydrate(region, label, loader, build, context) {
  const trigger = button(label, { class: 'secondary', 'data-action': label });
  trigger.addEventListener('click', () => withPending(trigger, async () => {
    region.replaceChildren(notice('正在打开办理面板…'));
    const factory = await loader();
    if (context.signal.aborted) return;
    region.replaceChildren(factory(...build));
  }));
  region.replaceChildren(trigger);
}

function disputeBanner(row, names) {
  const dispute = row.openDispute;
  const move = row.moves.find(item => item.leg.id === dispute.leg);
  const kept = row.moves.filter(item => item.status === 'planned'
    && item.leg.from !== move.leg.from && !item.dispute);
  const lines = [
    '需现场再核路段：' + dispute.leg + '（' + names(move.leg.from) + ' → ' + names(move.leg.to) + '）。'
    + '换装最早就绪 ' + minuteLabel(dispute.ready) + '，登记的'
    + (dispute.status === 'received' ? '实收' : '实装') + '为 ' + minuteLabel(dispute.known)
    + '，该段实际占用不能退回可售。',
  ];
  if (kept.length) {
    lines.push('以下接续不受影响，仍可按原承诺办理：' + kept.map(item => item.leg.id).join('、') + '。');
  }
  return panel(el('div', { role: 'alert', 'data-role': 'dispute', class: 'alert' },
    ...lines.map(text => el('p', {}, text))));
}

export function evidenceTables(row, layout) {
  const place = byPlace(layout);
  const events = row.events.map(event => {
    const time = event.type === 'receive_corrected'
      ? minuteLabel(event.originalAt) + ' → ' + minuteLabel(event.correctedAt)
      : timeOrEmpty(event.at);
    return [
      event.sequence, eventNames[event.type] ?? event.type, time, place(event.facility),
      event.leg ?? event.legs?.join(' / '), event.evidence ?? event.reason, event.released?.join(' / '),
    ];
  });
  const legs = row.moves.map(move => [
    move.leg.id, modes[move.leg.mode], place(move.leg.from) + ' → ' + place(move.leg.to),
    timeOrEmpty(move.leg.cutoff), timeOrEmpty(move.leg.arrive),
    (move.dispute ? '待再核 · ' : '') + movements[move.status],
    timeOrEmpty(move.loaded), timeOrEmpty(move.received),
  ]);
  return [
    panel(table('班次及实际交接', ['班次', '方式', '区间', '接货截止', '计划到达', '状态', '实装', '实收'], legs)),
    panel(table('现场证据', ['顺序', '办理', '时间', '场站', '班次', '凭证', '已释放'], events)),
  ];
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

  const actions = el('div', { class: 'stack' });
  if (move && !row.openDispute) {
    const handoffRegion = el('div', {});
    const handoffLabel = move.status === 'in_transit' ? '展开签收登记' : '展开装载登记';
    hydrate(handoffRegion, handoffLabel, actionLoaders.handoff, [row, move, layout, apply, messages], context);
    actions.append(handoffRegion);
  }
  if (['booked', 'needs_replan'].includes(row.state)) {
    const replanRegion = el('div', {});
    hydrate(replanRegion, '展开接续核对', actionLoaders.replanning, [row, context, apply], context);
    actions.append(replanRegion);
  }
  if (row.correctable?.length || row.openDispute) {
    const correctRegion = el('div', {});
    hydrate(correctRegion, row.openDispute ? '展开现场再核' : '展开签收时间更正',
      actionLoaders.correction, [row, layout, apply, messages], context);
    actions.append(correctRegion);
  }
  if (row.state === 'booked' && firstMove) {
    const cancelRegion = el('div', {});
    hydrate(cancelRegion, '展开撤回', actionLoaders.cancellation, [apply, el('div')], context);
    actions.append(cancelRegion);
  }

  const names = byPlace(layout);
  const delivered = row.delivery
    ? notice('实际送达 ' + minuteLabel(row.delivery.at) + (row.delivery.late ? '，已超最晚抵达时间。' : '，在要求时间内。'))
    : null;
  return [
    heading(row.cargo.label, status(row.state),
      names(row.cargo.origin) + ' → ' + names(row.cargo.destination) + ' · 最晚抵达 ' + minuteLabel(row.cargo.due)),
    ...(row.openDispute ? [disputeBanner(row, names)] : []),
    ...(delivered ? [delivered] : []),
    actions,
    ...evidenceTables(row, layout),
    el('div', { class: 'form-actions' }, link('下载交接证据 CSV', '/api/journeys/' + id + '/evidence.csv', 'button secondary'),
      link('返回交接记录', '#')),
  ];
}
