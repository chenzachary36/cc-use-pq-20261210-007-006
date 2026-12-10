const open = new Set(['in_transit', 'planned']);

export function verifyJourney(row) {
  let place = row.cargo.origin;
  let ready = row.cargo.ready;
  let active = 0;
  let planned = 0;
  let complete = 0;
  const events = row.events;
  for (const move of row.moves) {
    if (move.status === 'released') continue;
    if (move.leg.from !== place || move.leg.cutoff < ready) return invalid(row, '路段与前序证据不连续');
    if (move.status === 'received') {
      if (active || planned || move.loaded < ready || move.received < move.leg.depart) {
        return invalid(row, '签收路段缺少先前交接');
      }
      ready = move.received;
      complete++;
    } else if (open.has(move.status)) {
      if (move.status === 'planned') planned++;
      else if (active++ || planned) return invalid(row, '只能有一个实际在途路段');
      ready = move.leg.arrive;
    } else {
      return invalid(row, '路段状态无效');
    }
    place = move.leg.to;
  }

  const last = events.at(-1);
  const consistent = {
    booked: planned > 0 && active === 0 && place === row.cargo.destination,
    in_transit: active === 1 && place === row.cargo.destination,
    needs_replan: complete > 0 && !active && !planned && last.type === 'missed_transfer',
    delivered: complete > 0 && !active && !planned && place === row.cargo.destination && last.type === 'delivered',
    cancelled: !complete && !active && !planned && last.type === 'cancelled',
  };
  if (!consistent[row.state] || events.some((event, index) => event.sequence !== index + 1)) {
    invalid(row, '派运状态与办理证据不一致');
  }
}

function invalid(row, cause) {
  throw new Error('派运记录 ' + row.id + '：' + cause);
}
