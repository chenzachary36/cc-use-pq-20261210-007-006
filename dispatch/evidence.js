export const eventNames = {
  booked: '锁定舱位',
  rebooked: '调整续派',
  loaded: '装载',
  received: '签收',
  delivered: '到达终点',
  missed_transfer: '错过接续',
  cancelled: '撤回',
  receive_corrected: '签收时间更正',
  verification: '现场再核',
};

const stateNames = {
  planned: '待装载', in_transit: '在途', received: '已签收', released: '已释放',
};

export function dossier(row) {
  const disputeMove = row.moves.find(move => move.dispute);
  return {
    ...row,
    delivery: row.events.find(event => event.type === 'delivered') ?? null,
    connections: row.events.filter(event => event.type === 'missed_transfer'),
    openDispute: disputeMove
      ? { leg: disputeMove.leg.id, status: disputeMove.status, ...disputeMove.dispute }
      : null,
    correctable: row.state === 'cancelled' ? []
      : row.moves.filter(move => move.status === 'received').map(move => move.leg.id),
  };
}

function field(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function disputeNote(event) {
  if (event.type === 'receive_corrected') {
    return event.conflicts.map(item =>
      item.leg + ' 需再核：换装就绪 ' + item.ready + '，实装/实收 ' + item.known).join('；');
  }
  if (event.type === 'verification') {
    return '现场核对通过：就绪 ' + event.ready + '，实装 ' + event.loaded;
  }
  return '';
}

export function exportEvidence(row, schedule) {
  const labels = new Map(schedule.facilities.map(facility => [facility.id, facility.label]));
  const eventTable = row.events.map(event => [
    event.sequence, eventNames[event.type], schedule.day, event.at,
    event.leg ?? '', labels.get(event.facility), event.evidence ?? event.reason ?? '',
    event.released?.join(' '), event.ready, event.cutoff,
    event.originalAt ?? '', disputeNote(event),
  ]);
  const moveTable = row.moves.map(move => [
    move.leg.id, labels.get(move.leg.from), labels.get(move.leg.to), move.leg.cutoff,
    move.leg.depart, move.leg.arrive,
    move.dispute ? stateNames[move.status] + '（待再核）' : stateNames[move.status],
    move.loaded, move.received,
  ]);
  const sections = [
    ['派运编号', row.id],
    ['货件', row.cargo.label],
    [],
    ['序号', '事件', '起始日期', '自零时起分钟', '班次', '处理站', '证据', '释放班次',
      '可续接分钟', '截单分钟', '原签收分钟', '再核说明'],
    ...eventTable,
    [],
    ['班次', '起点', '终点', '截单分钟', '计划出发', '计划到达', '状态', '实装分钟', '实收分钟'],
    ...moveTable,
  ];
  return '﻿' + sections.map(row => row.map(field).join(',')).join('\r\n') + '\r\n';
}
