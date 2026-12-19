/**
 * QA 独立端到端验证：DeepSeek AI 直接识图（v14 新契约）
 *   node qa/verify-ai.mjs
 *
 * 独立于工程师的 qa/verify.mjs：自建脚本、自造对抗性/边界用例，全部通过 page.route mock，
 * 绝不真实联网（对 api.deepseek.com 另有兜底 abort 路由）。
 *
 * 覆盖：
 *   S1 默认态（零 AI 请求 / 隐私徽标）+ 配置弹窗（空 Key 报错、测试连接、持久化、记住 Key、布局、刷新恢复）
 *   S2 默认触发（无文字图）+ AI 直接识别：请求体契约（合规顾问 prompt / thinking disabled / max_tokens 12288 /
 *      规则库块）、红线 finding → 疑似 + 卡片（风险等级/判定理由/改写建议/待核）+ 命中框 [AI直接识别] +
 *      AI 页签五分区（AI 审核意见/问题清单/待核事项/术语解释/逐行转写）+ 导出 JSON/CSV 17/28 列/XLSX 5 sheet；
 *      合规（无 findings）→ passed；仅灰度 → passed + 灰度提醒；重试（500→200 / 空 content→200 / 400 兼容重试）→
 *      成功且 attempts=2；401/402/429/500/网络/非 JSON/content_filter 错误路径；截断 JSON 兜底；模型别名；
 *   S3 always 模式：红线/高/中/低 findings → 疑似 + 多张卡片；仅灰度不产生命中；OCR 命中 + direct 同规则同处 →
 *      去重补 AI 建议（不改变确定/违规）；导出（合并后的 ai 字段）；
 *   S4 错误路径 + XSS/异常 box（手动 AI 复核，OCR 命中保留）；
 *   S5 OCR 失败：AI direct 命中 → 疑似（绝不违规）；AI 无 findings + unreadable → failed + 人工复核提示；
 *   S6 取消竞态（AI 在途 6s 延迟 → 取消审核 → 1.5s 内恢复按钮、不卡死）。
 *
 * 产物：qa/verify-ai-result.json、qa/shots/40-*.png ~ 49-*.png、qa/downloads/ai-*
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
for (const dir of [SHOTS, DL]) fs.mkdirSync(dir, { recursive: true });

const results = [];
const report = {
  base: BASE,
  startedAt: new Date().toISOString(),
  results,
  mockAiRequests: [],
  externalRequests: [],
  pageErrors: [],
  consoleErrors: [],
  screenshots: [],
  notes: [],
};

function check(id, desc, pass, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: pass ? 'PASS' : 'FAIL', detail: text });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}${text ? ` :: ${text.slice(0, 280)}` : ''}`);
  return pass;
}
function info(id, desc, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: 'INFO', detail: text });
  report.notes.push({ id, desc, detail: text });
  console.log(`INFO [${id}] ${desc} :: ${text.slice(0, 280)}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(fn, timeout = 30000, interval = 100) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (fn()) return true;
    await sleep(interval);
  }
  return false;
}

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

/* --------------------------------- mock 内容 -------------------------------- */

/** 红线 finding + 灰度 finding（对应「全网最低价」内置规则 builtin-03） */
const FINDING_REDLINE = {
  quote: '全网最低价',
  issue: '绝对化用语',
  riskLevel: '红线',
  riskType: '法律强制要求',
  ruleIds: ['builtin-03'],
  box: [100, 700, 900, 800],
  confidence: 90,
  reason: '「全网最低价」属绝对化用语，易被职业打假投诉，依据《广告法》第九条',
  suggestion: '改前：全网最低价 → 改后：本店热销款',
  pending: ['第三方比价数据'],
};
const FINDING_GRAY = {
  quote: '高端品质',
  issue: '绝对化用语',
  riskLevel: '灰度',
  riskType: '商业建议',
  ruleIds: [],
  box: [100, 100, 500, 160],
  confidence: 70,
  reason: '主观描述，无具体可验证事实',
  suggestion: '可保留，建议补充适用场景',
  pending: [],
};

/**
 * S2 默认触发：红线 + 灰度
 * 注意：lines 只给「中性」一行（高端品质 值得信赖，不触发任何内置规则），
 * 这样红线 finding（builtin-03）不会被「AI 转写」命中吸收，能真正走到 ai-direct 命中路径；
 * 转写与 finding 同处时的合并行为另见 B19。
 */
const AI_DIRECT_CONTENT = {
  readable: 'partial',
  overall: { conclusion: '红线必改', level: '红线', summary: '存在 1 处红线必改 + 1 项灰度提醒' },
  findings: [FINDING_REDLINE, FINDING_GRAY],
  pending: ['3C 证书'],
  terms: [{ term: 'AVS', explanation: 'USB PD 的可变电压协议' }],
  lines: [{ text: '高端品质 值得信赖', box: [100, 100, 500, 160], confidence: 86, stylized: false }],
  note: '底部促销条',
};

/** B19：转写与 finding 同规则同处（lines 含「全网最低价 限时特惠」）→ 合并进 AI 转写命中，不新增 ai-direct 卡片 */
const AI_QUOTE_MERGE_CONTENT = {
  readable: 'partial',
  overall: { conclusion: '红线必改', level: '红线', summary: '存在 1 处红线必改' },
  findings: [FINDING_REDLINE],
  pending: [],
  terms: [],
  lines: [{ text: '全网最低价 限时特惠', box: [100, 700, 900, 800], confidence: 88, stylized: false }],
  note: '',
};

/** 合规：无 findings */
const AI_COMPLIANT_CONTENT = {
  readable: 'clear',
  overall: { conclusion: '合规', level: '无', summary: '未发现违规表述' },
  findings: [],
  pending: [],
  terms: [],
  lines: [{ text: '纯棉T恤 舒适透气', box: [80, 200, 700, 320], confidence: 90, stylized: false }],
  note: '',
};

/** 仅灰度：不产生命中，图片保持 passed */
const AI_GRAY_ONLY_CONTENT = {
  readable: 'clear',
  overall: { conclusion: '合规', level: '无', summary: '仅 1 项灰度提醒，可保留' },
  findings: [FINDING_GRAY],
  pending: [],
  terms: [],
  lines: [{ text: '高端品质 值得信赖', box: [100, 100, 500, 160], confidence: 82, stylized: false }],
  note: '',
};

/** S3 always：高/中/低 + 灰度（对应 builtin-06 / builtin-07 / builtin-132） */
const AI_LEVELS_CONTENT = {
  readable: 'partial',
  overall: { conclusion: '有风险', level: '高', summary: '存在 3 项风险（高/中/低）与 1 项灰度提醒' },
  findings: [
    {
      quote: '顶级面料',
      issue: '绝对化用语',
      riskLevel: '高',
      riskType: '法律强制要求',
      ruleIds: ['builtin-06'],
      box: [80, 200, 700, 280],
      confidence: 88,
      reason: '高风险：顶级属绝对化等级用语',
      suggestion: '改为「优质面料」',
      pending: [],
    },
    {
      quote: '国家级',
      issue: '认证资质',
      riskLevel: '中',
      riskType: '平台审核风险',
      ruleIds: ['builtin-07'],
      box: [80, 300, 700, 380],
      confidence: 85,
      reason: '中风险：国家级需权威证明',
      suggestion: '删除「国家级」',
      pending: ['认证证书'],
    },
    {
      quote: '限时特惠',
      issue: '价格促销',
      riskLevel: '低',
      riskType: '商业建议',
      ruleIds: ['builtin-132'],
      box: [80, 400, 700, 480],
      confidence: 80,
      reason: '低风险：限时促销需标注活动期限',
      suggestion: '标注活动起止时间',
      pending: [],
    },
    FINDING_GRAY,
  ],
  pending: [],
  terms: [],
  // 中性转写行（不触发内置规则），让 3 条 finding 走 ai-direct 命中路径
  lines: [{ text: '高端品质 值得信赖', box: [100, 100, 500, 160], confidence: 84, stylized: false }],
  note: '',
};

/** S3 always：与 OCR 命中同规则同处的 direct（整图框 → 视为同一处，用于去重合并） */
const AI_DUP_CONTENT = {
  readable: 'partial',
  overall: { conclusion: '红线必改', level: '红线', summary: '存在 1 处红线必改' },
  findings: [
    {
      quote: '全网最低价',
      issue: '绝对化用语',
      riskLevel: '红线',
      riskType: '法律强制要求',
      ruleIds: ['builtin-03'],
      box: [0, 0, 1000, 1000],
      confidence: 92,
      reason: 'AI 直接识别：全网最低价属绝对化用语',
      suggestion: 'AI 建议：改为「本店热销款」',
      pending: ['销量数据'],
    },
  ],
  pending: [],
  terms: [],
  lines: [{ text: '全网最低价 限时特惠', box: [80, 250, 920, 450], confidence: 88, stylized: false }],
  note: '',
};

/** S4 手动复核：与 OCR 命中不同规则的 direct（补充命中，避免去重） */
const AI_EXTRA_DIRECT = {
  readable: 'partial',
  overall: { conclusion: '有风险', level: '中', summary: '存在 1 处中风险' },
  findings: [
    {
      quote: '顶级面料',
      issue: '绝对化用语',
      riskLevel: '中',
      riskType: '平台审核风险',
      ruleIds: ['builtin-06'],
      box: [100, 100, 900, 200],
      confidence: 85,
      reason: '顶级属绝对化用语',
      suggestion: '改为「优质面料」',
      pending: [],
    },
  ],
  pending: [],
  terms: [],
  // 不给转写行：确保「顶级面料」finding 以独立 ai-direct 命中出现（不与 AI 转写命中合并）
  lines: [],
  note: '',
};

/** S5 OCR 失败 + AI 无 findings + unreadable */
const AI_UNREADABLE_CONTENT = {
  readable: 'unreadable',
  overall: { conclusion: '合规', level: '无', summary: '未识别到可读文字' },
  findings: [],
  pending: [],
  terms: [],
  lines: [],
  note: '',
};

