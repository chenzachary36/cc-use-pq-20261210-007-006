import assert from 'node:assert/strict';
import {
  booking, correctReceipt, downloadCsv, enter, handoff, ready, resolveDispute, route,
} from './operator.js';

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
    await page.getByRole('button', { name: '展开接续核对' }).click();
    await page.getByRole('button', { name: '检查可接续班次' }).waitFor();
    assert.match(await page.getByRole('main').textContent(), /原后续舱位已释放/);
    const table = page.getByRole('table', { name: '班次及实际交接' });
    assert.match(await table.getByRole('row').filter({ hasText: 'S31' }).textContent(), /已释放/);
  });
  await stage('重新接续并送达', async () => {
    await ready(page, label);
    const opener = page.getByRole('button', { name: '展开接续核对' });
    if (await opener.count()) {
      await opener.click();
      await page.getByRole('button', { name: '检查可接续班次' }).waitFor();
    }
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

// 手持终端：冷开指定签收，经"原件 → 更正 → 核对后程"三段，
// 核对释放前后实占、原凭证与下一次可办理结果。
export async function correction({ page, stage, finish }, base) {
  const label = '精密件更正链';
  // 经接口准备：双湾已签收、R22 江运已实装（占用不可退）。
  const cargo = {
    label, origin: 'inland', destination: 'wind', freightClass: 'precision',
    units: 1, mass: 480, ready: 420, due: 1050,
  };
  const preview = await (await fetch(base + '/api/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cargo }),
  })).json();
  const routeKey = preview.routes.find(r => r.legs.map(l => l.id).join(' ') === original).key;
  const booked = await (await fetch(base + '/api/journeys', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Request': 'm-book' },
    body: JSON.stringify({ cargo, route: routeKey }),
  })).json();
  const endpoint = '/api/journeys/' + booked.id;
  const post = (command, key, body) => fetch(base + endpoint + '/' + command, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Request': key },
    body: JSON.stringify(body),
  });
  await post('handover', 'm-load', { leg: 'T11', version: 1, kind: 'load', at: 450, evidence: '澄江入闸' });
  await post('handover', 'm-recv', { leg: 'T11', version: 2, kind: 'receive', at: 550, evidence: '双湾原签收' });
  await post('handover', 'm-load2', { leg: 'R21', version: 3, kind: 'load', at: 575, evidence: '江运实装' });

  const usedOf = async legId => {
    const data = await (await fetch(base + '/api/capacity')).json();
    return data.legs.find(item => item.id === legId).usedSlots;
  };
  // 更正前实占：R21 已实装、S31 待装，均计 1 席。
  const before = { r21: await usedOf('R21'), s31: await usedOf('S31') };
  assert.deepEqual(before, { r21: 1, s31: 1 });

  await stage('冷开指定签收并核对当前后程', async () => {
    await page.goto(base + '/#journey/' + booked.id);
    await ready(page, label);
    const grid = page.getByRole('table', { name: '班次及实际交接' });
    assert.match(await grid.getByRole('row').filter({ hasText: 'R21' }).textContent(), /在途/);
    assert.match(await grid.getByRole('row').filter({ hasText: 'S31' }).textContent(), /待装载/);
    // 原签收与凭证可直接核对，无需加载任何办理表单脚本
    const evidence = page.getByRole('table', { name: '现场证据' });
    assert.match(await evidence.textContent(), /双湾原签收/);
    assert.ok(await page.getByRole('button', { name: '展开签收时间更正' }).count());
  }, true);

  await stage('提交签收时间更正', async () => {
    await correctReceipt(page, label, 'T11', 560, '到站与实收两个时刻，以实收为准', 'needs_verification');
    // 页面指明需要现场再核的路段，并区分仍可按原承诺使用的接续
    const main = page.getByRole('main');
    assert.match(await main.textContent(), /需现场再核路段：R21/);
    assert.match(await main.textContent(), /S31/);
    const grid = page.getByRole('table', { name: '班次及实际交接' });
    assert.match(await grid.getByRole('row').filter({ hasText: 'R21' }).textContent(), /待再核 · 在途/);
    // 释放前后对比：已实装的 R21 与未受影响、仍按原承诺的 S31 都不得退回可售。
    const after = { r21: await usedOf('R21'), s31: await usedOf('S31') };
    assert.deepEqual(after, before);
  });

  await stage('现场再核后继续办理并核对原凭证', async () => {
    await resolveDispute(page, label, 'R21', 590, '港调确认江运舱单实装有效', 'in_transit');
    // 再核解除后冻结的交接入口恢复，可直接登记下一段签收
    assert.ok(await page.getByRole('button', { name: '展开签收登记' }).count());
    // 原签收、更正依据与再核凭证同时保留
    const evidence = page.getByRole('table', { name: '现场证据' });
    const text = await evidence.textContent();
    assert.match(text, /双湾原签收/);
    assert.match(text, /到站与实收两个时刻，以实收为准/);
    assert.match(text, /港调确认江运舱单实装有效/);
    // 释放前后的下一次可办理：交接恢复，S31 仍按原承诺，占用仍在台账
    await handoff(page, label, '登记签收', 650, '北堤换装签收', 'booked');
    assert.deepEqual({ r21: await usedOf('R21'), s31: await usedOf('S31') }, before);
    const csv = await downloadCsv(page, label, booked.id);
    assert.match(csv, /签收时间更正/);
    assert.match(csv, /现场再核/);
  });

  const profile = await finish();
  assert.deepEqual(profile.errors, []);
  const cold = profile.phases[0];
  return {
    ...profile,
    coldOpenBytes: cold.scripts.transfer + cold.data.transfer,
    coldLayoutShift: cold.layoutShift,
    boundaries: profile.phases.map(phase => ({ name: phase.name, paths: paths(phase) })),
  };
}
