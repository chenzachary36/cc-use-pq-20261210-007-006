import { chromium } from 'playwright-core';
import { resolve } from 'node:path';
import { makeServer } from '../server/index.js';
import { coverageSummary, summarizeResources } from './resources.js';

export function launch() {
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
}

export async function serve(mode, use) {
  const server = makeServer({ root: resolve('dist', mode) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    return await use('http://127.0.0.1:' + server.address().port);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

function installObservers() {
  performance.setResourceTimingBufferSize(2000);
  window.deskObservations = { shifts: [], long: [] };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.deskObservations.shifts.push({ at: entry.startTime, value: entry.value, afterInput: entry.hadRecentInput });
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      window.deskObservations.long.push({ at: entry.startTime, duration: entry.duration });
    }
  }).observe({ type: 'longtask', buffered: true });
}

export async function profilePage(browser, mobile) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
    isMobile: mobile, deviceScaleFactor: 1, hasTouch: mobile,
  });
  await context.addInitScript(installObservers);
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.clearBrowserCache');
  await session.send('Performance.enable');
  if (mobile) {
    await session.send('Network.emulateNetworkConditions', {
      offline: false, latency: 65, downloadThroughput: 560000, uploadThroughput: 225000,
    });
    await session.send('Emulation.setCPUThrottlingRate', { rate: 3 });
  }
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  const previous = new Set();
  const phases = [];
  async function stage(name, action, initial = false) {
    const since = initial ? 0 : await page.evaluate(() => {
      performance.clearResourceTimings();
      return performance.now();
    });
    await action();
    const readings = await page.evaluate(async (marker) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rows = performance.getEntriesByType('resource').map(entry => ({
        url: entry.name, encoded: entry.encodedBodySize, decoded: entry.decodedBodySize,
        transfer: entry.transferSize, elapsed: entry.duration,
      }));
      const observed = window.deskObservations;
      return {
        rows, activeMs: Math.round(performance.now() - marker),
        shifts: observed.shifts.filter(entry => entry.at >= marker),
        long: observed.long.filter(entry => entry.at >= marker),
      };
    }, since);
    phases.push({
      name, activeMs: readings.activeMs,
      layoutShift: Number(readings.shifts.filter(item => !item.afterInput).reduce((sum, item) => sum + item.value, 0).toFixed(5)),
      longTasks: readings.long.map(({ duration }) => Math.round(duration)),
      ...summarizeResources(readings.rows, previous),
    });
  }

  async function finish() {
    const coverage = coverageSummary(await page.coverage.stopJSCoverage());
    const metrics = (await session.send('Performance.getMetrics')).metrics
      .filter(({ name }) => /^(TaskDuration|ScriptDuration|LayoutCount|LayoutDuration|JSHeapUsedSize)$/.test(name));
    return { phases, coverage, metrics, errors };
  }
  return { page, stage, finish, close: () => context.close() };
}
