/**
 * QA 独立端到端验证：v16 方案 A —— 默认全量 AI 主审（always=true）+ token 用量
 *   node qa/verify-ai-always.mjs
 *
 * 独立于工程师的 qa/verify.mjs（B17）与 QA 既有脚本（verify-ai / verify-paste / verify-rule-sink）：
 * 自建脚本、自造文案图、自造 AI mock 响应（含 usage）。
 * 所有 api.deepseek.com 请求由 page.route 拦截，未命中的一律 abort，绝不真实出网；
 * 仅使用假 Key（sk-test-qa-always 占位），不打印 / 不保存任何真实 Key。
 *
 * 会话 A（默认全量主审）：
 *   A1  全新存储（清 localStorage/sessionStorage）→ 弹窗 ai-always-checkbox 默认勾选、文案含「AI 主审」；
 *       保存后 tushan.ai.v1 = { version: 2, always: true }（enabled 仍 false、不含 apiKey）
 *   A2  预置旧版 v1 存储（enabled=false, always=false, version=1）刷新 → 弹窗勾选、存储回写 version 2 + always true
 *   A3  开启 AI + 假 Key + 默认全量：上传 OCR 正常通过的自造图 → 恰好 1 次 /chat/completions、
 *       trigger='always'、ai.status='ok'；AI 页签显示「用量 输入 X / 输出 Y tokens」；
 *       顶部隐私徽标为全量文案；红线 finding → ai-direct「疑似」命中、灰度 finding 不生成命中、图片仍「疑似」不升级违规
 *   A4  导出：JSON items[].ai.usage 数值正确；XLSX「报告信息」三行 tokens 数值正确
 *   A5  弹窗取消勾选 always 保存（version 2, always=false）→ 再审同图 0 次 AI 请求、徽标回退旧文案
 *   A6  AI 未开启（enabled=false，always 仍 true）→ 审核 0 次 AI 请求、徽标回本地处理
 *   A7  AI 开启但未填 Key（always=true）→ 全量触发但 ai.status='skipped'（未配置 API Key）、0 次请求
 *   A9  请求体契约：thinking disabled / max_tokens 12288 / response_format json_object / 图片 data URL / 规则库文本
 *   A10 全程无 pageerror、无非预期 console error
 *
 * 会话 B（OCR 失败优先）：
 *   A8  全量模式下 OCR 失败（tessdata 404）仍优先 trigger='ocr-failed'（不是 'always'）
 *
 * 产物：qa/verify-ai-always-result.json、qa/logs/verify-ai-always.log、qa/shots/80-*.png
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
const LOGS = path.join(QA, 'logs');
const DL = path.join(QA, 'downloads');
for (const dir of [SHOTS, LOGS, DL]) fs.mkdirSync(dir, { recursive: true });
const LOG_FILE = path.join(LOGS, 'verify-ai-always.log');
fs.writeFileSync(LOG_FILE, '');

const FAKE_KEY = 'sk-test-qa-always';
const USAGE = { prompt_tokens: 1200, completion_tokens: 180, total_tokens: 1380 };

const results = [];
const report = {
  base: BASE,
  startedAt: new Date().toISOString(),
  results,
  mockAiRequests: [],
  mockAuths: [],
  externalRequests: [],
  pageErrors: [],
  consoleErrors: [],
  screenshots: [],
  notes: [],
};

function check(id, desc, pass, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: pass ? 'PASS' : 'FAIL', detail: text });
  const line = `${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}${text ? ` :: ${text.slice(0, 340)}` : ''}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, `${line}\n`);
  return pass;
}
function info(id, desc, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: 'INFO', detail: text });
  report.notes.push({ id, desc, detail: text });
  const line = `INFO [${id}] ${desc} :: ${text.slice(0, 340)}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, `${line}\n`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------ AI mock 响应 ------------------------------ */

/** mock 返回：1 条红线 finding（应生成 ai-direct 疑似命中）+ 1 条灰度 finding（不生成命中） */
const AI_RESULT = {
  readable: 'clear',
  overall: { conclusion: '红线必改', level: '红线', summary: '发现 1 处红线风险表述' },
  findings: [
    {
      quote: '航天级钛合金',
      issue: '材质与技术命名',
      riskLevel: '红线',
      riskType: '法律强制要求',
      ruleIds: [],
      box: [100, 100, 620, 220],
      confidence: 92,
      reason: '无依据的材质命名，易被认定虚假宣传',
      suggestion: '改为：高强度合金',
      pending: ['材质检测报告'],
    },
    {
      quote: '高端品质 值得信赖',
      issue: '绝对化用语',
      riskLevel: '灰度',
      riskType: '商业建议',
      ruleIds: [],
      box: [100, 320, 700, 420],
      confidence: 70,
      reason: '建议补充依据后可保留',
      suggestion: '保留并补充说明',
      pending: [],
    },
  ],
  pending: [],
  terms: [],
  lines: [{ text: '纯棉T恤 舒适透气', box: [50, 200, 750, 300], confidence: 90, stylized: false }],
  note: '',
};

