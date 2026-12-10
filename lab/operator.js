import assert from 'node:assert/strict';

export async function ready(page, heading) {
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
  await page.locator('#workspace[aria-busy="false"]').waitFor();
}

export async function enter(page, label, finish) {
  await page.getByLabel('货件名称').fill(label);
  if (finish) await page.getByLabel('最晚抵达').fill(finish);
  await page.getByRole('button', { name: '核对班次' }).click();
  await page.getByRole('heading', { name: '可办理方案' }).waitFor();
}

export function route(page, legs) {
  return page.locator('[data-legs="' + legs + '"]');
}

export async function booking(page, label, legs) {
  await route(page, legs).click();
  await ready(page, label);
  assert.equal(await page.locator('[data-state]').textContent(), '待交接');
  return page.url().split('/').at(-1);
}

export async function handoff(page, label, button, minute, evidence, state) {
  await page.getByLabel('实际时间').fill(String(minute));
  await page.getByLabel('交接凭证', { exact: true }).fill(evidence);
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.locator('[data-state="' + state + '"]').waitFor();
  await ready(page, label);
}

export async function downloadCsv(page, label, id) {
  const expected = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载交接证据 CSV' }).click();
  const download = await expected;
  assert.equal(download.suggestedFilename(), 'transfer-' + id + '.csv');
  const reader = await download.createReadStream();
  const chunks = [];
  for await (const chunk of reader) chunks.push(chunk);
  const data = Buffer.concat(chunks).toString();
  assert.ok(data.includes(label));
  return data.replaceAll(id, '<派运编号>');
}
