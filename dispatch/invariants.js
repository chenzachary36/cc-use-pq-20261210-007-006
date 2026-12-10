const open = new Set(['in_transit', 'planned']);

export function verifyJourney(row) {
  let place = row.cargo.origin;
  let ready = row.cargo.ready;
  let active = 0;
  let planned = 0;
  let complete = 0;
  let disputes = 0;
  const events = row.events;
  const receivedMoves = row.moves.filter(move => move.status === 'received');
  for (const move of row.moves) {
    if (move.status === 'released') continue;
    if (move.leg.from !== place) {
      // 已释放的待装段在链路上留下空档，续派段从最后签收站重新起算。
      const anchor = receivedMoves.findLast(item => item.leg.to === move.leg.from);
      if (!anchor) return invalid(row, '路段与前序证据不连续');
      place = anchor.leg.to;
      ready = anchor.received;
    }
    if (complete && !move.dispute && move.status === 'in_transit' && move.leg.cutoff < ready) {
      return invalid(row, '路段与前序证据不连续');
    }
    if (move.status === 'received') {
      if (active || planned || move.loaded < ready || move.received < move.leg.depart) {
        return invalid(row, '签收路段缺少先前交接');
      }
      ready = move.received;
      complete++;
    } else if (open.has(move.status)) {
      if (move.status === 'planned') {
        planned++;
      } else if (active++ || planned) {
        return invalid(row, '只能有一个实际在途路段');
      }
      ready = move.leg.arrive;
    } else {
      return invalid(row, '路段状态无效');
    }
    if (move.dispute) {
      if (move.status !== 'received' && move.status !== 'in_transit') return invalid(row, '待再核路段状态无效');
      disputes++;
    }
    place = move.leg.to;
  }

  const last = events.at(-1);
  const terminal = ['delivered', 'receive_corrected', 'verification'].includes(last.type);
  const consistent = {
    booked: !disputes && planned > 0 && active === 0 && place === row.cargo.destination,
    in_transit: !disputes && active === 1 && place === row.cargo.destination,
    needs_replan: !disputes && complete > 0 && !active && !planned
      && ['missed_transfer', 'receive_corrected'].includes(last.type),
    needs_verification: disputes > 0 && last.type !== 'verification',
    delivered: !disputes && complete > 0 && !active && !planned && place === row.cargo.destination && terminal,
    cancelled: !complete && !active && !planned && last.type === 'cancelled',
  };
  if (!consistent[row.state] || events.some((event, index) => event.sequence !== index + 1)) {
    invalid(row, '派运状态与办理证据不一致');
  }
}

function invalid(row, cause) {
  throw new Error('派运记录 ' + row.id + '：' + cause);
}
