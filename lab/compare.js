import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { launch, profilePage, serve } from './browser.js';
import { contender, standard } from './flows.js';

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
  console.log(JSON.stringify({
    chromium: browser.version(), home, split: publicProfile(split), single: publicProfile(single),
    mobile: publicProfile(mobile), mobileNetwork: { latencyMs: 65, downBytesPerSecond: 560000, cpuSlowdown: 3 },
  }, null, 2));
} finally {
  await browser.close();
}