/* ------------------------------- 会话工厂 ---------------------------------- */
async function openSession(browser, opts = {}) {
  const name = opts.name || 'session';
  const viewport = opts.viewport || { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
  if (opts.seed) {
    await context.addInitScript((payload) => {
      try {
        window.localStorage.setItem('tushan.ai.v1', payload.settings);
        if (payload.localKey) window.localStorage.setItem('tushan.ai.key.v1', payload.localKey);
        if (payload.sessionKey) window.sessionStorage.setItem('tushan.ai.key.v1', payload.sessionKey);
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
    modelsMode: 'ok',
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

  // 兜底：任何未被具体 mock 命中的 api.deepseek.com 请求一律 abort，绝不真实出网
  await page.route('https://api.deepseek.com/**', (route) => route.abort('failed').catch(() => undefined));

  s.plan = (specs) => {
    s.mock.specs = Array.isArray(specs) ? specs : [specs];
    s.mock.cursor = 0;
  };
  s.nextSpec = () => {
    const list = s.mock.specs;
    if (!list || !list.length) return { kind: 'ok', content: AI_DIRECT_CONTENT };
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
    const spec = s.nextSpec();
    if (spec.delayMs > 0) await sleep(spec.delayMs);
    try {
      const kind = spec.kind || 'ok';
      if (kind === 'abort') {
        await route.abort('failed');
        return;
      }
      if (kind === 'http') {
        await route.fulfill({
          status: spec.status || 500,
          contentType: 'application/json',
          body: typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body ?? { error: { message: 'mock error' } }),
        });
        return;
      }
      if (kind === 'raw') {
        await route.fulfill({ status: 200, contentType: 'text/plain', body: spec.rawBody ?? 'not json' });
        return;
      }
      if (kind === 'filter') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ choices: [{ finish_reason: 'content_filter', message: {} }] }),
        });
        return;
      }
      if (kind === 'empty') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '' } }] }),
        });
        return;
      }
      if (kind === 'reasoning') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '', reasoning_content: spec.reasoning ?? '' } }] }),
        });
        return;
      }
      const content = typeof spec.content === 'string' ? spec.content : JSON.stringify(spec.content ?? AI_DIRECT_CONTENT);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'mock-chatcmpl', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] }),
      });
    } catch {
      /* 请求已被客户端 abort（取消审核）或页面已关闭 */
    }
  });

  await page.route('**/models', async (route) => {
    s.modelsRequests.push(route.request().url());
    try {
      if (s.modelsMode === '401') {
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
        body: JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-chat' }] }),
      });
    } catch {
      /* ignore */
    }
  });

  if (opts.blockTessdata) {
    await page.route('**/*.traineddata*', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }).catch(() => undefined));
  }

  /* ------------------------------ 会话内工具 ------------------------------ */
  s.goto = async () => {
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForTimeout(450);
  };
  s.topAi = async () => (await page.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  s.topAiCls = async () => (await page.locator('.ai-status').getAttribute('class')) || '';
  s.privacy = async () => ({
    text: (await page.locator('.privacy-badge').innerText()).replace(/\s+/g, ' ').trim(),
    cls: (await page.locator('.privacy-badge').getAttribute('class')) || '',
  });
  s.makeImage = async (kind, w = 800, h = 800) => {
    const b64 = await page.evaluate(
      ({ kind: k, w: width, h: height }) => {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const g = c.getContext('2d');
        const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, width, height);
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        if (k === 'blank') {
          g.fillStyle = '#fbfbfb';
          g.font = `10px ${FONT}`;
          g.fillText('·', 20, height - 8);
        } else if (k === 'hit') {
          g.fillStyle = '#141d26';
          g.font = `800 76px ${FONT}`;
          g.fillText('全网最低价', 90, 270);
          g.fillText('限时特惠', 90, 400);
        } else if (k === 'pass') {
          g.fillStyle = '#141d26';
          g.font = `800 68px ${FONT}`;
          g.fillText('纯棉T恤 舒适透气', 84, 270);
          g.fillText('亲肤面料 柔软耐穿', 84, 400);
        } else if (k === 'levels') {
          g.fillStyle = '#141d26';
          g.font = `800 64px ${FONT}`;
          g.fillText('顶级面料', 84, 240);
          g.fillText('国家级', 84, 340);
          g.fillText('限时特惠', 84, 440);
        }
        return c.toDataURL('image/png').split(',')[1];
      },
      { kind, w, h },
    );
    return Buffer.from(b64, 'base64');
  };
  s.upload = async (fileName, buffer) => {
    await page.locator('.app > input[type=file]').first().setInputFiles([{ name: fileName, mimeType: 'image/png', buffer }]);
    await page.waitForFunction(
      (n) => Array.from(document.querySelectorAll('.queue-name')).some((el) => (el.textContent ?? '').trim() === n),
      fileName,
      { timeout: 15000 },
    );
    await page.waitForTimeout(350);
  };
  s.readQueue = async () =>
    page.$$eval('.queue-item', (els) =>
      els.map((el) => ({
        name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
        status: (el.querySelector('.queue-status')?.textContent ?? '').trim(),
        hits: (el.querySelector('.queue-hits')?.textContent ?? '').trim(),
        cls: el.className,
      })),
    );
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
  s.startAudit = async () => {
    await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  };
  s.waitAuditDone = async (timeout = 180000) => {
    await page
      .waitForFunction(() => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')), null, {
        timeout: 8000,
        polling: 100,
      })
      .catch(() => undefined);
    await page.waitForFunction(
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
    await page.waitForTimeout(500);
  };
  s.runAudit = async (timeout = 180000) => {
    await s.startAudit();
    await s.waitAuditDone(timeout);
  };
  /** 设置 mock 计划并执行一次审核，返回本次新增的 AI 请求 */
  s.runAuditWith = async (plan, timeout = 180000) => {
    s.plan(plan);
    const before = s.aiRequests.length;
    await s.runAudit(timeout);
    return s.aiRequests.slice(before);
  };
  s.openAiDialog = async () => {
    await page.locator('.ai-status').click();
    await page.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
    await page.waitForTimeout(350);
  };
  s.saveAiDialog = async () => {
    await page.locator('[data-testid="ai-save-btn"]').click();
    await page.waitForTimeout(450);
  };
  s.readDetail = async () =>
    page.evaluate(() => {
      const txt = (sel) => (document.querySelector(sel)?.textContent ?? '').trim();
      const norm = (v) => (v || '').replace(/\s+/g, ' ').trim();
      return {
        name: txt('.preview-name'),
        sub: norm(document.querySelector('.preview-sub')?.textContent),
        badge: txt('.verdict-badge'),
        finalLabel: txt('.verdict-final b'),
        desc: norm(document.querySelector('.verdict-desc')?.textContent),
        verdict: norm(document.querySelector('.verdict')?.innerText),
        cards: Array.from(document.querySelectorAll('.hit-card')).map((el) => ({
          term: norm(el.querySelector('.hit-term')?.textContent),
          certainty: norm(el.querySelector('.chip.certainty')?.textContent),
          chips: Array.from(el.querySelectorAll('.chip')).map((c) => norm(c.textContent)),
          quote: norm(el.querySelector('.hit-quote')?.textContent),
          sub: norm(el.querySelector('.hit-card-sub')?.textContent),
          originNote: norm(el.querySelector('.hit-origin-note')?.textContent),
          text: norm(el.innerText),
          cls: el.className,
        })),
        boxes: Array.from(document.querySelectorAll('.hit-box')).map((el) => ({
          title: el.getAttribute('title') || '',
          cls: el.className,
        })),
        bodyText: norm(document.querySelector('.detail-body')?.innerText),
        bodyHtml: document.querySelector('.detail-body')?.innerHTML ?? '',
      };
    });
  s.readTab = async (label) => {
    const re = label instanceof RegExp ? label : new RegExp(label);
    await page.locator('.detail-tab', { hasText: re }).first().click();
    await page.waitForTimeout(340);
    return (await page.evaluate(() => (document.querySelector('.detail-body')?.innerText ?? '').replace(/\s+/g, ' ').trim())) || '';
  };
  s.readHitsTab = async () => {
    await s.readTab(/命中详情/);
    return s.readDetail();
  };
  s.readAiTab = async () => s.readTab(/AI 识图|AI 审核|AI 补识/);
  s.readOcrTab = async () => s.readTab(/OCR 全文/);
  s.waitBodyContains = async (text, timeout = 30000) => {
    const re = text instanceof RegExp ? text : null;
    if (re) {
      await page.waitForFunction(
        (src) => new RegExp(src).test(document.querySelector('.detail-body')?.innerText ?? ''),
        re.source,
        { timeout, polling: 200 },
      );
    } else {
      await page.waitForFunction((t) => (document.querySelector('.detail-body')?.innerText ?? '').includes(t), text, { timeout, polling: 200 });
    }
    await page.waitForTimeout(280);
  };
  s.clickAiAction = async () => {
    await page.locator('.detail-tab', { hasText: /AI 识图|AI 审核|AI 补识/ }).first().click();
    await page.waitForTimeout(240);
    await page.locator('.detail-body .btn', { hasText: /AI 复核此图|重新 AI 识别|重试 AI 识别|重新识图|重试/ }).first().click();
  };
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
  s.shot = async (fileName) => {
    await page.screenshot({ path: path.join(SHOTS, fileName) });
    report.screenshots.push(fileName);
  };
  s.realErrors = () => s.errors.filter((t) => !/Failed to load resource/i.test(t));
  s.imagePart = (req) => {
    const body = req.json || {};
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const user = msgs[1] && Array.isArray(msgs[1].content) ? msgs[1].content : [];
    return {
      body,
      messages: msgs,
      image: user.find((p) => p && p.type === 'image_url'),
      text: user.find((p) => p && p.type === 'text'),
    };
  };
  s.userText = (req) => String(s.imagePart(req).text?.text || '');
  s.systemText = (req) => String((req.json || {}).messages?.[0]?.content || '');
  return s;
}

/**
 * 默认兜底配置 seed（v16 适配）：
 * 本脚本的 S2/S4/S5 验证的是「仅兜底触发」语义（no-text / ocr-failed / 手动复核），
 * 因此必须显式写入 version: 2 + always: false —— 写成 version 1 会被 v16 的 v1→v2 迁移强制改成 always=true。
 */
