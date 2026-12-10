import assert from 'node:assert/strict';
import { booking, downloadCsv, enter, handoff, ready, route } from './operator.js';

const original = 'T11 R21 S31';
const fallback = 'R22 S32';

function paths(phase) {
  return phase.scripts.items.map(item => item.url);
}

export async function standard({ page, stage, finish }, base) {
  const label = '偏航驱动备件';
  let id;
  let csv;
  await stage('交接记录首屏', async () => {
    await page.goto(base);
    await ready(page, '交接记录');
    assert.match(await page.getByRole('main').textContent(), /当前没有派运记录/);
  }, true);
  await stage('核对班次', async () => {
    await page.getByRole('navigation').getByRole('link', { name: '新建派运' }).click();
    await ready(page, '新建派运');
    await enter(page, label);
    assert.equal(await page.locator('[data-route="0"]').getAttribute('data-legs'), original);
  });
  await stage('锁定与晚点交接', async () => {
    id = await booking(page, label, original);
    await handoff(page, label, '登记装载', 450, '澄江入闸核验', 'in_transit');
    await handoff(page, label, '登记签收', 565, '双湾实际签收', 'needs_replan');
    assert.match(await page.getByRole('main').textContent(), /原后续舱位已释放/);
    const table = page.getByRole('table', { name: '班次及实际交接' });
    assert.match(await table.getByRole('row').filter({ hasText: 'S31' }).textContent(), /已释放/);
  });
  await stage('重新接续并送达', async () => {
    await page.getByRole('button', { name: '检查可接续班次' }).click();
    await route(page, fallback).click();
    await page.locator('[data-state="booked"]').waitFor();
    await handoff(page, label, '登记装载', 610, '双湾江运接货', 'in_transit');
    await handoff(page, label, '登记签收', 760, '北堤换装签收', 'booked');
    await handoff(page, label, '登记装载', 790, '北堤接驳入闸', 'in_transit');
    await handoff(page, label, '登记签收', 900, '海上检修组签收', 'delivered');
    assert.match(await page.getByRole('main').textContent(), /实际送达 15:00，在要求时间内/);
    csv = await downloadCsv(page, label, id);
    assert.match(csv, /北堤换装签收/);
    assert.match(csv, /错过接续/);
    assert.match(csv, /R21 S31/);
  });
  await stage('按场站查验舱位', async () => {
    await page.getByRole('link', { name: '班次网络' }).click();
    await ready(page, '班次网络');
    await page.getByLabel('按场站查看').selectOption('outer');
    const grid = page.getByRole('table', { name: '班次及共享舱位' });
    await grid.waitFor();
    assert.equal(await grid.getByRole('row').filter({ hasText: 'T11' }).count(), 0);
    assert.match(await grid.getByRole('row').filter({ hasText: 'S31' }).textContent(), /3\/3 位/);
    const kept = grid.getByRole('row').filter({ hasText: 'S32' });
    assert.match(await kept.textContent(), /3\/4 位/);
    await kept.getByRole('link', { name: id.slice(0, 8) }).click();
    await ready(page, label);
    assert.equal(await page.locator('[data-state]').getAttribute('data-state'), 'delivered');
  });
  const profile = await finish();
  assert.deepEqual(profile.errors, []);
  return {
    ...profile,
    result: {
      evidence: csv,
      finalState: await page.locator('[data-state]').getAttribute('data-state'),
      eventRows: await page.getByRole('table', { name: '现场证据' }).getByRole('row').count() - 1,
    },
    boundaries: profile.phases.map(phase => ({ name: phase.name, paths: paths(phase) })),
  };
}

export async function contender({ page, stage, finish }, base, other) {
  const label = '移动席位备件';
  let next;
  await stage('窄屏冷开新建派运', async () => {
    await page.goto(base + '/#plan');
    await ready(page, '新建派运');
    await enter(page, label, '14:00');
    await route(page, original).waitFor();
  }, true);
  await other.goto(base + '/#plan');
  await ready(other, '新建派运');
  await enter(other, '另一席位先锁舱');
  await booking(other, '另一席位先锁舱', original);
  await stage('竞争后重新核对', async () => {
    await route(page, original).click();
    await page.getByRole('alert').filter({ hasText: '所选班次已无法办理' }).waitFor();
    assert.equal(await page.locator('[data-route]').count(), 0);
    await page.getByRole('button', { name: '核对班次' }).click();
    await page.getByRole('heading', { name: '可办理方案' }).waitFor();
    next = await page.locator('[data-route="0"]').getAttribute('data-legs');
    assert.equal(next, 'T13 S33');
  });
  await stage('窄屏选择仍可办理的班次', async () => {
    await booking(page, label, next);
    const validViewport = await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);
    assert.equal(validViewport, true);
    const rows = page.getByRole('table', { name: '班次及实际交接' }).getByRole('row');
    assert.equal(await rows.count(), 3);
  });
  const profile = await finish();
  assert.deepEqual(profile.errors, []);
  return { ...profile, newRoute: next };
}
