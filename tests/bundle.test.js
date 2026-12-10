import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildBoth } from '../lab/bundle.js';
import { coverageSummary, summarizeResources } from '../lab/resources.js';
import { drawNetwork, tones } from '../desk/map-canvas.js';
import { createSchedule } from '../network/schedule.js';

test('真实 Rollup 生成入口与专用延迟块，两个版本一致使用页面外壳', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'transfer-bundle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { split, single } = await buildBoth(root);
  const atlas = split.scripts.find(chunk => chunk.sources.includes('desk/map-canvas.js'));
  const entry = split.scripts.find(chunk => chunk.entry);
  const planning = split.scripts.find(chunk => chunk.sources.includes('desk/planning.js'));
  const progress = split.scripts.find(chunk => chunk.sources.includes('desk/progress.js'));
  assert.equal(new Set([atlas.url, entry.url, planning.url, progress.url]).size, 4);
  assert.equal(entry.imports.length, 0);
  assert.ok(entry.lazy.includes(atlas.url));
  assert.ok(entry.sources.includes('desk/board.js'));
  assert.ok(!entry.sources.includes('desk/planning.js'));
  assert.equal(single.scripts.length, 1);
  assert.ok(entry.sourceBytes < single.scripts[0].sourceBytes * .55);
  assert.ok(entry.brotliBytes < single.scripts[0].brotliBytes);
  assert.ok(single.scripts[0].sources.includes('desk/map-canvas.js'));
  const content = [];
  for (const build of [split, single]) {
    const html = await readFile(join(root, build.mode, 'index.html'), 'utf8');
    assert.ok(html.includes('src="' + build.entry + '"'));
    assert.ok(!html.includes('__ENTRY__'));
    assert.ok(html.includes('lang="zh-CN"'));
    for (const chunk of build.scripts) {
      const code = await readFile(join(root, build.mode, chunk.url));
      assert.equal(code.byteLength, chunk.sourceBytes);
      assert.ok(chunk.brotliBytes < chunk.sourceBytes);
    }
    const css = await readFile(join(root, build.mode, 'desk.css'));
    content.push(createHash('sha256').update(css).digest('hex'));
  }
  assert.equal(content[0], content[1]);
});

test('资源阶段分别汇总脚本、业务响应和缓存命中', () => {
  const seen = new Set(['/assets/process-a.js']);
  const base = 'http://127.0.0.1:4187';
  const trace = summarizeResources([
    { url: base + '/assets/process-a.js', encoded: 400, transfer: 0, decoded: 980, elapsed: 1.1 },
    { url: base + '/assets/map-a.js', encoded: 600, transfer: 900, decoded: 1800, elapsed: 35.5 },
    { url: base + '/api/capacity?place=river', encoded: 650, transfer: 950, decoded: 650, elapsed: 9.8 },
    { url: base + '/desk.css', encoded: 250, transfer: 550, decoded: 640, elapsed: 2 },
  ], seen);
  assert.equal(trace.scripts.requests, 2);
  assert.equal(trace.scripts.body, 1000);
  assert.equal(trace.scripts.transfer, 900);
  assert.equal(trace.scripts.items[0].firstObserved, false);
  assert.equal(trace.scripts.items[1].firstObserved, true);
  assert.equal(trace.scripts.items[1].elapsedMs, 36);
  assert.equal(trace.data.items[0].name, 'capacity');
  assert.equal(trace.data.transfer, 950);
  assert.equal(trace.other.body, 250);
  assert.deepEqual([...seen], ['/assets/process-a.js', '/assets/map-a.js']);
});

test('覆盖的重叠执行区间不会重复计数且剔除运行器注脚', () => {
  const url = 'http://local/assets/desk.js';
  const samples = [
    { url, source: '0123456789你我', functions: [
      { ranges: [{ startOffset: 0, endOffset: 12, count: 1 }] },
      { ranges: [{ startOffset: 2, endOffset: 9, count: 1 }, { startOffset: 4, endOffset: 9, count: 0 }] },
      { ranges: [{ startOffset: 10, endOffset: 11, count: 0 }] },
    ] },
    { url: 'http://local/runner', source: 'ignored', functions: [] },
    { url: 'http://local/assets/other.js', source: 'abcdefgh', functions: [
      { ranges: [{ startOffset: 2, endOffset: 6, count: 1 }, { startOffset: 3, endOffset: 5, count: 1 }] },
    ] },
  ];
  assert.deepEqual(coverageSummary(samples), [
    { url: '/assets/desk.js', units: 12, usedUnits: 6 },
    { url: '/assets/other.js', units: 8, usedUnits: 4 },
  ]);
});

test('图上的筛选路线只画一次，仍显示其他站名供用户参照', () => {
  const layout = createSchedule();
  const calls = [];
  const context = {};
  for (const method of ['clearRect', 'beginPath', 'setLineDash', 'moveTo', 'lineTo', 'stroke', 'arc', 'fill', 'fillText']) {
    context[method] = (...args) => calls.push({ method, args, tone: context.strokeStyle });
  }
  const canvas = { width: 600, height: 300, getContext: type => type === '2d' && context };
  const routes = layout.legs.filter(leg => leg.from === 'outer');
  assert.equal(routes.length, 3);
  drawNetwork(canvas, layout, routes, 'outer');
  assert.deepEqual(calls[0], { method: 'clearRect', args: [0, 0, 600, 300], tone: undefined });
  assert.equal(calls.filter(call => call.method === 'stroke').length, 1);
  assert.ok(calls.some(call => call.method === 'stroke' && call.tone === tones.sea));
  const move = calls.find(call => call.method === 'moveTo');
  const line = calls.find(call => call.method === 'lineTo');
  assert.deepEqual(move.args, [408, 84]);
  assert.deepEqual(line.args, [540, 138]);
  assert.equal(calls.filter(call => call.method === 'fillText').length, layout.facilities.length);
  assert.ok(calls.some(call => call.method === 'arc' && call.args[2] === 8 && call.args[0] === 408));
});
