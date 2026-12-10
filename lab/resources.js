const pathOf = url => new URL(url).pathname;

export function summarizeResources(rows, previous) {
  const scripts = [];
  const requests = [];
  const other = [];
  for (const row of rows) {
    const url = pathOf(row.url);
    const item = {
      url, body: row.encoded, transfer: row.transfer, decoded: row.decoded,
      elapsedMs: Math.round(row.elapsed), firstObserved: !previous.has(url),
    };
    if (url.startsWith('/assets/') && url.endsWith('.js')) {
      scripts.push(item);
      previous.add(url);
    } else if (url.startsWith('/api/')) {
      requests.push({ ...item, name: url.split('/').slice(2).join('/') });
    } else {
      other.push(item);
    }
  }
  const aggregate = group => ({
    requests: group.length,
    body: group.reduce((sum, item) => sum + item.body, 0),
    transfer: group.reduce((sum, item) => sum + item.transfer, 0),
    items: group,
  });
  return { scripts: aggregate(scripts), data: aggregate(requests), other: aggregate(other) };
}

export function coverageSummary(entries) {
  return entries.filter(entry => pathOf(entry.url).startsWith('/assets/')).map(entry => {
    const ranges = entry.functions.flatMap(fn => fn.ranges);
    const boundaries = [...new Set(ranges.flatMap(range => [range.startOffset, range.endOffset]))]
      .sort((a, b) => a - b);
    ranges.sort((a, b) =>
      (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset) || b.count - a.count);
    let usedUnits = 0;
    for (let i = 1; i < boundaries.length; i++) {
      const start = boundaries[i - 1];
      const end = boundaries[i];
      const innermost = ranges.find(range => range.startOffset <= start && range.endOffset >= end);
      if (innermost?.count > 0) usedUnits += end - start;
    }
    const units = entry.source?.length ?? boundaries.at(-1) ?? 0;
    return { url: pathOf(entry.url), units, usedUnits };
  }).toSorted((a, b) => a.url.localeCompare(b.url));
}