/** 纯合规响应（不应被用到的兜底 mock） */
const AI_CLEAN = {
  readable: 'clear',
  overall: { conclusion: '合规', level: '无', summary: '未发现风险表述' },
  findings: [],
  pending: [],
  terms: [],
  lines: [],
  note: '',
};

/* --------------------------------- 会话工厂 -------------------------------- */

async function openSession(browser, opts = {}) {
  const name = opts.name || 'session';
  const viewport = opts.viewport || { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });

  if (opts.seed) {
    await context.addInitScript((payload) => {
      try {
        if (payload.settings) window.localStorage.setItem('tushan.ai.v1', payload.settings);
        if (payload.localKey) window.localStorage.setItem('tushan.ai.key.v1', payload.localKey);
      } catch {
        /* ignore */
      }
    }, opts.seed);
  }

  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  const s = {
    name,
    context,
    page,
    errors: [],
    aiRequests: [],
    modelsRequests: [],
    mock: { specs: [], cursor: 0 },
  };

  page.on('pageerror', (e) => {
    const t = `PAGEERROR ${e.message}`;
    s.errors.push(t);
    report.pageErrors.push({ session: name, text: t.slice(0, 300) });
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    s.errors.push(t);
    report.consoleErrors.push({ session: name, text: t.slice(0, 300) });
  });
  page.on('request', (req) => {
    const url = req.url();
    try {
      const u = new URL(url);
      if (u.hostname === 'api.deepseek.com') {
        report.mockAiRequests.push({ session: name, url, method: req.method() });
      } else if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !['data:', 'blob:', 'about:'].includes(u.protocol)) {
        report.externalRequests.push({ session: name, url });
      }
    } catch {
      /* ignore */
    }
  });

  // 兜底：未被具体 mock 命中的 api.deepseek.com 请求一律 abort，绝不真实出网
  await page.route('https://api.deepseek.com/**', (route) => route.abort('failed').catch(() => undefined));

  s.plan = (specs) => {
    s.mock.specs = Array.isArray(specs) ? specs : [specs];
    s.mock.cursor = 0;
  };
  s.nextSpec = () => {
    const list = s.mock.specs;
    if (!list || !list.length) return { kind: 'ok', content: AI_CLEAN, usage: USAGE };
    const i = s.mock.cursor;
    s.mock.cursor = i + 1;
    return list[Math.min(i, list.length - 1)];
  };

  await page.route('**/chat/completions', async (route) => {
    const req = route.request();
    const bodyText = req.postData() || '';
    let json = {};
    try {
      json = JSON.parse(bodyText);
    } catch {
      json = {};
    }
    s.aiRequests.push({ url: req.url(), method: req.method(), headers: req.headers(), body: bodyText, json });
    report.mockAuths.push(String(req.headers()?.authorization || ''));
    const spec = s.nextSpec();
    if (spec.delayMs > 0) await sleep(spec.delayMs);
    try {
      const content = typeof spec.content === 'string' ? spec.content : JSON.stringify(spec.content ?? AI_CLEAN);
      const payload = {
        id: 'mock-chatcmpl-qa-always',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      };
      if (spec.usage !== null) payload.usage = spec.usage ?? USAGE;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
    } catch {
      /* 请求已被客户端 abort 或页面已关闭 */
    }
  });

  await page.route('**/models', async (route) => {
    s.modelsRequests.push(route.request().url());
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [{ id: 'deepseek-flash' }] }),
      });
    } catch {
      /* ignore */
    }
  });

  if (opts.blockTessdata) {
    await page.route('**/*.traineddata*', (route) =>
      route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }).catch(() => undefined),
    );
  }

  /* ------------------------------ 会话内工具 ------------------------------ */

  s.goto = async () => {
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForTimeout(450);
  };
  s.shot = async (fileName) => {
    await page.screenshot({ path: path.join(SHOTS, fileName) });
    report.screenshots.push(fileName);
  };
  s.realErrors = () => s.errors.filter((t) => !/Failed to load resource/i.test(t));
  s.privacy = async () => ({
    text: (await page.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim(),
    cls: (await page.locator('.privacy-badge').getAttribute('class')) || '',
  });
  s.topAi = async () => (await page.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  s.stored = async () =>
    page.evaluate(() => ({
      settings: window.localStorage.getItem('tushan.ai.v1'),
      localKey: window.localStorage.getItem('tushan.ai.key.v1'),
      sessionKey: window.sessionStorage.getItem('tushan.ai.key.v1'),
    }));

  /** canvas 生成 800×800 文案图（文案不被内置规则命中，OCR 可正常读出） */
  s.makeImage = async (kind = 'pass') => {
    const b64 = await page.evaluate((k) => {
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 800;
      const g = c.getContext('2d');
      const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 800, 800);
      g.fillStyle = '#141d26';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.font = `800 76px ${FONT}`;
      const LINES = {
        pass: ['纯棉T恤 舒适透气', '亲肤面料 柔软耐穿'],
        pass2: ['夏季新款短袖', '清爽透气不闷热'],
      };
      (LINES[k] || LINES.pass).forEach((line, i) => g.fillText(line, 60, 270 + i * 130));
      return c.toDataURL('image/png').split(',')[1];
    }, kind);
    return Buffer.from(b64, 'base64');
  };

  s.upload = async (fileName, buffer) => {
    await page
      .locator('.app > input[type=file]')
      .first()
      .setInputFiles([{ name: fileName, mimeType: 'image/png', buffer }]);
    await page.waitForFunction(
      (n) => Array.from(document.querySelectorAll('.queue-name')).some((el) => (el.textContent ?? '').trim() === n),
      fileName,
      { timeout: 15000 },
    );
    await page.waitForTimeout(320);
  };

  s.select = async (fileName) => {
    const idx = await page.$$eval(
      '.queue-item',
      (els, n) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === n),
      fileName,
    );
    if (idx < 0) throw new Error(`队列中未找到 ${fileName}`);
    await page.locator('.queue-item').nth(idx).click();
    await page.waitForTimeout(380);
  };

  s.waitAuditDone = async (timeout = 180000) => {
    await page
      .waitForFunction(
        () => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
        null,
        { timeout: 10000, polling: 100 },
      )
      .catch(() => undefined);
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
      { timeout, polling: 300 },
    );
    await page.waitForTimeout(600);
  };

  s.runAuditWith = async (plan) => {
    s.plan(plan);
    const before = s.aiRequests.length;
    await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
    await s.waitAuditDone();
    return s.aiRequests.slice(before);
  };

  s.readQueue = async () =>
    page.$$eval('.queue-item', (els) =>
      els.map((el) => ({
        name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
        status: (el.querySelector('.queue-status')?.textContent ?? '').trim(),
        cls: el.className,
      })),
    );

  /** 读 AI 识图页签：summary 副标题（含 tokens 用量）、面板全文、finding 列表 */
  s.readAiTab = async () => {
    await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
    await page.waitForTimeout(340);
    return page.evaluate(() => {
      const norm = (v) => (v || '').replace(/\s+/g, ' ').trim();
      return {
        sub: norm(document.querySelector('.ai-summary-sub')?.textContent),
        panel: norm(document.querySelector('.ai-panel')?.innerText),
        empty: norm(document.querySelector('.detail-body .detail-empty')?.innerText),
        findings: Array.from(document.querySelectorAll('.ai-finding')).map((el) => ({
          risk: norm(el.querySelector('.ai-finding-head .chip.risk')?.textContent),
          quote: norm(el.querySelector('.ai-finding-quote')?.textContent),
        })),
      };
    });
  };

  /** 读命中详情页签：结论徽标 + 命中卡片 */
  s.readHitsTab = async () => {
    await page.locator('.detail-tab', { hasText: '命中详情' }).click();
    await page.waitForTimeout(320);
    return page.evaluate(() => {
      const norm = (v) => (v || '').replace(/\s+/g, ' ').trim();
      return {
        badge: norm(document.querySelector('.verdict-badge')?.textContent),
        verdict: norm(document.querySelector('.verdict')?.innerText),
        cards: Array.from(document.querySelectorAll('.hit-card')).map((el) => ({
          cls: el.className,
          term: norm(el.querySelector('.hit-term')?.textContent),
          certainty: norm(el.querySelector('.chip.certainty')?.textContent),
          quote: norm(el.querySelector('.hit-quote')?.textContent),
        })),
      };
    });
  };

  s.openAiDialog = async () => {
    await page.locator('.ai-status').click();
    await page.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
    await page.waitForTimeout(360);
  };
  s.saveAiDialog = async () => {
    await page.locator('[data-testid="ai-save-btn"]').click();
    await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 8000 });
    await page.waitForTimeout(450);
  };
  s.closeAiDialog = async () => {
    await page.locator('.ai-dialog .dialog-head .icon-btn').click();
    await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page.waitForTimeout(320);
  };
  s.dialogText = async () =>
    (await page.locator('[data-testid="ai-dialog"]').innerText()).replace(/\s+/g, ' ').trim();

  s.download = async (labelRe, fileName) => {
    await page.locator('.topbar .btn', { hasText: '导出' }).click();
    const item = page.getByRole('menuitem', { name: labelRe });
    await item.waitFor({ state: 'visible', timeout: 8000 });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), item.click()]);
    const filePath = path.join(DL, fileName);
    await dl.saveAs(filePath);
    await page.waitForTimeout(280);
    return filePath;
  };
  s.exportJson = async (fileName) => {
    const p = await s.download(/JSON · 完整数据/, fileName);
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  };
  s.exportXlsx = async (fileName) => s.download(/Excel 报告/, fileName);

  return s;
}