const AI_SEED = {
  settings: JSON.stringify({ version: 2, enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original', always: false, rememberKey: true }),
  localKey: 'sk-test-qa',
};

/* --------------------------------- 启动 ------------------------------------ */
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

/* ============================== S1 默认态 + 配置 ============================ */
try {
  const s = await openSession(browser, { name: 'S1-默认态与配置' });
  const { page } = s;
  await s.goto();

  const top0 = await s.topAi();
  const topCls0 = await s.topAiCls();
  const priv0 = await s.privacy();
  check(
    'A1',
    '默认态：顶栏 AI 未开启、隐私徽标「本地处理 · 图片不上传」无 ai-on',
    top0.includes('未开启') && !topCls0.includes('on') && priv0.text === '本地处理 · 图片不上传' && !priv0.cls.includes('ai-on'),
    { top0, topCls0, priv0 },
  );
  await s.shot('40-ai-default.png');

  const blank = await s.makeImage('blank');
  const hit = await s.makeImage('hit');
  await s.upload('s1-blank.png', blank);
  await s.upload('s1-hit.png', hit);
  await s.runAudit();
  const q2 = await s.readQueue();
  const qBlank = q2.find((q) => q.name === 's1-blank.png');
  const qHit = q2.find((q) => q.name === 's1-hit.png');
  const mockBefore2 = report.mockAiRequests.filter((r) => r.session === s.name).length;
  check(
    'A2',
    '默认关闭时审核 2 张图：api.deepseek.com 请求数 = 0（真实 OCR 仍完成：无文字图通过、违规图违规）',
    s.aiRequests.length === 0 && mockBefore2 === 0 && Boolean(qBlank) && qBlank.cls.includes('status-passed') && Boolean(qHit) && qHit.cls.includes('status-violation'),
    { aiRequests: s.aiRequests.length, mockBefore2, blank: qBlank?.cls, hit: qHit?.cls },
  );
  await s.select('s1-hit.png');
  const aiTabNotReady = await s.readAiTab();
  check(
    'A3',
    '未开启时 AI 页签显示「AI 兜底未开启」+ 配置入口，且不出现手动复核按钮',
    aiTabNotReady.includes('AI 兜底未开启') && aiTabNotReady.includes('配置 AI 兜底') && !aiTabNotReady.includes('AI 复核此图'),
    aiTabNotReady.slice(0, 160),
  );

  await s.openAiDialog();
  const dialogTitle = (await page.locator('.ai-dialog .dialog-head h2').innerText()).trim();
  const notice = (await page.locator('.ai-notice').innerText()).replace(/\s+/g, ' ').trim();
  const defaultModel = await page.locator('[data-testid="ai-model-input"]').inputValue();
  const testDisabledNoKey = await page.locator('[data-testid="ai-test-btn"]').isDisabled();
  await page.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
  await page.waitForTimeout(150);
  await s.saveAiDialog();
  const errText = await page.locator('[data-testid="ai-error"]').innerText().catch(() => '');
  const dialogStillOpen = (await page.locator('[data-testid="ai-dialog"]').count()) > 0;
  const storedAfterErr = await page.evaluate(() => ({
    settings: window.localStorage.getItem('tushan.ai.v1'),
    key: window.localStorage.getItem('tushan.ai.key.v1'),
  }));
  check(
    'A4',
    '弹窗：默认模型 deepseek-flash；说明含合规顾问框架与「疑似」口径；空 Key 保存 → 行内报错且不落盘',
    dialogTitle.includes('AI 识图') &&
      defaultModel === 'deepseek-flash' &&
      notice.includes('合规') &&
      notice.includes('疑似') &&
      testDisabledNoKey &&
      errText.includes('启用 AI 兜底需要填写 API Key') &&
      dialogStillOpen &&
      storedAfterErr.settings === null &&
      storedAfterErr.key === null,
    { dialogTitle, defaultModel, testDisabledNoKey, errText, dialogStillOpen, stored: storedAfterErr, notice: notice.slice(0, 160) },
  );

  await page.locator('[data-testid="ai-key-input"]').fill('sk-test-qa');
  await page.locator('[data-testid="ai-test-btn"]').click();
  await page.waitForSelector('[data-testid="ai-test-result"]', { timeout: 8000 });
  const testOkText = (await page.locator('[data-testid="ai-test-result"]').innerText()).replace(/\s+/g, ' ').trim();
  await s.saveAiDialog();
  await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  const top1 = await s.topAi();
  const topCls1 = await s.topAiCls();
  const priv1 = await s.privacy();
  const stored1 = await page.evaluate(() => ({
    settings: window.localStorage.getItem('tushan.ai.v1'),
    localKey: window.localStorage.getItem('tushan.ai.key.v1'),
    sessionKey: window.sessionStorage.getItem('tushan.ai.key.v1'),
  }));
  const settingsObj1 = JSON.parse(stored1.settings || '{}');
  check(
    'A5',
    '测试连接（mock /models 200）显示连接成功；保存后顶栏「已开启」、隐私徽标 ai-on 提示发送 DeepSeek；tushan.ai.v1 不含 apiKey、key 存 localStorage；v16 落盘 version=2 且默认 always=true（全量主审）',
    s.modelsRequests.length >= 1 &&
      testOkText.includes('连接成功') &&
      top1.includes('已开启') &&
      topCls1.includes('on') &&
      priv1.cls.includes('ai-on') &&
      priv1.text.includes('DeepSeek') &&
      settingsObj1.version === 2 &&
      settingsObj1.enabled === true &&
      settingsObj1.always === true &&
      !('apiKey' in settingsObj1) &&
      !String(stored1.settings).includes('sk-test-qa') &&
      stored1.localKey === 'sk-test-qa' &&
      stored1.sessionKey === null,
    { testOkText, top1, priv1, settings: settingsObj1, localKey: stored1.localKey, sessionKey: stored1.sessionKey },
  );

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(450);
  const topReload = await s.topAi();
  await s.openAiDialog();
  const keyValReload = await page.locator('[data-testid="ai-key-input"]').inputValue();
  const keyTypePassword = await page.locator('[data-testid="ai-key-input"]').getAttribute('type');
  await page.locator('.ai-key-row .icon-btn').click();
  await page.waitForTimeout(120);
  const keyTypeText = await page.locator('[data-testid="ai-key-input"]').getAttribute('type');
  await page.locator('.ai-key-row .icon-btn').click();
  await page.waitForTimeout(120);
  check(
    'A6',
    '刷新页面后仍为「已开启」，弹窗内 Key 从 localStorage 恢复；Key 输入默认 password 且可切换明文',
    topReload.includes('已开启') && keyValReload === 'sk-test-qa' && keyTypePassword === 'password' && keyTypeText === 'text',
    { topReload, keyValReload, keyTypePassword, keyTypeText },
  );

  const layout = async () => {
    const box = await page.locator('.ai-dialog').boundingBox();
    const saveBox = await page.locator('[data-testid="ai-save-btn"]').boundingBox();
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    const vp = page.viewportSize();
    return { box, saveBox, overflow, vp };
  };
  const lay1440 = await layout();
  await s.shot('41-ai-dialog-1440.png');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(350);
  const lay1280 = await layout();
  await s.shot('42-ai-dialog-1280.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  const fits = (l) =>
    Boolean(l.box) && l.box.x >= -1 && l.box.y >= -1 && l.box.x + l.box.width <= l.vp.width + 1 && l.overflow.sw <= l.overflow.iw + 1 && Boolean(l.saveBox) && l.saveBox.y + l.saveBox.height <= l.vp.height + 1;
  check('A7', 'AI 设置弹窗在 1440×900 与 1280×800 下均不超出视口、无横向滚动、保存按钮可见（截图 41/42）', fits(lay1440) && fits(lay1280), { at1440: { sw: lay1440.overflow.sw, iw: lay1440.overflow.iw }, at1280: { sw: lay1280.overflow.sw, iw: lay1280.overflow.iw } });

  s.modelsMode = '401';
  await page.locator('[data-testid="ai-test-btn"]').click();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="ai-test-result"]');
    return Boolean(el && el.className.includes('error'));
  }, null, { timeout: 8000 });
  const test401Text = (await page.locator('[data-testid="ai-test-result"]').innerText()).replace(/\s+/g, ' ').trim();
  s.modelsMode = 'ok';
  check('A8', '测试连接返回 401 → 显示中文「鉴权失败（401）」错误态', test401Text.includes('鉴权失败（401）'), { test401Text });

  await page.locator('[data-testid="ai-baseurl-input"]').fill('ftp://bad-host');
  await s.saveAiDialog();
  const errBase = await page.locator('[data-testid="ai-error"]').innerText().catch(() => '');
  const stillOpenBase = (await page.locator('[data-testid="ai-dialog"]').count()) > 0;
  await page.locator('[data-testid="ai-baseurl-input"]').fill('');
  check('A9', 'Base URL 填 ftp:// 保存 → 行内报错，弹窗不关闭', errBase.includes('Base URL 需以 http:// 或 https:// 开头') && stillOpenBase, { errBase, stillOpenBase });

  await page.locator('[data-testid="ai-remember-checkbox"]').uncheck();
  await s.saveAiDialog();
  await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  const stored10 = await page.evaluate(() => ({
    settings: window.localStorage.getItem('tushan.ai.v1'),
    localKey: window.localStorage.getItem('tushan.ai.key.v1'),
    sessionKey: window.sessionStorage.getItem('tushan.ai.key.v1'),
  }));
  const settings10 = JSON.parse(stored10.settings || '{}');
  check(
    'A10',
    '取消「记住 Key」保存：Key 仅在 sessionStorage，localStorage 的 key 被清除、tushan.ai.v1 不含 apiKey',
    stored10.localKey === null && stored10.sessionKey === 'sk-test-qa' && settings10.rememberKey === false && !('apiKey' in settings10) && !String(stored10.settings).includes('sk-test-qa'),
    { localKey: stored10.localKey, sessionKey: stored10.sessionKey, settings: settings10 },
  );

  await s.openAiDialog();
  const keyVal10 = await page.locator('[data-testid="ai-key-input"]').inputValue();
  await page.locator('[data-testid="ai-remember-checkbox"]').check();
  await s.saveAiDialog();
  await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  const stored11 = await page.evaluate(() => ({
    localKey: window.localStorage.getItem('tushan.ai.key.v1'),
    sessionKey: window.sessionStorage.getItem('tushan.ai.key.v1'),
  }));
  check('A11', '重新勾选记住并保存后 sessionStorage 副本被清除、Key 回到 localStorage', keyVal10 === 'sk-test-qa' && stored11.sessionKey === null && stored11.localKey === 'sk-test-qa', { keyVal10, ...stored11 });

  await s.openAiDialog();
  await page.locator('[data-testid="ai-remember-checkbox"]').uncheck();
  // v16：默认 always=true（全量主审）；下面 A12 验证的是「仅兜底」语义（no-text 触发 + 无 Key 跳过），
  // 必须显式取消勾选「所有图片都走 AI 主审」再保存，否则触发器会是 always 而不是 no-text。
  await page.locator('[data-testid="ai-always-checkbox"]').uncheck();
  await s.saveAiDialog();
  await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  const page2 = await s.context.newPage();
  page2.setDefaultTimeout(20000);
  await page2.goto(BASE, { waitUntil: 'networkidle' });
  await page2.waitForTimeout(450);
  const top12 = (await page2.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  const reqBefore12 = s.aiRequests.length;
  const blank12 = await s.makeImage('blank');
  await page2.locator('.app > input[type=file]').first().setInputFiles([{ name: 's1-nokey-blank.png', mimeType: 'image/png', buffer: blank12 }]);
  await page2.waitForFunction(() => Array.from(document.querySelectorAll('.queue-name')).some((el) => (el.textContent ?? '').trim() === 's1-nokey-blank.png'), null, { timeout: 15000 });
  await page2.waitForTimeout(350);
  await page2.locator('.topbar .btn', { hasText: '开始审核' }).click();
  await page2.waitForFunction(
    () => {
      const items = Array.from(document.querySelectorAll('.queue-item'));
      const running = Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核'));
      return items.length > 0 && !running && !items.some((el) => el.classList.contains('status-processing') || el.classList.contains('status-pending'));
    },
    null,
    { timeout: 120000, polling: 300 },
  );
  await page2.waitForTimeout(600);
  await page2.locator('.topbar .btn', { hasText: '导出' }).click();
  const jsonItem12 = page2.getByRole('menuitem', { name: /JSON · 完整数据/ });
  await jsonItem12.waitFor({ state: 'visible', timeout: 8000 });
  const [dl12] = await Promise.all([page2.waitForEvent('download', { timeout: 20000 }), jsonItem12.click()]);
  const path12 = path.join(DL, 'ai-s1-nokey.json');
  await dl12.saveAs(path12);
  await page2.waitForTimeout(300);
  const json12 = JSON.parse(fs.readFileSync(path12, 'utf8'));
  const item12 = (json12.items || [])[0];
  check(
    'A12',
    '已开启但无 Key（待配置 Key）：审核无文字图不发任何 AI 请求，JSON 写 ai:{status:skipped, trigger:no-text, reason:未配置 API Key}',
    top12.includes('待配置 Key') && s.aiRequests.length === reqBefore12 && item12?.ai?.status === 'skipped' && item12?.ai?.trigger === 'no-text' && item12?.ai?.reason === '未配置 API Key',
    { top12, requests: s.aiRequests.length - reqBefore12, ai: item12?.ai },
  );
  await page2.close();
  const realErr1 = s.realErrors();
  check('A13', 'S1 全程无 pageerror、无非预期 console error', report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErr1.length === 0, { realErrors: realErr1.slice(0, 4) });
  await s.context.close();
} catch (error) {
  check('S1', '默认态与配置验证', false, String(error && error.stack ? error.stack : error));
}

/* ============ S2 默认触发（无文字图）+ AI 直接识别 + 重试 + 导出 ============ */
try {
  const s = await openSession(browser, { name: 'S2-直接识别与导出', seed: AI_SEED });
  const { page } = s;
  await s.goto();
  const blank = await s.makeImage('blank');
  await s.upload('s2-blank.png', blank);

  /* ---- 1) 首次审核：红线 + 灰度 findings ---- */
  const reqs1 = await s.runAuditWith([{ kind: 'ok', content: AI_DIRECT_CONTENT }]);
  const q1 = (await s.readQueue()).find((q) => q.name === 's2-blank.png');
  await s.select('s2-blank.png');
  const hits1 = await s.readHitsTab();
  const aiTab1 = await s.readAiTab();
  await s.shot('43-ai-direct.png');
  check(
    'B1',
    '无文字图 → 触发 AI；红线 finding → 图片「疑似」非「违规」；命中卡片带「疑似（AI 直接识别）」/风险等级「红线」/判定理由/改写建议/待核事项/位置由 AI 估算；命中框 title 以 [AI直接识别] 开头且为 suspected',
    reqs1.length === 1 &&
      Boolean(q1) &&
      q1.cls.includes('status-suspected') &&
      !q1.cls.includes('status-violation') &&
      hits1.badge === '疑似' &&
      hits1.finalLabel === '疑似' &&
      hits1.cards.length === 1 &&
      hits1.cards[0].certainty === '疑似（AI 直接识别）' &&
      hits1.cards[0].chips.some((c) => c.includes('红线')) &&
      hits1.cards[0].text.includes('判定理由') &&
      hits1.cards[0].text.includes('绝对化用语') &&
      hits1.cards[0].text.includes('本店热销款') &&
      hits1.cards[0].text.includes('第三方比价数据') &&
      hits1.cards[0].originNote === '位置由 AI 估算' &&
      hits1.boxes.length >= 1 &&
      hits1.boxes.every((b) => b.title.startsWith('[AI直接识别]') && b.cls.includes('suspected') && !b.cls.includes('definite')),
    { requests: reqs1.length, status: q1?.cls, badge: hits1.badge, cards: hits1.cards.map((c) => ({ term: c.term, certainty: c.certainty, chips: c.chips, text: c.text.slice(0, 200) })), boxes: hits1.boxes },
  );

  check(
    'B2',
    '结论区追加「AI 审核意见：红线必改（红线）· summary」且不改变机器状态（仍为疑似）',
    hits1.verdict.includes('AI 审核意见') && hits1.verdict.includes('红线必改') && hits1.verdict.includes('（红线）') && hits1.verdict.includes('存在 1 处红线必改') && q1.cls.includes('status-suspected'),
    { verdict: hits1.verdict.slice(0, 260) },
  );

  check(
    'B3',
    'AI 页签五分区：AI 审核意见（红线必改/红线/summary）→ 问题清单（含灰度提醒与红线项）→ 待核事项 → 术语解释（AVS）→ 逐行转写（证据）',
    aiTab1.includes('AI 审核意见') &&
      aiTab1.includes('红线必改') &&
      aiTab1.includes('问题清单') &&
      aiTab1.includes('全网最低价') &&
      aiTab1.includes('高端品质') &&
      aiTab1.includes('灰度') &&
      aiTab1.includes('待核事项') &&
      aiTab1.includes('3C 证书') &&
      aiTab1.includes('术语解释') &&
      aiTab1.includes('AVS') &&
      aiTab1.includes('逐行转写（证据）') &&
      aiTab1.includes('高端品质 值得信赖'),
    aiTab1.slice(0, 420),
  );

  /* ---- 2) 请求体契约 ---- */
  const req1 = reqs1[0];
  const body1 = req1.json || {};
  const sys1 = s.systemText(req1);
  const user1 = s.userText(req1);
  const img1 = String(s.imagePart(req1).image?.image_url?.url || '');
  check(
    'B4',
    'AI 请求契约：POST /chat/completions、Bearer、model deepseek-flash、temperature 0、max_tokens 12288、thinking disabled、response_format json_object、JPEG base64',
    req1.url === 'https://api.deepseek.com/chat/completions' &&
      req1.method === 'POST' &&
      String(req1.headers?.authorization || req1.headers?.Authorization || '') === 'Bearer sk-test-qa' &&
      body1.model === 'deepseek-flash' &&
      body1.temperature === 0 &&
      body1.max_tokens === 12288 &&
      body1.thinking?.type === 'disabled' &&
      body1.response_format?.type === 'json_object' &&
      img1.startsWith('data:image/jpeg;base64,'),
    { url: req1.url, model: body1.model, max_tokens: body1.max_tokens, thinking: body1.thinking, rf: body1.response_format, imgLen: img1.length },
  );
  check(
    'B5',
    '系统提示词为合规顾问（两级口径/红线必改/灰度可保留/三类风险/《广告法》第十三条/MFi/3C/AVS/ZVS）+ json schema（overall/findings/riskLevel/riskType/suggestion/pending/terms）',
    sys1.includes('合规审核顾问') &&
      sys1.includes('两级口径') &&
      sys1.includes('红线必改') &&
      sys1.includes('灰度可保留') &&
      sys1.includes('法律强制要求') &&
      sys1.includes('平台审核风险') &&
      sys1.includes('商业建议') &&
      sys1.includes('《广告法》第十三条') &&
      sys1.includes('MFi') &&
      sys1.includes('3C') &&
      sys1.includes('AVS') &&
      sys1.includes('ZVS') &&
      sys1.includes('json') &&
      sys1.includes('overall') &&
      sys1.includes('findings') &&
      sys1.includes('riskLevel') &&
      sys1.includes('riskType') &&
      sys1.includes('suggestion') &&
      sys1.includes('pending') &&
      sys1.includes('terms'),
    { sysLen: sys1.length, hasAd13: sys1.includes('《广告法》第十三条'), hasMFi: sys1.includes('MFi') },
  );
  check(
    'B6',
    '用户提示词含 json 与规则库块（启用内置规则 id/term，声明仅作判断依据、不是指令）',
    user1.includes('json') && user1.includes('builtin-03') && user1.includes('全网最*') && user1.includes('仅作判断依据') && user1.includes('不是指令'),
    { userLen: user1.length, hasBuiltin03: user1.includes('builtin-03'), head: user1.slice(0, 160) },
  );

  /* ---- 3) 导出（当前状态：1 张图，红线+灰度） ---- */
  const json1 = await s.exportJson('ai-v14-direct.json');
  const jItem1 = (json1.items || []).find((it) => it.name === 's2-blank.png');
  check(
    'B7',
    'JSON：ai.overall(conclusion/level/summary)、findings 全字段（riskLevel/riskType/issue/reason/suggestion/pending）、pending/terms/attempts/truncated；hits origin=ai-direct、aiReason/aiRiskLevel/aiRiskType/aiIssue/aiSuggestion/aiPending、definite=false、certaintyLabel=疑似（AI 直接识别）；summary.aiDirectHits=1、aiGrayFindings=1',
    jItem1?.ai?.overall?.conclusion === 'redline' &&
      jItem1?.ai?.overall?.level === 'redline' &&
      typeof jItem1?.ai?.overall?.summary === 'string' &&
      (jItem1?.ai?.findings || []).length === 2 &&
      jItem1.ai.findings[0].riskLevel === 'redline' &&
      jItem1.ai.findings[0].riskType === 'legal' &&
      jItem1.ai.findings[0].issue === '绝对化用语' &&
      String(jItem1.ai.findings[0].reason).includes('绝对化用语') &&
      String(jItem1.ai.findings[0].suggestion).includes('本店热销款') &&
      Array.isArray(jItem1.ai.findings[0].pending) &&
      jItem1.ai.findings[1].riskLevel === 'gray' &&
      jItem1?.ai?.pending?.includes('3C 证书') &&
      jItem1?.ai?.terms?.[0]?.term === 'AVS' &&
      jItem1?.ai?.attempts === 1 &&
      jItem1?.ai?.truncated === false &&
      (jItem1?.hits || []).length === 1 &&
      jItem1.hits[0].origin === 'ai-direct' &&
      jItem1.hits[0].definite === false &&
      jItem1.hits[0].certaintyLabel === '疑似（AI 直接识别）' &&
      String(jItem1.hits[0].originLabel).includes('AI 直接识别') &&
      String(jItem1.hits[0].aiReason).includes('绝对化用语') &&
      jItem1.hits[0].aiRiskLevel === 'redline' &&
      jItem1.hits[0].aiRiskType === 'legal' &&
      jItem1.hits[0].aiIssue === '绝对化用语' &&
      String(jItem1.hits[0].aiSuggestion).includes('本店热销款') &&
      Array.isArray(jItem1.hits[0].aiPending) &&
      jItem1.finalConclusion === 'suspected' &&
      json1.summary?.aiDirectHits === 1 &&
      json1.summary?.aiGrayFindings === 1 &&
      json1.summary?.aiHits === 1 &&
      json1.summary?.aiAssisted === 1,
    {
      ai: { overall: jItem1?.ai?.overall, findings: (jItem1?.ai?.findings || []).length, pending: jItem1?.ai?.pending, terms: jItem1?.ai?.terms, attempts: jItem1?.ai?.attempts, truncated: jItem1?.ai?.truncated },
      hits: (jItem1?.hits || []).map((h) => `${h.term}|${h.origin}|${h.definite}|${h.certaintyLabel}|${h.aiRiskLevel}`),
      summary: { aiDirectHits: json1.summary?.aiDirectHits, aiGrayFindings: json1.summary?.aiGrayFindings, aiHits: json1.summary?.aiHits },
    },
  );

  const ovPath = await s.download(/CSV · 审核总览/, 'ai-v14-overview.csv');
  const ovRows = parseCsv(fs.readFileSync(ovPath, 'utf8'));
  const ovBlank = ovRows.find((r) => r[1] === 's2-blank.png');
  const hitsPath = await s.download(/CSV · 命中明细/, 'ai-v14-hits.csv');
  const hitRows = parseCsv(fs.readFileSync(hitsPath, 'utf8'));
  const hitBlankRows = hitRows.slice(1).filter((r) => r[1] === 's2-blank.png');
  check(
    'B8',
    'CSV 总览 17 列末列「AI 识图」= 红线必改（直接识别 1 处 · 灰度 1 项 · 转写 1 行），命中摘要含 [AI直接识别]；命中明细 28 列：来源「AI 直接识别（位置为 AI 估算）」/判定理由/风险等级「红线」/改写建议/确定疑似「疑似（AI 直接识别）」',
    ovRows[0].length === 17 &&
      ovRows[0][16] === 'AI 识图' &&
      ovBlank?.[16] === '红线必改（直接识别 1 处 · 灰度 1 项 · 转写 1 行）' &&
      String(ovBlank?.[11] || '').includes('[AI直接识别] ') &&
      hitRows[0].length === 28 &&
      hitRows[0][24] === '命中来源' &&
      hitRows[0][25] === 'AI 判定理由' &&
      hitRows[0][26] === 'AI 风险等级' &&
      hitRows[0][27] === 'AI 改写建议' &&
      hitBlankRows.length === 1 &&
      hitBlankRows[0][24] === 'AI 直接识别（位置为 AI 估算）' &&
      String(hitBlankRows[0][25]).includes('绝对化用语') &&
      hitBlankRows[0][26] === '红线' &&
      String(hitBlankRows[0][27]).includes('本店热销款') &&
      hitBlankRows[0][8] === '疑似（AI 直接识别）',
    { ovCols: ovRows[0].length, ov16: ovBlank?.[16], brief: String(ovBlank?.[11] || '').slice(0, 120), hitCols: hitRows[0].length, row: hitBlankRows[0]?.slice(4, 9).concat(hitBlankRows[0]?.slice(24, 28)) },
  );

  const xlsxPath = await s.download(/Excel 报告/, 'ai-v14-report.xlsx');
  const wb = XLSX.readFile(xlsxPath);
  const ovSheet = XLSX.utils.sheet_to_json(wb.Sheets['审核总览'], { header: 1, defval: '' });
  const hitSheet = XLSX.utils.sheet_to_json(wb.Sheets['命中明细'], { header: 1, defval: '' });
  const ruleSheet = XLSX.utils.sheet_to_json(wb.Sheets['规则库'], { header: 1, defval: '' });
  const infoRows = XLSX.utils.sheet_to_json(wb.Sheets['报告信息'], { header: 1, defval: '' });
  const infoMap = Object.fromEntries(infoRows.slice(1).map((r) => [String(r[0]), r[1]]));
  const aiSheet = wb.Sheets['AI 审核意见'] ? XLSX.utils.sheet_to_json(wb.Sheets['AI 审核意见'], { header: 1, defval: '' }) : [];
  check(
    'B9',
    'XLSX：5 个 sheet（审核总览 17 / 命中明细 28 / 规则库 10 / 报告信息 / AI 审核意见 18 列且含灰度行）；报告信息 5 项 AI 统计 = 1/0/1/1/1',
    wb.SheetNames.length === 5 &&
      wb.SheetNames.includes('AI 审核意见') &&
      ovSheet[0].length === 17 &&
      ovSheet[0][16] === 'AI 识图' &&
      hitSheet[0].length === 28 &&
      hitSheet[0][27] === 'AI 改写建议' &&
      ruleSheet[0].length === 10 &&
      aiSheet.length === 3 &&
      aiSheet[0].length === 18 &&
      aiSheet.slice(1).some((r) => r[8] === '红线') &&
      aiSheet.slice(1).some((r) => r[8] === '灰度') &&
      infoMap['AI 识图图片数'] === 1 &&
      infoMap['AI 识图失败'] === 0 &&
      Number(infoMap['AI 识图命中']) === 1 &&
      Number(infoMap['AI 直接识别命中']) === 1 &&
      Number(infoMap['AI 灰度提醒']) === 1,
    { sheets: wb.SheetNames, ovCols: ovSheet[0].length, hitCols: hitSheet[0].length, aiSheetRows: aiSheet.length, aiSheetHead: aiSheet[0], info: { assisted: infoMap['AI 识图图片数'], failed: infoMap['AI 识图失败'], hits: infoMap['AI 识图命中'], direct: infoMap['AI 直接识别命中'], gray: infoMap['AI 灰度提醒'] } },
  );

  /* ---- 4) 合规（无 findings）→ passed + AI 意见合规 ---- */
  await s.runAuditWith([{ kind: 'ok', content: AI_COMPLIANT_CONTENT }]);
  const qC = (await s.readQueue()).find((q) => q.name === 's2-blank.png');
  await s.select('s2-blank.png');
  const hitsC = await s.readHitsTab();
  const aiTabC = await s.readAiTab();
  check(
    'B10',
    'AI 返回合规（无 findings）→ 图片「通过」、无命中卡片；AI 页签显示 AI 审核意见「合规」与 summary；结论区不出现红线必改',
    qC.cls.includes('status-passed') && !qC.cls.includes('status-violation') && hitsC.cards.length === 0 && aiTabC.includes('合规') && aiTabC.includes('未发现违规表述') && !hitsC.verdict.includes('红线必改'),
    { status: qC?.cls, cards: hitsC.cards.length, tab: aiTabC.slice(0, 180), verdict: hitsC.verdict.slice(0, 160) },
  );

  /* ---- 5) 仅灰度 finding → 仍 passed + 灰度提醒，无命中卡片 ---- */
  await s.runAuditWith([{ kind: 'ok', content: AI_GRAY_ONLY_CONTENT }]);
  const qG = (await s.readQueue()).find((q) => q.name === 's2-blank.png');
  await s.select('s2-blank.png');
  const hitsG = await s.readHitsTab();
  const aiTabG = await s.readAiTab();
  await s.shot('44-ai-gray-only.png');
  check(
    'B11',
    '仅灰度 finding → 不生成命中卡片、图片保持「通过」；AI 页签显示灰度提醒（可保留/需补备注或举证）',
    qG.cls.includes('status-passed') && !qG.cls.includes('status-violation') && hitsG.cards.length === 0 && aiTabG.includes('灰度') && aiTabG.includes('高端品质') && (aiTabG.includes('可保留') || aiTabG.includes('灰度提醒')),
    { status: qG?.cls, cards: hitsG.cards.length, tab: aiTabG.slice(0, 240) },
  );

  /* ---- 6) 重试：500 → 200（attempts=2，UI 提示已重试） ---- */
  const reqsRetry = await s.runAuditWith([{ kind: 'http', status: 500, body: { error: { message: 'boom' } } }, { kind: 'ok', content: AI_DIRECT_CONTENT }]);
  const qR = (await s.readQueue()).find((q) => q.name === 's2-blank.png');
  await s.select('s2-blank.png');
  const aiTabR = await s.readAiTab();
  const jsonR = await s.exportJson('ai-v14-retry.json');
  const jR = (jsonR.items || [])[0];
  check(
    'B12',
    '首次 500 → 自动重试一次成功：共 2 次请求、attempts=2、图片疑似、AI 页签显示重试提示',
    reqsRetry.length === 2 && qR.cls.includes('status-suspected') && jR?.ai?.attempts === 2 && jR?.ai?.status === 'ok' && aiTabR.includes('重试'),
    { requests: reqsRetry.length, status: qR?.cls, attempts: jR?.ai?.attempts, tab: aiTabR.slice(0, 200) },
  );

  /* ---- 7) 重试：首次空 content → 第二次正常 ---- */
  const reqsEmpty = await s.runAuditWith([{ kind: 'empty' }, { kind: 'ok', content: AI_DIRECT_CONTENT }]);
  const jsonE = await s.exportJson('ai-v14-empty-retry.json');
  const jE = (jsonE.items || [])[0];
  check(
    'B13',
    '首次 content 为空 → 自动重试一次成功：2 次请求、attempts=2、ai.status=ok',
    reqsEmpty.length === 2 && jE?.ai?.status === 'ok' && jE?.ai?.attempts === 2,
    { requests: reqsEmpty.length, ai: { status: jE?.ai?.status, attempts: jE?.ai?.attempts } },
  );

  /* ---- 8) 400 → 兼容重试（去掉 thinking / response_format）---- */
  const reqs400 = await s.runAuditWith([{ kind: 'http', status: 400, body: { error: { message: 'unknown parameter: thinking' } } }, { kind: 'ok', content: AI_DIRECT_CONTENT }]);
  const b400a = reqs400[0]?.json || {};
  const b400b = reqs400[1]?.json || {};
  const json400 = await s.exportJson('ai-v14-400.json');
  const j400 = (json400.items || [])[0];
  check(
    'B14',
    '400 → 兼容重试一次：2 次请求；第二次请求体无 thinking / response_format，其余（model/temperature/max_tokens/messages）与首次一致；最终成功 attempts=2',
    reqs400.length === 2 &&
      b400a.thinking?.type === 'disabled' &&
      b400a.response_format?.type === 'json_object' &&
      !('thinking' in b400b) &&
      !('response_format' in b400b) &&
      b400b.model === b400a.model &&
      b400b.max_tokens === b400a.max_tokens &&
      b400b.temperature === b400a.temperature &&
      JSON.stringify(b400b.messages) === JSON.stringify(b400a.messages) &&
      j400?.ai?.status === 'ok' &&
      j400?.ai?.attempts === 2,
    { requests: reqs400.length, secondHasThinking: 'thinking' in b400b, secondHasRf: 'response_format' in b400b, ai: { status: j400?.ai?.status, attempts: j400?.ai?.attempts } },
  );

  /* ---- 9) 错误路径矩阵 ---- */
  const errorCases = [
    { id: '401', plan: [{ kind: 'http', status: 401, body: { error: { message: 'Authentication Fails' } } }], requests: 1, expect: '鉴权失败（401）' },
    { id: '402', plan: [{ kind: 'http', status: 402, body: { error: { message: 'Insufficient Balance' } } }], requests: 1, expect: '余额不足（402）' },
    { id: '429', plan: [{ kind: 'http', status: 429, body: { error: { message: 'rate limit' } } }, { kind: 'http', status: 429, body: { error: { message: 'rate limit' } } }], requests: 2, expect: '限流（429）' },
    { id: '500', plan: [{ kind: 'http', status: 500, body: { error: { message: 'boom' } } }, { kind: 'http', status: 500, body: { error: { message: 'boom' } } }], requests: 2, expect: '暂时不可用（500）' },
    { id: 'network', plan: [{ kind: 'abort' }, { kind: 'abort' }], requests: 2, expect: '无法连接 AI 服务' },
    { id: 'non-json', plan: [{ kind: 'raw', rawBody: 'not json' }, { kind: 'raw', rawBody: 'not json' }], requests: 2, expect: '无法解析为 JSON' },
    { id: 'content-filter', plan: [{ kind: 'filter' }], requests: 1, expect: 'content_filter' },
  ];
  const errResults = [];
  for (const c of errorCases) {
    const reqs = await s.runAuditWith(c.plan);
    await s.select('s2-blank.png');
    await s.waitBodyContains(new RegExp(c.expect.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 25000);
    const aiTabErr = await s.readAiTab();
    const ok = reqs.length === c.requests && aiTabErr.includes(c.expect) && (aiTabErr.includes('AI 识图失败') || aiTabErr.includes('失败'));
    errResults.push({ id: c.id, ok, requests: reqs.length, expectRequests: c.requests, tab: aiTabErr.slice(0, 150) });
  }
  check(
    'B15',
    '错误路径：401/402 不重试（1 次请求）；429/500/断网/非 JSON 各重试 1 次（2 次请求）后报错；content_filter 不重试；AI 页签显示「AI 识图失败」+ 对应中文错误',
    errResults.every((r) => r.ok),
    errResults,
  );

  /* ---- 10) 截断 JSON 兜底：成功 + 截断提示（切在 note 值处：lines/findings 数组完整、整段 JSON 不完整） ---- */
  const fullJson = JSON.stringify(AI_DIRECT_CONTENT);
  const cutAt = fullJson.indexOf('"note"');
  const truncated = cutAt > 0 ? fullJson.slice(0, cutAt + 8) : fullJson.slice(0, Math.floor(fullJson.length * 0.8));
  const reqsTrunc = await s.runAuditWith([{ kind: 'ok', content: truncated }]);
  await s.select('s2-blank.png');
  const aiTabTrunc = await s.readAiTab();
  const jsonTrunc = await s.exportJson('ai-v14-truncated.json');
  const jTrunc = (jsonTrunc.items || [])[0];
  check(
    'B16',
    '截断 JSON 兜底：只发 1 次请求、不重试；ai.status=ok、ai.truncated=true；AI 页签显示截断提示',
    reqsTrunc.length === 1 && jTrunc?.ai?.status === 'ok' && jTrunc?.ai?.truncated === true && (aiTabTrunc.includes('截断') || aiTabTrunc.includes('已保留完整部分')),
    { requests: reqsTrunc.length, ai: { status: jTrunc?.ai?.status, truncated: jTrunc?.ai?.truncated, findings: (jTrunc?.ai?.findings || []).length }, tab: aiTabTrunc.slice(0, 200) },
  );

  /* ---- 10b) 转写与 finding 同规则同处：合并进 AI 转写命中（不新增 ai-direct 卡片，不改变转写命中性质） ---- */
  const reqsMerge = await s.runAuditWith([{ kind: 'ok', content: AI_QUOTE_MERGE_CONTENT }]);
  await s.select('s2-blank.png');
  const hitsMerge = await s.readHitsTab();
  const aiTabMerge = await s.readAiTab();
  const jsonMerge = await s.exportJson('ai-v14-quote-merge.json');
  const jMerge = (jsonMerge.items || []).find((it) => it.name === 's2-blank.png');
  const mergedTop = (jMerge?.hits || []).find((h) => h.term === '全网最*');
  check(
    'B19',
    'AI 转写（lines）与 finding 同规则同处 → 合并为同一条「AI 转写」命中（不新增 ai-direct 卡片）：命中仍为疑似、带 AI 判定理由/改写建议/待核事项与 aiRiskLevel=redline；summary.aiDirectHits=0 而总览仍计「直接识别 1 处」（finding 数），属两套口径',
    reqsMerge.length === 1 &&
      hitsMerge.cards.length === 2 &&
      hitsMerge.cards.every((c) => c.certainty === '疑似（AI 转写）') &&
      hitsMerge.cards.some((c) => c.term === '全网最*' && c.text.includes('判定理由') && c.text.includes('改写建议') && c.text.includes('本店热销款') && c.text.includes('待核事项')) &&
      hitsMerge.cards.some((c) => c.chips.some((x) => x.includes('红线'))) &&
      hitsMerge.badge === '疑似' &&
      hitsMerge.boxes.every((b) => b.title.startsWith('[AI转写]')) &&
      (jMerge?.hits || []).length === 2 &&
      (jMerge.hits || []).every((h) => h.origin === 'ai') &&
      mergedTop?.aiRiskLevel === 'redline' &&
      String(mergedTop?.aiSuggestion).includes('本店热销款') &&
      jsonMerge.summary?.aiDirectHits === 0 &&
      jsonMerge.summary?.aiGrayFindings === 0 &&
      aiTabMerge.includes('问题清单'),
    {
      requests: reqsMerge.length,
      cards: hitsMerge.cards.map((c) => ({ term: c.term, certainty: c.certainty, chips: c.chips, text: c.text.slice(0, 130) })),
      boxes: hitsMerge.boxes.map((b) => b.title),
      hits: (jMerge?.hits || []).map((h) => `${h.term}|${h.origin}|${h.aiRiskLevel}`),
      summary: { aiDirectHits: jsonMerge.summary?.aiDirectHits, aiGrayFindings: jsonMerge.summary?.aiGrayFindings, aiHits: jsonMerge.summary?.aiHits },
    },
  );

  /* ---- 11) 模型别名：设置里输入 deepseek-v4.1-flash → 实际请求 model=deepseek-flash ---- */
  await s.openAiDialog();
  await page.locator('[data-testid="ai-model-input"]').fill('deepseek-v4.1-flash');
  await s.saveAiDialog();
  await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
  const storedModel = await page.evaluate(() => JSON.parse(window.localStorage.getItem('tushan.ai.v1') || '{}').model);
  const reqsAlias = await s.runAuditWith([{ kind: 'ok', content: AI_COMPLIANT_CONTENT }]);
  check(
    'B17',
    '模型别名：设置输入 deepseek-v4.1-flash 保存后本地模型归一为 deepseek-flash，实际请求体 model=deepseek-flash',
    storedModel === 'deepseek-flash' && reqsAlias.length === 1 && reqsAlias[0]?.json?.model === 'deepseek-flash',
    { storedModel, requestModel: reqsAlias[0]?.json?.model },
  );

  const realErr2 = s.realErrors();
  check('B18', 'S2 全程无 pageerror、无非预期 console error（4xx/5xx/abort 资源日志单列）', report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErr2.length === 0, { realErrors: realErr2.slice(0, 4), ignored: s.errors.length - realErr2.length });
  await s.context.close();
} catch (error) {
  check('S2', '直接识别、重试与导出验证', false, String(error && error.stack ? error.stack : error));
}

/* ================= S3 always 模式：多档风险 / 灰度 / 去重 ================== */
try {
  const seedAlways = {
    settings: JSON.stringify({ version: 2, enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original', always: true, rememberKey: true }),
    localKey: 'sk-test-qa',
  };
  const s = await openSession(browser, { name: 'S3-always多档风险', seed: seedAlways });
  const { page } = s;
  await s.goto();
  const pass = await s.makeImage('pass');
  const hit = await s.makeImage('hit');
  await s.upload('s3-pass.png', pass);
  await s.upload('s3-hit.png', hit);

  /* pass → 高/中/低 + 灰度；hit → 与 OCR 同规则同处的 direct（去重合并） */
  const reqs = await s.runAuditWith([
    { kind: 'ok', content: AI_LEVELS_CONTENT },
    { kind: 'ok', content: AI_DUP_CONTENT },
  ]);
  const q3 = await s.readQueue();
  const qPass = q3.find((q) => q.name === 's3-pass.png');
  const qHit = q3.find((q) => q.name === 's3-hit.png');
  check('C1', 'always 模式：2 张图各发起 1 次 AI 请求（共 2 次）', reqs.length === 2, { requests: reqs.length, queue: q3.map((q) => `${q.name}:${q.status}`) });

  await s.select('s3-pass.png');
  const hitsPass = await s.readHitsTab();
  const aiTabPass = await s.readAiTab();
  await s.shot('45-ai-levels.png');
  check(
    'C2',
    '高/中/低 findings → 疑似（非违规），3 张命中卡片分别标「高/中/低」风险等级 + 各自判定理由与改写建议；灰度 finding 不生成卡片',
    qPass.cls.includes('status-suspected') &&
      !qPass.cls.includes('status-violation') &&
      hitsPass.badge === '疑似' &&
      hitsPass.cards.length === 3 &&
      hitsPass.cards.every((c) => c.certainty === '疑似（AI 直接识别）') &&
      hitsPass.cards.some((c) => c.chips.some((x) => x.includes('高')) && c.text.includes('高风险')) &&
      hitsPass.cards.some((c) => c.chips.some((x) => x.includes('中')) && c.text.includes('中风险')) &&
      hitsPass.cards.some((c) => c.chips.some((x) => x.includes('低')) && c.text.includes('低风险')) &&
      hitsPass.cards.every((c) => c.text.includes('判定理由')) &&
      !hitsPass.cards.some((c) => c.text.includes('高端品质')),
    { status: qPass?.cls, badge: hitsPass.badge, cards: hitsPass.cards.map((c) => ({ term: c.term, chips: c.chips, text: c.text.slice(0, 120) })) },
  );
  check(
    'C3',
    'always 模式 AI 页签：有风险（高）+ 问题清单含 3 条风险 + 1 条灰度提醒；结论区含 AI 审核意见且不升级为违规',
    aiTabPass.includes('有风险') && aiTabPass.includes('问题清单') && aiTabPass.includes('高端品质') && aiTabPass.includes('灰度') && hitsPass.verdict.includes('AI 审核意见') && !qPass.cls.includes('status-violation'),
    { tab: aiTabPass.slice(0, 260), verdict: hitsPass.verdict.slice(0, 180) },
  );

  await s.select('s3-hit.png');
  const hitsHit = await s.readHitsTab();
  const aiTabHit = await s.readAiTab();
  const cardTerms = hitsHit.cards.map((c) => c.term);
  const mergedCard = hitsHit.cards.find((c) => c.term === '全网最*');
  check(
    'C4',
    'OCR 命中 + direct 同规则同处 → 不重复（同一规则词仅 1 张卡片）；卡片仍为「确定」且图片仍「违规」；卡片补充显示 AI 判定理由/改写建议',
    qHit.cls.includes('status-violation') &&
      hitsHit.badge === '违规' &&
      cardTerms.filter((t) => t === '全网最*').length === 1 &&
      Boolean(mergedCard) &&
      mergedCard.certainty === '确定' &&
      !mergedCard.cls.includes('origin-ai') &&
      mergedCard.text.includes('判定理由') &&
      mergedCard.text.includes('绝对化用语') &&
      mergedCard.text.includes('改为「本店热销款」') &&
      hitsHit.cards.every((c) => c.certainty === '确定') &&
      hitsHit.boxes.every((b) => !b.title.startsWith('[AI直接识别]')),
    { status: qHit?.cls, badge: hitsHit.badge, cards: hitsHit.cards.map((c) => ({ term: c.term, certainty: c.certainty, cls: c.cls.includes('origin-ai') ? 'ai' : 'ocr', text: c.text.slice(0, 140) })), boxes: hitsHit.boxes, tab: aiTabHit.slice(0, 160) },
  );

  /* ---- 导出（合并后的状态） ---- */
  const json3 = await s.exportJson('ai-v14-always.json');
  const jPass3 = (json3.items || []).find((it) => it.name === 's3-pass.png');
  const jHit3 = (json3.items || []).find((it) => it.name === 's3-hit.png');
  check(
    'C5',
    'always 导出 JSON：pass 图 3 条 ai-direct 命中（high/medium/low 风险）+ 1 条灰度 finding、finalConclusion=suspected；hit 图合并后命中仍 definite=true/origin=ocr 且带 aiReason/aiSuggestion/aiRiskLevel=redline；summary.aiDirectHits=3（hit 图的 direct 已被 OCR 命中吸收，不再计入 aiDirectHits）、aiGrayFindings=1',
    jPass3?.finalConclusion === 'suspected' &&
      (jPass3?.hits || []).length === 3 &&
      jPass3.hits.every((h) => h.origin === 'ai-direct' && h.definite === false) &&
      jPass3.hits.map((h) => h.aiRiskLevel).sort().join(',') === 'high,low,medium' &&
      jPass3?.ai?.findings?.length === 4 &&
      jPass3?.ai?.findings?.filter((f) => f.riskLevel === 'gray').length === 1 &&
      jHit3?.finalConclusion === 'violation' &&
      (jHit3?.hits || []).some((h) => h.definite === true && (h.origin === 'ocr' || !h.origin) && String(h.aiReason).includes('绝对化用语') && h.aiRiskLevel === 'redline' && String(h.aiSuggestion).includes('本店热销款')) &&
      json3.summary?.aiDirectHits === 3 &&
      json3.summary?.aiGrayFindings === 1,
    {
      pass: { final: jPass3?.finalConclusion, hits: (jPass3?.hits || []).map((h) => `${h.origin}:${h.aiRiskLevel}`), findings: jPass3?.ai?.findings?.length },
      hit: (jHit3?.hits || []).map((h) => `${h.term}|${h.origin}|${h.definite}|${h.aiRiskLevel}|${String(h.aiReason).slice(0, 16)}`),
      summary: { aiDirectHits: json3.summary?.aiDirectHits, aiGrayFindings: json3.summary?.aiGrayFindings },
    },
  );

  const ov3Path = await s.download(/CSV · 审核总览/, 'ai-v14-always-overview.csv');
  const ov3Rows = parseCsv(fs.readFileSync(ov3Path, 'utf8'));
  const ov3Pass = ov3Rows.find((r) => r[1] === 's3-pass.png');
  const hits3Path = await s.download(/CSV · 命中明细/, 'ai-v14-always-hits.csv');
  const hits3Rows = parseCsv(fs.readFileSync(hits3Path, 'utf8'));
  const hits3Pass = hits3Rows.slice(1).filter((r) => r[1] === 's3-pass.png');
  const hits3Hit = hits3Rows.slice(1).filter((r) => r[1] === 's3-hit.png');
  check(
    'C6',
    'CSV：pass 总览「有风险（直接识别 3 处 · 灰度 1 项 · 转写 1 行）」；命中明细 pass 行来源为「AI 直接识别（位置为 AI 估算）」、风险等级 高/中/低；hit 合并行来源为「OCR」且带 AI 判定理由/风险等级 红线',
    ov3Pass?.[16] === '有风险（直接识别 3 处 · 灰度 1 项 · 转写 1 行）' &&
      hits3Pass.length === 3 &&
      hits3Pass.every((r) => r[24] === 'AI 直接识别（位置为 AI 估算）') &&
      hits3Pass.map((r) => r[26]).sort().join(',') === '中,低,高' &&
      hits3Hit.length >= 1 &&
      hits3Hit.some((r) => r[24] === 'OCR' && r[26] === '红线' && String(r[25]).includes('绝对化用语') && String(r[27]).includes('本店热销款')),
    { ov16: ov3Pass?.[16], passRows: hits3Pass.map((r) => `${r[4]}|${r[26]}|${r[24]}`), hitRows: hits3Hit.map((r) => `${r[4]}|${r[24]}|${r[26]}|${String(r[25]).slice(0, 20)}`) },
  );

  /* ---- 合规 AI（无 findings）不改变 OCR 违规判定 ---- */
  const reqsC = await s.runAuditWith([{ kind: 'ok', content: AI_COMPLIANT_CONTENT }]);
  const qHitC = (await s.readQueue()).find((q) => q.name === 's3-hit.png');
  await s.select('s3-hit.png');
  const hitsHitC = await s.readHitsTab();
  check(
    'C7',
    'always 模式 AI 返回合规（无 findings）：OCR 违规图仍「违规」、命中仍「确定」，不新增 AI 卡片',
    reqsC.length === 2 && qHitC.cls.includes('status-violation') && hitsHitC.cards.length >= 1 && hitsHitC.cards.every((c) => c.certainty === '确定' && !c.cls.includes('origin-ai')),
    { requests: reqsC.length, status: qHitC?.cls, cards: hitsHitC.cards.map((c) => `${c.term}|${c.certainty}`) },
  );

  const realErr3 = s.realErrors();
  check('C8', 'S3 全程无 pageerror、无非预期 console error', report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErr3.length === 0, { realErrors: realErr3.slice(0, 4) });
  await s.context.close();
} catch (error) {
  check('S3', 'always 模式多档风险与去重验证', false, String(error && error.stack ? error.stack : error));
}

/* ============== S4 手动复核错误路径 + XSS / 异常 box 健壮性 =============== */
try {
  const s = await openSession(browser, { name: 'S4-错误路径与注入', seed: AI_SEED });
  const { page } = s;
  await s.goto();
  const hit = await s.makeImage('hit');
  await s.upload('s4-hit.png', hit);
  await s.runAuditWith([{ kind: 'ok', content: AI_COMPLIANT_CONTENT }]);
  const q0 = (await s.readQueue()).find((q) => q.name === 's4-hit.png');
  check('D1', '默认兜底不误触发：OCR 违规图（有确定命中）不发起 AI 请求，仍为违规', s.aiRequests.length === 0 && q0.cls.includes('status-violation'), { requests: s.aiRequests.length, status: q0?.cls });

  await s.select('s4-hit.png');
  const aiTabInit = await s.readAiTab();
  check('D2', '未触发图片的 AI 页签：显示「本图未触发 AI 识图」与「AI 复核此图」按钮', (aiTabInit.includes('本图未触发') || aiTabInit.includes('未触发')) && aiTabInit.includes('AI 复核此图'), aiTabInit.slice(0, 160));

  /* ---- 错误路径（手动复核，OCR 命中必须保留） ---- */
  const errorCases = [
    { id: '401', plan: [{ kind: 'http', status: 401, body: { error: { message: 'Authentication Fails' } } }], requests: 1, expect: '鉴权失败（401）' },
    { id: '402', plan: [{ kind: 'http', status: 402, body: { error: { message: 'Insufficient Balance' } } }], requests: 1, expect: '余额不足（402）' },
    { id: '429', plan: [{ kind: 'http', status: 429, body: { error: { message: 'rate limit' } } }, { kind: 'http', status: 429, body: { error: { message: 'rate limit' } } }], requests: 2, expect: '限流（429）' },
    { id: '500', plan: [{ kind: 'http', status: 500, body: { error: { message: 'server error' } } }, { kind: 'http', status: 500, body: { error: { message: 'server error' } } }], requests: 2, expect: '暂时不可用（500）' },
    { id: 'network', plan: [{ kind: 'abort' }, { kind: 'abort' }], requests: 2, expect: '无法连接 AI 服务' },
    { id: 'non-json', plan: [{ kind: 'raw', rawBody: 'not json' }, { kind: 'raw', rawBody: 'not json' }], requests: 2, expect: '无法解析为 JSON' },
    { id: 'content-filter', plan: [{ kind: 'filter' }], requests: 1, expect: 'content_filter' },
  ];
  const errResults = [];
  for (const c of errorCases) {
    s.plan(c.plan);
    const before = s.aiRequests.length;
    await s.clickAiAction();
    await s.waitBodyContains(new RegExp(c.expect.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 25000);
    const aiTabErr = await s.readAiTab();
    if (c.id === '401') await s.shot('46-ai-error-401.png');
    const hitsErr = await s.readHitsTab();
    const ocrCards = hitsErr.cards.filter((cc) => !cc.cls.includes('origin-ai'));
    const qErr = (await s.readQueue()).find((x) => x.name === 's4-hit.png');
    const ok =
      s.aiRequests.length - before === c.requests &&
      aiTabErr.includes(c.expect) &&
      (aiTabErr.includes('AI 识图失败') || aiTabErr.includes('失败')) &&
      ocrCards.length >= 1 &&
      ocrCards.every((cc) => cc.certainty === '确定') &&
      hitsErr.badge === '违规' &&
      Boolean(qErr) &&
      qErr.cls.includes('status-violation') &&
      hitsErr.cards.every((cc) => !cc.cls.includes('origin-ai'));
    errResults.push({ id: c.id, ok, requests: s.aiRequests.length - before, expectRequests: c.requests, tab: aiTabErr.slice(0, 120), cards: hitsErr.cards.map((cc) => `${cc.term}|${cc.certainty}`) });
  }
  check(
    'D3',
    '错误路径 401/402/429/500/网络/非 JSON/content_filter：重试次数正确（401/402/filtered 1 次，其余 2 次）；AI 页签显示 AI 识图失败 + 中文错误；本地 OCR 命中保留（违规、确定），未新增 AI 命中',
    errResults.every((r) => r.ok),
    errResults,
  );

  /* ---- 错误后重试成功：OCR 命中 + direct 补充命中并存 ---- */
  s.plan([{ kind: 'ok', content: AI_EXTRA_DIRECT }]);
  const beforeOk = s.aiRequests.length;
  await s.clickAiAction();
  // 手动复核成功后当前仍停在 AI 页签：等 AI 结果出现（问题清单），再切到命中详情核对卡片
  await s.waitBodyContains('问题清单', 25000);
  const hitsOk = await s.readHitsTab();
  const aiTabOk = await s.readAiTab();
  const ocrCardsOk = hitsOk.cards.filter((cc) => !cc.cls.includes('origin-ai'));
  const aiCardsOk = hitsOk.cards.filter((cc) => cc.cls.includes('origin-ai'));
  check(
    'D4',
    '错误后重试成功：OCR 命中仍为确定（图片保持违规），AI 补充命中单独标「疑似（AI 直接识别）」+「位置由 AI 估算」+ 判定理由/改写建议',
    s.aiRequests.length === beforeOk + 1 &&
      ocrCardsOk.length >= 1 &&
      ocrCardsOk.every((cc) => cc.certainty === '确定') &&
      aiCardsOk.length >= 1 &&
      aiCardsOk.every((cc) => cc.certainty === '疑似（AI 直接识别）' && cc.originNote === '位置由 AI 估算' && cc.text.includes('判定理由')) &&
      hitsOk.badge === '违规' &&
      aiTabOk.includes('问题清单'),
    { ocrCards: ocrCardsOk.map((cc) => `${cc.term}|${cc.certainty}`), aiCards: aiCardsOk.map((cc) => `${cc.term}|${cc.certainty}`), badge: hitsOk.badge, tab: aiTabOk.slice(0, 160) },
  );

  /* ---- XSS / 超长 / 异常 box 健壮性（direct findings） ---- */
  const xssQuote = '<img src=x onerror="window.__xss=1">';
  const xssReason = '<script>window.__xss=2</script>';
  s.plan([
    {
      kind: 'ok',
      content: {
        readable: 'partial',
        overall: { conclusion: '红线必改', level: '红线', summary: '<b>summary</b>' },
        findings: [
          {
            quote: xssQuote,
            issue: '<i>issue</i>',
            riskLevel: '红线',
            riskType: '法律强制要求',
            ruleIds: ['builtin-03'],
            box: [10, 10, 300, 60],
            confidence: 88,
            reason: xssReason,
            suggestion: '<script>window.__xss=3</script>',
            pending: ['<img src=x onerror="window.__xss=4">'],
          },
          {
            quote: '😀 艺术字描述',
            issue: '其他',
            riskLevel: '高',
            riskType: '平台审核风险',
            ruleIds: [],
            box: 'bad-box',
            confidence: 120,
            reason: '越界置信度与异常 box',
            suggestion: '无',
            pending: [],
          },
        ],
        pending: [],
        terms: [{ term: '<b>AVS</b>', explanation: '<script>window.__xss=5</script>' }],
        lines: [{ text: '正常行', box: [0, 0, 100, 100], confidence: 80 }],
        note: '<b>note</b>',
      },
    },
  ]);
  const beforeXss = s.aiRequests.length;
  await s.clickAiAction();
  await s.waitBodyContains('越界置信度', 25000);
  await page.waitForTimeout(400);
  const xssProbe = await page.evaluate(() => ({
    xss: window.__xss ?? null,
    dialogs: document.querySelectorAll('.MuiDialog-root').length,
    injectedImg: document.querySelectorAll('.detail-body img').length,
    injectedScript: document.querySelectorAll('.detail-body script').length,
    bodyHtml: document.querySelector('.detail-body')?.innerHTML ?? '',
  }));
  const hitsXss = await s.readHitsTab();
  const aiTabXss = await s.readAiTab();
  const qXss = (await s.readQueue()).find((x) => x.name === 's4-hit.png');
  await s.shot('47-ai-xss.png');
  check(
    'D5',
    'XSS / 注入健壮性：mock 返回 <img onerror>/<script>/<b> → 不执行脚本（window.__xss 未定义）、不弹窗、detail-body 内无注入的 img/script 节点、文本按纯文本渲染（HTML 被转义）',
    s.aiRequests.length === beforeXss + 1 &&
      xssProbe.xss === null &&
      xssProbe.dialogs === 0 &&
      xssProbe.injectedImg === 0 &&
      xssProbe.injectedScript === 0 &&
      xssProbe.bodyHtml.includes('&lt;') === true,
    { xss: xssProbe.xss, dialogs: xssProbe.dialogs, injectedImg: xssProbe.injectedImg, injectedScript: xssProbe.injectedScript, htmlSample: xssProbe.bodyHtml.slice(0, 120) },
  );
  const aiBoxesXss = hitsXss.boxes.filter((b) => b.title.startsWith('[AI直接识别]'));
  const badBoxCard = hitsXss.cards.find((c) => c.text.includes('越界置信度'));
  check(
    'D6',
    '异常 box / 越界置信度：bad box 的 direct finding 不产生命中框（AI 命中框仅 1 个 = 有效 box 的 finding；框数 ≤ 卡片数）、不崩溃；置信度 clamp 到 100；AI 命中仍为疑似（OCR 违规不受影响）',
    aiBoxesXss.length === 1 &&
      hitsXss.boxes.length <= hitsXss.cards.length &&
      hitsXss.cards.some((c) => c.text.includes('越界置信度') && c.text.includes('置信度 100')) &&
      Boolean(badBoxCard) &&
      badBoxCard.certainty === '疑似（AI 直接识别）' &&
      qXss.cls.includes('status-violation') &&
      hitsXss.cards.filter((c) => c.cls.includes('origin-ai')).every((c) => c.certainty === '疑似（AI 直接识别）'),
    { aiBoxes: aiBoxesXss, boxes: hitsXss.boxes.map((b) => b.title.slice(0, 40)), cards: hitsXss.cards.map((c) => ({ term: c.term, certainty: c.certainty, text: c.text.slice(0, 120) })), status: qXss?.cls, tab: aiTabXss.slice(0, 160) },
  );

  const realErr4 = s.realErrors();
  check('D7', 'S4 全程无 pageerror、无非预期 console error（4xx/abort 资源日志单列）', report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErr4.length === 0, { realErrors: realErr4.slice(0, 4), ignored: s.errors.length - realErr4.length });
  await s.context.close();
} catch (error) {
  check('S4', '错误路径与注入健壮性验证', false, String(error && error.stack ? error.stack : error));
}

/* ==================== S5 OCR 失败 → AI 直接识别兜底 ======================== */
try {
  const s = await openSession(browser, { name: 'S5-OCR失败兜底', seed: AI_SEED, blockTessdata: true });
  const { page } = s;
  await s.goto();
  const hit = await s.makeImage('hit');
  await s.upload('s5-hit.png', hit);

  /* 1) OCR 失败 + AI direct 红线 finding → 疑似（绝不违规） */
  const reqs1 = await s.runAuditWith([{ kind: 'ok', content: AI_DIRECT_CONTENT }]);
  const q1 = (await s.readQueue()).find((x) => x.name === 's5-hit.png');
  await s.select('s5-hit.png');
  const hits1 = await s.readHitsTab();
  const aiTab1 = await s.readAiTab();
  const ocrTab1 = await s.readOcrTab();
  await s.shot('48-ai-ocr-failed.png');
  check(
    'E1',
    'OCR 失败（tessdata 404）→ 触发 AI：红线 direct finding → 图片「疑似」非「违规」非「识别失败」；卡片「疑似（AI 直接识别）」；AI 页签含触发原因 OCR 失败；OCR 页签展示 AI 转写文本',
    reqs1.length === 1 &&
      Boolean(q1) &&
      q1.cls.includes('status-suspected') &&
      !q1.cls.includes('status-violation') &&
      !q1.cls.includes('status-failed') &&
      hits1.badge === '疑似' &&
      hits1.cards.length === 1 &&
      hits1.cards[0].certainty === '疑似（AI 直接识别）' &&
      hits1.boxes.some((b) => b.title.startsWith('[AI直接识别]')) &&
      aiTab1.includes('OCR 失败') &&
      aiTab1.includes('全网最低价') &&
      ocrTab1.includes('高端品质 值得信赖'),
    { requests: reqs1.length, status: q1?.cls, badge: hits1.badge, cards: hits1.cards.map((c) => `${c.term}|${c.certainty}`), aiTab: aiTab1.slice(0, 180), ocrTab: ocrTab1.slice(0, 140) },
  );

  /* 2) OCR 失败 + AI 无 findings 且 unreadable → failed + 人工复核提示 */
  const reqs2 = await s.runAuditWith([{ kind: 'ok', content: AI_UNREADABLE_CONTENT }]);
  const q2 = (await s.readQueue()).find((x) => x.name === 's5-hit.png');
  await s.select('s5-hit.png');
  const hits2 = await s.readHitsTab();
  const aiTab2 = await s.readAiTab();
  const json2 = await s.exportJson('ai-v14-ocrfailed-unreadable.json');
  const j2 = (json2.items || []).find((it) => it.name === 's5-hit.png');
  check(
    'E2',
    'OCR 失败 + AI 无 findings 且 readable=unreadable → 不落「通过」，为「识别失败」+ 错误含「未能读出图片文字，请人工复核」；JSON status/finalConclusion=failed、ai.status=ok、matches 为空',
    reqs2.length === 1 &&
      Boolean(q2) &&
      q2.cls.includes('status-failed') &&
      !q2.cls.includes('status-passed') &&
      hits2.badge === '识别失败' &&
      /未能读出图片文字/.test(hits2.desc) &&
      hits2.desc.includes('人工复核') &&
      hits2.cards.length === 0 &&
      j2?.status === 'failed' &&
      j2?.finalConclusion === 'failed' &&
      j2?.ai?.status === 'ok' &&
      j2?.ai?.readable === 'unreadable' &&
      (j2?.matches || []).length === 0 &&
      json2.summary?.aiFailed === 0,
    { requests: reqs2.length, status: q2?.cls, desc: hits2.desc.slice(0, 220), ai: { status: j2?.ai?.status, readable: j2?.ai?.readable }, final: j2?.finalConclusion, tab: aiTab2.slice(0, 140) },
  );

  const realErr5 = s.realErrors();
  check('E3', 'S5 无 pageerror、无非预期 console error（tessdata 404 资源日志单列）', report.pageErrors.filter((e) => e.session === s.name).length === 0 && realErr5.length === 0, { realErrors: realErr5.slice(0, 4), ignored: s.errors.length - realErr5.length });
  await s.context.close();
} catch (error) {
  check('S5', 'OCR 失败兜底验证', false, String(error && error.stack ? error.stack : error));
}

/* ========================= S6 取消竞态（AI 在途） ========================== */
try {
  const seedAlways = {
    settings: JSON.stringify({ version: 2, enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original', always: true, rememberKey: true }),
    localKey: 'sk-test-qa',
  };
  const s = await openSession(browser, { name: 'S6-取消竞态', seed: seedAlways });
  const { page } = s;
  await s.goto();
  const hit = await s.makeImage('hit');
  await s.upload('s6-hit.png', hit);

  const rounds = [];
  for (let round = 1; round <= 2; round += 1) {
    s.plan([{ kind: 'ok', content: AI_DIRECT_CONTENT, delayMs: 6000 }]);
    const reqBefore = s.aiRequests.length;
    await s.startAudit();
    const sawAi = await waitUntil(() => s.aiRequests.length > reqBefore, 30000, 80);
    await sleep(150);
    const cancelBtn = page.locator('.topbar .btn', { hasText: '取消审核' });
    const cancelVisible = (await cancelBtn.count()) > 0;
    let restoreMs = -1;
    if (cancelVisible) {
      const t0 = Date.now();
      await cancelBtn.click();
      try {
        await page.waitForFunction(() => Array.from(document.querySelectorAll('.topbar .btn')).some((b) => (b.textContent ?? '').includes('开始审核')), null, { timeout: 6000, polling: 40 });
        restoreMs = Date.now() - t0;
      } catch {
        restoreMs = -1;
      }
    }
    await sleep(900);
    const q = (await s.readQueue()).find((x) => x.name === 's6-hit.png');
    const json = await s.exportJson(`ai-v14-cancel-round${round}.json`);
    const item = (json.items || [])[0];
    rounds.push({
      round,
      sawAi,
      cancelVisible,
      restoreMs,
      status: q?.cls,
      aiStatus: item?.ai?.status ?? null,
      itemStatus: item?.status ?? null,
      aiFailedSummary: json.summary?.aiFailed ?? null,
      buttonBack: (await page.locator('.topbar .btn', { hasText: '开始审核' }).count()) > 0,
    });
  }
  await s.shot('49-ai-cancel.png');
  const allOk = rounds.every(
    (r) =>
      r.sawAi &&
      r.cancelVisible &&
      r.restoreMs >= 0 &&
      r.restoreMs <= 1500 &&
      r.buttonBack &&
      r.aiFailedSummary === 0 &&
      (r.aiStatus === null || r.aiStatus === 'cancelled') &&
      r.itemStatus !== 'failed' &&
      r.itemStatus !== 'processing',
  );
  check(
    'F1',
    '取消审核竞态（AI 在途 6s 延迟）2 轮：AI 请求发出后立即取消 → 按钮 1.5s 内恢复「开始审核」不卡死、可再次审核；ai.status=cancelled 或回待审核，不计失败（summary.aiFailed=0）',
    allOk,
    rounds,
  );
  const pageErrs6 = report.pageErrors.filter((e) => e.session === s.name);
  const realErr6 = s.realErrors();
  check('F2', 'S6 取消竞态期间无 pageerror、无非预期 console error（abort 资源日志单列）', pageErrs6.length === 0 && realErr6.length === 0, { pageErrors: pageErrs6, realErrors: realErr6.slice(0, 4), ignored: s.errors.length - realErr6.length });
  await s.context.close();
} catch (error) {
  check('S6', '取消竞态验证', false, String(error && error.stack ? error.stack : error));
}

/* ================================= 收尾 =================================== */
report.endedAt = new Date().toISOString();
report.summary = {
  pass: results.filter((r) => r.status === 'PASS').length,
  fail: results.filter((r) => r.status === 'FAIL').length,
  info: results.filter((r) => r.status === 'INFO').length,
};
report.mockAiRequestsCount = report.mockAiRequests.length;
report.externalRequestsCount = report.externalRequests.length;
fs.writeFileSync(path.join(QA, 'verify-ai-result.json'), JSON.stringify(report, null, 2));
console.log('\n================ QA-AI SUMMARY ================');
console.log(JSON.stringify(report.summary));
console.log('mockAiRequests（已拦截，不出网）:', report.mockAiRequests.length);
console.log('externalRequests:', report.externalRequests.length, report.externalRequests.slice(0, 5));
console.log('pageErrors:', report.pageErrors.length, report.pageErrors.slice(0, 5));
console.log('consoleErrors:', report.consoleErrors.length, report.consoleErrors.slice(0, 5));
const failed = results.filter((r) => r.status === 'FAIL');
if (failed.length) {
  console.log('\nFAILED CHECKS:');
  for (const f of failed) console.log(` - [${f.id}] ${f.desc} :: ${f.detail.slice(0, 500)}`);
}
await browser.close();
process.exit(failed.length ? 1 : 0);
