import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { launch, profilePage, serve } from './browser.js';
import { contender, correction, standard } from './flows.js';

async function run(browser, mode, mobile) {
  return serve(mode, async base => {
    const session = await profilePage(browser, mobile);
    let other;
    try {
      if (!mobile) return await standard(session, base);
      other = await browser.newPage();
      return await contender(session, base, other);
    } finally {
      if (other) await other.close();
      await session.close();
    }
  });
}

async function runCorrection(browser, mode) {
  return serve(mode, async base => {
    const session = await profilePage(browser, true);
    try {
      return await correction(session, base);
    } finally {
      await session.close();
    }
  });
}

function compare(split, single, manifests) {
  assert.deepEqual(split.result, single.result, '同一业务链上的签收、送达与 CSV 需一致');
  const cold = {
    splitBytes: split.phases[0].scripts.body,
    singleBytes: single.phases[0].scripts.body,
    splitTransfer: split.phases[0].scripts.transfer,
    singleTransfer: single.phases[0].scripts.transfer,
  };
  assert.ok(cold.splitBytes > 0 && cold.singleBytes > 0);
  assert.ok(cold.splitBytes < cold.singleBytes * .55);
  const splitEntry = manifests.split.entry;
  const atlasFiles = manifests.split.scripts.filter(item => item.sources.includes('desk/map-canvas.js'));
  assert.equal(atlasFiles.length, 1);
  const atlasFile = atlasFiles[0].url;
  assert.deepEqual(split.boundaries[0].paths, [splitEntry]);
  assert.ok(split.boundaries[1].paths.some(path => path !== splitEntry));
  assert.ok(split.boundaries.slice(0, -1).every(phase => !phase.paths.includes(atlasFile)));
  assert.ok(split.boundaries.at(-1).paths.includes(atlasFile));
  assert.equal(single.boundaries.flatMap(phase => phase.paths).length, 1);
  for (const profile of [split, single]) {
    assert.equal(profile.phases[0].data.items.length, 2);
    assert.ok(profile.coverage.length && profile.coverage.every(item => item.usedUnits <= item.units));
  }
  return { ...cold, reduction: Number((100 * (1 - cold.splitBytes / cold.singleBytes)).toFixed(1)) };
}

function publicProfile({ result, ...performance }) {
  return {
    ...performance,
    evidence: result && {
      eventRows: result.eventRows, finalState: result.finalState,
      csvSha256: createHash('sha256').update(result.evidence).digest('hex'),
    },
  };
}

const browser = await launch();
try {
  const manifests = Object.fromEntries(await Promise.all(['split', 'single'].map(async mode => [
    mode, JSON.parse(await readFile('dist/' + mode + '/manifest.json', 'utf8')),
  ])));
  const split = await run(browser, 'split', false);
  const single = await run(browser, 'single', false);
  const home = compare(split, single, manifests);
  const mobile = await run(browser, 'split', true);
  const untimely = mobile.phases[0].scripts.items.map(item => item.url);
  const loads = file => manifests.split.scripts.filter(item => untimely.includes(item.url)).some(item => item.sources.includes(file));
  assert.ok(loads('desk/planning.js'));
  assert.ok(!loads('desk/progress.js') && !loads('desk/map-canvas.js'));

  // 手持终端：冷开指定签收，脚本与业务响应传输合计不超过 19 KiB。
  const corrected = await runCorrection(browser, 'split');
  const coldBudget = 19 * 1024;
  assert.ok(corrected.coldOpenBytes > 0);
  assert.ok(corrected.coldOpenBytes <= coldBudget,
    '冷开签收页脚本与业务响应传输 ' + corrected.coldOpenBytes + ' B 超过 ' + coldBudget + ' B');
  assert.equal(corrected.coldLayoutShift, 0);
  const coldPaths = corrected.boundaries[0].paths;
  assert.ok(!coldPaths.some(path => /handoff-form|correction-panel|replanning|cancellation/.test(path)),
    '冷开只读核对不应加载办理表单块');
  assert.ok(corrected.phases.every(phase => phase.layoutShift === 0), '各办理段不应出现非输入布局位移');

  console.log(JSON.stringify({
    chromium: browser.version(), home, split: publicProfile(split), single: publicProfile(single),
    mobile: publicProfile(mobile),
    correction: {
      coldOpenBytes: corrected.coldOpenBytes, coldBudget,
      coldLayoutShift: corrected.coldLayoutShift,
      phases: corrected.phases.map(phase => ({
        name: phase.name,
        scripts: phase.scripts.transfer, data: phase.data.transfer, layoutShift: phase.layoutShift,
      })),
    },
    mobileNetwork: { latencyMs: 65, downBytesPerSecond: 560000, cpuSlowdown: 3 },
  }, null, 2));
} finally {
  await browser.close();
}
