/**
 * 抓取「旧版 44 条规则」的真实 localStorage v1 载荷，作为迁移回归夹具。
 *   node qa/capture-legacy-v1.mjs
 * 注意：必须在旧构建（内置 44 条）的 dist 上运行；新构建（141 条）上运行会抓到 v2 载荷，脚本会拒绝写入。
 * 产物：qa/fixtures/legacy-v1-rules.json（{ version: 1, rules: [44 条] }）
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = path.resolve('qa/fixtures/legacy-v1-rules.json');

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(BASE, { waitUntil: 'networkidle' });
const topbar = (await page.locator('.rules-count').innerText()).replace(/\s+/g, '').trim();
console.log('顶栏规则计数：', topbar);
const total = Number(topbar.split('/')[1] || 0);
if (total !== 44) {
  console.error(`当前构建内置规则为 ${total} 条，不是旧版 44 条；请切回旧 dist 再抓取。未写入夹具。`);
  await browser.close();
  process.exit(2);
}

// 打开规则库 → 停用再启用第 1 条（触发 saveStoredRules 落盘，数据本身不变）→ 关闭
await page.locator('.rules-status').click();
await page.waitForSelector('.rules-dialog', { timeout: 8000 });
await page.waitForTimeout(400);
const firstSwitch = page.locator('.rules-dialog .rules-table tbody tr').first().locator('input[type=checkbox]');
await firstSwitch.click({ force: true });
await page.waitForTimeout(300);
await firstSwitch.click({ force: true });
await page.waitForTimeout(500);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

const raw = await page.evaluate(() => window.localStorage.getItem('tushan.rules.v1'));
if (!raw) {
  console.error('localStorage 中没有 tushan.rules.v1，未写入夹具');
  await browser.close();
  process.exit(3);
}
const payload = JSON.parse(raw);
const builtin = payload.rules.filter((r) => r.source === 'builtin');
console.log(`version=${payload.version} rules=${payload.rules.length} builtin=${builtin.length} enabled=${payload.rules.filter((r) => r.enabled !== false).length}`);
if (payload.version !== 1 || payload.rules.length !== 44) {
  console.error('载荷不是预期的 v1 / 44 条，未写入夹具');
  await browser.close();
  process.exit(4);
}
fs.writeFileSync(OUT, JSON.stringify(payload, null, 1));
console.log('已写入', OUT);
await browser.close();