/* --------------------------------- 启动 ------------------------------------ */
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

/* ====================== 会话 A：默认全量 AI 主审 ========================== */
try {
  const s = await openSession(browser, { name: 'A-默认全量主审' });
  const { page } = s;
  await s.goto();

  /* ---- A1 全新存储：默认勾选 + 文案 + 保存 version 2 ---- */
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(650);

  await s.openAiDialog();
  const alwaysDefault = await page.locator('[data-testid="ai-always-checkbox"]').isChecked();
  const dlgText1 = await s.dialogText();
  await page.locator('[data-testid="ai-always-checkbox"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(220);
  await s.shot('80-ai-always-default-checked.png');
  await s.saveAiDialog();
  const stored1 = await s.stored();
  let payload1 = {};
  try {
    payload1 = JSON.parse(String(stored1.settings || '{}'));
  } catch {
    payload1 = {};
  }
  check(
    'A1',
    '全新存储：ai-always-checkbox 默认勾选、弹窗文案含「AI 主审」；保存后 tushan.ai.v1 = { version: 2, always: true }（enabled 仍 false、不含 apiKey、无 key 落盘）',
    alwaysDefault === true &&
      dlgText1.includes('AI 主审') &&
      payload1.version === 2 &&
      payload1.always === true &&
      payload1.enabled === false &&
      !('apiKey' in payload1) &&
      stored1.localKey === null &&
      stored1.sessionKey === null,
    { alwaysDefault, hasMainAuditText: dlgText1.includes('AI 主审'), payload1, localKey: stored1.localKey, sessionKey: stored1.sessionKey },
  );

  /* ---- A2 预置旧版 v1 存储（always=false）→ 一次性迁移 ---- */
  await page.evaluate(() => {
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
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(650);
  await s.openAiDialog();
  const alwaysAfterMigrate = await page.locator('[data-testid="ai-always-checkbox"]').isChecked();
  await s.shot('81-ai-always-legacy-v1-migrated.png');
  await s.closeAiDialog();
  const stored2 = await s.stored();
  let payload2 = {};
  try {
    payload2 = JSON.parse(String(stored2.settings || '{}'));
  } catch {
    payload2 = {};
  }
  check(
    'A2',
    '预置旧版 v1 存储（enabled=false, always=false, version=1）刷新：弹窗 always 勾选；存储被回写 version 2 且 always=true、enabled 保留 false',
    alwaysAfterMigrate === true && payload2.version === 2 && payload2.always === true && payload2.enabled === false,
    { alwaysAfterMigrate, payload2 },
  );

  /* ---- A3 开启 AI + 假 Key + 默认全量 → 审核 OCR 通过的图 ---- */
  await s.openAiDialog();
  await page.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page.waitForTimeout(200);
  await page.locator('[data-testid="ai-key-input"]').fill(FAKE_KEY);
  await page.waitForTimeout(150);
  const alwaysBeforeSave3 = await page.locator('[data-testid="ai-always-checkbox"]').isChecked();
  await s.shot('82-ai-always-settings-enabled.png');
  await s.saveAiDialog();
  const stored3 = await s.stored();
  let payload3 = {};
  try {
    payload3 = JSON.parse(String(stored3.settings || '{}'));
  } catch {
    payload3 = {};
  }
  const passImg = await s.makeImage('pass');
  await s.upload('a3-pass.png', passImg);
  const reqs3 = await s.runAuditWith([{ kind: 'ok', content: AI_RESULT, usage: USAGE }]);
  const q3 = (await s.readQueue()).find((q) => q.name === 'a3-pass.png');
  await s.select('a3-pass.png');
  const aiTab3 = await s.readAiTab();
  await s.shot('83-ai-always-ai-tab.png');
  check(
    'A3a',
    '开启 AI + 假 Key + 默认全量：OCR 正常通过的图仍触发 AI 主审 —— 恰好 1 次 /chat/completions；AI 页签显示「触发：全部图片识图」；落盘 always=true/version=2/不含 apiKey',
    alwaysBeforeSave3 === true &&
      payload3.version === 2 &&
      payload3.always === true &&
      payload3.enabled === true &&
      !('apiKey' in payload3) &&
      reqs3.length === 1 &&
      aiTab3.panel.includes('触发：全部图片识图') &&
      stored3.localKey === FAKE_KEY,
    {
      alwaysBeforeSave3,
      payload3,
      requests: reqs3.length,
      sub: aiTab3.sub.slice(0, 220),
      localKey: stored3.localKey,
    },
  );
  check(
    'A3b',
    'AI 页签显示 tokens 用量：「用量 输入 1200 / 输出 180 tokens」（来自响应 usage，与 mock 一致）',
    aiTab3.sub.includes('用量 输入 1200 / 输出 180 tokens'),
    aiTab3.sub.slice(0, 260),
  );
  const priv3 = await s.privacy();
  check(
    'A3c',
    '顶部隐私徽标为全量文案：「本地 OCR + 每张图发送至 DeepSeek AI 主审（AI 转写文本经本地规则复核）」且带 ai-on',
    priv3.text === '本地 OCR + 每张图发送至 DeepSeek AI 主审（AI 转写文本经本地规则复核）' && priv3.cls.includes('ai-on'),
    priv3,
  );

  const hits3 = await s.readHitsTab();
  await s.shot('84-ai-always-hits.png');
  const aiCards3 = hits3.cards.filter((c) => c.cls.includes('origin-ai'));
  check(
    'A3d',
    'AI 命中仍为「疑似」不升级违规：红线 finding → 1 条 ai-direct 疑似命中卡片；灰度 finding 不生成命中（卡片数=1）；图片状态为「疑似」非「违规」',
    Boolean(q3) &&
      q3.cls.includes('status-suspected') &&
      !q3.cls.includes('status-violation') &&
      hits3.badge === '疑似' &&
      aiCards3.length === 1 &&
      aiCards3[0].certainty === '疑似（AI 直接识别）' &&
      aiCards3[0].quote.includes('航天级钛合金') &&
      !hits3.cards.some((c) => c.quote.includes('高端品质')) &&
      aiTab3.findings.some((f) => f.quote.includes('高端品质 值得信赖')),
    {
      status: q3?.cls,
      badge: hits3.badge,
      cards: hits3.cards.map((c) => `${c.term}|${c.certainty}|${c.quote}`),
      findings: aiTab3.findings,
    },
  );

  /* ---- A9 请求体契约 ---- */
  const req3 = reqs3[0];
  const body3 = req3?.json || {};
  const msgs3 = Array.isArray(body3.messages) ? body3.messages : [];
  const userParts3 = msgs3[1] && Array.isArray(msgs3[1].content) ? msgs3[1].content : [];
  const imgPart3 = userParts3.find((p) => p && p.type === 'image_url');
  const textPart3 = userParts3.find((p) => p && p.type === 'text');
  const imgUrl3 = String(imgPart3?.image_url?.url || '');
  const userText3 = String(textPart3?.text || '');
  check(
    'A9',
    '请求体契约：POST /chat/completions、Bearer 假 Key、thinking={type:disabled}、max_tokens=12288、response_format={type:json_object}、图片为 data:image/jpeg;base64、user 文本含规则库块',
    Boolean(req3) &&
      req3.url === 'https://api.deepseek.com/chat/completions' &&
      req3.method === 'POST' &&
      String(req3.headers?.authorization || '') === `Bearer ${FAKE_KEY}` &&
      body3.model === 'deepseek-flash' &&
      body3.temperature === 0 &&
      body3.max_tokens === 12288 &&
      body3.thinking?.type === 'disabled' &&
      body3.response_format?.type === 'json_object' &&
      imgUrl3.startsWith('data:image/jpeg;base64,') &&
      imgUrl3.length > 1000 &&
      userText3.includes('【本次启用的规则库') &&
      userText3.includes('builtin-'),
    {
      url: req3?.url,
      model: body3.model,
      max_tokens: body3.max_tokens,
      thinking: body3.thinking,
      rf: body3.response_format,
      imgLen: imgUrl3.length,
      rulesBlock: userText3.includes('【本次启用的规则库'),
    },
  );

  /* ---- A4 导出：JSON usage + XLSX 报告信息三行 ---- */
  const json4 = await s.exportJson('ai-always-a4.json');
  const item4 = (json4.items || [])[0] || {};
  check(
    'A4a',
    '导出 JSON：items[0].ai.usage = { promptTokens: 1200, completionTokens: 180, totalTokens: 1380 }；summary 三项 tokens 同步累加；ai.trigger=always、ai.status=ok',
    item4?.ai?.usage?.promptTokens === 1200 &&
      item4?.ai?.usage?.completionTokens === 180 &&
      item4?.ai?.usage?.totalTokens === 1380 &&
      json4.summary?.aiPromptTokens === 1200 &&
      json4.summary?.aiCompletionTokens === 180 &&
      json4.summary?.aiTotalTokens === 1380 &&
      item4?.ai?.trigger === 'always' &&
      item4?.ai?.status === 'ok',
    { usage: item4?.ai?.usage, trigger: item4?.ai?.trigger, status: item4?.ai?.status, summary: { p: json4.summary?.aiPromptTokens, c: json4.summary?.aiCompletionTokens, t: json4.summary?.aiTotalTokens } },
  );

  const xlsxPath4 = await s.exportXlsx('ai-always-a4.xlsx');
  const wb4 = XLSX.readFile(xlsxPath4);
  const infoRows4 = XLSX.utils.sheet_to_json(wb4.Sheets['报告信息'], { header: 1, defval: '' });
  const infoMap4 = Object.fromEntries(infoRows4.slice(1).map((r) => [String(r[0]), r[1]]));
  check(
    'A4b',
    '导出 XLSX「报告信息」含三行：AI 输入 tokens=1200 / AI 输出 tokens=180 / AI 累计 tokens=1380',
    infoMap4['AI 输入 tokens'] === 1200 && infoMap4['AI 输出 tokens'] === 180 && infoMap4['AI 累计 tokens'] === 1380,
    { in: infoMap4['AI 输入 tokens'], out: infoMap4['AI 输出 tokens'], total: infoMap4['AI 累计 tokens'], keys: Object.keys(infoMap4).filter((k) => k.includes('tokens')) },
  );

  /* ---- A5 取消勾选 always 保存 → 再审同图 0 次请求 + 徽标回退 ---- */
  await s.openAiDialog();
  await page.locator('[data-testid="ai-always-checkbox"]').uncheck();
  await page.waitForTimeout(180);
  await s.saveAiDialog();
  const stored5 = await s.stored();
  let payload5 = {};
  try {
    payload5 = JSON.parse(String(stored5.settings || '{}'));
  } catch {
    payload5 = {};
  }
  const reqs5 = await s.runAuditWith([{ kind: 'ok', content: AI_RESULT, usage: USAGE }]);
  const priv5 = await s.privacy();
  await s.select('a3-pass.png');
  const aiTab5 = await s.readAiTab();
  await s.shot('85-ai-always-off-fallback-only.png');
  check(
    'A5',
    '弹窗取消勾选 always 保存（version 2, always=false）后再审同图：0 次 AI 请求、AI 页签「本图未触发 AI 识图」、徽标回退旧兜底文案',
    payload5.version === 2 &&
      payload5.always === false &&
      reqs5.length === 0 &&
      priv5.text === '本地 OCR · 触发兜底的图片将发送至 DeepSeek 直接识别' &&
      aiTab5.empty.includes('本图未触发 AI 识图'),
    { payload5, requests: reqs5.length, privacy: priv5.text, empty: aiTab5.empty.slice(0, 120) },
  );

  /* ---- A6 AI 未开启（enabled=false，always 仍 true）→ 0 次请求 ---- */
  await s.openAiDialog();
  await page.locator('[data-testid="ai-always-checkbox"]').check();
  await page.waitForTimeout(160);
  await page.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page.waitForTimeout(220);
  const enabled6 = await page.locator('[data-testid="ai-enabled-switch"] input').isChecked();
  await s.saveAiDialog();
  const stored6 = await s.stored();
  let payload6 = {};
  try {
    payload6 = JSON.parse(String(stored6.settings || '{}'));
  } catch {
    payload6 = {};
  }
  const reqs6 = await s.runAuditWith([{ kind: 'ok', content: AI_RESULT, usage: USAGE }]);
  const priv6 = await s.privacy();
  check(
    'A6',
    'AI 未开启（enabled=false，always 仍 true）→ 审核任意图 0 次 AI 请求；徽标回「本地处理 · 图片不上传」',
    enabled6 === false &&
      payload6.enabled === false &&
      payload6.always === true &&
      reqs6.length === 0 &&
      priv6.text === '本地处理 · 图片不上传' &&
      !priv6.cls.includes('ai-on'),
    { enabled6, payload6, requests: reqs6.length, privacy: priv6 },
  );

  /* ---- A7 AI 开启但未填 Key（always=true）→ skipped + 0 次请求 ---- */
  await page.evaluate(() => {
    window.localStorage.setItem(
      'tushan.ai.v1',
      JSON.stringify({
        version: 2,
        enabled: true,
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        detail: 'original',
        always: true,
        rememberKey: true,
      }),
    );
    window.localStorage.removeItem('tushan.ai.key.v1');
    window.sessionStorage.removeItem('tushan.ai.key.v1');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(650);
  const top7 = await s.topAi();
  const passImg7 = await s.makeImage('pass2');
  await s.upload('a7-nokey.png', passImg7);
  const reqs7 = await s.runAuditWith([{ kind: 'ok', content: AI_RESULT, usage: USAGE }]);
  const json7 = await s.exportJson('ai-always-a7.json');
  const item7 = (json7.items || []).find((it) => it.name === 'a7-nokey.png') || {};
  await s.shot('86-ai-always-nokey-skipped.png');
  check(
    'A7',
    'AI 开启但未填 Key（always=true）：全量触发但 ai.status=skipped、trigger=always、reason=未配置 API Key，0 次请求；顶栏「待配置 Key」',
    reqs7.length === 0 &&
      item7?.ai?.status === 'skipped' &&
      item7?.ai?.trigger === 'always' &&
      item7?.ai?.reason === '未配置 API Key' &&
      top7.includes('待配置 Key'),
    { requests: reqs7.length, ai: item7?.ai, top7 },
  );

  /* ---- A10 无 console error / pageerror ---- */
  const realErrA = s.realErrors();
  check(
    'A10',
    '会话 A 全程无 pageerror、无非预期 console error',
    report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErrA.length === 0,
    { realErrors: realErrA.slice(0, 4), ignored: s.errors.length - realErrA.length },
  );

  await s.context.close();
} catch (error) {
  check('A', '会话 A（默认全量 AI 主审）执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ====================== 会话 B：全量模式下 OCR 失败优先 =================== */
try {
  const seedB = {
    settings: JSON.stringify({
      version: 2,
      enabled: true,
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      always: true,
      rememberKey: true,
    }),
    localKey: FAKE_KEY,
  };
  const s = await openSession(browser, { name: 'B-OCR失败优先', seed: seedB, blockTessdata: true });
  const { page } = s;
  await s.goto();
  const imgB = await s.makeImage('pass');
  await s.upload('b8-ocrfail.png', imgB);
  const reqsB = await s.runAuditWith([{ kind: 'ok', content: AI_CLEAN, usage: USAGE }]);
  const jsonB = await s.exportJson('ai-always-b8.json');
  const itemB = (jsonB.items || []).find((it) => it.name === 'b8-ocrfail.png') || {};
  await s.shot('87-ai-always-ocr-failed.png');
  check(
    'A8',
    '全量模式（always=true）下 OCR 失败仍优先 trigger=ocr-failed（不是 always），且仍发起 1 次 AI 请求',
    reqsB.length === 1 && itemB?.ai?.trigger === 'ocr-failed' && itemB?.ai?.status === 'ok',
    { requests: reqsB.length, ai: { status: itemB?.ai?.status, trigger: itemB?.ai?.trigger } },
  );
  const realErrB = s.realErrors();
  check(
    'B1',
    '会话 B 无 pageerror、无非预期 console error（tessdata 404 资源日志单列）',
    report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErrB.length === 0,
    { realErrors: realErrB.slice(0, 4), ignored: s.errors.length - realErrB.length },
  );
  await s.context.close();
} catch (error) {
  check('B', '会话 B（OCR 失败优先）执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ================ 会话 C：多图批量（每张图各 1 次主审 + tokens 累加） ============ */
try {
  const seedC = {
    settings: JSON.stringify({
      version: 2,
      enabled: true,
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      always: true,
      rememberKey: true,
    }),
    localKey: FAKE_KEY,
  };
  const s = await openSession(browser, { name: 'C-多图批量主审', seed: seedC });
  const { page } = s;
  await s.goto();
  const imgC1 = await s.makeImage('pass');
  const imgC2 = await s.makeImage('pass2');
  await s.upload('c1-a.png', imgC1);
  await s.upload('c1-b.png', imgC2);
  const reqsC = await s.runAuditWith([
    { kind: 'ok', content: AI_RESULT, usage: USAGE },
    { kind: 'ok', content: AI_RESULT, usage: USAGE },
  ]);
  const queueC = await s.readQueue();
  const jsonC = await s.exportJson('ai-always-c1.json');
  const itemsC = jsonC.items || [];
  await s.shot('88-ai-always-batch.png');
  check(
    'C1',
    '多图批量（2 张 OCR 均通过的图）：每张各 1 次 AI 主审（共 2 次）；两张图 ai.status=ok / trigger=always；summary 三项 tokens 累加为 2400 / 360 / 2760',
    reqsC.length === 2 &&
      itemsC.length === 2 &&
      itemsC.every((it) => it?.ai?.status === 'ok' && it?.ai?.trigger === 'always' && it?.ai?.usage?.totalTokens === 1380) &&
      jsonC.summary?.aiPromptTokens === 2400 &&
      jsonC.summary?.aiCompletionTokens === 360 &&
      jsonC.summary?.aiTotalTokens === 2760 &&
      queueC.length === 2,
    {
      requests: reqsC.length,
      items: itemsC.map((it) => `${it.name}|${it?.ai?.status}|${it?.ai?.trigger}|${it?.ai?.usage?.totalTokens}`),
      summary: { p: jsonC.summary?.aiPromptTokens, c: jsonC.summary?.aiCompletionTokens, t: jsonC.summary?.aiTotalTokens },
    },
  );
  const realErrC = s.realErrors();
  check('C2', '会话 C 无 pageerror、无非预期 console error', report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErrC.length === 0, realErrC.slice(0, 4));
  await s.context.close();
} catch (error) {
  check('C', '会话 C（多图批量主审）执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ================================= 收尾 =================================== */
report.endedAt = new Date().toISOString();
report.mockAiRequestsCount = report.mockAiRequests.length;
report.externalRequestsCount = report.externalRequests.length;

const g1 = check('G1', '零外网：除被 mock 拦截的 api.deepseek.com 外无任何外部请求', report.externalRequests.length === 0, report.externalRequests.slice(0, 5));
const g2 = check('G2', '全程无 pageerror', report.pageErrors.length === 0, report.pageErrors.slice(0, 5));
const g3 = check(
  'G3',
  '全程仅使用假 Key（sk-test-qa-always 占位）：所有被拦截请求的 Authorization 均为该假 Key，未出现任何其它 Key',
  report.mockAuths.length > 0 && report.mockAuths.every((a) => a === `Bearer ${FAKE_KEY}`),
  { count: report.mockAuths.length, distinct: Array.from(new Set(report.mockAuths)) },
);

report.summary = {
  pass: results.filter((r) => r.status === 'PASS').length,
  fail: results.filter((r) => r.status === 'FAIL').length,
  info: results.filter((r) => r.status === 'INFO').length,
};

fs.writeFileSync(path.join(QA, 'verify-ai-always-result.json'), JSON.stringify(report, null, 2));
const tail = [
  '',
  '================ QA-AI-ALWAYS SUMMARY ================',
  JSON.stringify(report.summary),
  `mockAiRequests（已拦截，不出网）: ${report.mockAiRequests.length}`,
  `externalRequests: ${report.externalRequests.length}`,
  `pageErrors: ${report.pageErrors.length}`,
  `consoleErrors: ${report.consoleErrors.length}`,
  `g1=${g1} g2=${g2} g3=${g3}`,
].join('\n');
console.log(tail);
fs.appendFileSync(LOG_FILE, `${tail}\n`);

const failed = results.filter((r) => r.status === 'FAIL');
if (failed.length) {
  const failTail = `\nFAILED (${failed.length}):\n${failed.map((f) => `- [${f.id}] ${f.desc} :: ${f.detail.slice(0, 600)}`).join('\n')}\n`;
  console.log(failTail);
  fs.appendFileSync(LOG_FILE, failTail);
}
await browser.close();
process.exit(failed.length ? 1 : 0);
