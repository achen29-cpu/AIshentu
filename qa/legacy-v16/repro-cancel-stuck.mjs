/**
 * 缺陷复现：取消审核后顶栏卡在「取消审核」
 *   node qa/repro-cancel-stuck.mjs
 * 场景 A：引擎加载阶段取消（点开始后 ~350ms）
 * 场景 B：识别进行中取消（首张完成后，第二张识别中）
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
const BASE = 'http://127.0.0.1:4173/';
const SHOTS = path.resolve('qa/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox'] });

async function runRound(scenario, shotName) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE.ERR: ' + m.text().slice(0, 140)); });
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /生成演示图片/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 5, null, { timeout: 30000, polling: 100 });
  if (scenario === 'A') {
    await page.waitForTimeout(350);
  } else {
    // 等第一张完成（出现违规/通过），此时另一张正在识别
    await page.waitForFunction(() => document.querySelectorAll('.queue-item.status-violation, .queue-item.status-passed').length >= 1 && document.querySelectorAll('.queue-item.status-processing').length >= 1, null, { timeout: 60000, polling: 100 }).catch(() => {});
    await page.waitForTimeout(150);
  }
  const before = await page.evaluate(() => ({ statuses: Array.from(document.querySelectorAll('.queue-item')).map((e) => (e.querySelector('.queue-status')?.textContent ?? '').trim()) }));
  const hasCancel = await page.locator('.topbar .btn', { hasText: '取消审核' }).count();
  if (!hasCancel) { await context.close(); return { scenario, skipped: true, before }; }
  await page.locator('.topbar .btn', { hasText: '取消审核' }).click();
  await page.waitForTimeout(2000);
  const after = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.topbar button')).map((b) => (b.textContent ?? '').replace(/\s+/g, '').trim());
    return {
      topbar: btns.join('|'),
      startVisible: btns.some((t) => t.includes('开始审核')),
      cancelVisible: btns.some((t) => t.includes('取消审核')),
      statuses: Array.from(document.querySelectorAll('.queue-item')).map((e) => (e.querySelector('.queue-status')?.textContent ?? '').trim()),
      toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
    };
  });
  let clickNoop = null;
  if (after.cancelVisible) {
    await page.locator('.topbar .btn', { hasText: '取消审核' }).click();
    await page.waitForTimeout(600);
    clickNoop = await page.evaluate(() => ({
      topbar: Array.from(document.querySelectorAll('.topbar button')).map((b) => (b.textContent ?? '').replace(/\s+/g, '').trim()).join('|'),
      toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
    }));
    if (shotName) await page.screenshot({ path: path.join(SHOTS, shotName) });
  }
  await context.close();
  return { scenario, before, after, clickNoop, stuck: after.cancelVisible, errs };
}

const out = { A: [], B: [] };
for (let i = 0; i < 4; i += 1) out.A.push(await runRound('A', i === 0 ? '25-cancel-stuck-bug.png' : null));
for (let i = 0; i < 3; i += 1) out.B.push(await runRound('B', i === 0 ? '26-cancel-stuck-bug-recognizing.png' : null));
const summarize = (list) => ({ rounds: list.length, stuck: list.filter((r) => r.stuck).length, details: list.map((r) => ({ stuck: r.stuck, topbar: r.after?.topbar, statuses: r.after?.statuses, clickNoop: r.clickNoop, errs: r.errs })) });
const summary = { A_bootPhase: summarize(out.A), B_recognizingPhase: summarize(out.B) };
fs.writeFileSync(path.resolve('qa/logs/repro-cancel-stuck.json'), JSON.stringify({ summary, raw: out }, null, 2));
console.log(JSON.stringify(summary, null, 1));
await browser.close();
