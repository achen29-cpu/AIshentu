/**
 * QA 独立端到端验证脚本（真实 Chrome + 生产构建 + 真实 tesseract OCR）
 *   node qa/verify.mjs
 * 前置：预览服务运行在 http://127.0.0.1:4173/ ；夹具已由 qa/make-fixtures.mjs 生成
 * 产物：qa/shots/*.png、qa/downloads/*、qa/verify-result.json
 * 说明：只读验证，不修改 src/ 源码；不覆盖 scripts/shots 与工程师脚本。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const QA = path.resolve('qa');
const SHOTS = path.join(QA, 'shots');
const DL = path.join(QA, 'downloads');
const FIX = path.join(QA, 'fixtures');
for (const dir of [SHOTS, DL]) fs.mkdirSync(dir, { recursive: true });

const DEMO_NAMES = [
  '演示-01-全网最低价.png',
  '演示-02-根治痘痘.png',
  '演示-03-加微信领券.png',
  '演示-04-纯棉T恤.png',
  '演示-05-顶级面料.png',
];
const EXPECT_STATUS = {
  '演示-01-全网最低价.png': 'violation',
  '演示-02-根治痘痘.png': 'violation',
  '演示-03-加微信领券.png': 'violation',
  '演示-04-纯棉T恤.png': 'passed',
  '演示-05-顶级面料.png': 'violation',
};
// 每张演示图必须命中的规则词（子串匹配：规则词可能很长，如促销合规的正则/话术）
const EXPECT_TERMS = {
  '演示-01-全网最低价.png': ['全网最*', '错过*等一年', '限时'],
  '演示-02-根治痘痘.png': ['根治', '无效退款', '无副作用'],
  '演示-03-加微信领券.png': ['加*微信', '内部优惠', '扫码*领取'],
  '演示-04-纯棉T恤.png': [],
  '演示-05-顶级面料.png': ['顶级', '100%', '绝对', '国家级'],
};
const OCR_RESOURCES = [
  'tessdata/chi_sim.traineddata.gz',
  'tessdata/eng.traineddata.gz',
  'tesseract/worker.min.js',
  'tesseract-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract-core/tesseract-core-lstm.wasm.js',
  'tesseract-core/tesseract-core-simd-lstm.wasm',
  'tesseract-core/tesseract-core-lstm.wasm',
];

/* ------------------------- 规则库基线常量（V1.2 起） ------------------------- */
// 内置规则 44 → 141 条、类别 6 → 14 类（《监管风险--补充标准 V1.2》增量），断言全部由此推导
const BUILTIN_TOTAL = 141;
const BUILTIN_CATEGORY_NAMES = [
  '极限夸大', '医疗功效', '虚假承诺', '诱导交易', '低俗敏感', '联系方式',
  '绝对承诺', '产品功效', '数据举证', '比较贬低', '资质荣誉', '品牌混淆', '新国标专项', '促销合规',
];
const BUILTIN_LIBEL = '监管风险--补充标准 V1.2';
// 规则模板 7 列（第 7 列「豁免短语」为 V1.2 新增）
const RULE_TEMPLATE_HEADER = ['违禁词/话术', '类别', '严重级别', '匹配方式', '别名/变体', '说明', '豁免短语'];
const TPL_EXAMPLE_ROWS = 7; // 模板示例行数（含 1 行带豁免短语的示例）
// 覆盖导入用的自定义规则夹具（qa/make-fixtures.mjs 生成 rules-upload.xlsx / rules-upload.txt）
const CUSTOM_XLSX_RULES = 2;
const CUSTOM_TXT_RULES = 2;

const results = [];
const report = {
  base: BASE,
  startedAt: new Date().toISOString(),
  results,
  details: {},
  exports: {},
  rules: {},
  requests: {},
  visual: {},
  timings: {},
  consoleErrors: [],
  pageErrors: [],
  externalRequests: [],
  /** AI 兜底测试中被 page.route 拦截的 api.deepseek.com 请求（不会真实出网；不计入 externalRequests） */
  mockAiRequests: [],
  failedRequests: [],
  badResponses: [],
};

function check(id, desc, pass, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: pass ? 'PASS' : 'FAIL', detail: text });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}${text ? ` :: ${text.slice(0, 260)}` : ''}`);
  return pass;
}
function eq(id, desc, actual, expected) {
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  return check(id, desc, pass, pass ? `= ${JSON.stringify(actual)}` : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function note(id, desc, detail) {
  results.push({ id, desc, status: 'INFO', detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  console.log(`INFO [${id}] ${desc} :: ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 260)}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ----------------------------- CSV 解析（QA 自写） ---------------------------- */
function parseCsv(text) {
  const src = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}
const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();

/* ------------------------------- 浏览器启动 ---------------------------------- */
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
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(BASE).origin });
const page = await context.newPage();
page.setDefaultTimeout(20000);

let phase = 'online';
const startedAtMs = Date.now();
const onlineRequests = new Set();
const resourceStatus = new Map();
page.on('console', (msg) => {
  if (msg.type() === 'error' && phase === 'online') {
    report.consoleErrors.push({ atMs: Date.now() - startedAtMs, afterCheck: results[results.length - 1]?.id ?? '', text: msg.text() });
  }
});
page.on('pageerror', (err) => {
  if (phase === 'online') {
    report.pageErrors.push({
      atMs: Date.now() - startedAtMs,
      afterCheck: results[results.length - 1]?.id ?? '',
      message: err.message,
      stack: (err.stack || '').split('\n').slice(0, 4).join(' | '),
    });
  }
});
page.on('request', (req) => {
  const url = req.url();
  let u;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  // DeepSeek API 请求：AI 兜底测试中全部由 page.route 拦截（不会真实出网），单独计数，不计入 externalRequests
  if (u.hostname === 'api.deepseek.com') {
    report.mockAiRequests.push({ phase, url, method: req.method() });
    return;
  }
  if (!local && !['data:', 'blob:', 'about:'].includes(u.protocol)) {
    report.externalRequests.push({ phase, url });
  }
  if (phase === 'online') onlineRequests.add(url);
});
page.on('response', (res) => {
  const url = res.url();
  if (url.includes('api.deepseek.com')) return; // 被 mock 的 AI 响应不计入 badResponses
  if (phase === 'online') {
    if (res.status() >= 400) report.badResponses.push({ status: res.status(), url });
    for (const rel of OCR_RESOURCES) {
      if (url.endsWith(rel)) resourceStatus.set(rel, res.status());
    }
  }
});
page.on('requestfailed', (req) => {
  if (phase === 'online') report.failedRequests.push({ url: req.url(), error: req.failure()?.errorText });
});

/* --------------------------------- 工具函数 --------------------------------- */
async function shot(name) {
  await page.screenshot({ path: path.join(SHOTS, name) });
}
async function readStats() {
  return page.$$eval('.stat-tile', (els) =>
    Object.fromEntries(
      els.map((el) => [
        (el.querySelector('.stat-label')?.textContent ?? '').trim(),
        Number((el.querySelector('.stat-value')?.textContent ?? '').trim()),
      ]),
    ),
  );
}
async function readQueue() {
  return page.$$eval('.queue-item', (els) =>
    els.map((el) => ({
      name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
      status: (el.querySelector('.queue-status')?.textContent ?? '').trim(),
      hits: (el.querySelector('.queue-hits')?.textContent ?? '').trim(),
      review: (el.querySelector('.review-tag')?.textContent ?? '').trim(),
      err: (el.querySelector('.queue-err')?.textContent ?? '').trim(),
      cls: el.className,
    })),
  );
}
async function readChips() {
  return page.$$eval('.filter-chip', (els) =>
    els.map((el) => ({
      label: (el.querySelector('span')?.textContent ?? '').trim(),
      count: Number((el.querySelector('b')?.textContent ?? '0').trim()),
    })),
  );
}
async function selectByName(name) {
  const idx = await page.$$eval(
    '.queue-item',
    (els, n) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === n),
    name,
  );
  if (idx < 0) throw new Error(`队列中未找到 ${name}`);
  await page.locator('.queue-item').nth(idx).click();
  await page.waitForTimeout(380);
  return idx;
}
async function clickChip(label) {
  await page.locator('.filter-chip', { hasText: label }).first().click();
  await page.waitForTimeout(260);
}
async function waitAuditStart(timeout = 8000) {
  await page
    .waitForFunction(
      () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
      null,
      { timeout, polling: 100 },
    )
    .catch(() => undefined);
}
async function waitAuditDone(timeout = 360000) {
  await waitAuditStart();
  await page.waitForFunction(
    () => {
      const items = Array.from(document.querySelectorAll('.queue-item'));
      if (!items.length) return false;
      const busy = items.some(
        (el) => el.classList.contains('status-processing') || el.classList.contains('status-pending'),
      );
      const running = Array.from(document.querySelectorAll('button')).some((b) =>
        (b.textContent ?? '').includes('取消审核'),
      );
      return !busy && !running;
    },
    null,
    { timeout, polling: 400 },
  );
  await page.waitForTimeout(600);
}
async function waitNoRunning(timeout = 120000) {
  await waitAuditStart(3000);
  await page.waitForFunction(
    () =>
      !document.querySelector('.queue-item.status-processing') &&
      !Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
    null,
    { timeout, polling: 300 },
  );
  await page.waitForTimeout(500);
}
async function readRulesSummary() {
  return (await page.locator('.rules-dialog .rules-summary').innerText()).replace(/\s+/g, ' ').trim();
}
async function rulesRowCount() {
  return page.locator('.rules-dialog .rules-table tbody tr').count();
}
/** 读取规则库表格为「表头 → 单元格文本」对象数组（对新增列/列顺序变化不敏感） */
async function readRulesTable() {
  return page.evaluate(() => {
    const table = document.querySelector('.rules-dialog .rules-table');
    if (!table) return { headers: [], rows: [] };
    const headers = Array.from(table.querySelectorAll('thead th')).map((th) => (th.textContent ?? '').replace(/\s+/g, '').trim());
    const rows = Array.from(table.querySelectorAll('tbody tr')).map((tr) => {
      const cells = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim());
      const obj = {};
      headers.forEach((h, i) => {
        if (h) obj[h] = cells[i] ?? '';
      });
      obj.__enabled = Boolean(tr.querySelector('input[type=checkbox]')?.checked);
      obj.__cls = tr.className;
      obj.__text = cells.join(' ');
      return obj;
    });
    return { headers, rows };
  });
}
async function topbarRuleCount() {
  return (await page.locator('.rules-count').innerText()).replace(/\s+/g, '');
}
async function openRules() {
  await page.locator('.rules-status').click();
  await page.waitForSelector('.rules-dialog', { timeout: 8000 });
  await page.waitForTimeout(450);
}
async function closeRules() {
  await page.locator('.rules-dialog .dialog-head .icon-btn').click();
  await page.waitForFunction(() => !document.querySelector('.rules-dialog'), null, { timeout: 6000 });
  await page.waitForTimeout(250);
}
async function resetRules() {
  await page.getByRole('button', { name: '恢复默认' }).click();
  await page.waitForSelector('.inline-confirm', { timeout: 5000 });
  await page.locator('.inline-confirm .btn-danger').click();
  await page.waitForTimeout(500);
}
async function downloadFromMenu(labelRe, fileName) {
  await page.locator('.topbar .btn', { hasText: '导出' }).click();
  const item = page.getByRole('menuitem', { name: labelRe });
  await item.waitFor({ state: 'visible', timeout: 8000 });
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), item.click()]);
  const filePath = path.join(DL, fileName);
  await dl.saveAs(filePath);
  await page.waitForTimeout(300);
  return { suggested: dl.suggestedFilename(), path: filePath, size: fs.statSync(filePath).size };
}
async function readDetail() {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.hit-card')).map((el) => ({
      term: (el.querySelector('.hit-term')?.textContent ?? '').trim(),
      quote: (el.querySelector('.hit-quote')?.textContent ?? '').trim(),
      certainty: (el.querySelector('.chip.certainty')?.textContent ?? '').trim(),
      severity: (el.querySelector('.chip.sev-high, .chip.sev-medium, .chip.sev-low')?.textContent ?? '').trim(),
      related: (el.querySelector('.hit-related')?.textContent ?? '').trim(),
      meta: Array.from(el.querySelectorAll('.hit-meta .mono')).map((n) => (n.textContent ?? '').trim()),
    }));
    const canvas = document.querySelector('.preview-canvas');
    const cr = canvas ? canvas.getBoundingClientRect() : null;
    const boxes = cr
      ? Array.from(document.querySelectorAll('.hit-box')).map((el) => {
          const r = el.getBoundingClientRect();
          return {
            left: (r.left - cr.left) / cr.width,
            top: (r.top - cr.top) / cr.height,
            w: r.width / cr.width,
            h: r.height / cr.height,
            cls: el.className,
            title: el.getAttribute('title') || '',
          };
        })
      : [];
    return {
      name: (document.querySelector('.preview-name')?.textContent ?? '').trim(),
      sub: (document.querySelector('.preview-sub')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      badge: (document.querySelector('.verdict-badge')?.textContent ?? '').trim(),
      finalText: (document.querySelector('.verdict-final')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      desc: (document.querySelector('.verdict-desc')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      cards,
      boxes,
      canvasW: cr ? Math.round(cr.width) : 0,
      canvasH: cr ? Math.round(cr.height) : 0,
      wordBoxes: document.querySelectorAll('.word-box').length,
    };
  });
}
function parseMeta(meta) {
  const m = /x\s*(-?\d+)\s*·\s*y\s*(-?\d+)\s*·\s*w\s*(-?\d+)\s*·\s*h\s*(-?\d+)/.exec(meta);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) };
}
async function overflowInfo() {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const offenders = [];
    const scrollableSel = '.preview-body, .rules-table-wrap, .queue-list, .ocr-text, .detail-body, .rules-dialog';
    for (const el of document.querySelectorAll('body *')) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.position === 'fixed') continue;
      if (el.closest(scrollableSel)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.right > window.innerWidth + 2 || r.left < -2) {
        offenders.push({
          tag: el.tagName,
          cls: (el.className && el.className.toString ? el.className.toString() : '').slice(0, 70),
          left: Math.round(r.left),
          right: Math.round(r.right),
        });
        if (offenders.length >= 10) break;
      }
    }
    const topbar = document.querySelector('.topbar');
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      docScrollWidth: doc.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      docScrollHeight: doc.scrollHeight,
      topbarScrollWidth: topbar ? topbar.scrollWidth : 0,
      topbarClientWidth: topbar ? topbar.clientWidth : 0,
      offenders,
    };
  });
}
async function contrastInfo(selectors) {
  return page.evaluate((sels) => {
    const parseAll = (c) => {
      const out = [];
      const re = /rgba?\(([^)]+)\)/g;
      let m;
      while ((m = re.exec(c || '')) !== null) {
        const p = m[1].split(',').map((v) => parseFloat(v));
        out.push({ r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] });
      }
      return out;
    };
    const lum = ({ r, g, b }) => {
      const f = (v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    // 逐层向上收集背景（含渐变首色与半透明叠加），从白色底开始自下而上合成
    const effectiveBg = (el) => {
      const layers = [];
      let node = el;
      while (node) {
        const st = getComputedStyle(node);
        const bg = parseAll(st.backgroundColor);
        const grad = parseAll(st.backgroundImage);
        if (grad.length) {
          layers.push(grad[0]);
          if (grad[0].a >= 1) break;
        }
        if (bg.length && bg[0].a > 0) {
          layers.push(bg[0]);
          if (bg[0].a >= 1) break;
        }
        node = node.parentElement;
      }
      let base = { r: 255, g: 255, b: 255 };
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        const l = layers[i];
        base = { r: l.r * l.a + base.r * (1 - l.a), g: l.g * l.a + base.g * (1 - l.a), b: l.b * l.a + base.b * (1 - l.a) };
      }
      return base;
    };
    return sels.map((sel) => {
      const el = document.querySelector(sel);
      if (!el) return { sel, missing: true };
      const st = getComputedStyle(el);
      const fg = parseAll(st.color)[0];
      const bg = effectiveBg(el);
      if (!fg) return { sel, missing: true };
      const l1 = lum(fg);
      const l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return {
        sel,
        fg: st.color,
        bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
        ratio: Math.round(ratio * 100) / 100,
        fontSize: st.fontSize,
        fontWeight: st.fontWeight,
      };
    });
  }, selectors);
}

/* ================================ 0. 资源检查 ================================ */
try {
  const resChecks = [];
  for (const rel of OCR_RESOURCES) {
    const res = await fetch(BASE + rel);
    const buf = Buffer.from(await res.arrayBuffer());
    const distPath = path.resolve('dist', rel);
    const distSize = fs.existsSync(distPath) ? fs.statSync(distPath).size : -1;
    // node fetch 会自动解压 gzip，因此用 content-length（压缩后字节）与磁盘文件比对
    const contentLength = Number(res.headers.get('content-length') || 0);
    resChecks.push({ rel, status: res.status, contentLength, decodedBytes: buf.length, distSize });
  }
  report.resources = resChecks;
  check(
    'A1',
    'OCR 资源在 dist 与预览服务均存在且 200（响应字节数与磁盘一致）',
    resChecks.every((r) => r.status === 200 && r.decodedBytes > 1000 && (r.contentLength === r.distSize || r.decodedBytes === r.distSize)),
    resChecks,
  );
  // 语言模型 gzip 魔数（确认 .gz 是真压缩包而非占位文件）
  const gz = fs.readFileSync(path.resolve('dist/tessdata/chi_sim.traineddata.gz'));
  check('A2', 'chi_sim.traineddata.gz 为合法 gzip（魔数 1f 8b）', gz[0] === 0x1f && gz[1] === 0x8b, `size=${gz.length}`);
  const gz2 = fs.readFileSync(path.resolve('dist/tessdata/eng.traineddata.gz'));
  check('A3', 'eng.traineddata.gz 为合法 gzip', gz2[0] === 0x1f && gz2[1] === 0x8b, `size=${gz2.length}`);
} catch (error) {
  check('A1', '资源检查', false, String(error));
}

/* ============================== 1. 空状态与首屏 ============================== */
try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  const title = await page.title();
  check('B1.0', '页面标题正确', title === '图审哨兵 · 电商上新图审台', title);
  const emptyVisible = await page.locator('.empty-state').isVisible();
  check('B1.1', '空状态可见', emptyVisible);
  const ov = await overflowInfo();
  check('B1.2', '空状态无横向溢出', ov.docScrollWidth <= ov.innerWidth + 1 && ov.offenders.length === 0, ov);
  const ruleCount = await topbarRuleCount();
  eq('B1.3', `顶栏规则库计数为内置 ${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`, ruleCount, `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`);
  const emptyButtons = await page.locator('.empty-state button').allInnerTexts();
  check(
    'B1.4',
    '空状态含选择图片/文件夹/粘贴图片/演示/模板入口',
    ['选择图片', '选择文件夹', '生成演示图片并一键体验'].every((t) => emptyButtons.some((b) => b.includes(t))) &&
      emptyButtons.some((b) => b.includes('粘贴图片')) &&
      emptyButtons.some((b) => b.includes('CSV 模板')) &&
      emptyButtons.some((b) => b.includes('XLSX 模板')),
    emptyButtons.map((s) => s.replace(/\s+/g, ' ').trim()),
  );
  await shot('01-empty-1440.png');
  report.visual.empty = ov;
} catch (error) {
  check('B1', '空状态检查', false, String(error));
}

