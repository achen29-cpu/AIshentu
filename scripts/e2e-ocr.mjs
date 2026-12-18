/**
 * 端到端验收脚本（真实浏览器 + 真实 tesseract OCR）：
 *   node scripts/e2e-ocr.mjs
 * 依赖：playwright-core + 本机 Chrome；预览服务运行在 http://127.0.0.1:4173
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = path.resolve('scripts/shots');
fs.mkdirSync(OUT, { recursive: true });

const result = {
  base: BASE,
  consoleErrors: [],
  stats: [],
  queue: [],
  details: [],
  exports: {},
  rulesDialog: {},
  validation: [],
  filterCheck: {},
  reviewCheck: {},
  zoomCheck: {},
};

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  acceptDownloads: true,
});
const page = await context.newPage();
page.on('console', (msg) => {
  if (msg.type() === 'error') result.consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => result.consoleErrors.push(`PAGEERROR: ${err.message}`));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(OUT, '01-empty.png') });
  console.log('[1] 页面标题:', await page.title());

  // ---------- 生成演示图片并自动开始 OCR ----------
  const t0 = Date.now();
  await page.getByRole('button', { name: /生成演示图片/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 5, null, {
    timeout: 60000,
  });
  await page.screenshot({ path: path.join(OUT, '02-running.png') });
  await page.waitForFunction(
    () => {
      const items = Array.from(document.querySelectorAll('.queue-item'));
      if (items.length < 5) return false;
      const busy = items.some(
        (el) =>
          el.classList.contains('status-processing') || el.classList.contains('status-pending'),
      );
      const running = Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent && b.textContent.includes('取消审核'),
      );
      return !busy && !running;
    },
    null,
    { timeout: 360000, polling: 1000 },
  );
  const elapsed = Math.round((Date.now() - t0) / 1000);
  console.log(`[2] OCR 全部完成，用时 ${elapsed}s`);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '03-audit-done.png') });

  result.stats = await page.$$eval('.stat-tile', (els) =>
    els.map((el) => ({
      label: el.querySelector('.stat-label')?.textContent ?? '',
      value: el.querySelector('.stat-value')?.textContent ?? '',
    })),
  );
  result.queue = await page.$$eval('.queue-item', (els) =>
    els.map((el) => ({
      cls: el.className,
      name: el.querySelector('.queue-name')?.textContent ?? '',
      meta: (el.querySelector('.queue-meta')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
  console.log('[3] 统计:', JSON.stringify(result.stats));
  console.log('[4] 队列:', JSON.stringify(result.queue, null, 1));

  // ---------- 逐张查看详情 ----------
  const count = await page.locator('.queue-item').count();
  for (let i = 0; i < count; i += 1) {
    await page.locator('.queue-item').nth(i).click();
    await page.waitForTimeout(500);
    const name = await page.locator('.preview-name').innerText();
    const verdict = (await page.locator('.verdict').innerText()).replace(/\s+/g, ' ').trim();
    const hits = await page.locator('.hit-card').allInnerTexts();
    const boxes = await page.locator('.hit-box').count();
    const previewBox = await page.locator('.preview-canvas').boundingBox().catch(() => null);
    await page.screenshot({ path: path.join(OUT, `item-${i + 1}.png`) });

    // 点击第一条命中，确认框高亮联动
    let activeBoxes = 0;
    if (boxes > 0) {
      await page.locator('.hit-card').first().click();
      await page.waitForTimeout(200);
      activeBoxes = await page.locator('.hit-box.active').count();
      await page.screenshot({ path: path.join(OUT, `item-${i + 1}-active.png`) });
    }

    await page.locator('.detail-tab', { hasText: 'OCR 全文' }).click();
    await page.waitForTimeout(250);
    const ocrText = (await page.locator('.ocr-text').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const hlWords = await page.locator('.ocr-word.hl').count();
    await page.screenshot({ path: path.join(OUT, `item-${i + 1}-ocr.png`) });
    await page.locator('.detail-tab', { hasText: '命中详情' }).click();
    await page.waitForTimeout(150);

    result.details.push({
      name,
      verdict,
      hitCount: hits.length,
      boxes,
      activeBoxes,
      hits: hits.map((h) => h.replace(/\s+/g, ' ')),
      ocrText: ocrText.slice(0, 400),
      hlWords,
      previewBox,
    });
    console.log(`[5.${i + 1}] ${name} → ${verdict} | 命中 ${hits.length} | 框 ${boxes} | 高亮词 ${hlWords}`);
    for (const h of hits) console.log('      -', h.replace(/\s+/g, ' ').slice(0, 170));
  }

  // ---------- 缩放 ----------
  try {
    await page.locator('.queue-item').first().click();
    await page.waitForTimeout(300);
    const fitBox = await page.locator('.preview-canvas').boundingBox();
    await page.locator('.zoom-group button[title*="100%"]').click();
    await page.waitForTimeout(300);
    const fullBox = await page.locator('.preview-canvas').boundingBox();
    await page.locator('.zoom-value').click();
    await page.waitForTimeout(200);
    const fitAgain = await page.locator('.preview-canvas').boundingBox();
    result.zoomCheck = {
      fitWidth: Math.round(fitBox?.width ?? 0),
      fullWidth: Math.round(fullBox?.width ?? 0),
      fitAgainWidth: Math.round(fitAgain?.width ?? 0),
    };
    console.log('[6] 缩放:', JSON.stringify(result.zoomCheck));
  } catch (error) {
    result.zoomCheck = { error: String(error) };
  }

  // ---------- 筛选与搜索 ----------
  try {
    const violationCount = Number(result.stats.find((s) => s.label === '违规')?.value ?? '0');
    await page.locator('.filter-chip', { hasText: '违规' }).click();
    await page.waitForTimeout(250);
    const visibleAfterFilter = await page.locator('.queue-item').count();
    await page.locator('.filter-chip', { hasText: '全部' }).click();
    await page.waitForTimeout(200);
    await page.locator('.queue-search input').fill('演示-01');
    await page.waitForTimeout(300);
    const visibleAfterSearch = await page.locator('.queue-item').count();
    await page.locator('.queue-search input').fill('');
    await page.waitForTimeout(200);
    result.filterCheck = { violationCount, visibleAfterFilter, visibleAfterSearch };
    console.log('[7] 筛选/搜索:', JSON.stringify(result.filterCheck));
  } catch (error) {
    result.filterCheck = { error: String(error) };
  }

  // ---------- 人工复核 ----------
  try {
    await page.locator('.queue-item.status-violation').first().click();
    await page.waitForTimeout(300);
    await page.locator('.review-btn.confirm').click();
    await page.waitForTimeout(300);
    const stateConfirmed = (await page.locator('.review-state').innerText().catch(() => '')).trim();
    const queueTag = await page.locator('.queue-item.selected .review-tag').innerText().catch(() => '');
    const finalBadge = (await page.locator('.verdict-final').innerText()).trim();
    await page.screenshot({ path: path.join(OUT, '04-reviewed.png') });
    await page.locator('.undo-btn').click();
    await page.waitForTimeout(200);
    const stateAfterUndo = await page.locator('.review-state').count();
    result.reviewCheck = { stateConfirmed, queueTag, finalBadge, stateAfterUndo };
    console.log('[8] 人工复核:', JSON.stringify(result.reviewCheck));
  } catch (error) {
    result.reviewCheck = { error: String(error) };
  }

  // ---------- 导出 ----------
  try {
    await page.getByRole('button', { name: '导出' }).click();
    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('menuitem', { name: /JSON/ }).click(),
    ]);
    const jsonPath = path.join(OUT, 'report.json');
    await jsonDownload.saveAs(jsonPath);
    const report = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
    result.exports.json = {
      file: jsonPath,
      items: report.items.length,
      terms: report.items.map((it) => ({
        name: it.name,
        final: it.finalConclusionLabel,
        hits: it.hits.map((h) => `${h.term}:${h.matchedText}:${h.severity}`),
        ocrLength: it.ocrText.length,
      })),
      summary: report.summary,
    };

    await page.getByRole('button', { name: '导出' }).click();
    const [xlsxDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('menuitem', { name: /Excel/ }).click(),
    ]);
    const xlsxPath = path.join(OUT, 'report.xlsx');
    await xlsxDownload.saveAs(xlsxPath);
    result.exports.xlsx = { file: xlsxPath, size: fs.statSync(xlsxPath).size };

    await page.getByRole('button', { name: '导出' }).click();
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('menuitem', { name: /CSV · 审核总览/ }).click(),
    ]);
    const csvPath = path.join(OUT, 'report-overview.csv');
    await csvDownload.saveAs(csvPath);
    const csvBuf = fs.readFileSync(csvPath);
    result.exports.csv = {
      file: csvPath,
      size: csvBuf.length,
      hasBom: csvBuf[0] === 0xef && csvBuf[1] === 0xbb && csvBuf[2] === 0xbf,
      head: csvBuf.toString('utf-8').slice(0, 220),
    };
    console.log('[9] 导出:', JSON.stringify(result.exports.xlsx), JSON.stringify({ bom: result.exports.csv.hasBom, size: result.exports.csv.size }));
  } catch (error) {
    result.exports.error = String(error);
    console.log('[9] 导出失败:', error);
  }

  // ---------- 规则库弹窗 ----------
  try {
    await page.locator('.rules-status').click();
    await page.waitForSelector('.rules-dialog', { timeout: 8000 });
    await page.waitForTimeout(500);
    const rows = await page.locator('.rules-dialog .rules-table tbody tr').count();
    const summary = (await page.locator('.rules-dialog .rules-summary').innerText()).replace(/\s+/g, ' ');
    const headText = (await page.locator('.rules-dialog .dialog-head').innerText()).replace(/\s+/g, ' ');
    const exceptionLines = await page.locator('.rules-dialog .exception-line').allInnerTexts();
    await page.screenshot({ path: path.join(OUT, '05-rules.png') });
    result.rulesDialog = { rows, summary, headText, exceptionLines };

    // 搜索豁免短语（应能命中带该豁免的规则）
    await page.locator('.rules-search input').fill('官方正品');
    await page.waitForTimeout(300);
    result.rulesDialog.searchExemptionRows = await page
      .locator('.rules-dialog .rules-table tbody tr')
      .count();
    await page.locator('.rules-search input').fill('');
    await page.waitForTimeout(200);

    // 停用第一条规则 → 计数变化
    await page.locator('.rules-dialog .rules-table tbody tr').first().locator('input[type=checkbox]').click();
    await page.waitForTimeout(300);
    const summaryAfter = (await page.locator('.rules-dialog .rules-summary').innerText()).replace(/\s+/g, ' ');
    result.rulesDialog.summaryAfterToggle = summaryAfter;
    await page.locator('.rules-dialog .rules-table tbody tr').first().locator('input[type=checkbox]').click();
    await page.waitForTimeout(200);

    // 模板 CSV 下载
    const [tplDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByRole('button', { name: /模板 CSV/ }).click(),
    ]);
    const tplPath = path.join(OUT, 'rule-template.csv');
    await tplDownload.saveAs(tplPath);
    const tplText = fs.readFileSync(tplPath, 'utf-8').replace(/^\uFEFF/, '');
    const tplLines = tplText.split(/\r?\n/).filter((line) => line.trim() !== '');
    result.rulesDialog.template = {
      file: tplPath,
      size: fs.statSync(tplPath).size,
      header: tplLines[0],
      headerColumns: tplLines[0].split(',').length,
      dataRows: tplLines.length - 1,
    };

    await page.locator('.rules-dialog .dialog-head .icon-btn').click();
    await page.waitForTimeout(400);
    console.log('[10] 规则库:', JSON.stringify(result.rulesDialog));
  } catch (error) {
    result.rulesDialog = { error: String(error) };
    console.log('[10] 规则库检查失败:', error);
  }

  // ---------- 规则导入（CSV 追加 + 预览） ----------
  try {
    await page.locator('.rules-status').click();
    await page.waitForSelector('.rules-dialog');
    const rulesFile = path.join(OUT, 'upload-rules.csv');
    fs.writeFileSync(
      rulesFile,
      '\uFEFF关键词,分类,严重级别,匹配方式,别名,备注,豁免短语\n"测试违禁话术",测试类别,高,话术,,"用于验收导入",\n"加*QQ",诱导交易,高,话术,加我QQ,导入测试,\n"官方",品牌混淆,中,词,,"豁免短语导入测试","官方正品|官方店铺"\n,空行测试,高,词,,缺少关键词,\n',
      'utf-8',
    );
    await page.locator('.rules-dialog input[type=file]').setInputFiles(rulesFile);
    await page.waitForSelector('.import-dialog', { timeout: 8000 });
    await page.waitForTimeout(500);
    const importText = (await page.locator('.import-dialog').innerText()).replace(/\s+/g, ' ');
    await page.screenshot({ path: path.join(OUT, '06-import-preview.png') });
    result.importCheck = { text: importText.slice(0, 600) };
    await page.locator('.import-dialog .dialog-actions .btn-primary').click();
    await page.waitForTimeout(500);
    const summaryAfterImport = (await page.locator('.rules-dialog .rules-summary').innerText()).replace(/\s+/g, ' ');
    result.importCheck.summaryAfterImport = summaryAfterImport;
    // 导入后表格里应出现「豁免：…」行（官方规则）
    await page.locator('.rules-search input').fill('官方正品');
    await page.waitForTimeout(300);
    result.importCheck.exceptionCellAfterImport = (
      await page.locator('.rules-dialog .exception-line').allInnerTexts()
    ).join(' | ');
    await page.locator('.rules-search input').fill('');
    await page.waitForTimeout(200);
    await page.locator('.rules-dialog .dialog-head .icon-btn').click();
    await page.waitForTimeout(300);
    console.log('[11] 规则导入:', JSON.stringify(result.importCheck));
  } catch (error) {
    result.importCheck = { error: String(error) };
    console.log('[11] 规则导入检查失败:', error);
  }

  // ---------- 异常文件容错 ----------
  try {
    const input = page.locator('.app > input[type=file]').first();
    await input.setInputFiles([
      { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
      { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('this is not an image') },
      { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('unsupported') },
    ]);
    await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 8, null, {
      timeout: 20000,
    });
    await page.waitForTimeout(400);
    result.validation = await page.$$eval('.queue-item.status-failed', (els) =>
      els.map((el) => ({
        name: el.querySelector('.queue-name')?.textContent ?? '',
        meta: (el.querySelector('.queue-meta')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      })),
    );
    await page.screenshot({ path: path.join(OUT, '07-invalid-files.png') });
    console.log('[12] 异常文件:', JSON.stringify(result.validation));

    // 移除一个失败项 + 折叠队列
    await page.locator('.queue-item.status-failed').first().hover();
    await page.locator('.queue-item.status-failed').first().locator('.queue-remove').click();
    await page.waitForTimeout(300);
    const afterRemove = await page.locator('.queue-item').count();
    await page.locator('.topbar button[title*="收起"]').click();
    await page.waitForTimeout(400);
    const queueHidden = (await page.locator('.queue-panel').count()) === 0;
    await page.screenshot({ path: path.join(OUT, '08-queue-collapsed.png') });
    await page.locator('.topbar button[title*="展开"]').click();
    await page.waitForTimeout(300);
    result.validationExtra = { afterRemove, queueHidden };
    console.log('[12b] 移除/折叠:', JSON.stringify(result.validationExtra));
  } catch (error) {
    result.validationError = String(error);
    console.log('[12] 异常文件检查失败:', error);
  }

  // 窄屏截图
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, '09-1280.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(300);
  } catch (error) {
    console.log('viewport screenshot failed', error);
  }
} catch (error) {
  result.fatal = String(error && error.stack ? error.stack : error);
  console.error('FATAL', error);
  try {
    await page.screenshot({ path: path.join(OUT, 'fatal.png') });
  } catch {
    /* ignore */
  }
} finally {
  fs.writeFileSync(path.join(OUT, 'e2e-result.json'), JSON.stringify(result, null, 2));
  await browser.close();
  console.log('consoleErrors:', result.consoleErrors.length, result.consoleErrors.slice(0, 10));
  console.log('DONE');
}