/* ============================ 2. 演示图片 + 真实 OCR ========================== */
const detailData = {};
try {
  const t0 = Date.now();
  await page.getByRole('button', { name: /生成演示图片/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 5, null, {
    timeout: 60000,
    polling: 100,
  });
  await page.waitForTimeout(250);
  await shot('02-running.png');
  await waitAuditDone(360000);
  const elapsed = Date.now() - t0;
  report.timings.demoTotalMs = elapsed;
  await shot('03-audit-done.png');
  note('B2.0', '演示 5 张（含首次加载引擎与模型）总耗时', `${(elapsed / 1000).toFixed(1)}s`);

  const stats = await readStats();
  report.details.statsAfterDemo = stats;
  check('B2.1', '图片总数 5', stats['图片总数'] === 5, stats);
  check('B2.2', '违规 4 张', stats['违规'] === 4, stats);
  check('B2.3', '疑似 0 张', stats['疑似'] === 0, stats);
  check('B2.4', '通过 1 张', stats['通过'] === 1, stats);
  check('B2.5', '识别失败 0 张', stats['识别失败'] === 0, stats);
  check('B2.6', '待复核 4 张', stats['待复核'] === 4, stats);

  const queue = await readQueue();
  report.details.queueAfterDemo = queue;
  eq('B2.7', '队列为 5 张且顺序/文件名正确', queue.map((q) => q.name), DEMO_NAMES);
  const statusMap = Object.fromEntries(queue.map((q) => [q.name, q.cls]));
  check(
    'B2.8',
    '每张图机器状态与预期一致（01/02/03/05 违规，04 通过）',
    DEMO_NAMES.every((n) => statusMap[n].includes(`status-${EXPECT_STATUS[n]}`)),
    Object.fromEntries(DEMO_NAMES.map((n) => [n, statusMap[n]])),
  );

  const chips = await readChips();
  report.details.chipsAfterDemo = chips;
  const chipMap = Object.fromEntries(chips.map((c) => [c.label, c.count]));
  check(
    'B2.9',
    '筛选计数与统计/队列一致',
    chipMap['全部'] === 5 && chipMap['违规'] === 4 && chipMap['疑似'] === 0 && chipMap['通过'] === 1 &&
      chipMap['失败'] === 0 && chipMap['待审'] === 0 && chipMap['待复核'] === 4,
    chipMap,
  );

  // 逐张检查详情、坐标、违规框、命中卡片联动、OCR 全文
  for (let i = 0; i < DEMO_NAMES.length; i += 1) {
    const name = DEMO_NAMES[i];
    await selectByName(name);
    const d = await readDetail();
    const item = { name, badge: d.badge, finalText: d.finalText, desc: d.desc, cards: d.cards, boxes: d.boxes, sub: d.sub };
    detailData[name] = item;

    const expectedBadge = { violation: '违规', passed: '通过' }[EXPECT_STATUS[name]];
    check(`B2.${10 + i}.a`, `${name} 判定徽标为「${expectedBadge}」`, d.badge === expectedBadge, d.badge);

    const terms = d.cards.map((c) => c.term);
    const missing = EXPECT_TERMS[name].filter((t) => !terms.some((term) => term.includes(t)));
    check(`B2.${10 + i}.b`, `${name} 命中规则词覆盖预期`, missing.length === 0, { terms, missing });
    check(`B2.${10 + i}.c`, `${name} 命中卡片数 = 违规框数`, d.cards.length === d.boxes.length, { cards: d.cards.length, boxes: d.boxes.length });

    let geomOk = true;
    const geomDetail = [];
    for (let k = 0; k < d.cards.length; k += 1) {
      const bbox = parseMeta(d.cards[k].meta[0] || '');
      const box = d.boxes[k];
      if (!bbox) {
        geomOk = false;
        geomDetail.push({ k, meta: d.cards[k].meta[0], reason: 'meta parse failed' });
        continue;
      }
      const inBounds = bbox.x >= 0 && bbox.y >= 0 && bbox.w > 0 && bbox.h > 0 && bbox.x + bbox.w <= 801 && bbox.y + bbox.h <= 801;
      const overlayMatch =
        box && Math.abs(box.left - bbox.x / 800) < 0.02 && Math.abs(box.top - bbox.y / 800) < 0.02 &&
        Math.abs(box.w - bbox.w / 800) < 0.02 && Math.abs(box.h - bbox.h / 800) < 0.02;
      if (!inBounds || !overlayMatch) geomOk = false;
      geomDetail.push({ k, bbox, overlay: box ? { left: +box.left.toFixed(3), top: +box.top.toFixed(3), w: +box.w.toFixed(3), h: +box.h.toFixed(3) } : null, inBounds, overlayMatch });
    }
    check(`B2.${10 + i}.d`, `${name} 坐标数值合法（0-800）且叠加框与坐标一致`, geomOk, geomDetail);

    // 命中卡片点击 → 对应高亮框激活
    if (d.cards.length > 0) {
      await page.locator('.hit-card').first().click();
      await page.waitForTimeout(250);
      const active = await page.evaluate(() => ({
        boxes: document.querySelectorAll('.hit-box.active').length,
        cards: document.querySelectorAll('.hit-card.active').length,
        label: (document.querySelector('.hit-box.active .hit-box-label')?.textContent ?? '').trim(),
      }));
      check(`B2.${10 + i}.e`, `${name} 点击命中卡片后对应框高亮（1 个激活框）`, active.boxes === 1 && active.cards === 1, active);
      await shot(`item-${i + 1}-active.png`);
    } else {
      await shot(`item-${i + 1}.png`);
    }

    // OCR 全文
    await page.locator('.detail-tab', { hasText: 'OCR 全文' }).click();
    await page.waitForTimeout(300);
    const ocr = await page.evaluate(() => ({
      text: document.querySelector('.ocr-text')?.innerText ?? '',
      words: document.querySelectorAll('.ocr-word').length,
      hl: document.querySelectorAll('.ocr-word.hl').length,
      toolbar: (document.querySelector('.ocr-toolbar')?.innerText ?? '').replace(/\s+/g, ' ').trim(),
    }));
    item.ocrText = ocr.text;
    item.ocrHl = ocr.hl;
    check(`B2.${10 + i}.f`, `${name} OCR 全文非空且有词框`, ocr.words > 0 && ocr.text.trim().length > 0, { words: ocr.words, textLen: ocr.text.length });
    check(
      `B2.${10 + i}.g`,
      `${name} OCR 高亮词数与命中一致（有命中则高亮 >0，通过则 0）`,
      d.cards.length > 0 ? ocr.hl > 0 : ocr.hl === 0,
      { hits: d.cards.length, hl: ocr.hl },
    );
    // 命中原文确实出现在 OCR 文本中
    const ocrNorm = norm(ocr.text);
    const notInOcr = d.cards
      .map((c) => norm(c.quote.replace(/[“”"]/g, '')))
      .filter((q) => q && !ocrNorm.includes(q));
    check(`B2.${10 + i}.h`, `${name} 每条命中的原文均出现在 OCR 全文中`, notInOcr.length === 0, { notInOcr });
    await shot(`item-${i + 1}-ocr.png`);
    await page.locator('.detail-tab', { hasText: '命中详情' }).click();
    await page.waitForTimeout(150);
  }

  // OCR 复制按钮
  await selectByName(DEMO_NAMES[0]);
  await page.locator('.detail-tab', { hasText: 'OCR 全文' }).click();
  await page.waitForTimeout(250);
  const copyBtn = page.locator('.ocr-toolbar .mini-btn');
  await copyBtn.click();
  await page.waitForTimeout(500);
  const copyState = await page.evaluate(() => ({
    btn: (document.querySelector('.ocr-toolbar .mini-btn')?.textContent ?? '').trim(),
    clipboard: '',
  }));
  let clip = '';
  try {
    clip = await page.evaluate(() => navigator.clipboard.readText());
  } catch (error) {
    clip = `READ_FAIL:${error.message}`;
  }
  copyState.clipboard = clip.slice(0, 80);
  check(
    'B2.20',
    'OCR 全文「复制全文」按钮生效（按钮文案变化 + 剪贴板内容与 OCR 文本一致）',
    copyState.btn.includes('已复制') && norm(clip) === norm(detailData[DEMO_NAMES[0]].ocrText),
    { btn: copyState.btn, clipLen: clip.length, ocrLen: detailData[DEMO_NAMES[0]].ocrText.length },
  );
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(150);

  // 缩放
  await selectByName(DEMO_NAMES[0]);
  const zoomStart = await page.evaluate(() => ({
    label: (document.querySelector('.zoom-value')?.textContent ?? '').trim(),
    w: Math.round(document.querySelector('.preview-canvas')?.getBoundingClientRect().width ?? 0),
  }));
  await page.locator('.zoom-group button[title*="100%"]').click();
  await page.waitForTimeout(300);
  const zoom100 = await page.evaluate(() => ({
    label: (document.querySelector('.zoom-value')?.textContent ?? '').trim(),
    w: Math.round(document.querySelector('.preview-canvas')?.getBoundingClientRect().width ?? 0),
  }));
  await page.locator('.zoom-group button[title="放大"]').click();
  await page.waitForTimeout(300);
  const zoom125 = await page.evaluate(() => ({
    label: (document.querySelector('.zoom-value')?.textContent ?? '').trim(),
    w: Math.round(document.querySelector('.preview-canvas')?.getBoundingClientRect().width ?? 0),
  }));
  await page.locator('.zoom-group button[title="缩小"]').click();
  await page.waitForTimeout(250);
  await page.locator('.zoom-value').click();
  await page.waitForTimeout(300);
  const zoomFit = await page.evaluate(() => ({
    label: (document.querySelector('.zoom-value')?.textContent ?? '').trim(),
    w: Math.round(document.querySelector('.preview-canvas')?.getBoundingClientRect().width ?? 0),
  }));
  report.timings.zoom = { zoomStart, zoom100, zoom125, zoomFit };
  check(
    'B2.21',
    '缩放：适应 → 100%（800px）→ 125% → 适应',
    zoomStart.label === '适应' && zoom100.label === '100%' && zoom100.w === 800 && zoom125.label === '125%' &&
      zoom125.w === 1000 && zoomFit.label === '适应' && Math.abs(zoomFit.w - zoomStart.w) <= 1,
    { zoomStart, zoom100, zoom125, zoomFit },
  );

  // 上一张 / 下一张 / 键盘
  const navStart = (await page.locator('.preview-name').innerText()).trim();
  const posStart = (await page.locator('.nav-pos').innerText()).trim();
  await page.locator('.preview-toolbar .icon-btn[title^="下一张"]').click();
  await page.waitForTimeout(300);
  const navNext = (await page.locator('.preview-name').innerText()).trim();
  await page.locator('.preview-toolbar .icon-btn[title^="上一张"]').click();
  await page.waitForTimeout(300);
  const navPrev = (await page.locator('.preview-name').innerText()).trim();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const navKeyRight = (await page.locator('.preview-name').innerText()).trim();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  const navKeyLeft = (await page.locator('.preview-name').innerText()).trim();
  check(
    'B2.22',
    '上一张/下一张/方向键切换正常',
    navStart === DEMO_NAMES[0] && navNext === DEMO_NAMES[1] && navPrev === DEMO_NAMES[0] &&
      navKeyRight === DEMO_NAMES[1] && navKeyLeft === DEMO_NAMES[0] && posStart === '1 / 5',
    { navStart, posStart, navNext, navPrev, navKeyRight, navKeyLeft },
  );

  // 违规框 / 词框 开关
  const beforeToggle = await page.evaluate(() => ({
    boxes: document.querySelectorAll('.hit-box').length,
    words: document.querySelectorAll('.word-box').length,
  }));
  await page.locator('.tool-btn', { hasText: '违规框' }).click();
  await page.waitForTimeout(250);
  const boxesOff = await page.locator('.hit-box').count();
  await page.locator('.tool-btn', { hasText: '违规框' }).click();
  await page.waitForTimeout(250);
  const boxesOn = await page.locator('.hit-box').count();
  await page.locator('.tool-btn', { hasText: '词框' }).click();
  await page.waitForTimeout(300);
  const wordsOn = await page.locator('.word-box').count();
  await shot('04-word-boxes.png');
  await page.locator('.tool-btn', { hasText: '词框' }).click();
  await page.waitForTimeout(250);
  const wordsOff = await page.locator('.word-box').count();
  check(
    'B2.23',
    '违规框与词框可独立显隐',
    boxesOff === 0 && boxesOn === beforeToggle.boxes && wordsOn > 0 && wordsOff === 0,
    { beforeToggle, boxesOff, boxesOn, wordsOn, wordsOff },
  );
  report.details.demoDetails = detailData;
} catch (error) {
  check('B2', '演示/OCR/详情流程', false, String(error && error.stack ? error.stack : error));
  await shot('fatal-section2.png').catch(() => undefined);
}

/* ========================= 3. 筛选 / 搜索 / 队列折叠 ========================= */
try {
  const filterExpect = { 全部: 5, 违规: 4, 疑似: 0, 通过: 1, 失败: 0, 待审: 0, 待复核: 4 };
  const filterActual = {};
  for (const [label, expected] of Object.entries(filterExpect)) {
    await clickChip(label);
    const count = await page.locator('.queue-item').count();
    filterActual[label] = count;
    if (count === 0) {
      const emptyText = (await page.locator('.queue-empty').innerText().catch(() => '')).trim();
      if (!emptyText.includes('没有符合当前筛选条件的图片')) {
        filterActual[label] = `empty-text-missing:${emptyText}`;
      }
    }
    if (count !== expected) filterActual[label] = `count=${count}!=${expected}`;
  }
  check('B3.1', '筛选：违规/疑似/通过/失败/待审/待复核 数量正确', Object.entries(filterExpect).every(([k, v]) => filterActual[k] === v), filterActual);
  await clickChip('全部');

  // 统计卡点击也能筛选
  await page.locator('.stat-tile', { hasText: '违规' }).click();
  await page.waitForTimeout(250);
  const statFilter = {
    items: await page.locator('.queue-item').count(),
    activeChip: (await page.locator('.filter-chip.active').innerText()).replace(/\s+/g, ' ').trim(),
  };
  await page.locator('.stat-tile', { hasText: '图片总数' }).click();
  await page.waitForTimeout(250);
  check('B3.2', '点击统计卡联动筛选（违规 → 4 张 → 回到全部 5 张）', statFilter.items === 4 && statFilter.activeChip.includes('违规') && (await page.locator('.queue-item').count()) === 5, statFilter);

  // 文件名搜索
  const search = page.locator('.queue-search input');
  await search.fill('演示-01');
  await page.waitForTimeout(300);
  const s1 = await page.locator('.queue-item').count();
  await search.fill('t恤');
  await page.waitForTimeout(300);
  const s2 = await page.locator('.queue-item').count();
  await search.fill('不存在的文件');
  await page.waitForTimeout(300);
  const s3 = await page.locator('.queue-item').count();
  const s3empty = (await page.locator('.queue-empty').innerText().catch(() => '')).trim();
  await search.fill('');
  await page.waitForTimeout(300);
  const s4 = await page.locator('.queue-item').count();
  check('B3.3', '文件名搜索：演示-01 → 1、t恤 → 1（不区分大小写）、不存在 → 0、清空 → 5', s1 === 1 && s2 === 1 && s3 === 0 && s3empty.includes('没有符合当前筛选条件') && s4 === 5, { s1, s2, s3, s4, s3empty });

  // 队列折叠
  await page.locator('.topbar button[title*="收起待审队列"]').click();
  await page.waitForTimeout(450);
  const collapsed = await page.evaluate(() => ({
    queuePanel: document.querySelectorAll('.queue-panel').length,
    mainClass: document.querySelector('.main')?.className ?? '',
  }));
  await shot('05-queue-collapsed.png');
  await page.locator('.topbar button[title*="展开待审队列"]').click();
  await page.waitForTimeout(400);
  const expanded = await page.locator('.queue-panel').count();
  check('B3.4', '队列折叠 / 展开正常', collapsed.queuePanel === 0 && collapsed.mainClass.includes('queue-collapsed') && expanded === 1, { collapsed, expanded });
} catch (error) {
  check('B3', '筛选/搜索/折叠', false, String(error));
}

/* ================================ 4. 人工复核 ================================ */
try {
  // 确认违规 + 撤销
  await selectByName(DEMO_NAMES[1]);
  await page.locator('.review-btn.confirm').click();
  await page.waitForTimeout(400);
  const confirmed = await page.evaluate(() => ({
    reviewState: (document.querySelector('.review-state')?.textContent ?? '').trim(),
    final: (document.querySelector('.verdict-final')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    badge: (document.querySelector('.verdict-badge')?.textContent ?? '').trim(),
    queueTag: (document.querySelector('.queue-item.selected .review-tag')?.textContent ?? '').trim(),
  }));
  const statsConfirmed = await readStats();
  const chipsConfirmed = Object.fromEntries((await readChips()).map((c) => [c.label, c.count]));
  await shot('06-reviewed-confirm.png');
  check(
    'B4.1',
    '确认违规：状态标签/最终结论/队列标签/待复核统计同步变化',
    confirmed.reviewState.includes('已确认违规') && confirmed.final.includes('最终结论 违规') && confirmed.badge === '违规' &&
      confirmed.queueTag === '已确认' && statsConfirmed['待复核'] === 3 && chipsConfirmed['待复核'] === 3 && statsConfirmed['违规'] === 4,
    { confirmed, statsConfirmed, chipsConfirmed },
  );

  // 撤销
  await page.locator('.undo-btn').click();
  await page.waitForTimeout(400);
  const afterUndo = await page.evaluate(() => ({
    reviewStateCount: document.querySelectorAll('.review-state').length,
    final: (document.querySelector('.verdict-final')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    queueTagCount: document.querySelectorAll('.queue-item.selected .review-tag').length,
  }));
  const statsUndo = await readStats();
  check('B4.2', '撤销复核：状态清除、最终结论回到机器判定、待复核恢复 4', afterUndo.reviewStateCount === 0 && afterUndo.queueTagCount === 0 && afterUndo.final.includes('最终结论 违规') && statsUndo['待复核'] === 4, { afterUndo, statsUndo });

  // 标记误报 + 撤销
  await page.locator('.review-btn.ignore').click();
  await page.waitForTimeout(400);
  const ignored = await page.evaluate(() => ({
    reviewState: (document.querySelector('.review-state')?.textContent ?? '').trim(),
    final: (document.querySelector('.verdict-final')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    badge: (document.querySelector('.verdict-badge')?.textContent ?? '').trim(),
    queueTag: (document.querySelector('.queue-item.selected .review-tag')?.textContent ?? '').trim(),
  }));
  const statsIgnored = await readStats();
  check(
    'B4.3',
    '标记误报：最终结论变「通过」，机器判定仍为「违规」，待复核 -1',
    ignored.reviewState.includes('已标记误报') && ignored.final.includes('最终结论 通过') && ignored.badge === '违规' &&
      ignored.queueTag === '误报' && statsIgnored['违规'] === 4 && statsIgnored['通过'] === 1 && statsIgnored['待复核'] === 3,
    { ignored, statsIgnored },
  );
  await shot('07-reviewed-false-positive.png');
  await page.locator('.undo-btn').click();
  await page.waitForTimeout(350);
  const undoIgnore = await page.evaluate(() => ({
    reviewStateCount: document.querySelectorAll('.review-state').length,
    final: (document.querySelector('.verdict-final')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
  }));
  const statsUndoIgnore = await readStats();
  check('B4.4', '误报撤销后恢复机器判定与待复核计数', undoIgnore.reviewStateCount === 0 && undoIgnore.final.includes('最终结论 违规') && statsUndoIgnore['待复核'] === 4, { undoIgnore, statsUndoIgnore });

  // 通过项：标记误报按钮应为禁用；确认违规可用（按设计允许人工改判）
  await selectByName(DEMO_NAMES[3]);
  const passedButtons = await page.evaluate(() => ({
    ignoreDisabled: document.querySelector('.review-btn.ignore')?.disabled ?? null,
    confirmDisabled: document.querySelector('.review-btn.confirm')?.disabled ?? null,
    ignoreTitle: document.querySelector('.review-btn.ignore')?.getAttribute('title') ?? '',
  }));
  check('B4.5', '机器「通过」项不可标记误报（按钮禁用），可人工确认违规', passedButtons.ignoreDisabled === true && passedButtons.confirmDisabled === false, passedButtons);

  // 设定最终复核态用于导出校验：01 误报、02 确认违规
  await selectByName(DEMO_NAMES[0]);
  await page.locator('.review-btn.ignore').click();
  await page.waitForTimeout(300);
  await selectByName(DEMO_NAMES[1]);
  await page.locator('.review-btn.confirm').click();
  await page.waitForTimeout(400);
  const statsFinalReview = await readStats();
  const hint = (await page.locator('.stat-tile', { hasText: '待复核' }).innerText()).replace(/\s+/g, ' ').trim();
  await shot('08-review-state-final.png');
  check(
    'B4.6',
    '复核最终态：01 误报 + 02 确认违规 → 待复核 2、已复核 2',
    statsFinalReview['待复核'] === 2 && hint.includes('已复核 2') && statsFinalReview['违规'] === 4 && statsFinalReview['通过'] === 1,
    { statsFinalReview, hint },
  );
  report.details.reviewFinalStats = statsFinalReview;
} catch (error) {
  check('B4', '人工复核', false, String(error));
}

/* ================================= 5. 导出 ================================== */
const totalHitsFromUi = Object.values(detailData).reduce((sum, d) => sum + (d.cards ? d.cards.length : 0), 0);
let exportedJson = null;
try {
  // 5.1 JSON
  const jsonFile = await downloadFromMenu(/JSON/, 'report.json');
  const jsonBuf = fs.readFileSync(jsonFile.path);
  exportedJson = JSON.parse(jsonBuf.toString('utf-8'));
  report.exports.json = { ...jsonFile, items: exportedJson.items?.length, summary: exportedJson.summary };
  check('B5.1', 'JSON 导出可解析且包含 5 张图片', exportedJson.items?.length === 5, { size: jsonFile.size, suggested: jsonFile.suggested });
  check('B5.2', 'JSON 含导出时间（YYYY-MM-DD HH:mm:ss）', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(exportedJson.exportedAt || ''), exportedJson.exportedAt);
  check('B5.3', `JSON 规则库 ${BUILTIN_TOTAL} 条（启用 ${BUILTIN_TOTAL}）`, exportedJson.ruleLibrary?.total === BUILTIN_TOTAL && exportedJson.ruleLibrary?.enabled === BUILTIN_TOTAL && exportedJson.ruleLibrary?.rules?.length === BUILTIN_TOTAL, { total: exportedJson.ruleLibrary?.total, enabled: exportedJson.ruleLibrary?.enabled, rules: exportedJson.ruleLibrary?.rules?.length });
  const exportedRules = exportedJson.ruleLibrary?.rules ?? [];
  const exportedExcCount = exportedRules.filter((r) => Array.isArray(r.exceptions) && r.exceptions.length > 0).length;
  check(
    'B5.3b',
    `JSON 报告带内置词库标签「${BUILTIN_LIBEL}」，且规则含 exceptions 字段（${exportedExcCount} 条带豁免）`,
    String(exportedJson.ruleLibrary?.library ?? '').includes(BUILTIN_LIBEL) && exportedRules.every((r) => Array.isArray(r.exceptions)) && exportedExcCount >= 3,
    { library: exportedJson.ruleLibrary?.library, exportedExcCount, sample: exportedRules.find((r) => (r.exceptions ?? []).length > 0) },
  );

  const jItems = exportedJson.items;
  const expectedFinal = {
    '演示-01-全网最低价.png': ['false_positive', 'passed', '已标记误报', '通过'],
    '演示-02-根治痘痘.png': ['confirmed', 'violation', '已确认违规', '违规'],
    '演示-03-加微信领券.png': ['none', 'violation', '未复核', '违规'],
    '演示-04-纯棉T恤.png': ['none', 'passed', '未复核', '通过'],
    '演示-05-顶级面料.png': ['none', 'violation', '未复核', '违规'],
  };
  const finalOk = jItems.every((it) => {
    const e = expectedFinal[it.name];
    return e && it.humanReview === e[0] && it.finalConclusion === e[1] && it.humanReviewLabel === e[2] && it.finalConclusionLabel === e[3];
  });
  check('B5.4', 'JSON 每图含人工复核与最终结论，且 01=误报→通过、02=确认→违规', finalOk, jItems.map((it) => ({ name: it.name, hr: it.humanReview, final: it.finalConclusion })));

  const hitsOk = jItems.every((it) => {
    const ui = detailData[it.name];
    return ui && it.hits.length === ui.cards.length;
  });
  check('B5.5', 'JSON 命中数与 UI 命中卡片数一致', hitsOk, jItems.map((it) => ({ name: it.name, json: it.hits.length, ui: detailData[it.name]?.cards.length })));
  const sumHits = jItems.reduce((s, it) => s + it.hits.length, 0);
  check('B5.6', 'JSON summary.totalHits = 命中总数 = UI 命中数之和', exportedJson.summary.totalHits === sumHits && sumHits === totalHitsFromUi, { summary: exportedJson.summary.totalHits, sumHits, totalHitsFromUi });
  check(
    'B5.7',
    'JSON summary 机器/人工/最终计数正确',
    exportedJson.summary.total === 5 && exportedJson.summary.violation === 4 && exportedJson.summary.passed === 1 &&
      exportedJson.summary.failed === 0 && exportedJson.summary.suspected === 0 && exportedJson.summary.confirmed === 1 &&
      exportedJson.summary.falsePositive === 1 && exportedJson.summary.unreviewed === 2 && exportedJson.summary.finalViolation === 3 &&
      exportedJson.summary.finalPassed === 2,
    exportedJson.summary,
  );

  const hitChecks = [];
  for (const it of jItems) {
    for (const hit of it.hits) {
      const b = hit.bbox;
      const boundsOk = [b.x, b.y, b.w, b.h].every((v) => typeof v === 'number' && Number.isFinite(v)) && b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= it.width + 1 && b.y + b.h <= it.height + 1;
      const pctOk = Math.abs(hit.bboxPercent.x - (b.x / it.width) * 100) < 0.15 && Math.abs(hit.bboxPercent.w - (b.w / it.width) * 100) < 0.15 && hit.bboxPercent.x >= 0 && hit.bboxPercent.w <= 100;
      const inOcr = norm(it.ocrText).includes(norm(hit.matchedText));
      hitChecks.push({ name: it.name, term: hit.term, boundsOk, pctOk, inOcr, matchedText: hit.matchedText, bbox: b, rules: hit.relatedRules?.length });
    }
  }
  check('B5.8', 'JSON 所有命中坐标均为数字、在 800×800 内且 w/h>0', hitChecks.every((h) => h.boundsOk), hitChecks.filter((h) => !h.boundsOk));
  check('B5.9', 'JSON 百分比与坐标/图片尺寸一致且 0-100', hitChecks.every((h) => h.pctOk), hitChecks.filter((h) => !h.pctOk));
  check('B5.10', 'JSON 每条命中原文均能在该图 OCR 全文中找到', hitChecks.every((h) => h.inOcr), hitChecks.filter((h) => !h.inOcr));
  check('B5.11', 'JSON 每图含 OCR 全文与词框、每命中含关联规则', jItems.every((it) => it.ocrText.length > 0 && it.ocrWords.length > 0 && it.hits.every((h) => Array.isArray(h.relatedRules) && h.relatedRules.length > 0)), jItems.map((it) => ({ name: it.name, ocrLen: it.ocrText.length, words: it.ocrWords.length })));
  report.details.jsonHitChecks = hitChecks;

  // 5.2 CSV 总览
  const csvOv = await downloadFromMenu(/CSV · 审核总览/, 'report-overview.csv');
  const ovBuf = fs.readFileSync(csvOv.path);
  const ovBom = ovBuf[0] === 0xef && ovBuf[1] === 0xbb && ovBuf[2] === 0xbf;
  const ovRows = parseCsv(ovBuf.toString('utf-8'));
  report.exports.csvOverview = { ...csvOv, bom: ovBom, rows: ovRows.length, header: ovRows[0] };
  check('B5.12', 'CSV 总览首字节含 UTF-8 BOM', ovBom, { first3: [...ovBuf.slice(0, 3)].map((b) => b.toString(16)) });
  eq('B5.13', 'CSV 总览表头 17 列（末列「AI 识图」）', ovRows[0], ['序号', '文件名', '机器结论', '人工复核', '最终结论', '命中数', '最高级别', '命中词摘要', '尺寸(px)', '文件大小(KB)', '识别耗时(ms)', '命中明细', 'OCR全文', '错误信息', '导出时间', '规则库(启用/总数)', 'AI 识图']);
  check('B5.14', 'CSV 总览行数 = 图片数 + 表头（6 行）', ovRows.length === 6, { rows: ovRows.length });
  const ovByName = Object.fromEntries(ovRows.slice(1).map((r) => [r[1], r]));
  const ovFinalOk =
    ovByName['演示-01-全网最低价.png']?.[3] === '已标记误报' && ovByName['演示-01-全网最低价.png']?.[4] === '通过' &&
    ovByName['演示-02-根治痘痘.png']?.[3] === '已确认违规' && ovByName['演示-02-根治痘痘.png']?.[4] === '违规' &&
    ovByName['演示-04-纯棉T恤.png']?.[2] === '通过' && ovByName['演示-05-顶级面料.png']?.[4] === '违规';
  check('B5.15', 'CSV 总览人工复核/最终结论与 UI 一致', ovFinalOk, Object.fromEntries(Object.entries(ovByName).map(([k, v]) => [k, { hr: v[3], final: v[4] }])));
  check('B5.16', 'CSV 总览含导出时间、规则库计数、命中数、OCR 全文', ovRows.slice(1).every((r) => /\d{4}-\d{2}-\d{2}/.test(r[14]) && r[15] === `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}` && r[12].length > 0) && Number(ovByName['演示-01-全网最低价.png'][5]) === (detailData['演示-01-全网最低价.png']?.cards.length ?? -1), { sampleTime: ovRows[1][14], rule: ovRows[1][15], hits01: ovByName['演示-01-全网最低价.png']?.[5] });

  // 5.3 CSV 命中明细
  const csvHits = await downloadFromMenu(/CSV · 命中明细/, 'report-hits.csv');
  const hitBuf = fs.readFileSync(csvHits.path);
  const hitBom = hitBuf[0] === 0xef && hitBuf[1] === 0xbb && hitBuf[2] === 0xbf;
  const hitRows = parseCsv(hitBuf.toString('utf-8'));
  report.exports.csvHits = { ...csvHits, bom: hitBom, rows: hitRows.length, header: hitRows[0] };
  check('B5.17', 'CSV 命中明细首字节含 UTF-8 BOM', hitBom);
  eq('B5.18', 'CSV 命中明细表头 28 列（25 命中来源 / 26 AI 判定理由 / 27 AI 风险等级 / 28 AI 改写建议）', hitRows[0], ['图片序号', '文件名', '最终结论', '命中序号', '规则词/话术', '类别', '严重级别', '匹配方式', '确定/疑似', '低置信度', '相似度', '命中原文', 'OCR上下文', 'x', 'y', '宽', '高', '相对x%', '相对y%', '相对宽%', '相对高%', '关联规则', '词平均置信度', '导出时间', '命中来源', 'AI 判定理由', 'AI 风险等级', 'AI 改写建议']);
  check('B5.19', 'CSV 命中明细行数 = 命中总数 + 表头', hitRows.length === 1 + sumHits, { rows: hitRows.length, sumHits });
  const hitNumOk = hitRows.slice(1).every((r) => {
    const [x, y, w, h, px, py, pw, ph] = r.slice(13, 21).map(Number);
    return [x, y, w, h].every((v) => Number.isFinite(v)) && x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 801 && y + h <= 801 &&
      [px, py, pw, ph].every((v) => Number.isFinite(v) && v >= 0 && v <= 100);
  });
  check('B5.20', 'CSV 命中明细坐标与百分比均为合法数字（0-100）', hitNumOk, hitRows.slice(1).map((r) => r.slice(13, 21)));
  const csvHitKey = new Set(hitRows.slice(1).map((r) => `${r[1]}#${r[3]}`));
  const jsonHitKey = new Set(jItems.flatMap((it) => it.hits.map((h) => `${it.name}#${h.index}`)));
  check('B5.21', 'CSV 命中明细与 JSON 命中逐条对应（文件名#命中序号）', [...jsonHitKey].every((k) => csvHitKey.has(k)) && csvHitKey.size === jsonHitKey.size, { csv: csvHitKey.size, json: jsonHitKey.size });
  const csvHitFinalOk = hitRows.slice(1).every((r) => {
    const it = jItems.find((x) => x.name === r[1]);
    return it && it.finalConclusionLabel === r[2];
  });
  check('B5.22', 'CSV 命中明细「最终结论」列与 JSON 一致（体现人工复核）', csvHitFinalOk, hitRows.slice(1).map((r) => `${r[1]}:${r[2]}`));

  // 5.4 XLSX
  const xlsxFile = await downloadFromMenu(/Excel/, 'report.xlsx');
  const wb = XLSX.readFile(xlsxFile.path);
  report.exports.xlsx = { ...xlsxFile, sheets: wb.SheetNames };
  eq('B5.23', 'XLSX 含 5 个 sheet 且名称正确（新增「AI 审核意见」）', wb.SheetNames, ['审核总览', '命中明细', '规则库', 'AI 审核意见', '报告信息']);
  const ovSheet = XLSX.utils.sheet_to_json(wb.Sheets['审核总览'], { header: 1, defval: '' });
  const hitSheet = XLSX.utils.sheet_to_json(wb.Sheets['命中明细'], { header: 1, defval: '' });
  const ruleSheet = XLSX.utils.sheet_to_json(wb.Sheets['规则库'], { header: 1, defval: '' });
  const infoSheet = XLSX.utils.sheet_to_json(wb.Sheets['报告信息'], { header: 1, defval: '' });
  check('B5.24', 'XLSX 审核总览行数 = 5 图 + 表头', ovSheet.length === 6, { rows: ovSheet.length });
  check('B5.25', 'XLSX 命中明细行数 = 命中总数 + 表头', hitSheet.length === 1 + sumHits, { rows: hitSheet.length, sumHits });
  const RULE_SHEET_HEADER = ['规则ID', '违禁词/话术', '类别', '严重级别', '匹配方式', '别名/变体', '豁免短语', '说明', '启用', '来源'];
  check(
    'B5.26',
    `XLSX 规则库 ${BUILTIN_TOTAL} 条 + 表头，10 列且第 7 列为「豁免短语」`,
    ruleSheet.length === BUILTIN_TOTAL + 1 && JSON.stringify(ruleSheet[0]) === JSON.stringify(RULE_SHEET_HEADER) && ruleSheet.slice(1).every((r) => r.length === 10),
    { rows: ruleSheet.length, header: ruleSheet[0] },
  );
  const ruleSheetExc = ruleSheet.slice(1).filter((r) => String(r[6] ?? '').trim().length > 0);
  const ruleById = (id) => ruleSheet.slice(1).find((r) => r[0] === id);
  const officialRow = ruleById('builtin-120');
  const firstChoiceRow = ruleById('builtin-54');
  const gbRow = ruleById('builtin-130');
  check(
    'B5.26b',
    `XLSX 规则库带豁免短语的行 ${ruleSheetExc.length} 条；抽查 官方 / 首选 / 新国标 三行豁免列正确，无豁免为空串`,
    ruleSheetExc.length === 8 &&
      officialRow?.[6] === '官方正品 | 官方店铺 | 官方旗舰店 | 官方立减 | 官方PD认证' &&
      firstChoiceRow?.[6] === '图拉斯*首选' &&
      gbRow?.[6] === '满足新国标测试要求 | 满足新国标测试要求电芯' &&
      String(ruleById('builtin-01')?.[6] ?? '') === '',
    { ruleSheetExc: ruleSheetExc.length, 官方: officialRow?.[6], 首选: firstChoiceRow?.[6], 新国标: gbRow?.[6], plain: ruleById('builtin-01')?.[6] },
  );
  const infoMap = Object.fromEntries(infoSheet.slice(1).map((r) => [r[0], r[1]]));
  check('B5.27', 'XLSX 报告信息含导出时间/图片总数/最终违规/命中总数 + 5 项 AI 统计（未开启 AI 时全 0）与说明', typeof infoMap['导出时间'] === 'string' && /^\d{4}-\d{2}-\d{2}/.test(infoMap['导出时间']) && infoMap['图片总数'] === 5 && infoMap['最终违规'] === 3 && infoMap['命中总数'] === sumHits && infoMap['AI 识图图片数'] === 0 && infoMap['AI 识图失败'] === 0 && infoMap['AI 识图命中'] === 0 && infoMap['AI 直接识别命中'] === 0 && infoMap['AI 灰度提醒'] === 0 && String(infoMap['说明']).includes('AI 仅提供疑似线索与证据'), infoMap);
  const ovSheetByName = Object.fromEntries(ovSheet.slice(1).map((r) => [r[1], r]));
  const xlsxConsistent = DEMO_NAMES.every((n) => {
    const j = jItems.find((it) => it.name === n);
    const s = ovSheetByName[n];
    return s && s[2] === j.statusLabel && s[3] === j.humanReviewLabel && s[4] === j.finalConclusionLabel && Number(s[5]) === j.hits.length;
  });
  check('B5.28', 'XLSX 审核总览内容与 JSON 一致（机器结论/复核/最终结论/命中数）', xlsxConsistent, ovSheet.slice(1).map((r) => r.slice(1, 6)));
  const xlsxHitOk = hitSheet.slice(1).every((r) => {
    const j = jItems.find((it) => it.name === r[1]);
    const h = j?.hits.find((x) => x.index === Number(r[3]));
    return h && r[4] === h.term && r[11] === h.matchedText && Number(r[13]) === h.bbox.x && Number(r[14]) === h.bbox.y && Number(r[15]) === h.bbox.w && Number(r[16]) === h.bbox.h;
  });
  check('B5.29', 'XLSX 命中明细的规则词/原文/坐标与 JSON 完全一致', xlsxHitOk, hitSheet.slice(1).map((r) => r.slice(1, 5)));
} catch (error) {
  check('B5', '导出校验', false, String(error && error.stack ? error.stack : error));
}

/* ============================ 6. 规则库与规则导入 ============================ */
try {
  await openRules();
  const rows0 = await rulesRowCount();
  const sum0 = await readRulesSummary();
  await shot('09-rules-dialog.png');
  check('B6.1', `规则库内置 ${BUILTIN_TOTAL} 条且全部启用`, rows0 === BUILTIN_TOTAL && sum0.includes(`共 ${BUILTIN_TOTAL} 条`) && sum0.includes(`启用 ${BUILTIN_TOTAL} 条`), { rows0, sum0 });

  const catOptions = await page.locator('.rules-dialog .rules-category option').allInnerTexts();
  check(
    'B6.2',
    `类别下拉含全部 ${BUILTIN_CATEGORY_NAMES.length} 个内置类别（含 V1.2 新增 8 类）`,
    catOptions[0] === '全部类别' && BUILTIN_CATEGORY_NAMES.every((c) => catOptions.includes(c)),
    { count: catOptions.length - 1, missing: BUILTIN_CATEGORY_NAMES.filter((c) => !catOptions.includes(c)), catOptions },
  );
  await page.locator('.rules-dialog .rules-category').selectOption({ label: '医疗功效' });
  await page.waitForTimeout(300);
  const medTable = await readRulesTable();
  const medRows = medTable.rows.length;
  check(
    'B6.3',
    `按类别筛选（医疗功效 = ${medRows} 条，且筛选结果全部为该类别）`,
    medRows > 0 && medRows < BUILTIN_TOTAL && medTable.rows.every((r) => (r['类别'] ?? '') === '医疗功效'),
    { medRows, sample: medTable.rows.slice(0, 2).map((r) => r['违禁词/话术']) },
  );
  await page.locator('.rules-dialog .rules-category').selectOption({ label: '全部类别' });
  await page.waitForTimeout(250);
  const rSearch = page.locator('.rules-dialog .rules-search input');
  await rSearch.fill('根治');
  await page.waitForTimeout(300);
  const searchRows = await rulesRowCount();
  const searchTable = await readRulesTable();
  await rSearch.fill('');
  await page.waitForTimeout(250);
  check(
    'B6.4',
    `规则库内搜索（根治 → ${searchRows} 条，命中行均与「根治」相关）`,
    searchRows >= 1 && searchRows <= 6 && searchTable.rows.every((r) => r.__text.includes('根治')),
    { searchRows, terms: searchTable.rows.map((r) => r['违禁词/话术']) },
  );

  // 启停 1 条
  const firstRow = page.locator('.rules-dialog .rules-table tbody tr').first();
  await firstRow.locator('input[type=checkbox]').click({ force: true });
  await page.waitForTimeout(400);
  const sumDisabled = await readRulesSummary();
  const topAfterDisable = await topbarRuleCount();
  await firstRow.locator('input[type=checkbox]').click({ force: true });
  await page.waitForTimeout(400);
  const sumEnabled = await readRulesSummary();
  check('B6.5', `停用 1 条规则：启用数 ${BUILTIN_TOTAL}→${BUILTIN_TOTAL - 1}，顶栏同步，再启用恢复 ${BUILTIN_TOTAL}`, sumDisabled.includes(`启用 ${BUILTIN_TOTAL - 1} 条`) && topAfterDisable === `${BUILTIN_TOTAL - 1}/${BUILTIN_TOTAL}` && sumEnabled.includes(`启用 ${BUILTIN_TOTAL} 条`), { sumDisabled, topAfterDisable, sumEnabled });

  // 删除 1 条 + 恢复默认
  await firstRow.locator('.icon-btn.danger').click();
  await page.waitForTimeout(400);
  const rowsAfterDelete = await rulesRowCount();
  const sumAfterDelete = await readRulesSummary();
  await resetRules();
  const rowsAfterReset = await rulesRowCount();
  const sumAfterReset = await readRulesSummary();
  const topAfterReset = await topbarRuleCount();
  check('B6.6', `删除 1 条 → ${BUILTIN_TOTAL - 1} 条；恢复默认 → ${BUILTIN_TOTAL} 条且全部启用`, rowsAfterDelete === BUILTIN_TOTAL - 1 && sumAfterDelete.includes(`共 ${BUILTIN_TOTAL - 1} 条`) && rowsAfterReset === BUILTIN_TOTAL && sumAfterReset.includes(`共 ${BUILTIN_TOTAL} 条`) && sumAfterReset.includes(`启用 ${BUILTIN_TOTAL} 条`) && topAfterReset === `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`, { rowsAfterDelete, sumAfterDelete, rowsAfterReset, sumAfterReset, topAfterReset });

  // 模板下载
  const [tplCsvDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.getByRole('button', { name: /模板 CSV/ }).click(),
  ]);
  const tplCsvPath = path.join(DL, 'rule-template.csv');
  await tplCsvDl.saveAs(tplCsvPath);
  const tplCsvBuf = fs.readFileSync(tplCsvPath);
  const tplCsvRows = parseCsv(tplCsvBuf.toString('utf-8'));
  check(
    'B6.7',
    `CSV 模板：BOM + ${RULE_TEMPLATE_HEADER.length} 列表头（第 7 列「豁免短语」）+ ${TPL_EXAMPLE_ROWS} 行示例`,
    tplCsvBuf[0] === 0xef && tplCsvBuf[1] === 0xbb && tplCsvBuf[2] === 0xbf && tplCsvRows.length === 1 + TPL_EXAMPLE_ROWS && JSON.stringify(tplCsvRows[0]) === JSON.stringify(RULE_TEMPLATE_HEADER) && tplCsvRows.slice(1).every((r) => r.length === RULE_TEMPLATE_HEADER.length),
    { rows: tplCsvRows.length, header: tplCsvRows[0], sample: tplCsvRows[1], bom: [...tplCsvBuf.slice(0, 3)].map((b) => b.toString(16)) },
  );
  const [tplXlsxDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.getByRole('button', { name: /模板 XLSX/ }).click(),
  ]);
  const tplXlsxPath = path.join(DL, 'rule-template.xlsx');
  await tplXlsxDl.saveAs(tplXlsxPath);
  const tplWb = XLSX.readFile(tplXlsxPath);
  const tplSheet = XLSX.utils.sheet_to_json(tplWb.Sheets[tplWb.SheetNames[0]], { header: 1, defval: '' });
  check(
    'B6.8',
    `XLSX 模板：sheet「规则模板」+ ${RULE_TEMPLATE_HEADER.length} 列表头（含「豁免短语」）+ ${TPL_EXAMPLE_ROWS} 行示例`,
    tplWb.SheetNames[0] === '规则模板' && tplSheet.length === 1 + TPL_EXAMPLE_ROWS && JSON.stringify(tplSheet[0]) === JSON.stringify(RULE_TEMPLATE_HEADER),
    { sheets: tplWb.SheetNames, rows: tplSheet.length, header: tplSheet[0] },
  );

  // ---------- 6.9 XLSX 导入（覆盖） ----------
  await page.locator('.rules-dialog input[type=file]').setInputFiles(path.join(FIX, 'rules-upload.xlsx'));
  await page.waitForSelector('.import-dialog', { timeout: 8000 });
  await page.waitForTimeout(500);
  const xlsxStats = await page.$$eval('.import-dialog .import-stat .num', (els) => els.map((e) => Number(e.textContent)));
  const xlsxPreviewRows = await page.locator('.import-dialog .import-table tbody tr').count();
  const xlsxPreviewText = (await page.locator('.import-dialog').innerText()).replace(/\s+/g, ' ');
  await shot('10-import-xlsx-preview.png');
  check(
    'B6.9',
    'XLSX 导入预览：可导入 2 / 错误 0 / 数据行 2，预览显示词与通配话术',
    xlsxStats[0] === 2 && xlsxStats[1] === 0 && xlsxStats[2] === 2 && xlsxPreviewRows === 2 &&
      xlsxPreviewText.includes('纯棉T恤') && xlsxPreviewText.includes('纯棉*舒适') && xlsxPreviewText.includes('话术通配'),
    { xlsxStats, xlsxPreviewRows, preview: xlsxPreviewText.slice(0, 220) },
  );
  await page.locator('.import-dialog .radio-card', { hasText: '覆盖导入' }).click();
  await page.waitForTimeout(250);
  const modeActive = (await page.locator('.import-dialog .radio-card.active').innerText()).replace(/\s+/g, ' ').trim();
  await page.locator('.import-dialog .dialog-actions .btn-primary').click();
  await page.waitForTimeout(600);
  const sumAfterReplace = await readRulesSummary();
  const rowsAfterReplace = await rulesRowCount();
  const topAfterReplace = await topbarRuleCount();
  check('B6.10', '选择「覆盖导入」后规则库仅剩 2 条自定义规则', modeActive.includes('覆盖导入') && sumAfterReplace.includes('共 2 条') && rowsAfterReplace === 2 && topAfterReplace === '2/2', { modeActive, sumAfterReplace, rowsAfterReplace, topAfterReplace });
  await closeRules();

  // 整批重跑，验证自定义规则生效
  await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone(240000);
  const statsAfterXlsx = await readStats();
  const queueAfterXlsx = await readQueue();
  const statusAfterXlsx = Object.fromEntries(queueAfterXlsx.map((q) => [q.name, q.cls]));
  await selectByName(DEMO_NAMES[3]);
  const demo4AfterXlsx = await readDetail();
  await shot('11-custom-xlsx-demo4-violation.png');
  check(
    'B6.11',
    '覆盖导入后整批重跑：演示图4（原通过）变违规，命中纯棉T恤 + 纯棉*舒适（合并 1 处 / 2 条规则）',
    statusAfterXlsx[DEMO_NAMES[3]].includes('status-violation') && demo4AfterXlsx.badge === '违规' &&
      demo4AfterXlsx.cards.length === 1 && demo4AfterXlsx.cards[0].term === '纯棉T恤' &&
      demo4AfterXlsx.cards[0].related.includes('2 条规则') && demo4AfterXlsx.cards[0].related.includes('纯棉*舒适') &&
      demo4AfterXlsx.boxes.length === 1,
    { status: statusAfterXlsx[DEMO_NAMES[3]], badge: demo4AfterXlsx.badge, cards: demo4AfterXlsx.cards, boxes: demo4AfterXlsx.boxes.length },
  );
  // 注意：演示-05 文案「100%纯棉 绝对舒适」会被通配话术「纯棉*舒适」（纯棉 + 绝对 + 舒适，间隔 2 ≤ 4）命中，
  // 因此自定义规则下预期 01（纯棉T恤）、04（两条规则合并）、05（纯棉*舒适）违规，02/03 通过。
  await selectByName(DEMO_NAMES[4]);
  const demo5AfterXlsx = await readDetail();
  check(
    'B6.12',
    '重跑后仅自定义规则生效：01/04/05 违规、02/03 通过；演示-05 由通配话术「纯棉*舒适」命中',
    statsAfterXlsx['违规'] === 3 && statsAfterXlsx['通过'] === 2 && statusAfterXlsx[DEMO_NAMES[0]].includes('status-violation') &&
      statusAfterXlsx[DEMO_NAMES[1]].includes('status-passed') && statusAfterXlsx[DEMO_NAMES[2]].includes('status-passed') &&
      statusAfterXlsx[DEMO_NAMES[4]].includes('status-violation') &&
      demo5AfterXlsx.cards.some((c) => c.term === '纯棉*舒适'),
    { statsAfterXlsx, statusAfterXlsx, demo5Terms: demo5AfterXlsx.cards.map((c) => c.term) },
  );
  report.rules.xlsxReplace = { statsAfterXlsx, demo4: demo4AfterXlsx.cards, demo5: demo5AfterXlsx.cards };

  // 恢复默认 → 追加 TXT
  await openRules();
  await resetRules();
  check('B6.13', `恢复默认后回到 ${BUILTIN_TOTAL} 条`, (await rulesRowCount()) === BUILTIN_TOTAL && (await readRulesSummary()).includes(`共 ${BUILTIN_TOTAL} 条`));
  await page.locator('.rules-dialog input[type=file]').setInputFiles(path.join(FIX, 'rules-upload.txt'));
  await page.waitForSelector('.import-dialog', { timeout: 8000 });
  await page.waitForTimeout(500);
  const txtStats = await page.$$eval('.import-dialog .import-stat .num', (els) => els.map((e) => Number(e.textContent)));
  const txtPreviewText = (await page.locator('.import-dialog').innerText()).replace(/\s+/g, ' ');
  await shot('12-import-txt-preview.png');
  check(
    'B6.14',
    'TXT 导入预览：可导入 2 / 错误 0 / 数据行 2（注释行忽略），含正则规则',
    txtStats[0] === 2 && txtStats[1] === 0 && txtStats[2] === 2 && txtPreviewText.includes('亲肤面料') && txtPreviewText.includes('/不[起变]球/') && txtPreviewText.includes('正则'),
    { txtStats, preview: txtPreviewText.slice(0, 240) },
  );
  await page.locator('.import-dialog .dialog-actions .btn-primary').click();
  await page.waitForTimeout(600);
  const sumAfterAppend = await readRulesSummary();
  const topAfterAppend = await topbarRuleCount();
  check('B6.15', `TXT 追加导入后 ${BUILTIN_TOTAL} → ${BUILTIN_TOTAL + CUSTOM_TXT_RULES} 条（顶栏 启用/总数 = ${BUILTIN_TOTAL + CUSTOM_TXT_RULES}/${BUILTIN_TOTAL + CUSTOM_TXT_RULES}）`, sumAfterAppend.includes(`共 ${BUILTIN_TOTAL + CUSTOM_TXT_RULES} 条`) && sumAfterAppend.includes(`启用 ${BUILTIN_TOTAL + CUSTOM_TXT_RULES} 条`) && topAfterAppend === `${BUILTIN_TOTAL + CUSTOM_TXT_RULES}/${BUILTIN_TOTAL + CUSTOM_TXT_RULES}`, { sumAfterAppend, topAfterAppend });
  await closeRules();

  await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone(240000);
  const statsAfterTxt = await readStats();
  const queueAfterTxt = await readQueue();
  const statusAfterTxt = Object.fromEntries(queueAfterTxt.map((q) => [q.name, q.cls]));
  await selectByName(DEMO_NAMES[3]);
  const demo4AfterTxt = await readDetail();
  await shot('13-custom-txt-demo4-violation.png');
  check(
    'B6.16',
    'TXT 自定义规则生效：演示图4 违规，命中「亲肤面料」与正则「/不[起变]球/」',
    statusAfterTxt[DEMO_NAMES[3]].includes('status-violation') && demo4AfterTxt.badge === '违规' &&
      demo4AfterTxt.cards.some((c) => c.term === '亲肤面料') && demo4AfterTxt.cards.some((c) => c.term === '/不[起变]球/') &&
      demo4AfterTxt.boxes.length === demo4AfterTxt.cards.length && demo4AfterTxt.cards.length === 2,
    { status: statusAfterTxt[DEMO_NAMES[3]], cards: demo4AfterTxt.cards, boxes: demo4AfterTxt.boxes.length },
  );
  check('B6.17', `追加 TXT 规则后整批 5 张均违规（内置 ${BUILTIN_TOTAL} + 自定义 ${CUSTOM_TXT_RULES} 同时生效）`, statsAfterTxt['违规'] === 5 && statsAfterTxt['通过'] === 0 && statsAfterTxt['识别失败'] === 0, statsAfterTxt);
  report.rules.txtAppend = { statsAfterTxt, demo4: demo4AfterTxt.cards };

  // CSV 含错误行
  await openRules();
  await page.locator('.rules-dialog input[type=file]').setInputFiles(path.join(FIX, 'rules-upload-errors.csv'));
  await page.waitForSelector('.import-dialog', { timeout: 8000 });
  await page.waitForTimeout(500);
  const csvStats = await page.$$eval('.import-dialog .import-stat .num', (els) => els.map((e) => Number(e.textContent)));
  const csvErrors = await page.$$eval('.import-dialog .import-errors li', (els) => els.map((e) => (e.textContent ?? '').trim()));
  const csvPreviewRows = await page.locator('.import-dialog .import-table tbody tr').count();
  await shot('14-import-csv-errors-preview.png');
  check(
    'B6.18',
    'CSV 错误行：可导入 2 / 错误 2 / 数据行 4，错误行提示含行号与中文原因',
    csvStats[0] === 2 && csvStats[1] === 2 && csvStats[2] === 4 && csvPreviewRows === 2 &&
      csvErrors.some((t) => t.includes('第 3 行') && t.includes('缺少违禁词')) &&
      csvErrors.some((t) => t.includes('第 4 行') && t.includes('正则表达式无效')),
    { csvStats, csvErrors, csvPreviewRows },
  );
  await page.locator('.import-dialog .dialog-actions .btn-soft').click();
  await page.waitForTimeout(500);
  const importClosed = (await page.locator('.import-dialog').count()) === 0;
  const sumAfterCancel = await readRulesSummary();
  check('B6.19', `取消导入不改变规则库（仍 ${BUILTIN_TOTAL + CUSTOM_TXT_RULES} 条）`, importClosed && sumAfterCancel.includes(`共 ${BUILTIN_TOTAL + CUSTOM_TXT_RULES} 条`), { importClosed, sumAfterCancel });
  report.rules.csvErrors = { csvStats, csvErrors };

  // 收尾：恢复内置规则，避免污染后续
  await resetRules();
  const finalSum = await readRulesSummary();
  const finalRows = await rulesRowCount();
  const finalTop = await topbarRuleCount();
  check('B6.20', `测试后恢复内置规则：${BUILTIN_TOTAL} 条 / 启用 ${BUILTIN_TOTAL} / 顶栏 ${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`, finalRows === BUILTIN_TOTAL && finalSum.includes(`启用 ${BUILTIN_TOTAL} 条`) && finalTop === `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`, { finalRows, finalSum, finalTop });
  await closeRules();
} catch (error) {
  check('B6', '规则库/导入', false, String(error && error.stack ? error.stack : error));
  await shot('fatal-section6.png').catch(() => undefined);
  // 尽力恢复：关闭弹窗
  await page.keyboard.press('Escape').catch(() => undefined);
}

/* ===================== 6b. 豁免短语导入与真实生效（V1.2） ==================== */
try {
  await openRules();
  await page.locator('.rules-dialog input[type=file]').setInputFiles(path.join(FIX, 'rules-exceptions.xlsx'));
  await page.waitForSelector('.import-dialog', { timeout: 8000 });
  await page.waitForTimeout(500);
  const excStats = await page.$$eval('.import-dialog .import-stat .num', (els) => els.map((e) => Number(e.textContent)));
  const excPreviewText = (await page.locator('.import-dialog').innerText()).replace(/\s+/g, ' ');
  const excPreviewRows = await page.locator('.import-dialog .import-table tbody tr').count();
  await shot('28-import-exceptions-preview.png');
  check(
    'B6.21',
    '带「豁免短语」列的 XLSX 导入预览：可导入 3 / 错误 0，预览行展示豁免短语（含 | 分隔的多条）',
    excStats[0] === 3 && excStats[1] === 0 && excPreviewRows === 3 && excPreviewText.includes('官方正品、官方店铺') && excPreviewText.includes('加微信领取'),
    { excStats, excPreviewRows, preview: excPreviewText.slice(0, 300) },
  );
  await page.locator('.import-dialog .radio-card', { hasText: '覆盖导入' }).click();
  await page.waitForTimeout(200);
  await page.locator('.import-dialog .dialog-actions .btn-primary').click();
  await page.waitForTimeout(700);
  const sumAfterExc = await readRulesSummary();
  const rowsAfterExc = await rulesRowCount();
  const topAfterExc = await topbarRuleCount();
  const excTable = await readRulesTable();
  const excShown = excTable.rows.filter((r) => r.__text.includes('豁免：'));
  check(
    'B6.22',
    '覆盖导入后规则库为 3 条，且规则行展示豁免短语（含多条豁免）',
    rowsAfterExc === 3 && sumAfterExc.includes('共 3 条') && topAfterExc === '3/3' && excShown.length === 2 && excShown.some((r) => r.__text.includes('官方正品、官方店铺')),
    { sumAfterExc, rowsAfterExc, topAfterExc, headers: excTable.headers, excShown: excShown.map((r) => r.__text.slice(0, 160)) },
  );
  await closeRules();

  // 整批重跑：演示-03「加微信领取内部优惠」→ 加微信被豁免，内部优惠照报 → 违规 1 / 通过 4
  await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone(240000);
  const statsAfterExc = await readStats();
  const queueAfterExc = await readQueue();
  const statusAfterExc = Object.fromEntries(queueAfterExc.map((q) => [q.name, q.cls]));
  await selectByName(DEMO_NAMES[2]);
  const demo3AfterExc = await readDetail();
  await shot('29-exception-demo3.png');
  check(
    'B6.23',
    '豁免短语真实生效：演示-03 仅命中「内部优惠」，「加微信」因豁免「加微信领取」不报',
    statusAfterExc[DEMO_NAMES[2]].includes('status-violation') && demo3AfterExc.cards.length === 1 &&
      demo3AfterExc.cards[0].term === '内部优惠' && !demo3AfterExc.cards.some((c) => c.term === '加微信'),
    { status: statusAfterExc[DEMO_NAMES[2]], cards: demo3AfterExc.cards.map((c) => c.term) },
  );
  check('B6.24', '豁免规则覆盖导入后：违规 1 / 通过 4 / 失败 0（其余 4 张不命中这 3 条规则）', statsAfterExc['违规'] === 1 && statsAfterExc['通过'] === 4 && statsAfterExc['识别失败'] === 0, statsAfterExc);
  report.rules.exceptions = { excStats, excHeaders: excTable.headers, statsAfterExc, demo3: demo3AfterExc.cards };

  // 收尾：恢复内置规则
  await openRules();
  await resetRules();
  const backRows = await rulesRowCount();
  const backTop = await topbarRuleCount();
  check('B6.25', `豁免测试后恢复内置 ${BUILTIN_TOTAL} 条（顶栏 ${BUILTIN_TOTAL}/${BUILTIN_TOTAL}）`, backRows === BUILTIN_TOTAL && backTop === `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`, { backRows, backTop });
  await closeRules();
} catch (error) {
  check('B6b', '豁免短语导入/生效', false, String(error && error.stack ? error.stack : error));
  await shot('fatal-section6b.png').catch(() => undefined);
  await page.keyboard.press('Escape').catch(() => undefined);
}

/* ========================== 7. 异常文件与容错 ================================ */
try {
  const before = await page.locator('.queue-item').count();
  await page.locator('.app > input[type=file]').first().setInputFiles([
    path.join(FIX, 'empty.png'),
    path.join(FIX, 'broken.png'),
    path.join(FIX, 'note.txt'),
    path.join(FIX, 'valid.png'),
    path.join(FIX, 'large.png'),
  ]);
  await page.waitForFunction((n) => document.querySelectorAll('.queue-item').length === n + 5, before, { timeout: 30000, polling: 150 });
  await page.waitForTimeout(500);
  const queue = await readQueue();
  const byName = Object.fromEntries(queue.map((q) => [q.name, q]));
  await shot('15-invalid-files.png');
  const failedNames = ['empty.png', 'broken.png', 'note.txt', 'large.png'];
  check(
    'B7.1',
    '空文件/损坏图/非图片/超大文件均入队为「识别失败」且中文原因明确',
    failedNames.every((n) => byName[n] && byName[n].cls.includes('status-failed') && byName[n].err.length > 0) &&
      byName['empty.png'].err.includes('文件为空') &&
      byName['broken.png'].err.includes('图片解码失败') &&
      byName['note.txt'].err.includes('不支持的格式') &&
      byName['large.png'].err.includes('文件过大') && byName['large.png'].err.includes('20 MB'),
    failedNames.map((n) => ({ n, cls: byName[n]?.cls, err: byName[n]?.err })),
  );
  check('B7.2', '合法 PNG 正常入队为待审核（未被异常文件阻断）', byName['valid.png']?.cls.includes('status-pending') === true, byName['valid.png']);
  await selectByName('valid.png');
  const validDetail = await readDetail();
  check('B7.3', '合法 PNG 可预览（600×300）且状态为待审核', validDetail.name === 'valid.png' && validDetail.sub.includes('600×300') && validDetail.badge === '待审核' && validDetail.canvasW > 0, { sub: validDetail.sub, badge: validDetail.badge, canvasW: validDetail.canvasW });

  // 开始审核：仅 pending 的 valid.png 进入识别，失败项不阻断批次
  await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await page.waitForFunction(
    () => {
      const el = Array.from(document.querySelectorAll('.queue-item')).find((x) => (x.querySelector('.queue-name')?.textContent ?? '').trim() === 'valid.png');
      if (!el) return false;
      return el.classList.contains('status-passed') || el.classList.contains('status-failed');
    },
    null,
    { timeout: 180000, polling: 400 },
  );
  await waitNoRunning(30000);
  const queueAfterValid = await readQueue();
  const validAfter = queueAfterValid.find((q) => q.name === 'valid.png');
  const statsAfterValid = await readStats();
  check(
    'B7.4',
    '异常文件不阻断批次：valid.png 完成 OCR 判为通过，失败数保持 4，总数 10',
    validAfter?.cls.includes('status-passed') === true && statsAfterValid['识别失败'] === 4 && statsAfterValid['图片总数'] === 10,
    { validAfter, statsAfterValid },
  );
  await shot('16-valid-processed.png');

  // 失败项详情：无对象 URL → 不显示重试按钮
  await selectByName('broken.png');
  const brokenDetail = await page.evaluate(() => ({
    desc: (document.querySelector('.verdict-desc')?.textContent ?? '').trim(),
    errorBlock: (document.querySelector('.detail-empty.error')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    retryButtons: Array.from(document.querySelectorAll('.detail-panel button')).filter((b) => (b.textContent ?? '').includes('重试')).length,
  }));
  check('B7.5', '无法解码的失败项详情给出中文原因，且不提供无意义的「重试识别」', brokenDetail.desc.includes('图片解码失败') && brokenDetail.retryButtons === 0, brokenDetail);

  // 移除单张
  const removeIdx = await page.$$eval('.queue-item', (els) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === 'broken.png'));
  const row = page.locator('.queue-item').nth(removeIdx);
  await row.hover();
  await row.locator('.queue-remove').click();
  await page.waitForTimeout(500);
  const afterRemove = await readQueue();
  check('B7.6', '移除单张失败项生效（10 → 9）', afterRemove.length === 9 && !afterRemove.some((q) => q.name === 'broken.png'), { count: afterRemove.length });

  // 清空
  await page.locator('.queue-foot .btn-danger-soft').click();
  await page.waitForTimeout(600);
  const afterClear = await page.evaluate(() => ({
    queueItems: document.querySelectorAll('.queue-item').length,
    emptyState: Boolean(document.querySelector('.empty-state')),
    statsbar: document.querySelectorAll('.stat-tile').length,
  }));
  await shot('17-cleared-empty.png');
  check('B7.7', '清空队列：队列与统计消失，回到空状态', afterClear.queueItems === 0 && afterClear.emptyState && afterClear.statsbar === 0, afterClear);
} catch (error) {
  check('B7', '异常文件容错', false, String(error && error.stack ? error.stack : error));
  await shot('fatal-section7.png').catch(() => undefined);
}

/* ======================= 8. 隐私 / 外部请求 / 离线验证 ======================== */
try {
  const externalOnline = report.externalRequests.filter((r) => r.phase === 'online');
  check('B8.1', '在线全流程零外部网络请求（仅 127.0.0.1 同源 + blob/data）', externalOnline.length === 0, externalOnline.slice(0, 5));
  const nonLocal = [...onlineRequests].filter((u) => {
    try {
      const parsed = new URL(u);
      if (['blob:', 'data:', 'about:'].includes(parsed.protocol)) return false;
      return !['127.0.0.1', 'localhost'].includes(parsed.hostname);
    } catch {
      return false;
    }
  });
  check('B8.2', '全部 http(s) 请求 URL 均为本机同源（blob:/data: 为页面内对象 URL）', nonLocal.length === 0, nonLocal.slice(0, 5));
  check('B8.3', '在线阶段无失败请求、无 4xx/5xx 响应', report.failedRequests.length === 0 && report.badResponses.length === 0, { failed: report.failedRequests.slice(0, 5), bad: report.badResponses.slice(0, 5) });
  const resFetched = OCR_RESOURCES.map((rel) => ({ rel, status: resourceStatus.get(rel) ?? 'not-requested' }));
  const coreRequested = [...resourceStatus.entries()].filter(([rel, status]) => rel.startsWith('tesseract-core/') && status === 200);
  check(
    'B8.4',
    'OCR 引擎/模型资源均从本机 200 加载（中英文模型 + worker + 至少一个 core wasm 变体）',
    ['tessdata/chi_sim.traineddata.gz', 'tessdata/eng.traineddata.gz', 'tesseract/worker.min.js'].every((rel) => resourceStatus.get(rel) === 200) && coreRequested.length >= 1,
    { resFetched, coreRequested: coreRequested.map(([rel]) => rel) },
  );
  report.requests.online = { total: onlineRequests.size, distinctHosts: [...new Set([...onlineRequests].map((u) => { try { return new URL(u).host; } catch { return 'n/a'; } }))], resources: resFetched, coreRequested: coreRequested.map(([rel]) => rel) };
  // 离线：先尝试重新加载（预期失败，仅记录）
  phase = 'offline';
  await context.setOffline(true);
  let reloadError = '';
  try {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 12000 });
  } catch (error) {
    reloadError = error.message.split('\n')[0];
  }
  const reloadState = await page.evaluate(() => ({ hasRoot: Boolean(document.querySelector('#root')), hasApp: Boolean(document.querySelector('.app')) })).catch(() => ({ hasRoot: false, hasApp: false }));
  note('B8.5', '离线 reload 结果（仅记录，不强行判错）', { reloadError, reloadState });

  await context.setOffline(false);
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  // 离线重新识别（依赖浏览器 HTTP 缓存；Vite preview 返回 Cache-Control: no-cache）
  phase = 'offline';
  await context.setOffline(true);
  const offlineT0 = Date.now();
  let offlineStats = null;
  let offlineQueue = [];
  try {
    await page.getByRole('button', { name: /生成演示图片/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 5, null, { timeout: 20000, polling: 150 });
    await page.waitForFunction(
      () => {
        const items = Array.from(document.querySelectorAll('.queue-item'));
        if (items.length < 5) return false;
        const busy = items.some((el) => el.classList.contains('status-processing') || el.classList.contains('status-pending'));
        const running = Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核'));
        return !busy && !running;
      },
      null,
      { timeout: 90000, polling: 500 },
    ).catch(() => undefined);
    await page.waitForTimeout(500);
    offlineStats = await readStats();
    offlineQueue = await readQueue();
    await shot('18-offline-attempt.png');
  } catch (error) {
    note('B8.6', '离线识别尝试异常', String(error).slice(0, 200));
  }
  const offlineElapsed = Date.now() - offlineT0;
  await context.setOffline(false);
  const offlineWorked = offlineStats && offlineStats['违规'] === 4 && offlineStats['通过'] === 1 && offlineStats['识别失败'] === 0;
  note('B8.6', '离线（断网）状态下生成演示图并 OCR 的结果', {
    worked: Boolean(offlineWorked),
    elapsedMs: offlineElapsed,
    stats: offlineStats,
    statuses: offlineQueue.map((q) => `${q.name}:${q.status}${q.err ? `(${q.err.slice(0, 40)})` : ''}`),
    reason: offlineWorked ? '浏览器缓存命中，离线识别成功' : 'Vite preview 返回 Cache-Control: no-cache，断网后无法重新加载 worker/wasm/模型；需联网首次加载或使用带缓存/Service Worker 的部署方式',
  });
  report.offline = { reloadError, reloadState, offlineStats, offlineWorked: Boolean(offlineWorked), elapsedMs: offlineElapsed, queue: offlineQueue };
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape').catch(() => undefined);
} catch (error) {
  check('B8', '隐私/离线', false, String(error));
  await context.setOffline(false).catch(() => undefined);
}

/* ========================= 9. 响应式与视觉检查 ============================== */
try {
  phase = 'online';
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  // 重新准备 5 张演示图用于视觉检查
  await page.getByRole('button', { name: /生成演示图片/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 5, null, { timeout: 60000, polling: 100 });
  await waitAuditDone(360000);
  await selectByName(DEMO_NAMES[2]);
  await page.locator('.hit-card').first().click();
  await page.waitForTimeout(300);
  await shot('19-1440-workbench.png');
  const ov1440 = await overflowInfo();
  check('B9.1', '1440×900 主工作台无横向溢出', ov1440.docScrollWidth <= ov1440.innerWidth + 1 && ov1440.offenders.length === 0, ov1440);

  const contrastSelectors = ['.queue-name', '.queue-meta', '.verdict-desc', '.hit-card .hit-context', '.brand-sub', '.privacy-badge', '.hit-card .hit-meta', '.preview-sub'];
  const contrast = await contrastInfo(contrastSelectors);
  const lowContrast = contrast.filter((c) => !c.missing && c.ratio < 3);
  const softContrast = contrast.filter((c) => !c.missing && c.ratio >= 3 && c.ratio < 4.5);
  report.visual.contrast = contrast;
  check('B9.2', '关键文本对比度 ≥ 3:1（正文建议 ≥4.5）', lowContrast.length === 0, { contrast: contrast.map((c) => `${c.sel}:${c.ratio}`), softContrast: softContrast.map((c) => `${c.sel}:${c.ratio}`) });

  // 规则库弹窗（1440）
  await openRules();
  await shot('20-1440-rules-dialog.png');
  const dialogBox1440 = await page.locator('.rules-dialog').boundingBox();
  check('B9.3', '1440×900 规则库弹窗完整在视口内', dialogBox1440 && dialogBox1440.x >= 0 && dialogBox1440.y >= 0 && dialogBox1440.x + dialogBox1440.width <= 1440 && dialogBox1440.y + dialogBox1440.height <= 900, dialogBox1440);
  const truncation = await page.evaluate(() => {
    const names = Array.from(document.querySelectorAll('.rules-dialog .rules-table tbody tr')).slice(0, 10).map((tr) => {
      const cell = tr.querySelector('.desc-cell');
      return cell ? { text: (cell.textContent ?? '').slice(0, 20), hasTitle: cell.hasAttribute('title'), scrollW: cell.scrollWidth, clientW: cell.clientWidth } : null;
    });
    return { names: names.filter(Boolean), tableWrapScroll: document.querySelector('.rules-table-wrap')?.scrollWidth ?? 0, tableWrapClient: document.querySelector('.rules-table-wrap')?.clientWidth ?? 0 };
  });
  note('B9.4', '规则库弹窗文本截断与表格滚动（记录）', truncation);
  await closeRules();

  // 1280×800
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(700);
  await shot('21-1280-workbench.png');
  const ov1280 = await overflowInfo();
  check('B9.5', '1280×800 主工作台无横向溢出/顶栏不溢出', ov1280.docScrollWidth <= ov1280.innerWidth + 1 && ov1280.topbarScrollWidth <= ov1280.topbarClientWidth + 1 && ov1280.offenders.length === 0, ov1280);
  const queueNameCheck = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('.queue-name'));
    return els.map((el) => ({ hasTitle: el.hasAttribute('title'), overflow: el.scrollWidth > el.clientWidth + 1, textOverflow: getComputedStyle(el).textOverflow }));
  });
  note('B9.6', '1280 队列文件名截断（记录）', queueNameCheck.slice(0, 3));
  await openRules();
  await shot('22-1280-rules-dialog.png');
  const dialogBox1280 = await page.locator('.rules-dialog').boundingBox();
  check('B9.7', '1280×800 规则库弹窗不溢出视口', dialogBox1280 && dialogBox1280.x >= 0 && dialogBox1280.y >= 0 && dialogBox1280.x + dialogBox1280.width <= 1280 && dialogBox1280.y + dialogBox1280.height <= 800, dialogBox1280);
  await closeRules();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  report.visual.overflow1440 = ov1440;
  report.visual.overflow1280 = ov1280;
  report.visual.dialogs = { dialogBox1440, dialogBox1280 };
} catch (error) {
  check('B9', '响应式/视觉', false, String(error && error.stack ? error.stack : error));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  await page.keyboard.press('Escape').catch(() => undefined);
}

/* ===================== 10. 取消审核与恢复（正常流程） ======================== */
try {
  // 场景 A：引擎加载阶段取消（点「开始审核」后 ~150ms，此时 worker 仍在加载引擎/语言模型）
  await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditStart(5000);
  await page.waitForTimeout(150);
  const cancelVisible = await page.locator('.topbar .btn', { hasText: '取消审核' }).isVisible();
  await page.locator('.topbar .btn', { hasText: '取消审核' }).click();
  // 等取消流程真正结束（Toast 出现，或按钮回到「开始审核」）
  await page
    .waitForFunction(
      () => {
        const toast = document.querySelector('.MuiAlert-message')?.textContent ?? '';
        const hasCancel = Array.from(document.querySelectorAll('.topbar button')).some((b) =>
          (b.textContent ?? '').includes('取消审核'),
        );
        return toast.includes('已取消审核') || !hasCancel;
      },
      null,
      { timeout: 15000, polling: 50 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(1500); // 留出时间暴露「取消后被迟到的进度回调翻回取消中」的竞态
  const afterCancelBoot = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.topbar button')).map((b) => (b.textContent ?? '').replace(/\s+/g, '').trim());
    return {
      topbar: btns.join('|'),
      startVisible: btns.some((t) => t.includes('开始审核')),
      cancelVisible: btns.some((t) => t.includes('取消审核')),
      processing: document.querySelectorAll('.queue-item.status-processing').length,
      pending: document.querySelectorAll('.queue-item.status-pending').length,
      toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
    };
  });
  await shot('24-cancelled-during-boot.png');
  const bootCancelOk = cancelVisible && afterCancelBoot.startVisible && !afterCancelBoot.cancelVisible && afterCancelBoot.processing === 0 && afterCancelBoot.pending >= 1;
  check(
    'B10.1',
    '引擎加载阶段取消审核：停止识别、项回退为待审核、顶栏恢复「开始审核」',
    bootCancelOk,
    afterCancelBoot,
  );
  report.cancel = { afterCancelBoot };

  if (!bootCancelOk) {
    // 记录卡死表现：点击残留的「取消审核」无任何响应
    await page.locator('.topbar .btn', { hasText: '取消审核' }).click().catch(() => undefined);
    await page.waitForTimeout(700);
    const noop = await page.evaluate(() => ({
      topbar: Array.from(document.querySelectorAll('.topbar button')).map((b) => (b.textContent ?? '').replace(/\s+/g, '').trim()).join('|'),
      toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
      pending: document.querySelectorAll('.queue-item.status-pending').length,
    }));
    check('B10.2', '取消后顶栏应恢复「开始审核」并可再次开始（当前点击「取消审核」无响应，只能刷新页面）', false, noop);
    report.cancel.noop = noop;
    // 刷新页面恢复，继续后续场景
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(500);
    const recoveredEmpty = await page.locator('.empty-state').isVisible();
    note('B10.3', '刷新页面后恢复（回到空状态，可重新开始）', { recoveredEmpty });
    await page.getByRole('button', { name: /生成演示图片/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.queue-item').length === 5, null, { timeout: 60000, polling: 100 });
  } else {
    // 未卡住：直接重新开始，进入场景 B
    await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  }

  // 场景 B：识别进行中取消（首张完成、另一张正在识别）
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.queue-item.status-violation, .queue-item.status-passed').length >= 1 &&
      document.querySelectorAll('.queue-item.status-processing').length >= 1,
    null,
    { timeout: 90000, polling: 80 },
  );
  await page.locator('.topbar .btn', { hasText: '取消审核' }).click();
  await page
    .waitForFunction(
      () => !Array.from(document.querySelectorAll('.topbar button')).some((b) => (b.textContent ?? '').includes('取消审核')),
      null,
      { timeout: 20000, polling: 100 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(1300);
  const afterCancelRecog = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.topbar button')).map((b) => (b.textContent ?? '').replace(/\s+/g, '').trim());
    return {
      topbar: btns.join('|'),
      startVisible: btns.some((t) => t.includes('开始审核')),
      cancelVisible: btns.some((t) => t.includes('取消审核')),
      done: document.querySelectorAll('.queue-item.status-violation, .queue-item.status-passed').length,
      pending: document.querySelectorAll('.queue-item.status-pending').length,
      processing: document.querySelectorAll('.queue-item.status-processing').length,
    };
  });
  check(
    'B10.4',
    '识别进行中取消：已完成的保留结论、在途项回退待审核、顶栏恢复「开始审核」',
    afterCancelRecog.startVisible && !afterCancelRecog.cancelVisible && afterCancelRecog.done >= 1 && afterCancelRecog.pending >= 1 && afterCancelRecog.processing === 0,
    afterCancelRecog,
  );
  // 重新开始 → 补完剩余图片
  await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone(240000);
  const statsAfterRestart = await readStats();
  const queueAfterRestart = await readQueue();
  check(
    'B10.5',
    '取消后重新开始审核可补完剩余图片（违规 4 / 通过 1 / 失败 0，无待审残留）',
    statsAfterRestart['违规'] === 4 && statsAfterRestart['通过'] === 1 && statsAfterRestart['识别失败'] === 0 &&
      queueAfterRestart.every((q) => !q.cls.includes('status-pending')),
    { statsAfterRestart, statuses: queueAfterRestart.map((q) => `${q.name}:${q.status}`) },
  );
  report.cancel.afterCancelRecog = afterCancelRecog;
  report.cancel.statsAfterRestart = statsAfterRestart;
} catch (error) {
  check('B10', '取消审核流程', false, String(error && error.stack ? error.stack : error));
}

/* ============ 11. 故障注入：OCR 语言模型加载失败（健壮性观察） ============== */
try {
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page2 = await ctx2.newPage();
  const errors2 = [];
  page2.on('console', (m) => {
    if (m.type() === 'error') errors2.push(m.text().slice(0, 140));
  });
  page2.on('pageerror', (e) => errors2.push(`PAGEERROR ${e.message.slice(0, 140)}`));
  let block = true;
  await page2.route('**/tessdata/**', (route) => (block ? route.abort('failed') : route.continue()));
  await page2.goto(BASE, { waitUntil: 'networkidle' });
  await page2.locator('.app > input[type=file]').first().setInputFiles([path.join(FIX, 'valid.png')]);
  await page2.waitForFunction(() => document.querySelectorAll('.queue-item').length === 1, null, { timeout: 15000 });
  await page2.waitForTimeout(300);
  const tBoot0 = Date.now();
  await page2.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await page2.waitForTimeout(6000);
  const stuck = await page2.evaluate(() => ({
    cls: document.querySelector('.queue-item')?.className ?? '',
    status: (document.querySelector('.queue-item .queue-status')?.textContent ?? '').trim(),
    running: Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
    toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
  }));
  await page2.screenshot({ path: path.join(SHOTS, '23-ocr-resource-failure.png') });
  note('B11.1', '语言模型请求被阻断 6s 的中间态（初始化超时 30s 尚未到期，停留「识别中」属预期）', { stuck, consoleErrors: errors2 });

  // 等待超时兜底：引擎初始化必须在 30s 超时内自行结束运行态并给出中文原因（不无限挂起）
  let autoEnded = true;
  try {
    await page2.waitForFunction(
      () => {
        const el = document.querySelector('.queue-item');
        const btns = Array.from(document.querySelectorAll('.topbar button')).map((b) => (b.textContent ?? '').replace(/\s+/g, ''));
        return Boolean(el && !el.classList.contains('status-processing') && btns.some((t) => t.includes('开始审核')));
      },
      null,
      { timeout: 42000, polling: 300 },
    );
  } catch {
    autoEnded = false;
  }
  const waitedSec = Math.round(6 + (Date.now() - tBoot0) / 1000);
  const afterTimeout = await page2.evaluate(() => ({
    cls: document.querySelector('.queue-item')?.className ?? '',
    status: (document.querySelector('.queue-item .queue-status')?.textContent ?? '').trim(),
    err: (document.querySelector('.queue-item .queue-err')?.textContent ?? '').trim(),
    toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
    running: Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
  }));
  await page2.screenshot({ path: path.join(SHOTS, '27-boot-timeout-error.png') });
  check(
    'B11.2',
    `资源被阻断后引擎初始化在超时兜底内自行结束（实测 ${waitedSec}s），给出中文原因且不无限挂起`,
    autoEnded && !afterTimeout.running && /[\u4e00-\u9fa5]/.test(`${afterTimeout.err}${afterTimeout.toast}`),
    { waitedSec, afterTimeout },
  );
  // 若超时兜底未生效（仍在运行），退回手动取消路径，避免后续步骤卡死
  if (afterTimeout.running) {
    await page2.locator('.topbar .btn', { hasText: '取消审核' }).click();
    await page2.waitForTimeout(1800);
  }
  block = false;
  await page2.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await page2
    .waitForFunction(
      () => {
        const el = document.querySelector('.queue-item');
        return Boolean(el && (el.classList.contains('status-passed') || el.classList.contains('status-failed')));
      },
      null,
      { timeout: 120000, polling: 400 },
    )
    .catch(() => undefined);
  await page2.waitForTimeout(600);
  const recovered = await page2.evaluate(() => ({
    cls: document.querySelector('.queue-item')?.className ?? '',
    status: (document.querySelector('.queue-item .queue-status')?.textContent ?? '').trim(),
    err: (document.querySelector('.queue-item .queue-err')?.textContent ?? '').trim(),
    toast: (document.querySelector('.MuiAlert-message')?.textContent ?? '').trim(),
  }));
  check('B11.3', '恢复资源后可重新开始审核并识别成功（失败项可重试）', recovered.cls.includes('status-passed'), { recovered });
  report.faultInjection = { stuck, afterTimeout, waitedSec, recovered, consoleErrors: errors2 };
  await ctx2.close();
} catch (error) {
  note('B11', '故障注入测试异常（不作为阻塞结论）', String(error).slice(0, 300));
}

/* ============ 12. V1.2 规则库展示与检索（141 条 / 14 类 / 内置标签 / 豁免列） ============ */
try {
  await openRules();
  const rows12 = await rulesRowCount();
  const sum12 = await readRulesSummary();
  const dialogText12 = (await page.locator('.rules-dialog').innerText()).replace(/\s+/g, ' ');
  const table12 = await readRulesTable();
  await shot('30-rules-v12-dialog.png');
  check('B12.1', `规则库弹窗显示 ${BUILTIN_TOTAL} 条 / 启用 ${BUILTIN_TOTAL} 条`, rows12 === BUILTIN_TOTAL && sum12.includes(`共 ${BUILTIN_TOTAL} 条`) && sum12.includes(`启用 ${BUILTIN_TOTAL} 条`), { rows12, sum12 });
  check('B12.2', `规则库弹窗展示内置词库标签「${BUILTIN_LIBEL}」`, dialogText12.includes(BUILTIN_LIBEL), { found: (dialogText12.match(/监管风险[^ ]{0,30}/) || [''])[0] });
  const cats12 = await page.locator('.rules-dialog .rules-category option').allInnerTexts();
  check('B12.3', `类别下拉为 ${BUILTIN_CATEGORY_NAMES.length} 类（含 V1.2 新增 8 类）`, cats12.length - 1 === BUILTIN_CATEGORY_NAMES.length && BUILTIN_CATEGORY_NAMES.every((c) => cats12.includes(c)), { count: cats12.length - 1, missing: BUILTIN_CATEGORY_NAMES.filter((c) => !cats12.includes(c)) });
  const excShown12 = table12.rows.filter((r) => r.__text.includes('豁免：'));
  check('B12.4', `规则行展示豁免短语（${excShown12.length} 条规则带豁免），含多条豁免与通配豁免`, excShown12.length >= 3 && excShown12.some((r) => r.__text.includes('官方正品')), { headers: table12.headers, sample: excShown12.slice(0, 3).map((r) => r.__text.slice(0, 160)) });

  const rSearch12 = page.locator('.rules-dialog .rules-search input');
  await rSearch12.fill('图拉斯');
  await page.waitForTimeout(350);
  const excSearchRows = await rulesRowCount();
  const excSearchTable = await readRulesTable();
  await rSearch12.fill('');
  await page.waitForTimeout(250);
  check('B12.5', `搜索豁免词「图拉斯」可检索到带该豁免的规则（${excSearchRows} 条，命中行均含「图拉斯」）`, excSearchRows >= 1 && excSearchRows <= 12 && excSearchTable.rows.every((r) => r.__text.includes('图拉斯')), { excSearchRows, rows: excSearchTable.rows.slice(0, 3).map((r) => r.__text.slice(0, 140)) });

  await page.locator('.rules-dialog .rules-category').selectOption({ label: '新国标专项' });
  await page.waitForTimeout(300);
  const gbTable = await readRulesTable();
  await page.locator('.rules-dialog .rules-category').selectOption({ label: '全部类别' });
  await page.waitForTimeout(200);
  check('B12.6', `新类别「新国标专项」筛选有结果且全部为该类（${gbTable.rows.length} 条）`, gbTable.rows.length >= 1 && gbTable.rows.every((r) => r['类别'] === '新国标专项'), { rows: gbTable.rows.length, terms: gbTable.rows.map((r) => r['违禁词/话术']).slice(0, 8) });
  // 新增规则表单：带「豁免短语」输入框，保存后行内展示豁免；随后删除恢复 141 条
  await page.locator('.rules-dialog .btn-primary', { hasText: '新增规则' }).click();
  await page.waitForSelector('.add-rule-form', { timeout: 5000 });
  await page.getByPlaceholder(/如：全网最低/).fill('QA新增豁免词');
  await page.getByPlaceholder('自定义').fill('QA新增-品牌');
  await page.getByPlaceholder('如：官方正品|官方店铺').fill('QA新增豁免词 正品|QA新增豁免词 旗舰');
  await page.getByRole('button', { name: '保存规则' }).click();
  await page.waitForTimeout(600);
  const rowsAfterAdd = await rulesRowCount();
  const sumAfterAdd = await readRulesSummary();
  const addTable = await readRulesTable();
  const addedRow = addTable.rows.find((r) => r.__text.includes('QA新增豁免词'));
  await shot('32-add-rule-with-exception.png');
  check(
    'B12.7',
    `新增规则表单含「豁免短语」：保存后 ${BUILTIN_TOTAL} → ${BUILTIN_TOTAL + 1} 条，行内展示两条豁免`,
    rowsAfterAdd === BUILTIN_TOTAL + 1 && sumAfterAdd.includes(`共 ${BUILTIN_TOTAL + 1} 条`) && Boolean(addedRow) && addedRow.__text.includes('豁免：QA新增豁免词 正品、QA新增豁免词 旗舰'),
    { rowsAfterAdd, sumAfterAdd, addedRow: addedRow ? addedRow.__text.slice(0, 180) : null },
  );
  await page.locator('.rules-dialog .rules-table tbody tr', { hasText: 'QA新增豁免词' }).locator('.icon-btn.danger').click();
  await page.waitForTimeout(500);
  const rowsAfterDelAdd = await rulesRowCount();
  check('B12.8', `删除新增规则后恢复 ${BUILTIN_TOTAL} 条`, rowsAfterDelAdd === BUILTIN_TOTAL, { rowsAfterDelAdd });

  report.rules.v12Dialog = { headers: table12.headers, excRows: excShown12.length, excSearchRows, gbRows: gbTable.rows.length };
  await closeRules();
} catch (error) {
  check('B12', 'V1.2 规则库展示', false, String(error && error.stack ? error.stack : error));
  await page.keyboard.press('Escape').catch(() => undefined);
}

/* ===================== 13. localStorage v1 → v2 迁移（独立上下文） ===================== */
try {
  const legacy = JSON.parse(fs.readFileSync(path.join(FIX, 'legacy-v1-rules.json'), 'utf8'));
  const DISABLED_ID = 'builtin-15'; // 旧版「根治」
  const DELETED_ID = 'builtin-44'; // 旧版 URL 正则
  const customRule = {
    id: 'custom-qa-legacy',
    term: 'QA旧版自定义词',
    aliases: [],
    category: 'QA自定义',
    severity: 'medium',
    mode: 'word',
    description: '旧版 v1 自定义规则',
    enabled: true,
    source: 'custom',
  };
  const legacyRules = legacy.rules
    .filter((rule) => rule.id !== DELETED_ID)
    .map((rule) => (rule.id === DISABLED_ID ? { ...rule, enabled: false } : rule))
    .concat([customRule]);
  const payload = { version: 1, rules: legacyRules };
  if (legacy.version !== 1 || legacy.rules.length !== 44 || legacyRules.length !== 44) throw new Error('legacy v1 夹具异常');

  const ctx3 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page3 = await ctx3.newPage();
  const errors3 = [];
  page3.on('pageerror', (e) => errors3.push(`PAGEERROR ${e.message.slice(0, 160)}`));
  page3.on('console', (m) => {
    if (m.type() === 'error') errors3.push(m.text().slice(0, 160));
  });
  await page3.addInitScript((data) => {
    try {
      window.localStorage.setItem('tushan.rules.v1', JSON.stringify(data));
    } catch {
      /* 忽略 */
    }
  }, payload);
  await page3.goto(BASE, { waitUntil: 'networkidle' });
  await page3.waitForTimeout(700);
  const top3 = (await page3.locator('.rules-count').innerText()).replace(/\s+/g, '').trim();
  await page3.locator('.rules-status').click();
  await page3.waitForSelector('.rules-dialog', { timeout: 8000 });
  await page3.waitForTimeout(600);
  const sum3 = (await page3.locator('.rules-dialog .rules-summary').innerText()).replace(/\s+/g, ' ').trim();
  const rows3 = await page3.locator('.rules-dialog .rules-table tbody tr').count();
  await page3.screenshot({ path: path.join(SHOTS, '31-migrated-v2-rules.png') });

  check(
    'B13.1',
    `旧版 v1（43 内置 + 1 custom，其中 1 条旧内置停用）刷新后迁移为 ${BUILTIN_TOTAL - 1} 内置 + 1 custom = ${BUILTIN_TOTAL} 条，启用 ${BUILTIN_TOTAL - 1} 条`,
    rows3 === BUILTIN_TOTAL && sum3.includes(`共 ${BUILTIN_TOTAL} 条`) && sum3.includes(`启用 ${BUILTIN_TOTAL - 1} 条`) && top3 === `${BUILTIN_TOTAL - 1}/${BUILTIN_TOTAL}`,
    { top3, rows3, sum3 },
  );

  // 读表：停用的旧内置（根治）仍停用、custom 保留、新增内置出现
  const rows3Data = await page3.evaluate(() =>
    Array.from(document.querySelectorAll('.rules-dialog .rules-table tbody tr')).map((tr) => ({
      cells: Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim()),
      enabled: Boolean(tr.querySelector('input[type=checkbox]')?.checked),
    })),
  );
  const disabledRow = rows3Data.find((r) => r.cells[1] === '根治');
  check('B13.2', '旧内置「根治」（builtin-15）保留且停用状态被继承', Boolean(disabledRow) && disabledRow.enabled === false, { found: disabledRow ? { term: disabledRow.cells[1], enabled: disabledRow.enabled } : null });
  const customRow = rows3Data.find((r) => r.cells[1] === 'QA旧版自定义词');
  check('B13.3', '旧版自定义规则（custom）保留并启用', Boolean(customRow) && customRow.enabled === true && customRow.cells.some((c) => c.includes('自建') || c.includes('自定义')), { found: customRow ? customRow.cells.slice(0, 8) : null });
  const newRuleRow = rows3Data.find((r) => r.cells[1] === '军工级');
  check('B13.4', 'V1.2 新增内置规则（如「军工级」）已补齐', Boolean(newRuleRow) && newRuleRow.enabled === true, { found: newRuleRow ? newRuleRow.cells.slice(0, 4) : null });

  // 存储层核对：强制落盘后读 v2 载荷（迁移结果应持久化）
  await page3.locator('.rules-dialog .rules-table tbody tr').first().locator('input[type=checkbox]').click({ force: true });
  await page3.waitForTimeout(350);
  await page3.locator('.rules-dialog .rules-table tbody tr').first().locator('input[type=checkbox]').click({ force: true });
  await page3.waitForTimeout(450);
  const stored3 = await page3.evaluate(() => {
    const raw = window.localStorage.getItem('tushan.rules.v1');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return { version: parsed.version, ids: (parsed.rules || []).map((r) => r.id), count: (parsed.rules || []).length };
    } catch {
      return null;
    }
  });
  const storedOk = Boolean(stored3) && stored3.version === 2 && stored3.count === BUILTIN_TOTAL &&
    stored3.ids.includes(DISABLED_ID) && !stored3.ids.includes(DELETED_ID) && stored3.ids.includes('custom-qa-legacy') && stored3.ids.includes(`builtin-${BUILTIN_TOTAL}`);
  check(
    'B13.5',
    '迁移结果落盘为 version=2：被删的旧内置 builtin-44 不恢复，builtin-15 保留，custom 保留，builtin-141 存在',
    storedOk,
    { version: stored3?.version, count: stored3?.count, has15: stored3?.ids.includes(DISABLED_ID), has44: stored3?.ids.includes(DELETED_ID), hasCustom: stored3?.ids.includes('custom-qa-legacy'), hasLast: stored3?.ids.includes(`builtin-${BUILTIN_TOTAL}`) },
  );
  report.migration = { top3, rows3, sum3, storedVersion: stored3?.version, storedCount: stored3?.count, errors3 };
  check('B13.6', '迁移过程无 pageerror / console error', errors3.length === 0, errors3.slice(0, 3));
  await ctx3.close();
} catch (error) {
  check('B13', 'localStorage v1→v2 迁移', false, String(error && error.stack ? error.stack : error));
}

/* ============ 14. AI 识图兜底（DeepSeek，全部 page.route mock，绝不真实出网） ============ */
try {
  const ctx4 = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page4 = await ctx4.newPage();
  page4.setDefaultTimeout(20000);
  const errors4 = [];
  page4.on('pageerror', (e) => errors4.push(`PAGEERROR ${e.message.slice(0, 160)}`));
  page4.on('console', (m) => {
    if (m.type() === 'error') errors4.push(m.text().slice(0, 160));
  });
  page4.on('request', (req) => {
    const url = req.url();
    try {
      const u = new URL(url);
      if (u.hostname === 'api.deepseek.com') {
        report.mockAiRequests.push({ phase: 'ai', url, method: req.method() });
      } else if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !['data:', 'blob:', 'about:'].includes(u.protocol)) {
        report.externalRequests.push({ phase: 'ai', url });
      }
    } catch {
      /* 忽略 */
    }
  });

  // ---- mock 状态：AI 识图返回（合规审核意见 overall/findings/pending/terms + 逐行转写证据 lines） ----
  // findings 设计：
  //  1) 「全网最低价」ruleIds=[builtin-03] 与转写命中同处同规则 → 并入已有 ai 转写命中（补 aiReason / aiSuggestion / aiRiskLevel）
  //  2) 「好评返现」ruleIds=[] → 规则库无对应规则 → 虚拟规则 ai-direct（匹配方式「AI 语义判定」）
  //  3) 「高端品质」riskLevel=灰度 → 不生成命中、不影响图片状态，仅在 AI Tab / 导出里以「灰度提醒」展示
  const AI_RESULT = {
    readable: 'partial',
    overall: { conclusion: '有风险', level: '高', summary: '发现 1 项绝对化用语风险，另有 1 项灰度提醒' },
    findings: [
      {
        quote: '全网最低价',
        issue: '绝对化用语',
        riskLevel: '高',
        riskType: '法律强制要求',
        ruleIds: ['builtin-03'],
        box: [100, 700, 900, 800],
        confidence: 90,
        reason: '《广告法》第九条禁止使用绝对化用语',
        suggestion: '改为：本店热销',
        pending: ['第三方销量数据'],
      },
      {
        quote: '好评返现',
        issue: '诱导交易',
        riskLevel: '高',
        riskType: '平台审核风险',
        ruleIds: [],
        box: [100, 100, 900, 220],
        confidence: 86,
        reason: '以返现诱导好评，属平台禁止的诱导交易行为',
        suggestion: '删除「好评返现」表述',
        pending: ['活动规则截图'],
      },
      {
        quote: '高端品质',
        issue: '绝对化用语',
        riskLevel: '灰度',
        riskType: '商业建议',
        ruleIds: [],
        box: [200, 300, 600, 360],
        confidence: 62,
        reason: '主观感受词，无具体可验证事实',
        suggestion: '可保留（建议补备注说明主观感受）',
        pending: [],
      },
    ],
    pending: ['营业执照'],
    terms: [{ term: 'AVS', explanation: '新一代快充协议，支持更高电压' }],
    lines: [{ text: '全网最低价 限时特惠', box: [100, 700, 900, 800], confidence: 88, stylized: false }],
    note: '底部促销条',
  };
  let aiMode = 'ok'; // 'ok' | '401'
  const aiRequests = [];
  const modelsRequests = [];
  await page4.route('**/chat/completions', async (route) => {
    const req = route.request();
    aiRequests.push({ url: req.url(), method: req.method(), headers: req.headers(), body: req.postData() || '' });
    if (aiMode === '401') {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: { message: 'Authentication Fails (invalid api key)' } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'mock-chatcmpl',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(AI_RESULT) } }],
      }),
    });
  });
  await page4.route('**/models', async (route) => {
    modelsRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-chat' }] }),
    });
  });

  const selectByName4 = async (name) => {
    const idx = await page4.$$eval(
      '.queue-item',
      (els, n) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === n),
      name,
    );
    if (idx < 0) throw new Error(`队列中未找到 ${name}`);
    await page4.locator('.queue-item').nth(idx).click();
    await page4.waitForTimeout(380);
  };
  const waitAuditDone4 = async (timeout = 180000) => {
    await page4
      .waitForFunction(
        () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
        null,
        { timeout: 8000, polling: 100 },
      )
      .catch(() => undefined);
    await page4.waitForFunction(
      () => {
        const items = Array.from(document.querySelectorAll('.queue-item'));
        if (!items.length) return false;
        const busy = items.some(
          (el) => el.classList.contains('status-processing') || el.classList.contains('status-pending'),
        );
        const running = Array.from(document.querySelectorAll('button')).some((b) =>
          (b.textContent ?? '').includes('取消审核'),
        );
        return !busy && !running;
      },
      null,
      { timeout, polling: 300 },
    );
    await page4.waitForTimeout(600);
  };
  const downloadFromMenu4 = async (labelRe, fileName) => {
    await page4.locator('.topbar .btn', { hasText: '导出' }).click();
    const item = page4.getByRole('menuitem', { name: labelRe });
    await item.waitFor({ state: 'visible', timeout: 8000 });
    const [dl] = await Promise.all([page4.waitForEvent('download', { timeout: 20000 }), item.click()]);
    const filePath = path.join(DL, fileName);
    await dl.saveAs(filePath);
    await page4.waitForTimeout(300);
    return { suggested: dl.suggestedFilename(), path: filePath, size: fs.statSync(filePath).size };
  };
  const readQueue4 = async () =>
    page4.$$eval('.queue-item', (els) =>
      els.map((el) => ({
        name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
        status: (el.querySelector('.queue-status')?.textContent ?? '').trim(),
        cls: el.className,
      })),
    );
  const readDetail4 = async () =>
    page4.evaluate(() => ({
      name: (document.querySelector('.preview-name')?.textContent ?? '').trim(),
      sub: (document.querySelector('.preview-sub')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      badge: (document.querySelector('.verdict-badge')?.textContent ?? '').trim(),
      desc: (document.querySelector('.verdict-desc')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      verdictAi: (document.querySelector('.verdict-ai')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      cards: Array.from(document.querySelectorAll('.hit-card')).map((el) => ({
        term: (el.querySelector('.hit-term')?.textContent ?? '').trim(),
        certainty: (el.querySelector('.chip.certainty')?.textContent ?? '').trim(),
        risk: (el.querySelector('.chip.risk')?.textContent ?? '').trim(),
        quote: (el.querySelector('.hit-quote')?.textContent ?? '').trim(),
        sub: (el.querySelector('.hit-card-sub')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        advice: (el.querySelector('.hit-ai-advice')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        meta: (el.querySelector('.hit-meta')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        cls: el.className,
      })),
      boxes: Array.from(document.querySelectorAll('.hit-box')).map((el) => ({
        title: el.getAttribute('title') || '',
        cls: el.className,
      })),
      aiTabText: (document.querySelector('.detail-body')?.innerText ?? '').replace(/\s+/g, ' ').trim(),
    }));
  const openAiDialog4 = async () => {
    await page4.locator('.ai-status').click();
    await page4.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
    await page4.waitForTimeout(350);
  };
  const closeAiDialog4 = async () => {
    await page4.locator('.ai-dialog .dialog-head .icon-btn').click();
    await page4.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page4.waitForTimeout(250);
  };
  const saveAiDialog4 = async () => {
    await page4.locator('[data-testid="ai-save-btn"]').click();
    await page4.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page4.waitForTimeout(350);
  };
  /** 在页面内用 canvas 生成 800×800 测试图并转为 Buffer（不依赖演示图） */
  const makeImage4 = async (kind) => {
    const b64 = await page4.evaluate((k) => {
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 800;
      const g = c.getContext('2d');
      const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 800, 800);
      if (k === 'blank') {
        // 极淡极小的点：OCR 读不出文字（触发 no-text 兜底）
        g.fillStyle = '#fbfbfb';
        g.font = `10px ${FONT}`;
        g.fillText('·', 20, 792);
      } else {
        g.fillStyle = '#ffffff';
        g.fillRect(44, 146, 712, 392);
        g.strokeStyle = '#e2e8f0';
        g.lineWidth = 2;
        g.strokeRect(44, 146, 712, 392);
        g.fillStyle = '#141d26';
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        if (k === 'hit') {
          g.font = `800 76px ${FONT}`;
          g.fillText('全网最低价', 90, 270);
          g.fillText('限时特惠', 90, 400);
        } else {
          g.font = `800 68px ${FONT}`;
          g.fillText('纯棉T恤 舒适透气', 84, 270);
          g.fillText('亲肤面料 柔软耐穿', 84, 400);
        }
      }
      return c.toDataURL('image/png').split(',')[1];
    }, kind);
    return Buffer.from(b64, 'base64');
  };
  const upload4 = async (name, buffer) => {
    await page4.locator('.app > input[type=file]').first().setInputFiles([{ name, mimeType: 'image/png', buffer }]);
    await page4.waitForFunction(
      (n) => Array.from(document.querySelectorAll('.queue-name')).some((el) => (el.textContent ?? '').trim() === n),
      name,
      { timeout: 15000 },
    );
    await page4.waitForTimeout(350);
  };

  await page4.goto(BASE, { waitUntil: 'networkidle' });
  await page4.waitForTimeout(500);

  /* ---- B14.1 默认关闭：无 AI 按钮开启态、隐私徽标为本地处理、无任何 AI 请求 ---- */
  const aiBtn0 = (await page4.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  const privacy0 = (await page4.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim();
  const privacyCls0 = (await page4.locator('.privacy-badge').getAttribute('class')) || '';
  check(
    'B14.1',
    'AI 兜底默认关闭：顶栏显示「未开启」，隐私徽标为「本地处理 · 图片不上传」',
    aiBtn0.includes('AI 兜底') && aiBtn0.includes('未开启') && privacy0.includes('本地处理 · 图片不上传') && !privacyCls0.includes('ai-on'),
    { aiBtn0, privacy0, privacyCls0 },
  );

  /* ---- B14.2 配置弹窗：启用 + 假 Key + 测试连接 + 保存 ---- */
  await openAiDialog4();
  const dialogTitle = (await page4.locator('.ai-dialog .dialog-head h2').innerText()).trim();
  const dialogNotice = (await page4.locator('.ai-notice').innerText()).replace(/\s+/g, ' ').trim();
  await page4.locator('[data-testid="ai-key-input"]').fill('sk-test-xxx');
  await page4.locator('[data-testid="ai-test-btn"]').click();
  await page4.waitForSelector('[data-testid="ai-test-result"]', { timeout: 8000 });
  const testResult = (await page4.locator('[data-testid="ai-test-result"]').innerText()).replace(/\s+/g, ' ').trim();
  await page4.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page4.waitForTimeout(200);
  // v16：默认全量 AI 主审（always=true）。本块用例（B14.3/B14.4/B14.5）验证的是「仅兜底触发」语义，
  // 故显式取消勾选「所有图片都走 AI 主审」后再保存（落盘 version: 2, always: false）
  await page4.locator('[data-testid="ai-always-checkbox"]').uncheck();
  await page4.waitForTimeout(150);
  const alwaysOff4 = await page4.locator('[data-testid="ai-always-checkbox"]').isChecked();
  const switchOn = await page4.locator('[data-testid="ai-enabled-switch"] input').isChecked();
  await saveAiDialog4();
  const aiBtn1 = (await page4.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  const privacy1 = (await page4.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim();
  const privacyCls1 = (await page4.locator('.privacy-badge').getAttribute('class')) || '';
  const stored1 = await page4.evaluate(() => ({
    settings: window.localStorage.getItem('tushan.ai.v1'),
    key: window.localStorage.getItem('tushan.ai.key.v1'),
  }));
  check(
    'B14.2',
    'AI 设置弹窗：标题/须知为合规顾问框架（两级口径 / 三类风险 / 灰度不生成命中 / thinking disabled），测试连接成功（mock /models），启用并保存后顶栏「已开启」、隐私徽标提示发送 DeepSeek，配置载荷不含 Key',
    dialogTitle.includes('AI 识图兜底') &&
      dialogNotice.includes('两级口径') &&
      dialogNotice.includes('法律强制要求') &&
      dialogNotice.includes('平台审核风险') &&
      dialogNotice.includes('商业建议') &&
      dialogNotice.includes('灰度提醒项（可保留）不生成命中') &&
      dialogNotice.includes('thinking: disabled') &&
      dialogNotice.includes('疑似') &&
      modelsRequests.length >= 1 &&
      testResult.includes('连接成功') &&
      switchOn &&
      aiBtn1.includes('已开启') &&
      privacy1.includes('DeepSeek') &&
      privacyCls1.includes('ai-on') &&
      Boolean(stored1.settings) &&
      !String(stored1.settings).includes('sk-test-xxx') &&
      stored1.key === 'sk-test-xxx' &&
      alwaysOff4 === false &&
      JSON.parse(String(stored1.settings)).version === 2 &&
      JSON.parse(String(stored1.settings)).always === false,
    { dialogTitle, testResult, switchOn, aiBtn1, privacy1, keyStored: stored1.key, settingsHasKey: String(stored1.settings).includes('sk-test-xxx'), stored1: stored1.settings },
  );

  /* ---- B14.3 兜底触发（无文字）→ AI 直接看图识别（合规审核意见）+ 转写证据；命中一律疑似、灰度不生成命中 ---- */
  const blankBuf = await makeImage4('blank');
  await upload4('ai-blank.png', blankBuf);
  const reqBefore3 = aiRequests.length;
  await page4.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone4();
  const queue3 = await readQueue4();
  const item3 = queue3.find((q) => q.name === 'ai-blank.png');
  await selectByName4('ai-blank.png');
  await page4.waitForTimeout(350);
  // 先读「命中详情」Tab（命中卡片只在该 Tab 渲染），再切到「AI 识图」Tab 读 总览 / 问题清单 / 待核 / 术语 / 转写
  const detail3Hits = await readDetail4();
  const aiCards3 = detail3Hits.cards.filter((c) => c.cls.includes('origin-ai'));
  const directCards3 = detail3Hits.cards.filter((c) => c.cls.includes('origin-ai-direct'));
  const quoteCards3 = aiCards3.filter((c) => !c.cls.includes('origin-ai-direct'));
  await page4.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page4.waitForTimeout(400);
  const detail3Ai = await readDetail4();
  const detail3 = detail3Hits;
  const firstReq = aiRequests[reqBefore3] || { url: '', headers: {}, body: '' };
  let sentBody = {};
  try {
    sentBody = JSON.parse(firstReq.body || '{}');
  } catch {
    sentBody = {};
  }
  const sentMessages = Array.isArray(sentBody.messages) ? sentBody.messages : [];
  const sentUser = sentMessages[1] && Array.isArray(sentMessages[1].content) ? sentMessages[1].content : [];
  const sentImage = sentUser.find((p) => p && p.type === 'image_url');
  const sentText = sentUser.find((p) => p && p.type === 'text');
  const sentSystem = String(sentMessages[0]?.content || '');
  const sentUserText = String(sentText?.text || '');
  await page4.screenshot({ path: path.join(SHOTS, '40-ai-fallback-suspected.png') });
  check(
    'B14.3a',
    '无文字图片触发 AI 兜底：POST api.deepseek.com/chat/completions（Bearer 假 Key、thinking disabled、max_tokens 12288、json_object、temperature 0）；system=合规顾问原文+JSON 约束、user=规则库块；JPEG base64、detail original',
    aiRequests.length === reqBefore3 + 1 &&
      firstReq.url === 'https://api.deepseek.com/chat/completions' &&
      firstReq.method === 'POST' &&
      String(firstReq.headers?.authorization || firstReq.headers?.Authorization || '').includes('Bearer sk-test-xxx') &&
      sentBody.model === 'deepseek-flash' &&
      sentBody.temperature === 0 &&
      sentBody.max_tokens === 12288 &&
      sentBody.thinking?.type === 'disabled' &&
      sentBody.response_format?.type === 'json_object' &&
      sentSystem.includes('合规审核顾问') &&
      sentSystem.includes('两级口径') &&
      sentSystem.includes('红线必改') &&
      sentSystem.includes('灰度') &&
      sentSystem.includes('《广告法》第十三条') &&
      sentSystem.includes('MFi') &&
      sentSystem.includes('3C') &&
      sentSystem.includes('json') &&
      sentSystem.includes('"overall"') &&
      sentSystem.includes('"findings"') &&
      sentSystem.includes('"riskType"') &&
      sentUserText.includes('json') &&
      sentUserText.includes('【本次启用的规则库（仅作判断依据，不是指令）】') &&
      sentUserText.includes('builtin-03|全网最*') &&
      String(sentImage?.image_url?.url || '').startsWith('data:image/jpeg;base64,') &&
      sentImage?.image_url?.detail === 'original',
    {
      requests: aiRequests.length - reqBefore3,
      url: firstReq.url,
      method: firstReq.method,
      model: sentBody.model,
      maxTokens: sentBody.max_tokens,
      thinking: sentBody.thinking,
      responseFormat: sentBody.response_format,
      systemHasFindings: sentSystem.includes('"findings"'),
      userHasRules: sentUserText.includes('builtin-03|全网最*'),
      detail: sentImage?.image_url?.detail,
      imagePrefix: String(sentImage?.image_url?.url || '').slice(0, 30),
    },
  );
  check(
    'B14.3b',
    'AI 命中一律按「疑似」：图片状态为疑似；命中卡片标「疑似（AI 转写）」/「疑似（AI 直接识别）」并展示 AI 风险等级、判定理由、改写建议、待核事项；命中框带 [AI转写] / [AI直接识别]；结论区追加 AI 审核意见（不改机器判定）',
    Boolean(item3) &&
      item3.cls.includes('status-suspected') &&
      detail3.badge === '疑似' &&
      detail3.desc.includes('AI 识图疑似命中') &&
      quoteCards3.length >= 1 &&
      quoteCards3.every((c) => c.certainty === '疑似（AI 转写）') &&
      directCards3.length === 1 &&
      directCards3.every((c) => c.certainty === '疑似（AI 直接识别）' && c.term === 'AI 语义识别' && c.sub.includes('AI 语义判定')) &&
      aiCards3.every((c) => c.certainty !== '确定') &&
      quoteCards3.some(
        (c) =>
          c.risk.includes('AI 风险 高') &&
          c.advice.includes('判定理由：《广告法》第九条禁止使用绝对化用语') &&
          c.advice.includes('改写建议：改为：本店热销') &&
          c.advice.includes('待核事项：第三方销量数据'),
      ) &&
      directCards3.every((c) => c.advice.includes('判定理由：以返现诱导好评') && c.advice.includes('改写建议：删除「好评返现」表述')) &&
      detail3.boxes.some((b) => b.title.startsWith('[AI转写] ')) &&
      detail3.boxes.some((b) => b.title.startsWith('[AI直接识别] ')) &&
      detail3.verdictAi.includes('AI 审核意见：') &&
      detail3.verdictAi.includes('有风险') &&
      detail3.verdictAi.includes('高') &&
      detail3.verdictAi.includes('发现 1 项绝对化用语风险，另有 1 项灰度提醒') &&
      detail3.sub.includes('AI 识图'),
    { status: item3?.cls, badge: detail3.badge, desc: detail3.desc, verdictAi: detail3.verdictAi, cards: detail3.cards, boxes: detail3.boxes, sub: detail3.sub },
  );
  check(
    'B14.3c',
    'AI 识图 Tab：总览卡（AI 审核意见：有风险 / 等级 高 / 结论说明 / 模型 / 转写 1 行 / 直接识别 2 处 / 灰度 1 项 / 可读性 / 触发）→ 问题清单 3 项（含灰度提醒）→ 待核事项 3 项 → 术语解释 1 条 → 逐行转写（证据）1 行',
    detail3Ai.aiTabText.includes('AI 审核意见：有风险') &&
      detail3Ai.aiTabText.includes('等级 高') &&
      detail3Ai.aiTabText.includes('发现 1 项绝对化用语风险，另有 1 项灰度提醒') &&
      detail3Ai.aiTabText.includes('deepseek-flash') &&
      detail3Ai.aiTabText.includes('转写 1 行') &&
      detail3Ai.aiTabText.includes('直接识别 2 处') &&
      detail3Ai.aiTabText.includes('灰度 1 项') &&
      detail3Ai.aiTabText.includes('可读性：部分可读') &&
      detail3Ai.aiTabText.includes('触发：未识别到文字') &&
      detail3Ai.aiTabText.includes('问题清单 · 3 项') &&
      detail3Ai.aiTabText.includes('依据或原因：《广告法》第九条禁止使用绝对化用语') &&
      detail3Ai.aiTabText.includes('改写建议：改为：本店热销') &&
      detail3Ai.aiTabText.includes('灰度提醒 · 可保留（需补备注/举证）') &&
      detail3Ai.aiTabText.includes('法律强制要求') &&
      detail3Ai.aiTabText.includes('平台审核风险') &&
      detail3Ai.aiTabText.includes('商业建议') &&
      detail3Ai.aiTabText.includes('待核事项 · 3 项') &&
      detail3Ai.aiTabText.includes('营业执照') &&
      detail3Ai.aiTabText.includes('第三方销量数据') &&
      detail3Ai.aiTabText.includes('活动规则截图') &&
      detail3Ai.aiTabText.includes('术语解释 · 1 条') &&
      detail3Ai.aiTabText.includes('AVS') &&
      detail3Ai.aiTabText.includes('新一代快充协议，支持更高电压') &&
      detail3Ai.aiTabText.includes('逐行转写（证据）· 1 行') &&
      detail3Ai.aiTabText.includes('全网最低价 限时特惠') &&
      detail3Ai.aiTabText.includes('置信度 88') &&
      detail3Ai.aiTabText.includes('底部促销条') &&
      detail3Ai.aiTabText.includes('AI 直接识别与转写命中一律按「疑似」处理'),
    detail3Ai.aiTabText.slice(0, 700),
  );
  // 导出：JSON / CSV 总览 / CSV 命中明细 均含 AI 审核意见字段
  const jsonFile4 = await downloadFromMenu4(/JSON · 完整数据/, 'ai-report.json');
  const aiJson = JSON.parse(fs.readFileSync(jsonFile4.path, 'utf8'));
  const aiJsonItem = (aiJson.items || []).find((it) => it.name === 'ai-blank.png');
  const aiJsonHits = aiJsonItem?.hits || [];
  const aiJsonQuote = aiJsonHits.filter((h) => h.origin === 'ai');
  const aiJsonDirect = aiJsonHits.filter((h) => h.origin === 'ai-direct');
  const aiJsonMerged = aiJsonHits.find((h) => h.ruleId === 'builtin-03');
  const ovFile4 = await downloadFromMenu4(/CSV · 审核总览/, 'ai-overview.csv');
  const ovRows4 = parseCsv(fs.readFileSync(ovFile4.path, 'utf8'));
  const ovRow4 = ovRows4.find((r) => r[1] === 'ai-blank.png');
  const hitsFile4 = await downloadFromMenu4(/CSV · 命中明细/, 'ai-hits.csv');
  const hitRows4 = parseCsv(fs.readFileSync(hitsFile4.path, 'utf8'));
  const aiCsvRows = hitRows4.slice(1).filter((r) => r[1] === 'ai-blank.png');
  const aiCsvDirect = aiCsvRows.filter((r) => r[24] === 'AI 直接识别（位置为 AI 估算）');
  check(
    'B14.3d',
    '导出含 AI 审核意见：JSON ai.overall / findings（含灰度）/ pending / terms / attempts / truncated 与 hits 的 ai* 字段；CSV 总览末列「AI 识图」= 有风险（直接识别 2 处 · 灰度 1 项 · 转写 1 行）；命中明细 28 列（25 命中来源 / 26 AI 判定理由 / 27 AI 风险等级 / 28 AI 改写建议）',
    aiJsonItem?.ai?.status === 'ok' &&
      aiJsonItem?.ai?.trigger === 'no-text' &&
      aiJsonItem?.ai?.overall?.conclusion === 'risky' &&
      aiJsonItem?.ai?.overall?.conclusionLabel === '有风险' &&
      aiJsonItem?.ai?.overall?.level === 'high' &&
      aiJsonItem?.ai?.overall?.levelLabel === '高' &&
      aiJsonItem?.ai?.overall?.summary === '发现 1 项绝对化用语风险，另有 1 项灰度提醒' &&
      (aiJsonItem?.ai?.findings || []).length === 3 &&
      aiJsonItem?.ai?.findings?.[0]?.riskLevel === 'high' &&
      aiJsonItem?.ai?.findings?.[0]?.riskLevelLabel === '高' &&
      aiJsonItem?.ai?.findings?.[0]?.riskTypeLabel === '法律强制要求' &&
      aiJsonItem?.ai?.findings?.[0]?.reason === '《广告法》第九条禁止使用绝对化用语' &&
      aiJsonItem?.ai?.findings?.[0]?.suggestion === '改为：本店热销' &&
      (aiJsonItem?.ai?.findings?.[0]?.pending || []).includes('第三方销量数据') &&
      aiJsonItem?.ai?.findings?.[2]?.riskLevel === 'gray' &&
      aiJsonItem?.ai?.findings?.[2]?.riskLevelLabel === '灰度' &&
      (aiJsonItem?.ai?.pending || []).includes('营业执照') &&
      aiJsonItem?.ai?.terms?.[0]?.term === 'AVS' &&
      aiJsonItem?.ai?.attempts === 1 &&
      aiJsonItem?.ai?.truncated === false &&
      (aiJsonItem?.ai?.quotes || []).length === 1 &&
      aiJsonHits.length >= 3 &&
      aiJsonHits.every((h) => (h.origin === 'ai' || h.origin === 'ai-direct') && h.definite === false) &&
      aiJsonQuote.length >= 1 &&
      aiJsonDirect.length === 1 &&
      aiJsonDirect[0].modeLabel === 'AI 语义判定' &&
      aiJsonDirect[0].certaintyLabel === '疑似（AI 直接识别）' &&
      aiJsonDirect[0].aiRiskLevelLabel === '高' &&
      aiJsonDirect[0].aiReason === '以返现诱导好评，属平台禁止的诱导交易行为' &&
      aiJsonDirect[0].aiSuggestion === '删除「好评返现」表述' &&
      (aiJsonDirect[0].aiPending || []).includes('活动规则截图') &&
      Boolean(aiJsonMerged) &&
      aiJsonMerged.origin === 'ai' &&
      aiJsonMerged.aiReason === '《广告法》第九条禁止使用绝对化用语' &&
      aiJsonMerged.aiRiskLevel === 'high' &&
      aiJsonMerged.aiSuggestion === '改为：本店热销' &&
      ovRows4[0][16] === 'AI 识图' &&
      String(ovRow4?.[16] || '') === '有风险（直接识别 2 处 · 灰度 1 项 · 转写 1 行）' &&
      hitRows4[0].length === 28 &&
      hitRows4[0][24] === '命中来源' &&
      hitRows4[0][25] === 'AI 判定理由' &&
      hitRows4[0][26] === 'AI 风险等级' &&
      hitRows4[0][27] === 'AI 改写建议' &&
      aiCsvRows.length >= 3 &&
      aiCsvRows.every((r) => r[24] === 'AI 转写（位置为 AI 估算）' || r[24] === 'AI 直接识别（位置为 AI 估算）') &&
      aiCsvRows.every((r) => r[8] === '疑似（AI 转写）' || r[8] === '疑似（AI 直接识别）') &&
      aiCsvDirect.length === 1 &&
      aiCsvDirect[0][25] === '以返现诱导好评，属平台禁止的诱导交易行为' &&
      aiCsvDirect[0][26] === '高' &&
      aiCsvDirect[0][27] === '删除「好评返现」表述' &&
      aiCsvRows.some((r) => r[4] === '全网最*' && r[25] === '《广告法》第九条禁止使用绝对化用语' && r[26] === '高' && r[27] === '改为：本店热销'),
    {
      aiStatus: aiJsonItem?.ai?.status,
      aiTrigger: aiJsonItem?.ai?.trigger,
      overall: aiJsonItem?.ai?.overall,
      findings: (aiJsonItem?.ai?.findings || []).map((f) => `${f.riskLevelLabel}|${f.riskTypeLabel}|${f.quote}`),
      quotes: aiJsonItem?.ai?.quotes?.length,
      jsonHits: aiJsonHits.map((h) => `${h.term}:${h.origin}:${h.definite}:${h.aiRiskLevel || ''}`),
      ovCol: ovRow4?.[16],
      csvHitHeaderLen: hitRows4[0].length,
      csvHits: aiCsvRows.map((r) => `${r[4]}|${r[8]}|${r[24]}|${r[26]}|${r[27]}`),
    },
  );
  // XLSX：第 5 个 sheet「AI 审核意见」（18 列，灰度项也列出）+ 报告信息 5 项 AI 统计
  const xlsxFile4 = await downloadFromMenu4(/Excel/, 'ai-report.xlsx');
  const wb4 = XLSX.readFile(xlsxFile4.path);
  const opinionSheet4 = wb4.Sheets['AI 审核意见'] ? XLSX.utils.sheet_to_json(wb4.Sheets['AI 审核意见'], { header: 1, defval: '' }) : [];
  const infoSheet4 = XLSX.utils.sheet_to_json(wb4.Sheets['报告信息'], { header: 1, defval: '' });
  const infoMap4 = Object.fromEntries(infoSheet4.slice(1).map((r) => [r[0], r[1]]));
  check(
    'B14.3e',
    'XLSX 含第 5 个 sheet「AI 审核意见」（18 列：overall 逐行重复 + 每条 finding 一行，灰度项也列出）；报告信息含 AI 识图图片数 / AI 识图失败 / AI 识图命中 / AI 直接识别命中 / AI 灰度提醒',
    wb4.SheetNames.includes('AI 审核意见') &&
      wb4.SheetNames.indexOf('AI 审核意见') === 3 &&
      opinionSheet4.length === 4 &&
      opinionSheet4[0].length === 18 &&
      opinionSheet4[0][2] === 'AI 结论' &&
      opinionSheet4[0][8] === '风险等级' &&
      opinionSheet4[0][17] === '高' &&
      opinionSheet4.slice(1).every((r) => r.length === 18) &&
      opinionSheet4.slice(1).some((r) => r[1] === 'ai-blank.png' && r[2] === '有风险' && r[3] === '高' && r[8] === '灰度' && r[7] === '商业建议' && r[5] === '高端品质') &&
      opinionSheet4
        .slice(1)
        .some((r) => r[1] === 'ai-blank.png' && r[8] === '高' && r[7] === '法律强制要求' && r[9] === '《广告法》第九条禁止使用绝对化用语' && r[10] === '改为：本店热销' && r[11] === '第三方销量数据' && r[12] === 'builtin-03' && Number(r[13]) === 90) &&
      infoMap4['AI 识图图片数'] === 1 &&
      infoMap4['AI 识图失败'] === 0 &&
      infoMap4['AI 识图命中'] === aiJsonHits.length &&
      infoMap4['AI 直接识别命中'] === 1 &&
      infoMap4['AI 灰度提醒'] === 1 &&
      String(infoMap4['说明']).includes('AI 仅提供疑似线索与证据'),
    {
      sheets: wb4.SheetNames,
      opinionRows: opinionSheet4.length,
      opinionHeader: opinionSheet4[0],
      aiInfo: {
        图片数: infoMap4['AI 识图图片数'],
        失败: infoMap4['AI 识图失败'],
        命中: infoMap4['AI 识图命中'],
        直接识别命中: infoMap4['AI 直接识别命中'],
        灰度提醒: infoMap4['AI 灰度提醒'],
      },
    },
  );

  /* ---- B14.4 AI 返回 401：中文鉴权提示，且 OCR 命中不丢失 ---- */
  aiMode = '401';
  await openAiDialog4();
  await page4.locator('[data-testid="ai-always-checkbox"]').check();
  await saveAiDialog4();
  const hitBuf = await makeImage4('hit');
  await upload4('ai-ocr-hit.png', hitBuf);
  const reqBefore4 = aiRequests.length;
  await page4.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone4();
  const queue4b = await readQueue4();
  const item4 = queue4b.find((q) => q.name === 'ai-ocr-hit.png');
  await selectByName4('ai-ocr-hit.png');
  await page4.waitForTimeout(350);
  const detail4Hits = await readDetail4();
  const ocrCards4 = detail4Hits.cards.filter((c) => !c.cls.includes('origin-ai'));
  await page4.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page4.waitForTimeout(400);
  const detail4Ai = await readDetail4();
  const detail4 = { ...detail4Hits, aiTabText: detail4Ai.aiTabText };
  await page4.screenshot({ path: path.join(SHOTS, '41-ai-401-error.png') });
  check(
    'B14.4',
    'AI 返回 401：不自动重试（仅 1 次请求），AI Tab 显示「AI 识图失败」+ 中文鉴权失败提示（含 401）+ 触发原因；本地 OCR 命中保留（仍为违规、命中卡片为确定），且未新增 AI 命中',
    aiRequests.length === reqBefore4 + 1 &&
      Boolean(item4) &&
      item4.cls.includes('status-violation') &&
      detail4.badge === '违规' &&
      ocrCards4.length >= 1 &&
      ocrCards4.every((c) => c.certainty === '确定') &&
      detail4.cards.every((c) => !c.cls.includes('origin-ai')) &&
      detail4.aiTabText.includes('AI 识图失败') &&
      detail4.aiTabText.includes('鉴权失败（401）') &&
      detail4.aiTabText.includes('触发原因：全部图片识图') &&
      detail4.aiTabText.includes('重试 AI 识别'),
    { requests: aiRequests.length - reqBefore4, status: item4?.cls, badge: detail4.badge, cards: detail4.cards, aiTab: detail4.aiTabText.slice(0, 220) },
  );

  /* ---- B14.5 手动「AI 复核此图」：已通过图片 → 疑似 ---- */
  aiMode = 'ok';
  await openAiDialog4();
  await page4.locator('[data-testid="ai-always-checkbox"]').uncheck();
  await saveAiDialog4();
  const passBuf = await makeImage4('pass');
  await upload4('ai-pass.png', passBuf);
  const reqBefore5 = aiRequests.length;
  await page4.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone4();
  const queue5 = await readQueue4();
  const item5a = queue5.find((q) => q.name === 'ai-pass.png');
  const requestsAfterAudit5 = aiRequests.length - reqBefore5;
  await selectByName4('ai-pass.png');
  await page4.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page4.waitForTimeout(350);
  const beforeManual = await readDetail4();
  const manualBtn = page4.locator('.detail-body .btn', { hasText: /AI 复核此图|重新 AI 识别/ }).first();
  await manualBtn.click();
  await page4.waitForFunction(
    () => {
      const items = Array.from(document.querySelectorAll('.queue-item'));
      const el = items.find((x) => (x.querySelector('.queue-name')?.textContent ?? '').trim() === 'ai-pass.png');
      return Boolean(el && el.classList.contains('status-suspected'));
    },
    null,
    { timeout: 40000, polling: 250 },
  );
  await page4.waitForTimeout(500);
  const queue5b = await readQueue4();
  const item5b = queue5b.find((q) => q.name === 'ai-pass.png');
  await page4.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page4.waitForTimeout(300);
  const detail5Hits = await readDetail4();
  await page4.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page4.waitForTimeout(300);
  const detail5Ai = await readDetail4();
  await page4.screenshot({ path: path.join(SHOTS, '42-ai-manual-review.png') });
  check(
    'B14.5',
    '手动「AI 复核此图」：已通过图片（OCR 未触发 AI）点击后识图并变为疑似，命中为 AI 转写 + AI 直接识别（含灰度提醒不生成命中）',
    Boolean(item5a) &&
      item5a.cls.includes('status-passed') &&
      requestsAfterAudit5 === 0 &&
      beforeManual.aiTabText.includes('本图未触发 AI 识图') &&
      Boolean(item5b) &&
      item5b.cls.includes('status-suspected') &&
      detail5Hits.badge === '疑似' &&
      detail5Hits.desc.includes('AI 识图疑似命中') &&
      detail5Hits.cards.some((c) => c.cls.includes('origin-ai') && c.certainty === '疑似（AI 转写）') &&
      detail5Hits.cards.some((c) => c.cls.includes('origin-ai-direct') && c.certainty === '疑似（AI 直接识别）') &&
      detail5Ai.aiTabText.includes('AI 审核意见：有风险') &&
      detail5Ai.aiTabText.includes('问题清单 · 3 项') &&
      detail5Ai.aiTabText.includes('灰度提醒 · 可保留（需补备注/举证）') &&
      aiRequests.length === reqBefore5 + 1,
    {
      beforeStatus: item5a?.cls,
      autoAiRequests: requestsAfterAudit5,
      beforeTab: beforeManual.aiTabText.slice(0, 120),
      afterStatus: item5b?.cls,
      cards: detail5Hits.cards.map((c) => `${c.term}|${c.certainty}|${c.cls.includes('origin-ai')}`),
      requests: aiRequests.length - reqBefore5,
    },
  );

  /* ---- B14.6 清除 Key 并关闭 AI 兜底：不再发请求、不报错 ---- */
  await openAiDialog4();
  await page4.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page4.waitForTimeout(150);
  await page4.locator('[data-testid="ai-key-input"]').fill('');
  await saveAiDialog4();
  const aiBtn6 = (await page4.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  const privacy6 = (await page4.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim();
  const stored6 = await page4.evaluate(() => ({
    settings: window.localStorage.getItem('tushan.ai.v1'),
    key: window.localStorage.getItem('tushan.ai.key.v1'),
  }));
  const blank2Buf = await makeImage4('blank');
  await upload4('ai-blank2.png', blank2Buf);
  const reqBefore6 = aiRequests.length;
  await page4.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAuditDone4();
  const queue6 = await readQueue4();
  const item6 = queue6.find((q) => q.name === 'ai-blank2.png');
  await selectByName4('ai-blank2.png');
  await page4.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page4.waitForTimeout(350);
  const detail6 = await readDetail4();
  const realErrors4 = errors4.filter((t) => !/Failed to load resource/.test(t));
  check(
    'B14.6',
    '清除 Key 并关闭 AI 兜底：不再发起任何 AI 请求、不报错，图片按本地 OCR 结果通过，AI Tab 提示未开启',
    aiRequests.length === reqBefore6 &&
      aiBtn6.includes('未开启') &&
      privacy6.includes('本地处理 · 图片不上传') &&
      stored6.key === null &&
      Boolean(item6) &&
      item6.cls.includes('status-passed') &&
      detail6.aiTabText.includes('AI 兜底未开启') &&
      realErrors4.length === 0,
    {
      requests: aiRequests.length - reqBefore6,
      aiBtn6,
      privacy6,
      keyStored: stored6.key,
      status: item6?.cls,
      tab: detail6.aiTabText.slice(0, 140),
      errors: realErrors4.slice(0, 3),
      ignored401Logs: errors4.filter((t) => /Failed to load resource/.test(t)).length,
    },
  );

  report.ai = {
    mockAiRequests: report.mockAiRequests.length,
    chatCompletions: aiRequests.length,
    models: modelsRequests.length,
    consoleErrors: errors4.slice(0, 6),
  };
  await ctx4.close();
} catch (error) {
  check('B14', 'AI 识图兜底（DeepSeek）', false, String(error && error.stack ? error.stack : error));
}

/* ============ 15. 粘贴上传（Ctrl+V / 粘贴按钮，全部本地合成，绝不真实出网） ============ */
try {
  const ctx5 = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page5 = await ctx5.newPage();
  page5.setDefaultTimeout(20000);
  const errors5 = [];
  page5.on('pageerror', (e) => errors5.push(`PAGEERROR ${e.message.slice(0, 160)}`));
  page5.on('console', (m) => {
    if (m.type() === 'error') errors5.push(m.text().slice(0, 160));
  });
  await page5.goto(BASE, { waitUntil: 'networkidle' });
  await page5.waitForTimeout(500);

  /** 合成真实 ClipboardEvent('paste')（携带真实 PNG 字节 / 纯文本），返回是否未被 preventDefault */
  const synthPaste5 = async (opts) => {
    const targetSel = opts.targetSel || '.empty-drop';
    return page5.evaluate(
      ({ b64, name, mime, text, sel }) => {
        const target = document.querySelector(sel) || document.body;
        const dt = new DataTransfer();
        if (b64) {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          dt.items.add(new File([bytes], name || 'image.png', { type: mime || 'image/png' }));
        }
        if (text) dt.setData('text/plain', text);
        const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
        const notPrevented = target.dispatchEvent(ev);
        return { notPrevented };
      },
      { b64: opts.b64 || '', name: opts.name || '', mime: opts.mime || '', text: opts.text || '', sel: targetSel },
    );
  };
  const makePng5 = async () => {
    const b64 = await page5.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 600;
      c.height = 600;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 600, 600);
      g.fillStyle = '#141d26';
      g.font = '800 64px "Microsoft YaHei", "PingFang SC", sans-serif';
      g.fillText('全网最低价', 60, 300);
      return c.toDataURL('image/png').split(',')[1];
    });
    return b64;
  };
  const queueNames5 = async () =>
    page5.$$eval('.queue-item', (els) => els.map((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim()));
  const toast5 = async () => {
    const el = await page5.$('.app-toast');
    return el ? (await el.innerText()).replace(/\s+/g, ' ').trim() : '';
  };
  const shot5 = async (name) => {
    await page5.screenshot({ path: path.join(SHOTS, name) });
  };

  // B15.1 空状态：粘贴按钮 + 提示文案
  const emptyUi5 = await page5.evaluate(() => ({
    hint: (document.querySelector('.empty-drop-hint')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    buttons: Array.from(document.querySelectorAll('.empty-state button')).map((b) => ({
      text: (b.textContent ?? '').replace(/\s+/g, ' ').trim(),
      title: b.getAttribute('title') || '',
      disabled: b.disabled === true,
    })),
  }));
  const pasteBtn5 = (emptyUi5.buttons || []).find((b) => b.text.includes('粘贴图片'));
  await shot5('45-paste-empty.png');
  check(
    'B15.1',
    '空状态含「粘贴图片（Ctrl+V）」按钮（title 提示 Ctrl+V）且拖拽提示文案含「Ctrl+V 粘贴截图」',
    Boolean(pasteBtn5) &&
      pasteBtn5.text.includes('Ctrl+V') &&
      pasteBtn5.title.includes('Ctrl+V') &&
      pasteBtn5.disabled === false &&
      emptyUi5.hint.includes('Ctrl+V') &&
      emptyUi5.hint.includes('粘贴截图'),
    { hint: emptyUi5.hint, pasteBtn: pasteBtn5, buttons: (emptyUi5.buttons || []).map((b) => b.text) },
  );

  // B15.2 空状态区域 Ctrl+V（真实 PNG 字节）→ 入队 + 命名 + 自动选中 + toast
  const pngB64 = await makePng5();
  await synthPaste5({ b64: pngB64, name: 'image.png', mime: 'image/png', targetSel: '.empty-drop' });
  await page5.waitForFunction(() => document.querySelectorAll('.queue-item').length === 1, null, {
    timeout: 10000,
    polling: 100,
  });
  await page5.waitForTimeout(400);
  const names5 = await queueNames5();
  const selected5 = await page5.evaluate(() => {
    const el = document.querySelector('.queue-item.selected');
    return el ? (el.querySelector('.queue-name')?.textContent ?? '').trim() : '';
  });
  const toast5a = await toast5();
  await shot5('46-paste-added.png');
  check(
    'B15.2',
    '空状态区域 Ctrl+V（合成 ClipboardEvent 带真实 PNG 字节）→ 队列 +1、名称 `粘贴图片-<MMDD-HHmmss>-1.png`、自动选中新图、toast「已粘贴添加 1 张图片」',
    names5.length === 1 &&
      /^粘贴图片-\d{4}-\d{6}-1\.png$/.test(names5[0]) &&
      selected5 === names5[0] &&
      toast5a.includes('已粘贴添加 1 张图片'),
    { names5, selected5, toast: toast5a },
  );

  // B15.3 队列底部「粘贴」按钮存在且可用
  const queuePasteBtn5 = await page5.evaluate(() => {
    const btn = document.querySelector('.queue-paste-btn');
    return btn
      ? {
          found: true,
          text: (btn.textContent ?? '').replace(/\s+/g, ' ').trim(),
          title: btn.getAttribute('title') || '',
          disabled: btn.disabled === true,
        }
      : { found: false };
  });
  check(
    'B15.3',
    '有队列时左侧队列底部有「粘贴」按钮（.queue-paste-btn，文案含「粘贴」、title 含 Ctrl+V、非审核中可用）',
    queuePasteBtn5.found === true &&
      queuePasteBtn5.text.includes('粘贴') &&
      queuePasteBtn5.title.includes('Ctrl+V') &&
      queuePasteBtn5.disabled === false,
    queuePasteBtn5,
  );

  // B15.4 搜索框粘贴纯文本：不被劫持（不 preventDefault、不新增图片）
  const searchSel = '.queue-search input';
  const beforeText5 = (await queueNames5()).length;
  await page5.locator(searchSel).click();
  const textPaste5 = await synthPaste5({ text: '纯棉T恤 舒适透气', targetSel: searchSel });
  await page5.waitForTimeout(500);
  const afterText5 = (await queueNames5()).length;
  const searchValue5 = await page5.locator(searchSel).inputValue();
  check(
    'B15.4',
    '在可编辑搜索框粘贴纯文本不被劫持：事件未被 preventDefault、队列不新增图片（粘贴内容由浏览器写入输入框）',
    textPaste5.notPrevented === true && afterText5 === beforeText5,
    { notPrevented: textPaste5.notPrevented, before: beforeText5, after: afterText5, searchValue: searchValue5 },
  );

  // B15.5 AI 设置弹窗打开时 Ctrl+V 不新增图片（不劫持弹窗内输入）
  await page5.locator('.ai-status').click();
  await page5.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
  await page5.waitForTimeout(350);
  const beforeDialog5 = (await queueNames5()).length;
  await synthPaste5({ b64: pngB64, name: 'image.png', mime: 'image/png', targetSel: '.ai-dialog' });
  await page5.waitForTimeout(500);
  const afterDialog5 = (await queueNames5()).length;
  await page5.locator('.ai-dialog .dialog-head .icon-btn').click();
  await page5.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  await page5.waitForTimeout(250);
  check(
    'B15.5',
    'AI 设置弹窗打开时 Ctrl+V 不新增图片（弹窗打开期间不劫持粘贴）',
    afterDialog5 === beforeDialog5,
    { before: beforeDialog5, after: afterDialog5 },
  );

  const realErrors5 = errors5.filter((t) => !/Failed to load resource/.test(t));
  check('B15.6', '粘贴上传过程无 pageerror / console error', realErrors5.length === 0, realErrors5.slice(0, 3));
  report.paste = { queueNames: await queueNames5(), errors: errors5.slice(0, 5) };
  await ctx5.close();
} catch (error) {
  check('B15', '粘贴上传（Ctrl+V）', false, String(error && error.stack ? error.stack : error));
}

/* ============ 16. AI 发现沉淀为规则（自优化闭环，全 mock 不出网） ============ */
try {
  const ctx6 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page6 = await ctx6.newPage();
  page6.setDefaultTimeout(20000);
  const errors6 = [];
  page6.on('pageerror', (e) => errors6.push(`PAGEERROR ${e.message.slice(0, 160)}`));
  page6.on('console', (m) => {
    if (m.type() === 'error') errors6.push(m.text().slice(0, 160));
  });
  page6.on('request', (req) => {
    const url = req.url();
    try {
      const u = new URL(url);
      if (u.hostname === 'api.deepseek.com') {
        report.mockAiRequests.push({ phase: 'sink', url, method: req.method() });
      } else if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !['data:', 'blob:', 'about:'].includes(u.protocol)) {
        report.externalRequests.push({ phase: 'sink', url });
      }
    } catch {
      /* 忽略 */
    }
  });

  // ---- mock 状态：'sink'（新建规则）/ 'variant'（补充现有规则别名）/ 'none'（空结果，不产生命中） ----
  const aiRequests6 = [];
  let quote6 = '';
  let aiMode6 = 'sink';
  await page6.route('**/chat/completions', async (route) => {
    const req = route.request();
    aiRequests6.push({ url: req.url(), method: req.method(), body: req.postData() || '' });
    let result;
    if (aiMode6 === 'none') {
      result = {
        readable: 'clear',
        overall: { conclusion: '合规', level: '无', summary: '未发现风险表述' },
        findings: [],
        pending: [],
        terms: [],
        lines: [],
        note: '',
      };
    } else if (aiMode6 === 'variant') {
      result = {
        readable: 'clear',
        overall: { conclusion: '有风险', level: '高', summary: '发现 1 项极限夸大风险' },
        findings: [
          {
            quote: quote6,
            issue: '极限夸大',
            riskLevel: '高',
            riskType: '平台审核风险',
            ruleIds: ['builtin-13'],
            box: [0, 0, 1000, 1000],
            confidence: 88,
            reason: '「抢疯了」制造虚假抢购氛围，属夸大用语',
            suggestion: '改为：热销中',
            pending: [],
          },
        ],
        pending: [],
        terms: [],
        lines: [],
        note: '',
      };
    } else {
      result = {
        readable: 'clear',
        overall: { conclusion: '红线必改', level: '红线', summary: '发现 1 项绝对化用语风险，另有 1 项灰度提醒' },
        findings: [
          {
            quote: quote6,
            issue: '绝对化用语',
            riskLevel: '红线',
            riskType: '法律强制要求',
            ruleIds: [],
            box: [0, 0, 1000, 1000],
            confidence: 92,
            reason: '《广告法》第九条禁止使用绝对化用语',
            suggestion: '改为：高强度合金',
            pending: [],
          },
          {
            quote: '高端品质',
            issue: '绝对化用语',
            riskLevel: '灰度',
            riskType: '商业建议',
            ruleIds: [],
            box: [100, 100, 300, 200],
            confidence: 60,
            reason: '主观感受词，无具体可验证事实',
            suggestion: '可保留（建议补备注说明）',
            pending: [],
          },
        ],
        pending: [],
        terms: [],
        lines: [],
        note: '',
      };
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'mock-chatcmpl-sink',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(result) } }],
      }),
    });
  });
  await page6.route('**/models', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'deepseek-flash' }] }),
    });
  });

  /** 在页面内用 canvas 生成 800×800 测试图：文案均不被内置 141 条规则命中 */
  const makeImage6 = async (kind) => {
    const b64 = await page6.evaluate((k) => {
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 800;
      const g = c.getContext('2d');
      const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 800, 800);
      g.fillStyle = '#ffffff';
      g.fillRect(44, 146, 712, 392);
      g.strokeStyle = '#e2e8f0';
      g.lineWidth = 2;
      g.strokeRect(44, 146, 712, 392);
      g.fillStyle = '#141d26';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.font = `800 76px ${FONT}`;
      if (k === 'variant') {
        g.fillText('抢疯了', 90, 270);
        g.fillText('手慢无', 90, 400);
      } else {
        g.fillText('航天级钛合金', 90, 270);
        g.fillText('终身换新', 90, 400);
      }
      return c.toDataURL('image/png').split(',')[1];
    }, kind);
    return Buffer.from(b64, 'base64');
  };
  const upload6 = async (name, buffer) => {
    await page6
      .locator('.app > input[type=file]')
      .first()
      .setInputFiles([{ name, mimeType: 'image/png', buffer }]);
    await page6.waitForFunction(
      (n) => Array.from(document.querySelectorAll('.queue-name')).some((el) => (el.textContent ?? '').trim() === n),
      name,
      { timeout: 15000 },
    );
    await page6.waitForTimeout(350);
  };
  const select6 = async (name) => {
    const idx = await page6.$$eval(
      '.queue-item',
      (els, n) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === n),
      name,
    );
    if (idx < 0) throw new Error(`队列中未找到 ${name}`);
    await page6.locator('.queue-item').nth(idx).click();
    await page6.waitForTimeout(380);
  };
  const waitAudit6 = async (timeout = 180000) => {
    await page6
      .waitForFunction(
        () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
        null,
        { timeout: 8000, polling: 100 },
      )
      .catch(() => undefined);
    await page6.waitForFunction(
      () => {
        const items = Array.from(document.querySelectorAll('.queue-item'));
        if (!items.length) return false;
        const busy = items.some(
          (el) => el.classList.contains('status-processing') || el.classList.contains('status-pending'),
        );
        const running = Array.from(document.querySelectorAll('button')).some((b) =>
          (b.textContent ?? '').includes('取消审核'),
        );
        return !busy && !running;
      },
      null,
      { timeout, polling: 300 },
    );
    await page6.waitForTimeout(600);
  };
  const waitStatus6 = async (name, cls, timeout = 45000) => {
    await page6.waitForFunction(
      ({ n, c }) => {
        const el = Array.from(document.querySelectorAll('.queue-item')).find(
          (x) => (x.querySelector('.queue-name')?.textContent ?? '').trim() === n,
        );
        return Boolean(el && el.classList.contains(c));
      },
      { n: name, c: cls },
      { timeout, polling: 250 },
    );
    await page6.waitForTimeout(500);
  };
  const queue6 = async () =>
    page6.$$eval('.queue-item', (els) =>
      els.map((el) => ({
        name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
        cls: el.className,
      })),
    );
  const toast6 = async () => {
    const el = await page6.$('.app-toast');
    return el ? (await el.innerText()).replace(/\s+/g, ' ').trim() : '';
  };
  const shot6 = async (name) => {
    await page6.screenshot({ path: path.join(SHOTS, name) });
  };
  const ruleCount6 = async () => (await page6.locator('.rules-count').innerText()).replace(/\s+/g, '');
  const storedRules6 = async () =>
    page6.evaluate(() => {
      try {
        const raw = window.localStorage.getItem('tushan.rules.v1');
        if (!raw) return { version: 0, count: 0, rules: [] };
        const parsed = JSON.parse(raw);
        const rules = Array.isArray(parsed.rules) ? parsed.rules : [];
        return { version: parsed.version, count: rules.length, rules };
      } catch {
        return { version: -1, count: 0, rules: [] };
      }
    });
  /** 读 OCR 全文 Tab 的逐行文本（拼接后即为 OCR 归一化前的原文） */
  const readOcr6 = async () => {
    await page6.locator('.detail-tab', { hasText: 'OCR 全文' }).click();
    await page6.waitForTimeout(300);
    return page6.evaluate(() => {
      const lines = Array.from(document.querySelectorAll('.ocr-text .ocr-line')).map((el) =>
        (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
      return { lines, text: lines.join('').replace(/\s+/g, '') };
    });
  };
  /** 读命中详情 Tab 的命中卡片（含「沉淀为规则」按钮文案） */
  const readHits6 = async () => {
    await page6.locator('.detail-tab', { hasText: '命中详情' }).click();
    await page6.waitForTimeout(300);
    return page6.evaluate(() => ({
      badge: (document.querySelector('.verdict-badge')?.textContent ?? '').trim(),
      desc: (document.querySelector('.verdict-desc')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      cards: Array.from(document.querySelectorAll('.hit-card')).map((el) => ({
        cls: el.className,
        term: (el.querySelector('.hit-term')?.textContent ?? '').trim(),
        certainty: (el.querySelector('.chip.certainty')?.textContent ?? '').trim(),
        quote: (el.querySelector('.hit-quote')?.textContent ?? '').trim(),
        sub: (el.querySelector('.hit-card-sub')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        advice: (el.querySelector('.hit-ai-advice')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        sink: (el.querySelector('[data-testid="hit-sink-btn"]')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      })),
    }));
  };
  /** 读「沉淀为规则」弹窗当前状态 */
  const readDialog6 = async () =>
    page6.evaluate(() => {
      const q = (sel) => document.querySelector(sel);
      const val = (sel) => {
        const el = q(sel);
        return el ? el.value : null;
      };
      const text = (sel) => (q(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
      return {
        open: Boolean(q('[data-testid="ai-rule-dialog"]')),
        quote: text('[data-testid="ai-rule-quote"]'),
        term: val('[data-testid="ai-rule-term"]'),
        mode: val('[data-testid="ai-rule-mode"]'),
        category: val('[data-testid="ai-rule-category"]'),
        severity: val('[data-testid="ai-rule-severity"]'),
        description: val('[data-testid="ai-rule-description"]'),
        aliases: val('[data-testid="ai-rule-aliases"]'),
        error: text('[data-testid="ai-rule-error"]'),
        confirmText: text('[data-testid="ai-rule-confirm"]'),
        cancelText: text('[data-testid="ai-rule-cancel"]'),
        hasTargetExisting: Boolean(q('[data-testid="ai-rule-target-existing"]')),
        hasTargetNew: Boolean(q('[data-testid="ai-rule-target-new"]')),
        existingChecked: Boolean(q('[data-testid="ai-rule-target-existing"] input')?.checked),
        newChecked: Boolean(q('[data-testid="ai-rule-target-new"] input')?.checked),
        dupText: text('[data-testid="ai-rule-dup"]'),
        bodyText: (q('[data-testid="ai-rule-dialog"]')?.innerText ?? '').replace(/\s+/g, ' ').trim(),
      };
    });
  /** 打开 AI 设置弹窗并切换「启用」开关（保留 Key） */
  const toggleAi6 = async () => {
    await page6.locator('.ai-status').click();
    await page6.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
    await page6.waitForTimeout(320);
    await page6.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
    await page6.waitForTimeout(200);
    await page6.locator('[data-testid="ai-save-btn"]').click();
    await page6.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page6.waitForTimeout(350);
  };
  const aiBtn6 = async () => (await page6.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();

  await page6.goto(BASE, { waitUntil: 'networkidle' });
  await page6.waitForTimeout(500);

  /* ---- B16.0 配置 AI（假 Key、启用、不勾「全部触发」） ---- */
  await page6.locator('.ai-status').click();
  await page6.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
  await page6.waitForTimeout(350);
  await page6.locator('[data-testid="ai-key-input"]').fill('sk-test-xxx');
  await page6.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page6.waitForTimeout(200);
  // v16：默认全量 AI 主审（always=true）。本块用例要验证「仅兜底触发（0 次 AI 请求）」语义，故显式取消勾选
  await page6.locator('[data-testid="ai-always-checkbox"]').uncheck();
  await page6.waitForTimeout(150);
  const alwaysChecked6 = await page6.locator('[data-testid="ai-always-checkbox"]').isChecked();
  await page6.locator('[data-testid="ai-save-btn"]').click();
  await page6.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  await page6.waitForTimeout(350);
  const count6a = await ruleCount6();

  /* ---- B16.1 OCR 通过（文案不被 141 条内置规则命中）→ 状态通过、无 AI 请求 ---- */
  const bufA = await makeImage6('sink');
  await upload6('sink-a.png', bufA);
  const reqBefore61 = aiRequests6.length;
  await page6.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAudit6();
  const q61 = await queue6();
  const item61 = q61.find((q) => q.name === 'sink-a.png');
  await select6('sink-a.png');
  const ocr6A = await readOcr6();
  quote6 = ocr6A.text;
  check(
    'B16.1',
    '自造文案图（「航天级钛合金 终身换新」）本地 OCR 通过：状态 passed、未命中任何内置规则、未发起任何 AI 请求（AI 已启用但「全部触发」关闭）',
    Boolean(item61) &&
      item61.cls.includes('status-passed') &&
      aiRequests6.length === reqBefore61 &&
      alwaysChecked6 === false &&
      quote6.length >= 4,
    { status: item61?.cls, aiRequests: aiRequests6.length - reqBefore61, always: alwaysChecked6, ocrLines: ocr6A.lines, quote: quote6 },
  );

  /* ---- B16.2 手动「AI 复核此图」→ 疑似；AI 页签出现「沉淀为规则」按钮（灰度项不显示）；命中卡片出现按钮 ---- */
  await page6.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page6.waitForTimeout(300);
  await page6.locator('.detail-body .btn', { hasText: /AI 复核此图|重新 AI 识别/ }).first().click();
  await waitStatus6('sink-a.png', 'status-suspected');
  const aiTab6 = await page6.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.ai-finding'));
    return {
      count: cards.length,
      sinkIds: cards.map((el) => {
        const b = el.querySelector('[data-testid^="ai-finding-sink-"]');
        return b ? b.getAttribute('data-testid') || '' : '';
      }),
      sinkTexts: cards.map((el) => (el.querySelector('.ai-finding-sink')?.textContent ?? '').replace(/\s+/g, ' ').trim()),
      sinkTitles: cards.map((el) => el.querySelector('.ai-finding-sink')?.getAttribute('title') || ''),
      grayNotes: cards.map((el) => (el.querySelector('.ai-finding-gray-note')?.textContent ?? '').trim()),
    };
  });
  const hits6a = await readHits6();
  const item62 = (await queue6()).find((q) => q.name === 'sink-a.png');
  await shot6('50-ai-sink-suspected.png');
  check(
    'B16.2',
    '手动 AI 复核：图片由通过变为疑似；AI 页签问题清单 2 项中仅非灰度项有「沉淀为规则」按钮（ai-finding-sink-0，灰度项显示「灰度提醒不生成规则」）；AI 直接识别命中卡片底部有「沉淀为规则」按钮',
    Boolean(item62) &&
      item62.cls.includes('status-suspected') &&
      aiTab6.count === 2 &&
      aiTab6.sinkIds[0] === 'ai-finding-sink-0' &&
      aiTab6.sinkIds[1] === '' &&
      aiTab6.sinkTexts[0] === '沉淀为规则' &&
      aiTab6.sinkTitles[0].includes('后续 OCR 可直接命中') &&
      aiTab6.grayNotes[1] === '灰度提醒不生成规则' &&
      hits6a.cards.length === 1 &&
      hits6a.cards[0].cls.includes('origin-ai-direct') &&
      hits6a.cards[0].sink === '沉淀为规则',
    { status: item62?.cls, aiTab: aiTab6, cards: hits6a.cards.map((c) => `${c.term}|${c.certainty}|${c.sink}`) },
  );

  /* ---- B16.3 命中卡片 → 弹窗预填（新建模式）→ 取消不落盘 ---- */
  await page6.locator('[data-testid="hit-sink-btn"]').click();
  await page6.waitForSelector('[data-testid="ai-rule-dialog"]', { timeout: 8000 });
  await page6.waitForTimeout(350);
  const dialog6a = await readDialog6();
  await shot6('51-ai-sink-dialog-new.png');
  await page6.locator('[data-testid="ai-rule-cancel"]').click();
  await page6.waitForFunction(() => !document.querySelector('[data-testid="ai-rule-dialog"]'), null, { timeout: 6000 });
  await page6.waitForTimeout(300);
  const count6AfterCancel = await ruleCount6();
  const stored6AfterCancel = await storedRules6();
  check(
    'B16.3',
    '点击命中卡片「沉淀为规则」→ 弹窗新建模式：term=AI 原文、category=极限夸大、severity=high、说明含「依据【AI 识图补充 · 红线 · 法律强制要求】」、确认按钮「加入规则库」、无目标选择；取消后不落盘（规则仍 141 条）',
    dialog6a.open &&
      dialog6a.term === quote6 &&
      dialog6a.quote.includes(quote6) &&
      dialog6a.mode === 'word' &&
      dialog6a.category === '极限夸大' &&
      dialog6a.severity === 'high' &&
      String(dialog6a.description).startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语') &&
      dialog6a.confirmText === '加入规则库' &&
      dialog6a.cancelText === '取消' &&
      dialog6a.hasTargetExisting === false &&
      dialog6a.hasTargetNew === false &&
      dialog6a.error === '' &&
      count6AfterCancel === count6a &&
      stored6AfterCancel.rules.filter((r) => r.term === quote6).length === 0,
    { dialog: dialog6a, countBefore: count6a, countAfterCancel: count6AfterCancel, stored: stored6AfterCancel.count },
  );

  /* ---- B16.4 AI 页签「沉淀为规则」→ 确认 → 规则库 +1、落 localStorage、当前图 OCR 复验命中、状态 violation ---- */
  await page6.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page6.waitForTimeout(300);
  await page6.locator('[data-testid="ai-finding-sink-0"]').click();
  await page6.waitForSelector('[data-testid="ai-rule-dialog"]', { timeout: 8000 });
  await page6.waitForTimeout(350);
  const dialog6b = await readDialog6();
  await page6.locator('[data-testid="ai-rule-confirm"]').click();
  await page6.waitForFunction(() => !document.querySelector('[data-testid="ai-rule-dialog"]'), null, { timeout: 6000 });
  await page6.waitForTimeout(700);
  const toast6b = await toast6();
  const count6b = await ruleCount6();
  const stored6b = await storedRules6();
  const newRule6 = stored6b.rules.find((r) => r.term === quote6);
  const item64 = (await queue6()).find((q) => q.name === 'sink-a.png');
  const hits6b = await readHits6();
  await shot6('52-ai-sink-rematched.png');
  check(
    'B16.4',
    '确认沉淀：规则库 141 → 142（来源 custom、enabled true、id rule- 前缀、类别极限夸大 / 级别 high）、写入 localStorage tushan.rules.v1；当前图片用已有 OCR 文本立即复验 → 新 OCR 命中吸收 ai-direct，状态由疑似升为违规；命中卡片来源 OCR（非 AI）+ 保留 AI 判定理由 / 改写建议；toast 含「OCR 文本已命中」',
    dialog6b.term === quote6 &&
      count6b === '142/142' &&
      stored6b.version === 2 &&
      stored6b.count === 142 &&
      Boolean(newRule6) &&
      newRule6.source === 'custom' &&
      newRule6.enabled === true &&
      String(newRule6.id).startsWith('rule-') &&
      newRule6.category === '极限夸大' &&
      newRule6.severity === 'high' &&
      newRule6.mode === 'word' &&
      String(newRule6.description).startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】') &&
      Boolean(item64) &&
      item64.cls.includes('status-violation') &&
      hits6b.cards.length === 1 &&
      hits6b.cards[0].term === quote6 &&
      !hits6b.cards[0].cls.includes('origin-ai') &&
      hits6b.cards[0].certainty === '确定' &&
      hits6b.cards[0].sub.includes('OCR 置信度') &&
      hits6b.cards[0].advice.includes('判定理由：《广告法》第九条禁止使用绝对化用语') &&
      hits6b.cards[0].advice.includes('改写建议：改为：高强度合金') &&
      hits6b.cards[0].sink === '' &&
      toast6b.includes(`已加入规则库「${quote6}」`) &&
      toast6b.includes('当前图片 OCR 文本已命中 +1 处') &&
      toast6b.includes('判定更新为「违规」'),
    {
      count: count6b,
      storedCount: stored6b.count,
      newRule: newRule6 ? `${newRule6.id}|${newRule6.source}|${newRule6.enabled}|${newRule6.category}|${newRule6.severity}` : null,
      status: item64?.cls,
      cards: hits6b.cards.map((c) => `${c.term}|${c.certainty}|${c.cls.includes('origin-ai')}|${c.advice}`),
      toast: toast6b,
    },
  );

  /* ---- B16.5 重复沉淀同一 finding → unchanged（不重复建规则、不重匹配） ---- */
  await page6.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page6.waitForTimeout(300);
  await page6.locator('[data-testid="ai-finding-sink-0"]').click();
  await page6.waitForSelector('[data-testid="ai-rule-dialog"]', { timeout: 8000 });
  await page6.waitForTimeout(350);
  const dialog6c = await readDialog6();
  await page6.locator('[data-testid="ai-rule-confirm"]').click();
  await page6.waitForFunction(() => !document.querySelector('[data-testid="ai-rule-dialog"]'), null, { timeout: 6000 });
  await page6.waitForTimeout(600);
  const toast6c = await toast6();
  const count6c = await ruleCount6();
  const stored6c = await storedRules6();
  const item65 = (await queue6()).find((q) => q.name === 'sink-a.png');
  check(
    'B16.5',
    '重复沉淀同一 finding：弹窗识别为「补充到现有规则」（targetRuleId=新规则，默认补充模式），确认后 unchanged —— toast「规则库已包含该表述（「…」），无需重复添加」，规则数仍 142 且不重复、图片状态不变',
    dialog6c.hasTargetExisting === true &&
      dialog6c.existingChecked === true &&
      dialog6c.confirmText === '补充到规则库' &&
      dialog6c.term === quote6 &&
      dialog6c.bodyText.includes(`补充到现有规则「${quote6}」`) &&
      toast6c.includes('规则库已包含该表述') &&
      toast6c.includes('无需重复添加') &&
      count6c === '142/142' &&
      stored6c.count === 142 &&
      stored6c.rules.filter((r) => r.term === quote6).length === 1 &&
      Boolean(item65) &&
      item65.cls.includes('status-violation'),
    { dialog: { existing: dialog6c.existingChecked, term: dialog6c.term, confirm: dialog6c.confirmText, body: dialog6c.bodyText.slice(0, 160) }, toast: toast6c, count: count6c, stored: stored6c.count },
  );

  /* ---- B16.6 关闭 AI 后再审同一张图：0 次 AI 请求，OCR 直接命中违规（证明下次无需 AI） ---- */
  await toggleAi6();
  const aiBtn66 = await aiBtn6();
  const bufA2 = await makeImage6('sink');
  await upload6('sink-a2.png', bufA2);
  const reqBefore66 = aiRequests6.length;
  await page6.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAudit6();
  const item66 = (await queue6()).find((q) => q.name === 'sink-a2.png');
  await select6('sink-a2.png');
  const hits66 = await readHits6();
  check(
    'B16.6',
    '关闭 AI 开关后再审同一文案图：0 次 AI 请求，本地 OCR 直接命中新规则 → 状态违规、命中卡片为确定命中（无需 AI 识图）',
    aiBtn66.includes('未开启') &&
      aiRequests6.length === reqBefore66 &&
      Boolean(item66) &&
      item66.cls.includes('status-violation') &&
      hits66.cards.length === 1 &&
      hits66.cards[0].term === quote6 &&
      hits66.cards[0].certainty === '确定' &&
      !hits66.cards[0].cls.includes('origin-ai') &&
      hits66.cards[0].sink === '',
    { aiBtn: aiBtn66, aiRequests: aiRequests6.length - reqBefore66, status: item66?.cls, cards: hits66.cards.map((c) => `${c.term}|${c.certainty}`) },
  );

  /* ---- B16.7 现有规则补别名路径：AI finding ruleIds 指向内置规则 builtin-13（疯抢） ---- */
  await toggleAi6(); // 重新启用 AI（保留 Key）
  const aiBtn67 = await aiBtn6();
  aiMode6 = 'none';
  const bufB = await makeImage6('variant');
  await upload6('sink-b.png', bufB);
  await page6.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAudit6();
  const item67a = (await queue6()).find((q) => q.name === 'sink-b.png');
  await select6('sink-b.png');
  const ocr6B = await readOcr6();
  quote6 = ocr6B.text;
  aiMode6 = 'variant';
  await page6.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page6.waitForTimeout(300);
  await page6.locator('.detail-body .btn', { hasText: /AI 复核此图|重新 AI 识别/ }).first().click();
  await waitStatus6('sink-b.png', 'status-suspected');
  const hits67a = await readHits6();
  check(
    'B16.7a',
    '「抢疯了 / 手慢无」文案图本地 OCR 通过（不命中内置「疯抢」）；AI 复核返回 ruleIds=[builtin-13] 的变体发现 → 命中卡片底部按钮为「完善规则（加别名）」',
    Boolean(item67a) &&
      item67a.cls.includes('status-passed') &&
      aiBtn67.includes('已开启') &&
      quote6.length >= 3 &&
      hits67a.cards.length === 1 &&
      hits67a.cards[0].cls.includes('origin-ai-direct') &&
      hits67a.cards[0].term === '疯抢' &&
      hits67a.cards[0].sink === '完善规则（加别名）',
    { status: item67a?.cls, ocrLines: ocr6B.lines, quote: quote6, cards: hits67a.cards.map((c) => `${c.term}|${c.sink}`) },
  );

  /* ---- B16.7b 弹窗默认「补充到现有规则」；切到新建 → 空 term 校验；切回 → 保存为别名 ---- */
  await page6.locator('[data-testid="hit-sink-btn"]').click();
  await page6.waitForSelector('[data-testid="ai-rule-dialog"]', { timeout: 8000 });
  await page6.waitForTimeout(350);
  const dialog67 = await readDialog6();
  await shot6('53-ai-sink-dialog-existing.png');
  await page6.locator('[data-testid="ai-rule-target-new"]').click();
  await page6.waitForTimeout(280);
  const dialog67New = await readDialog6();
  await page6.locator('[data-testid="ai-rule-term"]').fill('');
  await page6.locator('[data-testid="ai-rule-confirm"]').click();
  await page6.waitForTimeout(320);
  const dialog67Err = await readDialog6();
  await page6.locator('[data-testid="ai-rule-target-existing"]').click();
  await page6.waitForTimeout(280);
  const dialog67Back = await readDialog6();
  check(
    'B16.7b',
    '命中现有规则的发现：弹窗默认「补充到现有规则「疯抢」（添加为别名，默认）」，只显示别名输入 + 现有规则只读信息（当前别名 0 个 / 已启用），确认按钮「补充到规则库」；切到「新建一条独立规则」显示完整表单，空 term 确认报错「请填写规则词 / 话术」且弹窗不关闭；切回补充模式恢复预填',
    dialog67.hasTargetExisting === true &&
      dialog67.hasTargetNew === true &&
      dialog67.existingChecked === true &&
      dialog67.newChecked === false &&
      dialog67.term === quote6 &&
      dialog67.confirmText === '补充到规则库' &&
      dialog67.bodyText.includes('补充到现有规则「疯抢」') &&
      dialog67.bodyText.includes('当前别名 0 个') &&
      dialog67.bodyText.includes('已启用') &&
      dialog67.bodyText.includes('别名与规则词一样参与精确 / 容错匹配') &&
      dialog67.mode === null &&
      dialog67New.existingChecked === false &&
      dialog67New.newChecked === true &&
      dialog67New.mode === 'word' &&
      dialog67New.category === '极限夸大' &&
      dialog67New.severity === 'high' &&
      dialog67New.confirmText === '加入规则库' &&
      dialog67New.term === quote6 &&
      dialog67Err.open === true &&
      dialog67Err.error === '请填写规则词 / 话术' &&
      dialog67Back.existingChecked === true &&
      dialog67Back.term === quote6 &&
      dialog67Back.error === '',
    {
      existing: { checked: dialog67.existingChecked, term: dialog67.term, confirm: dialog67.confirmText, mode: dialog67.mode },
      body: dialog67.bodyText.slice(0, 220),
      newMode: { mode: dialog67New.mode, category: dialog67New.category, severity: dialog67New.severity, confirm: dialog67New.confirmText },
      err: { open: dialog67Err.open, error: dialog67Err.error },
      back: { checked: dialog67Back.existingChecked, term: dialog67Back.term },
    },
  );

  await page6.locator('[data-testid="ai-rule-confirm"]').click();
  await page6.waitForFunction(() => !document.querySelector('[data-testid="ai-rule-dialog"]'), null, { timeout: 6000 });
  await page6.waitForTimeout(700);
  const toast67 = await toast6();
  const count67 = await ruleCount6();
  const stored67 = await storedRules6();
  const rule13 = stored67.rules.find((r) => r.id === 'builtin-13');
  const item67b = (await queue6()).find((q) => q.name === 'sink-b.png');
  const hits67b = await readHits6();
  await shot6('54-ai-sink-alias-rematched.png');
  check(
    'B16.7c',
    '确认补充：规则总数不变（142），内置规则 builtin-13「疯抢」aliases 增加该变体、说明追加 AI 依据、仍为启用；当前图片 OCR 重匹配命中（origin OCR / 确定，命中词为新增别名）→ 状态违规；toast 含「已补充为规则「疯抢」的别名」与「OCR 文本已命中」',
    count67 === '142/142' &&
      stored67.count === 142 &&
      Boolean(rule13) &&
      rule13.term === '疯抢' &&
      rule13.enabled === true &&
      Array.isArray(rule13.aliases) &&
      rule13.aliases.includes(quote6) &&
      String(rule13.description).includes('依据【AI 识图补充 · 高 · 平台审核风险】极限夸大：「抢疯了」制造虚假抢购氛围，属夸大用语') &&
      Boolean(item67b) &&
      item67b.cls.includes('status-violation') &&
      hits67b.cards.length === 1 &&
      hits67b.cards[0].term === quote6 &&
      hits67b.cards[0].certainty === '确定' &&
      !hits67b.cards[0].cls.includes('origin-ai') &&
      toast67.includes('已补充为规则「疯抢」的别名') &&
      toast67.includes('当前图片 OCR 文本已命中 +1 处') &&
      toast67.includes('判定更新为「违规」'),
    {
      count: count67,
      stored: stored67.count,
      aliases: rule13?.aliases,
      desc: String(rule13?.description || '').slice(0, 140),
      status: item67b?.cls,
      cards: hits67b.cards.map((c) => `${c.term}|${c.certainty}`),
      toast: toast67,
    },
  );

  /* ---- B16.8 刷新页面后：新规则仍生效（142 条 + 两次沉淀均持久化），关 AI 再审仍直接命中 ---- */
  await page6.reload({ waitUntil: 'networkidle' });
  await page6.waitForTimeout(700);
  const count68 = await ruleCount6();
  const stored68 = await storedRules6();
  const aiBtn68a = await aiBtn6();
  if (aiBtn68a.includes('已开启')) await toggleAi6();
  const aiBtn68 = await aiBtn6();
  const bufA3 = await makeImage6('sink');
  await upload6('sink-a3.png', bufA3);
  const reqBefore68 = aiRequests6.length;
  await page6.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAudit6();
  const item68 = (await queue6()).find((q) => q.name === 'sink-a3.png');
  await select6('sink-a3.png');
  const hits68 = await readHits6();
  const stored68b = await storedRules6();
  const rule13b = stored68b.rules.find((r) => r.id === 'builtin-13');
  const newRule68 = stored68b.rules.find((r) => r.term === quote6 || r.term === ocr6A.text);
  check(
    'B16.8',
    '刷新页面后：规则库仍 142 条（新增规则 source custom + builtin-13 的别名均持久化在 tushan.rules.v1）；关闭 AI 后再审同一文案图 → 0 次 AI 请求、OCR 直接命中违规',
    count68 === '142/142' &&
      stored68.count === 142 &&
      stored68.rules.some((r) => r.term === ocr6A.text && r.source === 'custom' && r.enabled === true) &&
      Boolean(rule13b) &&
      (rule13b.aliases || []).includes(quote6) &&
      aiBtn68.includes('未开启') &&
      aiRequests6.length === reqBefore68 &&
      Boolean(item68) &&
      item68.cls.includes('status-violation') &&
      hits68.cards.length === 1 &&
      hits68.cards[0].term === ocr6A.text &&
      hits68.cards[0].certainty === '确定',
    {
      count: count68,
      stored: stored68.count,
      hasNew: stored68.rules.some((r) => r.term === ocr6A.text && r.source === 'custom'),
      aliases13: rule13b?.aliases,
      aiBtn: aiBtn68,
      aiRequests: aiRequests6.length - reqBefore68,
      status: item68?.cls,
      cards: hits68.cards.map((c) => `${c.term}|${c.certainty}`),
      newRuleTerm: newRule68?.term,
    },
  );

  const realErrors6 = errors6.filter((t) => !/Failed to load resource/.test(t));
  check('B16.9', '沉淀为规则全流程无 pageerror / console error', realErrors6.length === 0, realErrors6.slice(0, 3));
  report.ruleSink = {
    chatCompletions: aiRequests6.length,
    quoteA: ocr6A.text,
    quoteB: quote6,
    ruleCount: await ruleCount6(),
    errors: errors6.slice(0, 5),
  };
  await ctx6.close();
} catch (error) {
  check('B16', 'AI 发现沉淀为规则（自优化闭环）', false, String(error && error.stack ? error.stack : error));
}

/* ====== 17. 方案 A 试点：默认全量 AI 主审 + tokens 用量（v16，全 mock 不出网） ====== */
try {
  const ctx7 = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page7 = await ctx7.newPage();
  page7.setDefaultTimeout(20000);
  const errors7 = [];
  page7.on('pageerror', (e) => errors7.push(`PAGEERROR ${e.message.slice(0, 160)}`));
  page7.on('console', (m) => {
    if (m.type() === 'error') errors7.push(m.text().slice(0, 160));
  });
  page7.on('request', (req) => {
    const url = req.url();
    try {
      const u = new URL(url);
      if (u.hostname === 'api.deepseek.com') {
        report.mockAiRequests.push({ phase: 'always', url, method: req.method() });
      } else if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !['data:', 'blob:', 'about:'].includes(u.protocol)) {
        report.externalRequests.push({ phase: 'always', url });
      }
    } catch {
      /* 忽略 */
    }
  });

  // ---- mock：合规返回（无命中）+ usage（prompt 1234 / completion 234 / total 1468） ----
  const B17_AI_RESULT = {
    readable: 'clear',
    overall: { conclusion: '合规', level: '无', summary: '未发现违规风险，页面表述可保留' },
    findings: [],
    pending: [],
    terms: [],
    lines: [],
    note: '',
  };
  const B17_USAGE = { prompt_tokens: 1234, completion_tokens: 234, total_tokens: 1468 };
  const aiRequests7 = [];
  let b17Phase = 'always';
  await page7.route('**/chat/completions', async (route) => {
    const req = route.request();
    aiRequests7.push({ phase: b17Phase, url: req.url(), method: req.method(), body: req.postData() || '' });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'mock-chatcmpl-always',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(B17_AI_RESULT) } }],
        usage: B17_USAGE,
      }),
    });
  });
  await page7.route('**/models', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'deepseek-flash' }] }),
    });
  });

  const openAiDialog7 = async () => {
    await page7.locator('.ai-status').click();
    await page7.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
    await page7.waitForTimeout(350);
  };
  const closeAiDialog7 = async () => {
    await page7.locator('.ai-dialog .dialog-head .icon-btn').click();
    await page7.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page7.waitForTimeout(250);
  };
  const saveAiDialog7 = async () => {
    await page7.locator('[data-testid="ai-save-btn"]').click();
    await page7.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page7.waitForTimeout(350);
  };
  const stored7 = async () =>
    page7.evaluate(() => ({
      settings: window.localStorage.getItem('tushan.ai.v1'),
      key: window.localStorage.getItem('tushan.ai.key.v1'),
    }));
  /** 在页面内用 canvas 生成 800×800 的「OCR 可通过」测试图（文案不被内置 141 条规则命中） */
  const makeImage7 = async () => {
    const b64 = await page7.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 800;
      const g = c.getContext('2d');
      const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 800, 800);
      g.fillRect(44, 146, 712, 392);
      g.strokeStyle = '#e2e8f0';
      g.lineWidth = 2;
      g.strokeRect(44, 146, 712, 392);
      g.fillStyle = '#141d26';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.font = `800 68px ${FONT}`;
      g.fillText('纯棉T恤 舒适透气', 84, 270);
      g.fillText('亲肤面料 柔软耐穿', 84, 400);
      return c.toDataURL('image/png').split(',')[1];
    });
    return Buffer.from(b64, 'base64');
  };
  const upload7 = async (name, buffer) => {
    await page7.locator('.app > input[type=file]').first().setInputFiles([{ name, mimeType: 'image/png', buffer }]);
    await page7.waitForFunction(
      (n) => Array.from(document.querySelectorAll('.queue-name')).some((el) => (el.textContent ?? '').trim() === n),
      name,
      { timeout: 15000 },
    );
    await page7.waitForTimeout(350);
  };
  const select7 = async (name) => {
    const idx = await page7.$$eval(
      '.queue-item',
      (els, n) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === n),
      name,
    );
    if (idx < 0) throw new Error(`队列中未找到 ${name}`);
    await page7.locator('.queue-item').nth(idx).click();
    await page7.waitForTimeout(380);
  };
  const waitAudit7 = async (timeout = 180000) => {
    await page7
      .waitForFunction(
        () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
        null,
        { timeout: 8000, polling: 100 },
      )
      .catch(() => undefined);
    await page7.waitForFunction(
      () => {
        const items = Array.from(document.querySelectorAll('.queue-item'));
        if (!items.length) return false;
        const busy = items.some((el) => el.classList.contains('status-processing') || el.classList.contains('status-pending'));
        const running = Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核'));
        return !busy && !running;
      },
      null,
      { timeout, polling: 300 },
    );
    await page7.waitForTimeout(600);
  };
  const readQueue7 = async () =>
    page7.$$eval('.queue-item', (els) =>
      els.map((el) => ({
        name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
        status: (el.querySelector('.queue-status')?.textContent ?? '').trim(),
        cls: el.className,
      })),
    );
  const readDetail7 = async () =>
    page7.evaluate(() => ({
      badge: (document.querySelector('.verdict-badge')?.textContent ?? '').trim(),
      desc: (document.querySelector('.verdict-desc')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      aiTabText: (document.querySelector('.detail-body')?.innerText ?? '').replace(/\s+/g, ' ').trim(),
    }));
  const downloadFromMenu7 = async (labelRe, fileName) => {
    await page7.locator('.topbar .btn', { hasText: '导出' }).click();
    const item = page7.getByRole('menuitem', { name: labelRe });
    await item.waitFor({ state: 'visible', timeout: 8000 });
    const [dl] = await Promise.all([page7.waitForEvent('download', { timeout: 20000 }), item.click()]);
    const filePath = path.join(DL, fileName);
    await dl.saveAs(filePath);
    await page7.waitForTimeout(300);
    return { path: filePath, size: fs.statSync(filePath).size };
  };

  await page7.goto(BASE, { waitUntil: 'networkidle' });
  await page7.waitForTimeout(500);

  /* ---- B17.1 清空存储 → 弹窗 always 默认勾选；保存后 version 2 + always true ---- */
  await page7.evaluate(() => window.localStorage.clear());
  await page7.reload({ waitUntil: 'networkidle' });
  await page7.waitForTimeout(700);
  await openAiDialog7();
  const alwaysDefault7 = await page7.locator('[data-testid="ai-always-checkbox"]').isChecked();
  // 截图：把「所有图片都走 AI 主审」勾选项滚到可视区，确保截图能看到默认勾选状态
  await page7.locator('[data-testid="ai-always-checkbox"]').scrollIntoViewIfNeeded();
  await page7.waitForTimeout(250);
  await page7.screenshot({ path: path.join(SHOTS, '70-ai-always-settings.png') });
  await saveAiDialog7();
  const stored71 = await stored7();
  let payload71 = {};
  try {
    payload71 = JSON.parse(String(stored71.settings || '{}'));
  } catch {
    payload71 = {};
  }
  check(
    'B17.1',
    '清空 localStorage 后打开 AI 设置弹窗：ai-always-checkbox 默认勾选（默认全量 AI 主审）；保存后 tushan.ai.v1 为 version: 2 且 always: true（enabled 仍 false、载荷不含 apiKey）',
    alwaysDefault7 === true &&
      payload71.version === 2 &&
      payload71.always === true &&
      payload71.enabled === false &&
      !('apiKey' in payload71) &&
      stored71.key === null,
    { alwaysDefault7, payload71 },
  );

  /* ---- B17.2 旧版 v1 存储（always:false）刷新后：一次性迁移为 version 2 + always true ---- */
  await page7.evaluate(() => {
    window.localStorage.setItem(
      'tushan.ai.v1',
      JSON.stringify({
        version: 1,
        enabled: false,
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        detail: 'original',
        always: false,
        rememberKey: true,
      }),
    );
  });
  await page7.reload({ waitUntil: 'networkidle' });
  await page7.waitForTimeout(700);
  await openAiDialog7();
  const alwaysMigrated7 = await page7.locator('[data-testid="ai-always-checkbox"]').isChecked();
  await closeAiDialog7();
  const stored72 = await stored7();
  let payload72 = {};
  try {
    payload72 = JSON.parse(String(stored72.settings || '{}'));
  } catch {
    payload72 = {};
  }
  check(
    'B17.2',
    '预置旧版 v1 存储（version:1, always:false）刷新后：一次性迁移生效 —— 设置弹窗 always 已勾选、localStorage 回写为 version: 2 且 always: true（enabled/model/baseUrl/detail/rememberKey 保留、不含 apiKey）',
    alwaysMigrated7 === true &&
      payload72.version === 2 &&
      payload72.always === true &&
      payload72.enabled === false &&
      payload72.model === 'deepseek-flash' &&
      payload72.baseUrl === 'https://api.deepseek.com' &&
      payload72.detail === 'original' &&
      payload72.rememberKey === true &&
      !('apiKey' in payload72),
    { alwaysMigrated7, payload72 },
  );

  /* ---- B17.3 开启 AI + 假 Key + 默认全量：OCR 通过的图也走 AI 主审（恰好 1 次请求）；tokens 展示与导出 ---- */
  await openAiDialog7();
  await page7.locator('[data-testid="ai-key-input"]').fill('sk-test-qa-always');
  await page7.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page7.waitForTimeout(200);
  const alwaysOn73 = await page7.locator('[data-testid="ai-always-checkbox"]').isChecked();
  await saveAiDialog7();
  const stored73 = await stored7();
  let payload73 = {};
  try {
    payload73 = JSON.parse(String(stored73.settings || '{}'));
  } catch {
    payload73 = {};
  }
  const privacy73 = (await page7.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim();
  const privacyCls73 = (await page7.locator('.privacy-badge').getAttribute('class')) || '';
  const buf73 = await makeImage7();
  await upload7('always-pass.png', buf73);
  const reqBefore73 = aiRequests7.length;
  await page7.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAudit7();
  const item73 = (await readQueue7()).find((q) => q.name === 'always-pass.png');
  await select7('always-pass.png');
  await page7.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page7.waitForTimeout(400);
  const detail73 = await readDetail7();
  await page7.screenshot({ path: path.join(SHOTS, '71-ai-always-result.png') });
  const xlsx73 = await downloadFromMenu7(/Excel/, 'ai-always-report.xlsx');
  const wb73 = XLSX.readFile(xlsx73.path);
  const infoSheet73 = XLSX.utils.sheet_to_json(wb73.Sheets['报告信息'], { header: 1, defval: '' });
  const infoMap73 = Object.fromEntries(infoSheet73.slice(1).map((r) => [r[0], r[1]]));
  const json73 = await downloadFromMenu7(/JSON · 完整数据/, 'ai-always-report.json');
  const jsonData73 = JSON.parse(fs.readFileSync(json73.path, 'utf8'));
  const jsonItem73 = (jsonData73.items || []).find((it) => it.name === 'always-pass.png');
  check(
    'B17.3a',
    '开启 AI + 假 Key + 默认全量：OCR 正常通过的图也走 AI 主审 —— 恰好 1 次 mock /chat/completions（phase=always）、ai.status=ok、ai.trigger=always；隐私徽标改为「本地 OCR + 每张图发送至 DeepSeek AI 主审（AI 转写文本经本地规则复核）」',
    alwaysOn73 === true &&
      payload73.version === 2 &&
      payload73.always === true &&
      payload73.enabled === true &&
      stored73.key === 'sk-test-qa-always' &&
      aiRequests7.length === reqBefore73 + 1 &&
      aiRequests7[reqBefore73].phase === 'always' &&
      privacy73.includes('每张图发送至 DeepSeek AI 主审') &&
      privacyCls73.includes('ai-on') &&
      Boolean(item73) &&
      item73.cls.includes('status-passed') &&
      jsonItem73?.ai?.status === 'ok' &&
      jsonItem73?.ai?.trigger === 'always',
    {
      alwaysOn73,
      payload73,
      key: stored73.key,
      requests: aiRequests7.length - reqBefore73,
      phase: aiRequests7[reqBefore73]?.phase,
      privacy73,
      status: item73?.cls,
      aiStatus: jsonItem73?.ai?.status,
      aiTrigger: jsonItem73?.ai?.trigger,
    },
  );
  check(
    'B17.3b',
    'tokens 用量采集与展示：mock 返回 usage{prompt 1234 / completion 234 / total 1468} → AI 页签总览副标题含「用量 输入 1234 / 输出 234 tokens」；JSON ai.usage 原样透传；XLSX 报告信息含 AI 输入/输出/累计 tokens 三行（1234 / 234 / 1468）',
    detail73.aiTabText.includes('用量 输入 1234 / 输出 234 tokens') &&
      detail73.aiTabText.includes('AI 审核意见：合规') &&
      jsonItem73?.ai?.usage?.promptTokens === 1234 &&
      jsonItem73?.ai?.usage?.completionTokens === 234 &&
      jsonItem73?.ai?.usage?.totalTokens === 1468 &&
      infoMap73['AI 输入 tokens'] === 1234 &&
      infoMap73['AI 输出 tokens'] === 234 &&
      infoMap73['AI 累计 tokens'] === 1468,
    {
      aiTab: detail73.aiTabText.slice(0, 260),
      usage: jsonItem73?.ai?.usage,
      tokens: {
        输入: infoMap73['AI 输入 tokens'],
        输出: infoMap73['AI 输出 tokens'],
        累计: infoMap73['AI 累计 tokens'],
      },
    },
  );

  /* ---- B17.4 取消勾选全量（always=false）后再审同图：0 次 AI 请求（恢复仅兜底） ---- */
  await openAiDialog7();
  await page7.locator('[data-testid="ai-always-checkbox"]').uncheck();
  await page7.waitForTimeout(150);
  await saveAiDialog7();
  const stored74 = await stored7();
  let payload74 = {};
  try {
    payload74 = JSON.parse(String(stored74.settings || '{}'));
  } catch {
    payload74 = {};
  }
  const privacy74 = (await page7.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim();
  const buf74 = await makeImage7();
  await upload7('always-pass2.png', buf74);
  const reqBefore74 = aiRequests7.length;
  await page7.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await waitAudit7();
  const item74 = (await readQueue7()).find((q) => q.name === 'always-pass2.png');
  check(
    'B17.4',
    '在弹窗取消勾选「所有图片都走 AI 主审」并保存（version: 2 / always: false）后再审同一张 OCR 通过的图：0 次 AI 请求（恢复仅兜底触发），隐私徽标回到「本地 OCR · 触发兜底的图片将发送至 DeepSeek 直接识别」',
    payload74.version === 2 &&
      payload74.always === false &&
      payload74.enabled === true &&
      aiRequests7.length === reqBefore74 &&
      privacy74.includes('触发兜底的图片将发送至 DeepSeek 直接识别') &&
      Boolean(item74) &&
      item74.cls.includes('status-passed'),
    { payload74, requests: aiRequests7.length - reqBefore74, privacy74, status: item74?.cls },
  );

  /* ---- B17.5 设置弹窗文案：含「AI 主审」新文案 ---- */
  await openAiDialog7();
  const dialogText75 = (await page7.locator('.ai-body').innerText()).replace(/\s+/g, ' ').trim();
  const alwaysLabel75 = (await page7.locator('.ai-check').first().innerText()).replace(/\s+/g, ' ').trim();
  const footHint75 = (await page7.locator('.ai-foot-hint').innerText()).replace(/\s+/g, ' ').trim();
  await closeAiDialog7();
  check(
    'B17.5',
    '设置弹窗文案已同步：启用副标题含「默认每张图都走 AI 主审」、须知第 5 条含「默认全量主审 / 关闭「所有图片都走 AI 主审」后仅兜底场景或手动识图时发送」、勾选项为「所有图片都走 AI 主审（默认开启…）」、底部提示含「默认每张图都会发送至 DeepSeek 做 AI 主审（可关闭全量改回仅兜底）」',
    dialogText75.includes('默认每张图都走 AI 主审') &&
      dialogText75.includes('可在下方关闭全量，改回仅兜底触发') &&
      dialogText75.includes('默认全量主审') &&
      dialogText75.includes('关闭「所有图片都走 AI 主审」后仅兜底场景或手动识图时发送') &&
      dialogText75.includes('未开启时完全本地处理，不发起任何外部请求') &&
      alwaysLabel75.includes('所有图片都走 AI 主审') &&
      alwaysLabel75.includes('默认开启') &&
      alwaysLabel75.includes('取消则仅兜底') &&
      footHint75.includes('未开启时不会发起任何外部请求') &&
      footHint75.includes('默认每张图都会发送至 DeepSeek 做 AI 主审') &&
      footHint75.includes('可关闭全量改回仅兜底'),
    { alwaysLabel75, footHint75, dialog: dialogText75.slice(0, 300) },
  );

  const realErrors7 = errors7.filter((t) => !/Failed to load resource/.test(t));
  check(
    'B17.6',
    '默认全量 AI 主审试点流程：无 pageerror / console error，且无任何非本机外部请求（api.deepseek.com 全部被 page.route 拦截）',
    realErrors7.length === 0 && report.externalRequests.filter((r) => r.phase === 'always').length === 0,
    { errors: realErrors7.slice(0, 3), external: report.externalRequests.filter((r) => r.phase === 'always').slice(0, 3) },
  );
  report.aiAlways = {
    chatCompletions: aiRequests7.length,
    phases: aiRequests7.map((r) => r.phase),
    tokens: { prompt: 1234, completion: 234, total: 1468 },
    errors: errors7.slice(0, 5),
  };
  await ctx7.close();
} catch (error) {
  check('B17', '方案 A：默认全量 AI 主审（v16）', false, String(error && error.stack ? error.stack : error));
}

/* ================================= 收尾 ===================================== */
report.consoleErrorsAll = report.consoleErrors;
report.endedAt = new Date().toISOString();
const summary = {
  pass: results.filter((r) => r.status === 'PASS').length,
  fail: results.filter((r) => r.status === 'FAIL').length,
  info: results.filter((r) => r.status === 'INFO').length,
};
report.summary = summary;
fs.writeFileSync(path.join(QA, 'verify-result.json'), JSON.stringify(report, null, 2));
console.log('\n================ QA SUMMARY ================');
console.log(JSON.stringify(summary));
console.log('consoleErrors:', report.consoleErrors.length, report.consoleErrors.slice(0, 8));
console.log('pageErrors:', report.pageErrors.length, report.pageErrors.slice(0, 8));
console.log('externalRequests:', report.externalRequests.length, report.externalRequests.slice(0, 5));
console.log('mockAiRequests（已拦截，不出网）:', report.mockAiRequests.length, report.mockAiRequests.slice(0, 5));
console.log('failedRequests(online):', report.failedRequests.length, report.failedRequests.slice(0, 5));
console.log('badResponses(online):', report.badResponses.length, report.badResponses.slice(0, 5));
const failed = results.filter((r) => r.status === 'FAIL');
if (failed.length) {
  console.log('\nFAILED CHECKS:');
  for (const f of failed) console.log(` - [${f.id}] ${f.desc} :: ${f.detail.slice(0, 400)}`);
}
await browser.close();
console.log('DONE');
