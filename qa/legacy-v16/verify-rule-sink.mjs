/**
 * QA 独立端到端验证：AI 发现 → 一键沉淀为规则（v15 自优化闭环）
 *   node qa/verify-rule-sink.mjs
 *
 * 独立于工程师的 qa/verify.mjs（B16）：自建脚本、自造文案图、自造 AI mock 响应；
 * 所有 api.deepseek.com 请求由 page.route 拦截，未匹配的一律 abort，绝不真实出网。
 * 仅使用假 Key（sk-test-qa-rulesink 占位），不打印 / 不保存任何真实 Key。
 *
 * 会话 A（核心闭环）：
 *   A1  AI 已开启但「全部触发」关闭；上传自造图 → 本地 OCR 通过、0 次 AI 请求
 *   A2  手动「AI 复核此图」（mock：红线 finding + 灰度 finding）→ 疑似；
 *       AI 页签 2 项仅非灰度项有「沉淀为规则」按钮，灰度项显示「灰度提醒不生成规则」；
 *       命中卡片 origin-ai-direct + 底部「沉淀为规则」
 *   A3  命中卡片 → 弹窗预填（新建模式）→ 取消不落盘（规则 141 条不变、图片仍疑似）
 *   A4  AI 页签「沉淀为规则」→ 确认 → 规则 142 条（custom / enabled / rule- 前缀 / 说明含 AI 依据）、
 *       落 localStorage；当前图立即复验：吸收 ai-direct、状态升为违规、保留 AI 判定理由与改写建议、卡片按钮消失；
 *       toast 组合文案
 *   A5  重复沉淀同一 finding → 弹窗识别为「补充到现有规则」→ unchanged，toast「规则库已包含该表述…无需重复添加」
 *   A6  规则库弹窗可见新规则（来源 自建 / 说明 / 已启用）
 *   A7  导出 JSON 报告包含新规则（ruleLibrary.rules）
 *   A8  关闭 AI 开关 → 上传同文案新图 → 0 次 AI 请求、本地 OCR 直接命中违规
 *   A9  刷新页面 → 规则持久化 142 条 → 关 AI 再审新图 → 直接命中
 *
 * 会话 B（边界 / 对抗）：
 *   B1  AI 发现的 quote 是 OCR 未读出的表述（纯视觉/艺术字）→ 沉淀后当前图不命中：
 *       toast 提示未命中、状态不变仍疑似、规则已入库；命中卡片仍在
 *   B2  命中卡片「沉淀为规则」→ 弹窗修改 类别 / 级别 / 方式 / 别名 / 说明 → 落库字段按用户编辑生效；
 *       点击沉淀按钮不触发命中卡片选中（stopPropagation）
 *   B3  连续沉淀第二条 finding → 两条独立规则
 *   B4  弹窗切换「新建 / 补充」、空 term 报错不关窗、非法正则报错、回溯风险正则报错、取消不落盘
 *   B5  补充到现有「已禁用」规则：弹窗提示已禁用 → 保存后规则启用 + 追加别名 → 当前图 OCR 命中升级违规
 *   B6  现有启用规则命中（ruleId=builtin-13）→ 卡片按钮「完善规则（加别名）」→ 保存为别名 → 新图直接命中
 *   B7  AI 转写命中（origin=ai）卡片无沉淀按钮；AI 页签无 finding 时也无
 *   B8  OCR 命中被 AI 补充建议（吸收 ai-direct）的卡片无沉淀按钮（仅 ai-direct 卡片有）
 *   B9  弹窗打开时：全局粘贴不新增图片、弹窗输入框粘贴文本不被劫持、方向键不切换图片；关闭后恢复
 *   B10 键盘：命中卡片为 div[role=button][tabindex=0]，Enter / Space 可选中
 *   B11 AI 复核运行中命中卡片的沉淀按钮仍可点（记录行为，评估是否需禁用）→ 流程自洽无报错
 *   B12 弹窗 1440×900 与 1280×800 不溢出
 *   B13 刷新后持久化（新规则 + 别名）
 *
 * 产物：qa/verify-rule-sink-result.json、qa/logs/verify-rule-sink.log、qa/shots/60-*.png
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const QA = path.resolve('qa');
const SHOTS = path.join(QA, 'shots');
const LOGS = path.join(QA, 'logs');
for (const dir of [SHOTS, LOGS]) fs.mkdirSync(dir, { recursive: true });
const LOG_FILE = path.join(LOGS, 'verify-rule-sink.log');
fs.writeFileSync(LOG_FILE, '');

const BUILTIN_TOTAL = 141;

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
  const line = `${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}${text ? ` :: ${text.slice(0, 320)}` : ''}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, `${line}\n`);
  return pass;
}
function info(id, desc, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: 'INFO', detail: text });
  report.notes.push({ id, desc, detail: text });
  const line = `INFO [${id}] ${desc} :: ${text.slice(0, 320)}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, `${line}\n`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------ AI mock 响应构造 ----------------------------- */

/** 合规（无 findings） */
const AI_CLEAN = {
  readable: 'clear',
  overall: { conclusion: '合规', level: '无', summary: '未发现风险表述' },
  findings: [],
  pending: [],
  terms: [],
  lines: [],
  note: '',
};

/** 构造一条 AI finding（box 为 0-1000 归一化坐标） */
function finding(spec = {}) {
  return {
    quote: spec.quote,
    issue: spec.issue || '绝对化用语',
    riskLevel: spec.riskLevel || '红线',
    riskType: spec.riskType || '法律强制要求',
    ruleIds: spec.ruleIds || [],
    box: spec.box || [0, 0, 1000, 1000],
    confidence: spec.confidence === undefined ? 92 : spec.confidence,
    reason: spec.reason || '《广告法》第九条禁止使用绝对化用语',
    suggestion: spec.suggestion || '改为：高强度合金',
    pending: spec.pending || [],
  };
}

function aiResult(spec = {}) {
  const findings = spec.findings || [];
  return {
    readable: spec.readable || 'clear',
    overall: spec.overall || {
      conclusion: spec.conclusion || (findings.length ? '红线必改' : '合规'),
      level: spec.level || (findings.length ? '红线' : '无'),
      summary: spec.summary || (findings.length ? '发现风险表述，建议人工复核' : '未发现风险表述'),
    },
    findings,
    pending: spec.pending || [],
    terms: spec.terms || [],
    lines: spec.lines || [],
    note: spec.note || '',
  };
}

/* --------------------------------- 会话工厂 -------------------------------- */

async function openSession(browser, opts = {}) {
  const name = opts.name || 'session';
  const viewport = opts.viewport || { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
  // AI 配置 seed：仅首次（localStorage 为空时）写入，避免刷新时覆盖用户后来的开关
  // v16 适配：本脚本 A1 验证「AI 已开启但仅兜底触发 → 0 次 AI 请求」，必须显式写 version: 2 + always: false
  //（写成 version 1 会被 v16 的 v1→v2 迁移强制改成 always=true，导致每张图都发请求）
  await context.addInitScript(() => {
    try {
      if (!window.localStorage.getItem('tushan.ai.v1')) {
        window.localStorage.setItem(
          'tushan.ai.v1',
          JSON.stringify({
            version: 2,
            enabled: true,
            model: 'deepseek-flash',
            baseUrl: 'https://api.deepseek.com',
            detail: 'original',
            always: false,
            rememberKey: true,
          }),
        );
      }
      if (!window.localStorage.getItem('tushan.ai.key.v1')) {
        window.localStorage.setItem('tushan.ai.key.v1', 'sk-test-qa-rulesink');
      }
    } catch {
      /* ignore */
    }
  });

  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  const s = {
    name,
    context,
    page,
    errors: [],
    aiRequests: [],
    aiQueue: [],
    aiDefault: { delayMs: 0, body: AI_CLEAN },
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

  await page.route('**/chat/completions', async (route) => {
    const spec = s.aiQueue.length ? s.aiQueue.shift() : s.aiDefault;
    s.aiRequests.push({ url: route.request().url(), body: (route.request().postData() || '').slice(0, 400) });
    if (spec.delayMs > 0) await sleep(spec.delayMs);
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'mock-chatcmpl-rulesink',
          choices: [
            { finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(spec.body || AI_CLEAN) } },
          ],
        }),
      });
    } catch {
      /* 请求已被客户端 abort 或页面已关闭 */
    }
  });

  await page.route('**/models', async (route) => {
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

  /* ------------------------------ 会话内工具 ------------------------------ */

  s.nextAi = (spec) => {
    s.aiQueue.push({ delayMs: spec.delayMs || 0, body: spec.body || AI_CLEAN });
  };

  s.goto = async () => {
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForTimeout(450);
  };

  s.shot = async (fileName) => {
    await page.screenshot({ path: path.join(SHOTS, fileName) });
    report.screenshots.push(fileName);
  };

  s.readQueue = async () =>
    page.$$eval('.queue-item', (els) =>
      els.map((el) => ({
        name: (el.querySelector('.queue-name')?.textContent ?? '').trim(),
        status: (el.querySelector('.queue-status')?.textContent ?? '').trim(),
        hits: (el.querySelector('.queue-hits')?.textContent ?? '').trim(),
        err: (el.querySelector('.queue-err')?.textContent ?? '').trim(),
        selected: el.classList.contains('selected'),
        cls: el.className,
      })),
    );
  s.queueCount = async () => page.locator('.queue-item').count();
  s.selectedName = async () => {
    const sel = await page.$('.queue-item.selected .queue-name');
    return sel ? ((await sel.textContent()) ?? '').trim() : '';
  };
  s.toastText = async () => {
    const el = await page.$('.app-toast');
    return el ? ((await el.innerText()) ?? '').replace(/\s+/g, ' ').trim() : '';
  };
  s.waitToast = async (re, timeout = 8000) => {
    await page
      .waitForFunction(
        (src) => {
          const el = document.querySelector('.app-toast');
          return !!el && new RegExp(src).test(el.innerText || '');
        },
        re.source,
        { timeout, polling: 80 },
      )
      .catch(() => undefined);
    await page.waitForTimeout(140);
    return s.toastText();
  };
  s.waitToastGone = async (timeout = 8000) => {
    await page
      .waitForFunction(() => !document.querySelector('.app-toast'), null, { timeout, polling: 100 })
      .catch(() => undefined);
  };

  /** canvas 生成 800×800 文案图（文案均不被 141 条内置规则命中，除 'ocrhit'） */
  s.makeImage = async (kind) => {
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
        sink: ['航天级钛合金', '终身换新'],
        pass: ['纯棉T恤 舒适透气', '亲肤面料 柔软耐穿'],
        rush: ['抢疯了', '手慢无'],
        rush2: ['抢购潮来袭', '全新上市'],
        ocrhit: ['全网最低价', '全场包邮'],
      };
      const lines = LINES[k] || LINES.pass;
      lines.forEach((line, i) => g.fillText(line, 60, 270 + i * 130));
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
  s.runAudit = async () => {
    await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
    await s.waitAuditDone();
  };

  s.waitStatus = async (fileName, cls, timeout = 60000) => {
    await page.waitForFunction(
      ({ n, c }) => {
        const el = Array.from(document.querySelectorAll('.queue-item')).find(
          (x) => (x.querySelector('.queue-name')?.textContent ?? '').trim() === n,
        );
        return Boolean(el && el.classList.contains(c));
      },
      { n: fileName, c: cls },
      { timeout, polling: 250 },
    );
    await page.waitForTimeout(420);
  };

  s.ruleCount = async () => (await page.locator('.rules-count').innerText()).replace(/\s+/g, '');
  s.aiBtn = async () => (await page.locator('.ai-status').innerText()).replace(/\s+/g, ' ').trim();
  s.storedRules = async () =>
    page.evaluate(() => {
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

  /** 读 OCR 全文 Tab 的逐行文本（拼接去空白后即为 OCR 归一化前的原文） */
  s.readOcr = async () => {
    await page.locator('.detail-tab', { hasText: 'OCR 全文' }).click();
    await page.waitForTimeout(300);
    return page.evaluate(() => {
      const lines = Array.from(document.querySelectorAll('.ocr-text .ocr-line')).map((el) =>
        (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
      return { lines, text: lines.join('').replace(/\s+/g, '') };
    });
  };

  /** 读命中详情 Tab 的命中卡片 */
  s.readHits = async () => {
    await page.locator('.detail-tab', { hasText: '命中详情' }).click();
    await page.waitForTimeout(300);
    return page.evaluate(() => ({
      badge: (document.querySelector('.verdict-badge')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      cards: Array.from(document.querySelectorAll('.hit-card')).map((el) => {
        const sinkEl = el.querySelector('[data-testid="hit-sink-btn"]');
        return {
          cls: el.className,
          tag: el.tagName,
          role: el.getAttribute('role') || '',
          tabIndex: el.getAttribute('tabindex') || '',
          term: (el.querySelector('.hit-term')?.textContent ?? '').trim(),
          certainty: (el.querySelector('.chip.certainty')?.textContent ?? '').trim(),
          quote: (el.querySelector('.hit-quote')?.textContent ?? '').trim(),
          sub: (el.querySelector('.hit-card-sub')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
          advice: (el.querySelector('.hit-ai-advice')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
          sink: sinkEl ? (sinkEl.textContent ?? '').replace(/\s+/g, ' ').trim() : '',
          sinkDisabled: sinkEl ? Boolean(sinkEl.disabled) : null,
          hasSinkRow: Boolean(el.querySelector('.hit-sink-row')),
          active: el.classList.contains('active'),
        };
      }),
    }));
  };

  /** 读 AI 识图 Tab */
  s.readAiTab = async () => {
    await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
    await page.waitForTimeout(320);
    return page.evaluate(() => {
      const findings = Array.from(document.querySelectorAll('.ai-finding')).map((el, index) => ({
        index,
        risk: (el.querySelector('.ai-finding-head .chip.risk')?.textContent ?? '').trim(),
        issue: (el.querySelector('.ai-finding-issue')?.textContent ?? '').trim(),
        quote: (el.querySelector('.ai-finding-quote')?.textContent ?? '').trim(),
        sinkId: el.querySelector('[data-testid^="ai-finding-sink-"]')?.getAttribute('data-testid') || '',
        sinkText: (el.querySelector('.ai-finding-sink')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        grayNote: (el.querySelector('.ai-finding-gray-note')?.textContent ?? '').trim(),
      }));
      return {
        findings,
        panelText: (document.querySelector('.ai-panel')?.innerText ?? '').replace(/\s+/g, ' ').trim(),
        emptyText: (document.querySelector('.detail-body .detail-empty')?.innerText ?? '').replace(/\s+/g, ' ').trim(),
        running: Boolean(document.querySelector('.detail-body .spin')),
      };
    });
  };

  /** 读「沉淀为规则」弹窗当前状态 */
  s.readDialog = async () =>
    page.evaluate(() => {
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
        exceptions: val('[data-testid="ai-rule-exceptions"]'),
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

  s.waitDialog = async () => {
    await page.waitForSelector('[data-testid="ai-rule-dialog"]', { timeout: 8000 });
    await page.waitForTimeout(360);
  };
  s.waitDialogClosed = async () => {
    await page.waitForFunction(() => !document.querySelector('[data-testid="ai-rule-dialog"]'), null, { timeout: 6000 });
    await page.waitForTimeout(320);
  };
  s.cancelDialog = async () => {
    await page.locator('[data-testid="ai-rule-cancel"]').click();
    await s.waitDialogClosed();
  };
  s.confirmDialog = async () => {
    await page.locator('[data-testid="ai-rule-confirm"]').click();
  };

  /** 点击 AI 页签的手动复核按钮（AI 复核此图 / 重新 AI 识别） */
  s.clickAiReview = async () => {
    await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
    await page.waitForTimeout(280);
    await page.locator('.detail-body .btn', { hasText: /AI 复核此图|重新 AI 识别/ }).first().click();
  };

  /** 打开 AI 设置弹窗切换「启用」开关（保留 Key） */
  s.toggleAi = async () => {
    await page.locator('.ai-status').click();
    await page.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
    await page.waitForTimeout(320);
    await page.locator('[data-testid="ai-enabled-switch"] .MuiSwitch-root').click();
    await page.waitForTimeout(200);
    await page.locator('[data-testid="ai-save-btn"]').click();
    await page.waitForFunction(() => !document.querySelector('.ai-dialog'), null, { timeout: 6000 });
    await page.waitForTimeout(380);
  };

  s.openRules = async () => {
    await page.locator('.rules-status').click();
    await page.waitForSelector('.rules-dialog', { timeout: 8000 });
    await page.waitForTimeout(360);
  };
  s.closeRules = async () => {
    await page.locator('.rules-dialog .dialog-head .icon-btn').click();
    await page.waitForFunction(() => !document.querySelector('.rules-dialog'), null, { timeout: 6000 });
    await page.waitForTimeout(300);
  };

  /** 合成真实 ClipboardEvent('paste') 注入（携带真实图片字节 / 文本） */
  s.paste = async (files, opts = {}) =>
    page.evaluate(
      ({ fileList, targetSel, text }) => {
        const toFile = (f) => {
          const bin = atob(f.b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
          return new File([arr], f.name, { type: f.type });
        };
        const dt = new DataTransfer();
        if (text) dt.setData('text/plain', text);
        for (const f of fileList) dt.items.add(toFile(f));
        const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
        const target = targetSel ? document.querySelector(targetSel) : window;
        if (!target) return { ok: false, error: `target not found: ${targetSel}` };
        const notPrevented = target.dispatchEvent(ev);
        return { ok: true, prevented: ev.defaultPrevented, notPrevented, files: dt.files ? dt.files.length : 0 };
      },
      { fileList: files, targetSel: opts.targetSel || null, text: opts.text || '' },
    );

  s.realErrors = () => s.errors.filter((t) => !/Failed to load resource/i.test(t));

  return s;
}

/* --------------------------------- 启动 ------------------------------------ */
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

/* ====================== A. 核心闭环（OCR 通过 → AI → 沉淀 → 免 AI） ============== */
try {
  const s = await openSession(browser, { name: 'A-核心闭环' });
  const { page } = s;
  await s.goto();

  /* ---- A1 上传自造图 → OCR 通过、0 次 AI 请求 ---- */
  const imgA = await s.makeImage('sink');
  await s.upload('sink-a.png', imgA);
  const reqBeforeA1 = s.aiRequests.length;
  await s.runAudit();
  const qA1 = await s.readQueue();
  const itemA1 = qA1.find((q) => q.name === 'sink-a.png');
  await s.select('sink-a.png');
  const ocrA1 = await s.readOcr();
  const quoteA = ocrA1.text;
  const countA1 = await s.ruleCount();
  const aiBtnA1 = await s.aiBtn();
  check(
    'A1',
    'AI 已开启（always 关闭）时上传自造文案图：本地 OCR 通过（passed）、未命中任何内置规则、0 次 AI 请求；规则库 141/141',
    Boolean(itemA1) &&
      itemA1.cls.includes('status-passed') &&
      s.aiRequests.length === reqBeforeA1 &&
      quoteA.length >= 4 &&
      aiBtnA1.includes('已开启') &&
      countA1 === `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}`,
    { status: itemA1?.cls, aiRequests: s.aiRequests.length - reqBeforeA1, aiBtn: aiBtnA1, count: countA1, ocr: ocrA1.lines },
  );

  /* ---- A2 手动 AI 复核 → 疑似；AI 页签仅非灰度项有沉淀按钮；命中卡片有沉淀按钮 ---- */
  s.nextAi({
    body: aiResult({
      findings: [
        finding({
          quote: quoteA,
          issue: '绝对化用语',
          riskLevel: '红线',
          riskType: '法律强制要求',
          ruleIds: [],
          reason: '《广告法》第九条禁止使用绝对化用语',
          suggestion: '改为：高强度合金',
          pending: ['补充材质检测报告'],
        }),
        finding({
          quote: '高端品质',
          issue: '绝对化用语',
          riskLevel: '灰度',
          riskType: '商业建议',
          confidence: 60,
          reason: '主观感受词，无具体可验证事实',
          suggestion: '可保留（建议补备注说明）',
          box: [100, 100, 300, 200],
        }),
      ],
      summary: '发现 1 项红线风险 + 1 项灰度提醒',
    }),
  });
  await s.clickAiReview();
  await s.waitStatus('sink-a.png', 'status-suspected');
  const aiTabA2 = await s.readAiTab();
  const hitsA2 = await s.readHits();
  const itemA2 = (await s.readQueue()).find((q) => q.name === 'sink-a.png');
  await s.shot('60-rule-sink-suspected.png');
  check(
    'A2',
    '手动「AI 复核此图」：图片 通过 → 疑似；AI 页签问题清单 2 项，仅非灰度项有「沉淀为规则」按钮（ai-finding-sink-0），灰度项显示「灰度提醒不生成规则」；命中卡片 1 张 origin-ai-direct，底部「沉淀为规则」',
    Boolean(itemA2) &&
      itemA2.cls.includes('status-suspected') &&
      aiTabA2.findings.length === 2 &&
      aiTabA2.findings[0].sinkId === 'ai-finding-sink-0' &&
      aiTabA2.findings[0].sinkText === '沉淀为规则' &&
      aiTabA2.findings[0].risk === '红线' &&
      aiTabA2.findings[1].sinkId === '' &&
      aiTabA2.findings[1].sinkText === '' &&
      aiTabA2.findings[1].grayNote === '灰度提醒不生成规则' &&
      hitsA2.cards.length === 1 &&
      hitsA2.cards[0].cls.includes('origin-ai-direct') &&
      hitsA2.cards[0].sink === '沉淀为规则' &&
      hitsA2.cards[0].hasSinkRow === true,
    {
      status: itemA2?.cls,
      findings: aiTabA2.findings.map((f) => `${f.risk}|${f.sinkId}|${f.sinkText}|${f.grayNote}`),
      cards: hitsA2.cards.map((c) => `${c.term}|${c.sink}`),
    },
  );

  /* ---- A3 命中卡片 → 弹窗（新建模式预填）→ 取消不落盘 ---- */
  await page.locator('[data-testid="hit-sink-btn"]').click();
  await s.waitDialog();
  const dlgA3 = await s.readDialog();
  await s.shot('60-rule-sink-dialog-new.png');
  await s.cancelDialog();
  const countA3 = await s.ruleCount();
  const storedA3 = await s.storedRules();
  const itemA3 = (await s.readQueue()).find((q) => q.name === 'sink-a.png');
  check(
    'A3',
    '点击命中卡片「沉淀为规则」→ 弹窗新建模式：term=AI 原文、mode=word、category=极限夸大、severity=high、说明以「依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：」开头、确认按钮「加入规则库」、无目标选择；取消后不落盘（仍 141 条、图片仍疑似）',
    dlgA3.open &&
      dlgA3.term === quoteA &&
      dlgA3.quote.includes(quoteA) &&
      dlgA3.mode === 'word' &&
      dlgA3.category === '极限夸大' &&
      dlgA3.severity === 'high' &&
      String(dlgA3.description).startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语') &&
      dlgA3.confirmText === '加入规则库' &&
      dlgA3.cancelText === '取消' &&
      dlgA3.hasTargetExisting === false &&
      dlgA3.hasTargetNew === false &&
      dlgA3.error === '' &&
      dlgA3.bodyText.includes('补充材质检测报告') &&
      countA3 === `${BUILTIN_TOTAL}/${BUILTIN_TOTAL}` &&
      storedA3.count === BUILTIN_TOTAL &&
      storedA3.rules.every((r) => r.term !== quoteA) &&
      Boolean(itemA3) &&
      itemA3.cls.includes('status-suspected'),
    { dialog: { term: dlgA3.term, mode: dlgA3.mode, cat: dlgA3.category, sev: dlgA3.severity, desc: String(dlgA3.description).slice(0, 80), confirm: dlgA3.confirmText }, count: countA3, stored: storedA3.count, status: itemA3?.cls },
  );

  /* ---- A4 AI 页签「沉淀为规则」→ 确认 → 规则 +1、落库、当前图复验吸收 ai-direct → 违规 ---- */
  await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  const dlgA4 = await s.readDialog();
  await s.confirmDialog();
  await s.waitDialogClosed();
  await page.waitForTimeout(650);
  const toastA4 = await s.toastText();
  const countA4 = await s.ruleCount();
  const storedA4 = await s.storedRules();
  const newRuleA = storedA4.rules.find((r) => r.term === quoteA);
  const itemA4 = (await s.readQueue()).find((q) => q.name === 'sink-a.png');
  const hitsA4 = await s.readHits();
  await s.shot('61-rule-sink-rematched.png');
  check(
    'A4',
    '确认沉淀：规则库 141 → 142（id rule- 前缀 / source custom / enabled / category 极限夸大 / severity high / 说明含 AI 依据）、写入 localStorage；当前图立即用已有 OCR 复验：新 OCR 命中吸收 ai-direct → 违规、卡片来源 OCR（确定）、保留 AI 判定理由与改写建议、沉淀按钮消失；toast 含「已加入规则库「…」」+「当前图片 OCR 文本已命中 +1 处」+「判定更新为「违规」」',
    dlgA4.term === quoteA &&
      countA4 === `${BUILTIN_TOTAL + 1}/${BUILTIN_TOTAL + 1}` &&
      storedA4.version === 2 &&
      storedA4.count === BUILTIN_TOTAL + 1 &&
      Boolean(newRuleA) &&
      String(newRuleA.id).startsWith('rule-') &&
      newRuleA.source === 'custom' &&
      newRuleA.enabled === true &&
      newRuleA.category === '极限夸大' &&
      newRuleA.severity === 'high' &&
      newRuleA.mode === 'word' &&
      Array.isArray(newRuleA.aliases) &&
      newRuleA.aliases.length === 0 &&
      String(newRuleA.description).startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：') &&
      Boolean(itemA4) &&
      itemA4.cls.includes('status-violation') &&
      hitsA4.cards.length === 1 &&
      hitsA4.cards[0].term === quoteA &&
      !hitsA4.cards[0].cls.includes('origin-ai') &&
      hitsA4.cards[0].certainty === '确定' &&
      hitsA4.cards[0].sub.includes('OCR 置信度') &&
      hitsA4.cards[0].advice.includes('判定理由：《广告法》第九条禁止使用绝对化用语') &&
      hitsA4.cards[0].advice.includes('改写建议：改为：高强度合金') &&
      hitsA4.cards[0].sink === '' &&
      toastA4.includes(`已加入规则库「${quoteA}」`) &&
      toastA4.includes('当前图片 OCR 文本已命中 +1 处') &&
      toastA4.includes('判定更新为「违规」'),
    {
      count: countA4,
      stored: storedA4.count,
      newRule: newRuleA ? `${newRuleA.id}|${newRuleA.source}|${newRuleA.enabled}|${newRuleA.category}|${newRuleA.severity}|${newRuleA.mode}` : null,
      status: itemA4?.cls,
      cards: hitsA4.cards.map((c) => `${c.term}|${c.certainty}|${c.cls.includes('origin-ai')}|${c.sink}|${c.advice.slice(0, 60)}`),
      toast: toastA4,
    },
  );

  /* ---- A5 重复沉淀同一 finding → 补充模式 → unchanged ---- */
  await s.waitToastGone();
  await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  const dlgA5 = await s.readDialog();
  await s.confirmDialog();
  await s.waitDialogClosed();
  await page.waitForTimeout(600);
  const toastA5 = await s.toastText();
  const countA5 = await s.ruleCount();
  const storedA5 = await s.storedRules();
  const itemA5 = (await s.readQueue()).find((q) => q.name === 'sink-a.png');
  await s.shot('62-rule-sink-unchanged.png');
  check(
    'A5',
    '重复沉淀同一 finding：弹窗识别为「补充到现有规则」（targetRuleId=新规则、默认补充模式、确认按钮「补充到规则库」）→ 确认后 unchanged：toast「规则库已包含该表述（「…」），无需重复添加」、规则仍 142 条且不重复、图片仍违规',
    dlgA5.hasTargetExisting === true &&
      dlgA5.existingChecked === true &&
      dlgA5.confirmText === '补充到规则库' &&
      dlgA5.term === quoteA &&
      dlgA5.bodyText.includes(`补充到现有规则「${quoteA}」`) &&
      toastA5.includes('规则库已包含该表述') &&
      toastA5.includes('无需重复添加') &&
      countA5 === `${BUILTIN_TOTAL + 1}/${BUILTIN_TOTAL + 1}` &&
      storedA5.count === BUILTIN_TOTAL + 1 &&
      storedA5.rules.filter((r) => r.term === quoteA).length === 1 &&
      Boolean(itemA5) &&
      itemA5.cls.includes('status-violation'),
    { dialog: { existing: dlgA5.existingChecked, term: dlgA5.term, confirm: dlgA5.confirmText }, toast: toastA5, count: countA5, stored: storedA5.count, status: itemA5?.cls },
  );

  /* ---- A6 规则库弹窗可见新规则（来源 自建 / 说明 / 已启用） ---- */
  await s.waitToastGone();
  await s.openRules();
  await page.locator('.rules-dialog .rules-search input').fill(quoteA);
  await page.waitForTimeout(350);
  const ruleRowA6 = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.rules-dialog .rules-table tbody tr'));
    const row = rows[0];
    if (!row) return null;
    return {
      rows: rows.length,
      term: (row.querySelector('.term-cell code')?.textContent ?? '').trim(),
      category: (row.querySelector('.cat-tag')?.textContent ?? '').trim(),
      severity: (row.querySelector('.chip')?.textContent ?? '').trim(),
      mode: (row.querySelector('.mode-cell')?.textContent ?? '').trim(),
      alias: (row.querySelector('.alias-cell')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      desc: (row.querySelector('.desc-cell')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      source: (row.querySelector('.source-tag')?.textContent ?? '').trim(),
      sourceCls: row.querySelector('.source-tag')?.className || '',
      enabled: Boolean(row.querySelector('.col-switch input')?.checked),
    };
  });
  await s.shot('63-rule-sink-rules-dialog.png');
  await s.closeRules();
  check(
    'A6',
    '规则库弹窗搜索新词：仅 1 行，词/类别 极限夸大/级别 高/方式 精确词/来源「自建」（source-tag custom）/说明以「依据【AI 识图补充」开头/开关为启用',
    Boolean(ruleRowA6) &&
      ruleRowA6.rows === 1 &&
      ruleRowA6.term === quoteA &&
      ruleRowA6.category === '极限夸大' &&
      ruleRowA6.severity === '高' &&
      ruleRowA6.mode === '精确词' &&
      ruleRowA6.source === '自建' &&
      ruleRowA6.sourceCls.includes('custom') &&
      ruleRowA6.desc.startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】') &&
      ruleRowA6.enabled === true,
    ruleRowA6,
  );

  /* ---- A7 导出 JSON 包含新规则 ---- */
  let exportJson = null;
  try {
    await page.locator('.topbar .btn', { hasText: '导出' }).click();
    await page.waitForTimeout(300);
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('.export-menu .MuiMenuItem-root', { hasText: 'JSON' }).click(),
    ]);
    const filePath = await download.path();
    exportJson = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    exportJson = null;
    info('A7', 'JSON 导出下载失败', String(error && error.message ? error.message : error));
  }
  const exportedRule = exportJson
    ? (exportJson.ruleLibrary?.rules ?? []).find((r) => r.term === quoteA)
    : null;
  check(
    'A7',
    '导出 JSON 完整报告：ruleLibrary.total=142，rules 含新规则（source custom / enabled true / description 含 AI 依据）；items[0].status=violation',
    Boolean(exportJson) &&
      exportJson.ruleLibrary?.total === BUILTIN_TOTAL + 1 &&
      Boolean(exportedRule) &&
      exportedRule.source === 'custom' &&
      exportedRule.enabled === true &&
      String(exportedRule.description).startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】') &&
      exportJson.items?.[0]?.status === 'violation',
    exportJson
      ? { total: exportJson.ruleLibrary?.total, exportedRule: exportedRule ? `${exportedRule.id}|${exportedRule.source}|${exportedRule.enabled}` : null, status: exportJson.items?.[0]?.status }
      : null,
  );

  /* ---- A8 关闭 AI → 上传同文案新图 → 0 次 AI 请求、直接命中违规 ---- */
  await s.toggleAi();
  const aiBtnA8 = await s.aiBtn();
  const imgA2 = await s.makeImage('sink');
  await s.upload('sink-a2.png', imgA2);
  const reqBeforeA8 = s.aiRequests.length;
  await s.runAudit();
  const itemA8 = (await s.readQueue()).find((q) => q.name === 'sink-a2.png');
  await s.select('sink-a2.png');
  const hitsA8 = await s.readHits();
  check(
    'A8',
    '关闭 AI 开关后再审同文案新图：0 次 AI 请求，本地 OCR 直接命中新规则 → 违规、命中卡片确定命中（无 AI 来源标记）、无沉淀按钮（证明「下次 OCR 直接识别，无需 AI」）',
    aiBtnA8.includes('未开启') &&
      s.aiRequests.length === reqBeforeA8 &&
      Boolean(itemA8) &&
      itemA8.cls.includes('status-violation') &&
      hitsA8.cards.length === 1 &&
      hitsA8.cards[0].term === quoteA &&
      hitsA8.cards[0].certainty === '确定' &&
      !hitsA8.cards[0].cls.includes('origin-ai') &&
      hitsA8.cards[0].sink === '',
    { aiBtn: aiBtnA8, aiRequests: s.aiRequests.length - reqBeforeA8, status: itemA8?.cls, cards: hitsA8.cards.map((c) => `${c.term}|${c.certainty}`) },
  );

  /* ---- A9 刷新后持久化；关 AI 再审新图直接命中 ---- */
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  const countA9 = await s.ruleCount();
  const storedA9 = await s.storedRules();
  const aiBtnA9 = await s.aiBtn();
  const imgA3 = await s.makeImage('sink');
  await s.upload('sink-a3.png', imgA3);
  const reqBeforeA9 = s.aiRequests.length;
  await s.runAudit();
  const itemA9 = (await s.readQueue()).find((q) => q.name === 'sink-a3.png');
  await s.select('sink-a3.png');
  const hitsA9 = await s.readHits();
  check(
    'A9',
    '刷新页面后：规则库仍 142 条（新规则持久化在 tushan.rules.v1，source custom）；AI 仍为未开启；再审同文案新图 → 0 次 AI 请求、OCR 直接命中违规',
    countA9 === `${BUILTIN_TOTAL + 1}/${BUILTIN_TOTAL + 1}` &&
      storedA9.count === BUILTIN_TOTAL + 1 &&
      storedA9.rules.some((r) => r.term === quoteA && r.source === 'custom' && r.enabled === true) &&
      aiBtnA9.includes('未开启') &&
      s.aiRequests.length === reqBeforeA9 &&
      Boolean(itemA9) &&
      itemA9.cls.includes('status-violation') &&
      hitsA9.cards.length === 1 &&
      hitsA9.cards[0].term === quoteA &&
      hitsA9.cards[0].certainty === '确定',
    { count: countA9, stored: storedA9.count, aiBtn: aiBtnA9, aiRequests: s.aiRequests.length - reqBeforeA9, status: itemA9?.cls, cards: hitsA9.cards.map((c) => `${c.term}|${c.certainty}`) },
  );

  check('A10', 'A 会话全程无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 4));
  report.sessionA = { quote: quoteA, aiRequests: s.aiRequests.length };
  await s.context.close();
} catch (error) {
  check('A', 'A 核心闭环验证执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ====================== B. 边界 / 对抗（独立上下文） ========================= */
try {
  const s = await openSession(browser, { name: 'B-边界对抗' });
  const { page } = s;
  await s.goto();

  /* ---- B1 视觉 / 艺术字 finding（OCR 未读出）→ 沉淀后当前图不命中 ---- */
  const imgPass = await s.makeImage('pass');
  await s.upload('vis-1.png', imgPass);
  await s.runAudit();
  const itemB1a = (await s.readQueue()).find((q) => q.name === 'vis-1.png');
  await s.select('vis-1.png');
  const ocrB1 = await s.readOcr();
  s.nextAi({
    body: aiResult({
      findings: [
        finding({
          quote: '手工缝制',
          issue: '虚假承诺',
          riskLevel: '高',
          riskType: '平台审核风险',
          ruleIds: [],
          reason: '「手工缝制」无依据，属材质工艺虚假承诺',
          suggestion: '改为：精细缝制',
          box: [50, 60, 450, 200],
        }),
        finding({
          quote: '匠心工艺',
          issue: '极限夸大',
          riskLevel: '中',
          riskType: '商业建议',
          ruleIds: [],
          reason: '主观工艺描述，缺少可验证依据',
          suggestion: '改为：细致做工',
          box: [50, 600, 450, 780],
        }),
        finding({
          quote: '舒适透气',
          issue: '产品功效',
          riskLevel: '灰度',
          riskType: '商业建议',
          confidence: 55,
          reason: '主观体验描述，可保留',
          suggestion: '可保留',
          box: [100, 100, 300, 200],
        }),
      ],
      summary: '发现 2 项风险 + 1 项灰度提醒',
    }),
  });
  await s.clickAiReview();
  await s.waitStatus('vis-1.png', 'status-suspected');
  const hitsB1a = await s.readHits();
  const aiTabB1 = await s.readAiTab();
  check(
    'B1a',
    'OCR 通过（纯棉T恤…）→ AI 复核返回 2 条非灰度 + 1 条灰度 finding（quote 均为 OCR 未读出的表述）：状态疑似、2 张 ai-direct 命中卡片、AI 页签 2 个沉淀按钮（第 3 项灰度无）',
    Boolean(itemB1a) &&
      itemB1a.cls.includes('status-passed') &&
      ocrB1.text.includes('纯棉') &&
      !ocrB1.text.includes('手工缝制') &&
      hitsB1a.cards.length === 2 &&
      hitsB1a.cards.every((c) => c.cls.includes('origin-ai-direct')) &&
      aiTabB1.findings.length === 3 &&
      aiTabB1.findings[0].sinkId === 'ai-finding-sink-0' &&
      aiTabB1.findings[1].sinkId === 'ai-finding-sink-1' &&
      aiTabB1.findings[2].sinkId === '' &&
      aiTabB1.findings[2].grayNote === '灰度提醒不生成规则',
    { ocr: ocrB1.lines, cards: hitsB1a.cards.map((c) => `${c.term}|${c.quote}`), findings: aiTabB1.findings.map((f) => `${f.quote}|${f.sinkId}`) },
  );

  /* 沉淀 f0（手工缝制）→ 未命中 → toast 提示、状态不变、规则入库 */
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  const dlgB1b = await s.readDialog();
  await s.confirmDialog();
  await s.waitDialogClosed();
  await page.waitForTimeout(650);
  const toastB1 = await s.toastText();
  const countB1 = await s.ruleCount();
  const storedB1 = await s.storedRules();
  const itemB1b = (await s.readQueue()).find((q) => q.name === 'vis-1.png');
  const hitsB1b = await s.readHits();
  await s.shot('65-rule-sink-visual-not-hit.png');
  check(
    'B1b',
    '沉淀 OCR 未读出的表述（「手工缝制」）：规则入库（142 条，term=手工缝制、category 虚假承诺、severity high）；toast 含「已加入规则库「手工缝制」」+「当前图片 OCR 文本未命中该表述（可能未读出或读法不同）」；图片状态不变仍疑似、2 张 ai-direct 卡片仍在',
    dlgB1b.term === '手工缝制' &&
      dlgB1b.category === '虚假承诺' &&
      dlgB1b.severity === 'high' &&
      countB1 === `${BUILTIN_TOTAL + 1}/${BUILTIN_TOTAL + 1}` &&
      storedB1.rules.some((r) => r.term === '手工缝制' && r.source === 'custom') &&
      toastB1.includes('已加入规则库「手工缝制」') &&
      toastB1.includes('当前图片 OCR 文本未命中该表述') &&
      Boolean(itemB1b) &&
      itemB1b.cls.includes('status-suspected') &&
      hitsB1b.cards.length === 2 &&
      hitsB1b.cards.every((c) => c.cls.includes('origin-ai-direct')),
    { count: countB1, toast: toastB1, status: itemB1b?.cls, cards: hitsB1b.cards.map((c) => `${c.term}|${c.cls.includes('origin-ai-direct')}`) },
  );

  /* ---- B2 命中卡片沉淀（含 finding 关联）+ 编辑字段 + stopPropagation ---- */
  await s.waitToastGone();
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(300);
  const activeBeforeB2 = await page.locator('.hit-card.active').count();
  await page.locator('[data-testid="hit-sink-btn"]').nth(1).click();
  await s.waitDialog();
  const activeAfterB2 = await page.locator('.hit-card.active').count();
  const dlgB2 = await s.readDialog();
  // 编辑：别名 / 类别 / 级别 / 匹配方式 / 说明
  await page.locator('[data-testid="ai-rule-aliases"]').fill('匠人精神|匠心打造');
  await page.locator('[data-testid="ai-rule-category"]').fill('医疗功效');
  await page.locator('[data-testid="ai-rule-severity"]').selectOption('low');
  await page.locator('[data-testid="ai-rule-mode"]').selectOption('phrase');
  await page.locator('[data-testid="ai-rule-description"]').fill('QA 手工说明：工艺描述需可验证依据');
  await page.waitForTimeout(200);
  await s.confirmDialog();
  await s.waitDialogClosed();
  await page.waitForTimeout(650);
  const toastB2 = await s.toastText();
  const countB2 = await s.ruleCount();
  const storedB2 = await s.storedRules();
  const editedRule = storedB2.rules.find((r) => r.term === '匠心工艺');
  const itemB2 = (await s.readQueue()).find((q) => q.name === 'vis-1.png');
  await s.shot('66-rule-sink-edited-rule.png');
  check(
    'B2',
    '点击第 2 张命中卡片的「沉淀为规则」：不触发卡片选中（activeHit 仍为 0，stopPropagation 生效）；弹窗预填 term=匠心工艺 / category=极限夸大 / severity=medium；修改为 别名「匠人精神|匠心打造」/ 类别 医疗功效 / 级别 low / 方式 phrase / 手工说明 → 落库按用户编辑生效（aliases 拆分、severity low、mode phrase、description 手工说明）；toast 提示未命中；图片仍疑似',
    activeBeforeB2 === 0 &&
      activeAfterB2 === 0 &&
      dlgB2.term === '匠心工艺' &&
      dlgB2.category === '极限夸大' &&
      dlgB2.severity === 'medium' &&
      dlgB2.mode === 'word' &&
      countB2 === `${BUILTIN_TOTAL + 2}/${BUILTIN_TOTAL + 2}` &&
      Boolean(editedRule) &&
      editedRule.source === 'custom' &&
      editedRule.category === '医疗功效' &&
      editedRule.severity === 'low' &&
      editedRule.mode === 'phrase' &&
      JSON.stringify(editedRule.aliases) === JSON.stringify(['匠人精神', '匠心打造']) &&
      editedRule.description === 'QA 手工说明：工艺描述需可验证依据' &&
      editedRule.enabled === true &&
      toastB2.includes('已加入规则库「匠心工艺」') &&
      toastB2.includes('未命中') &&
      Boolean(itemB2) &&
      itemB2.cls.includes('status-suspected'),
    {
      active: [activeBeforeB2, activeAfterB2],
      dialog: { term: dlgB2.term, cat: dlgB2.category, sev: dlgB2.severity, mode: dlgB2.mode },
      edited: editedRule ? `${editedRule.id}|${editedRule.category}|${editedRule.severity}|${editedRule.mode}|${JSON.stringify(editedRule.aliases)}|${editedRule.description}` : null,
      count: countB2,
      toast: toastB2,
    },
  );

  /* ---- B3 连续沉淀两条 finding 已覆盖（B1b 第 1 条、B2 第 2 条）；校验两条规则独立 ---- */
  const storedB3 = await s.storedRules();
  const customB3 = storedB3.rules.filter((r) => r.source === 'custom');
  check(
    'B3',
    '连续沉淀两条 finding → 两条独立自定义规则（手工缝制 / 匠心工艺），各自 id 不同、互不覆盖，总数 141 → 143',
    customB3.length === 2 &&
      new Set(customB3.map((r) => r.id)).size === 2 &&
      customB3.some((r) => r.term === '手工缝制') &&
      customB3.some((r) => r.term === '匠心工艺') &&
      storedB3.count === BUILTIN_TOTAL + 2,
    customB3.map((r) => `${r.id}|${r.term}|${r.mode}|${r.severity}`),
  );

  /* ---- B4 弹窗切换 新建/补充 + 校验（空 term / 非法正则 / 回溯风险）+ 取消不落盘 ---- */
  await s.waitToastGone();
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-testid="hit-sink-btn"]').first().click();
  await s.waitDialog();
  const dlgB4a = await s.readDialog();
  await page.locator('[data-testid="ai-rule-target-new"]').click();
  await page.waitForTimeout(280);
  const dlgB4b = await s.readDialog();
  await page.locator('[data-testid="ai-rule-term"]').fill('');
  await s.confirmDialog();
  await page.waitForTimeout(320);
  const dlgB4c = await s.readDialog();
  await page.locator('[data-testid="ai-rule-term"]').fill('[');
  await page.locator('[data-testid="ai-rule-mode"]').selectOption('regex');
  await s.confirmDialog();
  await page.waitForTimeout(320);
  const dlgB4d = await s.readDialog();
  await page.locator('[data-testid="ai-rule-term"]').fill('(a+)+');
  await s.confirmDialog();
  await page.waitForTimeout(320);
  const dlgB4e = await s.readDialog();
  const countAfterErr = await s.ruleCount();
  await page.locator('[data-testid="ai-rule-target-existing"]').click();
  await page.waitForTimeout(280);
  const dlgB4f = await s.readDialog();
  await s.cancelDialog();
  const countAfterCancelB4 = await s.ruleCount();
  const storedB4 = await s.storedRules();
  check(
    'B4',
    '弹窗交互与校验：命中现有规则时默认「补充到现有规则「手工缝制」」；切「新建一条独立规则」显示完整表单（term=手工缝制 / category 虚假承诺 / severity high）；空 term 确认报错「请填写规则词 / 话术」且弹窗不关闭；非法正则「[」报错「正则表达式无效，请检查语法」；嵌套量词「(a+)+」报错含「回溯风险」；期间规则数不变；切回补充模式恢复预填且清空报错；取消后不落盘',
    dlgB4a.existingChecked === true &&
      dlgB4a.bodyText.includes('补充到现有规则「手工缝制」') &&
      dlgB4a.confirmText === '补充到规则库' &&
      dlgB4b.newChecked === true &&
      dlgB4b.existingChecked === false &&
      dlgB4b.term === '手工缝制' &&
      dlgB4b.category === '虚假承诺' &&
      dlgB4b.severity === 'high' &&
      dlgB4b.confirmText === '加入规则库' &&
      dlgB4c.open === true &&
      dlgB4c.error === '请填写规则词 / 话术' &&
      dlgB4d.open === true &&
      dlgB4d.error === '正则表达式无效，请检查语法' &&
      dlgB4e.open === true &&
      dlgB4e.error.includes('回溯风险') &&
      dlgB4e.error.includes('嵌套量词') &&
      countAfterErr === `${BUILTIN_TOTAL + 2}/${BUILTIN_TOTAL + 2}` &&
      dlgB4f.existingChecked === true &&
      dlgB4f.term === '手工缝制' &&
      dlgB4f.error === '' &&
      countAfterCancelB4 === `${BUILTIN_TOTAL + 2}/${BUILTIN_TOTAL + 2}` &&
      storedB4.count === BUILTIN_TOTAL + 2,
    {
      default: { existing: dlgB4a.existingChecked, term: dlgB4a.term, confirm: dlgB4a.confirmText },
      newMode: { newChecked: dlgB4b.newChecked, term: dlgB4b.term, cat: dlgB4b.category, sev: dlgB4b.severity, confirm: dlgB4b.confirmText },
      errors: [dlgB4c.error, dlgB4d.error, dlgB4e.error],
      countAfterErr,
      back: { existing: dlgB4f.existingChecked, term: dlgB4f.term, err: dlgB4f.error },
      countAfterCancel: countAfterCancelB4,
    },
  );

  /* ---- B5 补充到「已禁用」规则：先禁用 builtin-13（疯抢），AI finding ruleIds 指向它 ---- */
  await s.openRules();
  await page.locator('.rules-dialog .rules-search input').fill('疯抢');
  await page.waitForTimeout(350);
  const rowIdx = await page.$$eval(
    '.rules-dialog .rules-table tbody tr',
    (rows) => rows.findIndex((r) => (r.querySelector('.term-cell code')?.textContent ?? '').trim() === '疯抢'),
  );
  let disabledOk = false;
  if (rowIdx >= 0) {
    await page.locator('.rules-dialog .rules-table tbody tr').nth(rowIdx).locator('input[type=checkbox]').click({ force: true });
    await page.waitForTimeout(420);
    const storedAfterDisable = await s.storedRules();
    const r13 = storedAfterDisable.rules.find((r) => r.id === 'builtin-13');
    disabledOk = Boolean(r13) && r13.enabled === false;
  }
  await s.closeRules();
  const countB5a = await s.ruleCount();

  const imgRush = await s.makeImage('rush');
  await s.upload('sink-b.png', imgRush);
  await s.runAudit();
  const itemB5a = (await s.readQueue()).find((q) => q.name === 'sink-b.png');
  await s.select('sink-b.png');
  const ocrB5 = await s.readOcr();
  // 用「OCR 实际读出的写法」作为 AI 发现的原文（真实场景：AI 认定该写法违规，用户把它沉淀为别名）
  const quoteB5 = (ocrB5.lines[0] || '').replace(/\s+/g, '');
  if (quoteB5 !== '抢疯了') {
    info('B5-ocr', 'OCR 对自造图「抢疯了」的读出与原文不一致（tesseract 误读），测试改用 OCR 实际读出的写法作为 AI 发现原文', { ocr: ocrB5.lines, quoteB5 });
  }
  s.nextAi({
    body: aiResult({
      findings: [
        finding({
          quote: quoteB5,
          issue: '极限夸大',
          riskLevel: '高',
          riskType: '平台审核风险',
          ruleIds: ['builtin-13'],
          reason: `「${quoteB5}」制造虚假抢购氛围，属夸大用语`,
          suggestion: '改为：热销中',
        }),
      ],
      summary: '发现 1 项极限夸大风险',
      conclusion: '有风险',
      level: '高',
    }),
  });
  await s.clickAiReview();
  await s.waitStatus('sink-b.png', 'status-suspected');
  const hitsB5a = await s.readHits();
  const aiTabB5 = await s.readAiTab();
  check(
    'B5a',
    '先停用内置规则 builtin-13「疯抢」（规则库开关，启用数 142/143 → 141/143）；「抢疯了 / 手慢无」图本地 OCR 通过；AI 复核 finding.ruleIds=[builtin-13]（已禁用）→ 命中回落为虚拟规则卡片（按钮「沉淀为规则」）',
    disabledOk &&
      countB5a === `${BUILTIN_TOTAL + 1}/${BUILTIN_TOTAL + 2}` &&
      Boolean(itemB5a) &&
      itemB5a.cls.includes('status-passed') &&
      ocrB5.lines.length >= 1 &&
      quoteB5.length >= 2 &&
      hitsB5a.cards.length === 1 &&
      hitsB5a.cards[0].cls.includes('origin-ai-direct') &&
      hitsB5a.cards[0].sink === '沉淀为规则' &&
      aiTabB5.findings.length === 1 &&
      aiTabB5.findings[0].sinkId === 'ai-finding-sink-0',
    { disabledOk, count: countB5a, ocr: ocrB5.lines, quoteB5, cards: hitsB5a.cards.map((c) => `${c.term}|${c.sink}`) },
  );

  /* 从 AI 页签沉淀 → 弹窗应识别为补充到已禁用规则 → 保存后启用 + 追加别名 + 当前图命中 */
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  const dlgB5 = await s.readDialog();
  await s.shot('66-rule-sink-existing-disabled.png');
  await s.confirmDialog();
  await s.waitDialogClosed();
  await page.waitForTimeout(700);
  const toastB5 = await s.toastText();
  const countB5b = await s.ruleCount();
  const storedB5 = await s.storedRules();
  const r13After = storedB5.rules.find((r) => r.id === 'builtin-13');
  const itemB5b = (await s.readQueue()).find((q) => q.name === 'sink-b.png');
  const hitsB5b = await s.readHits();
  await s.shot('66-rule-sink-rule-enabled.png');
  check(
    'B5b',
    '已禁用规则的 finding 沉淀：弹窗默认「补充到现有规则「疯抢」」并提示「已禁用」；确认后规则总数不变（143）、builtin-13 被启用、aliases 追加该写法、说明追加 AI 依据；当前图 OCR 复验命中别名 → 违规（确定）；toast 含「已补充为规则「疯抢」的别名，已启用规则「疯抢」」+「已命中 +1 处」+「判定更新为「违规」」',
    dlgB5.hasTargetExisting === true &&
      dlgB5.existingChecked === true &&
      dlgB5.bodyText.includes('补充到现有规则「疯抢」') &&
      dlgB5.bodyText.includes('已禁用') &&
      dlgB5.term === quoteB5 &&
      countB5b === `${BUILTIN_TOTAL + 2}/${BUILTIN_TOTAL + 2}` &&
      storedB5.count === BUILTIN_TOTAL + 2 &&
      Boolean(r13After) &&
      r13After.enabled === true &&
      Array.isArray(r13After.aliases) &&
      r13After.aliases.includes(quoteB5) &&
      String(r13After.description).includes(`依据【AI 识图补充 · 高 · 平台审核风险】极限夸大：「${quoteB5}」制造虚假抢购氛围，属夸大用语`) &&
      toastB5.includes('已补充为规则「疯抢」的别名') &&
      toastB5.includes('已启用规则「疯抢」') &&
      toastB5.includes('当前图片 OCR 文本已命中 +1 处') &&
      toastB5.includes('判定更新为「违规」') &&
      Boolean(itemB5b) &&
      itemB5b.cls.includes('status-violation') &&
      hitsB5b.cards.length === 1 &&
      hitsB5b.cards[0].term === quoteB5 &&
      hitsB5b.cards[0].certainty === '确定' &&
      !hitsB5b.cards[0].cls.includes('origin-ai') &&
      hitsB5b.cards[0].sink === '',
    {
      dialog: { existing: dlgB5.existingChecked, term: dlgB5.term, body: dlgB5.bodyText.slice(0, 200) },
      count: countB5b,
      rule13: r13After ? `${r13After.enabled}|${JSON.stringify(r13After.aliases)}|${String(r13After.description).slice(0, 120)}` : null,
      toast: toastB5,
      status: itemB5b?.cls,
      cards: hitsB5b.cards.map((c) => `${c.term}|${c.certainty}|${c.sink}`),
    },
  );

  /* ---- B6 启用规则命中 → 卡片「完善规则（加别名）」→ 新图直接命中 ---- */
  await s.waitToastGone();
  const imgRush2 = await s.makeImage('rush2');
  await s.upload('sink-c.png', imgRush2);
  await s.runAudit();
  const itemB6a = (await s.readQueue()).find((q) => q.name === 'sink-c.png');
  await s.select('sink-c.png');
  const ocrB6 = await s.readOcr();
  const quoteB6 = (ocrB6.lines[0] || '').replace(/\s+/g, '');
  if (quoteB6 !== '抢购潮来袭') {
    info('B6-ocr', 'OCR 对自造图「抢购潮来袭」的读出与原文不一致，测试改用 OCR 实际读出的写法作为 AI 发现原文', { ocr: ocrB6.lines, quoteB6 });
  }
  s.nextAi({
    body: aiResult({
      findings: [
        finding({
          quote: quoteB6,
          issue: '极限夸大',
          riskLevel: '高',
          riskType: '平台审核风险',
          ruleIds: ['builtin-13'],
          reason: `「${quoteB6}」制造虚假抢购氛围`,
          suggestion: '改为：热销中',
          box: [100, 250, 800, 450],
        }),
      ],
      summary: '发现 1 项极限夸大风险',
      conclusion: '有风险',
      level: '高',
    }),
  });
  await s.clickAiReview();
  await s.waitStatus('sink-c.png', 'status-suspected');
  const hitsB6a = await s.readHits();
  await page.locator('[data-testid="hit-sink-btn"]').click();
  await s.waitDialog();
  const dlgB6 = await s.readDialog();
  await s.confirmDialog();
  await s.waitDialogClosed();
  await page.waitForTimeout(700);
  const toastB6 = await s.toastText();
  const storedB6 = await s.storedRules();
  const r13B6 = storedB6.rules.find((r) => r.id === 'builtin-13');
  const itemB6b = (await s.readQueue()).find((q) => q.name === 'sink-c.png');
  const hitsB6b = await s.readHits();
  await s.shot('67-rule-sink-hit-alias.png');
  // OCR 对自造图可能存在误读，Tesseract 给出的置信度可能偏低；
  // 按匹配引擎契约：avgConfidence < 55 的 OCR 命中只判「疑似（低置信度）」，状态与 toast 文案随之一致。
  const b6Certain =
    hitsB6b.cards.length === 1 &&
    hitsB6b.cards[0].certainty === '确定' &&
    Boolean(itemB6b) &&
    itemB6b.cls.includes('status-violation') &&
    toastB6.includes('判定更新为「违规」');
  const b6LowConf =
    hitsB6b.cards.length === 1 &&
    hitsB6b.cards[0].certainty === '疑似（低置信度）' &&
    Boolean(itemB6b) &&
    itemB6b.cls.includes('status-suspected') &&
    toastB6.includes('判定更新为「疑似」');
  if (b6LowConf && !b6Certain) {
    info('B6-ocr', 'OCR 对自造图「抢购潮来袭」读出写法置信度偏低，新别名命中按契约只判「疑似（低置信度）」；已校验状态/toast 与命中确定性一致', {
      ocr: ocrB6.lines,
      quoteB6,
      certainty: hitsB6b.cards[0].certainty,
      status: itemB6b.cls,
    });
  }
  check(
    'B6',
    'AI finding 指向「启用中的真实规则」builtin-13：命中卡片按钮为「完善规则（加别名）」、term 显示规则词「疯抢」；点击 → 弹窗默认补充模式（term=AI 原文）；确认后 builtin-13 别名追加该写法、规则总数不变（143）；当前图 OCR 文本命中新别名（确定→违规 / 低置信度→疑似，状态与 toast 与之一致）；toast 含「已补充为规则「疯抢」的别名」+「已命中 +1 处」',
    Boolean(itemB6a) &&
      itemB6a.cls.includes('status-passed') &&
      quoteB6.length >= 2 &&
      hitsB6a.cards.length === 1 &&
      hitsB6a.cards[0].cls.includes('origin-ai-direct') &&
      hitsB6a.cards[0].term === '疯抢' &&
      hitsB6a.cards[0].sink === '完善规则（加别名）' &&
      dlgB6.existingChecked === true &&
      dlgB6.term === quoteB6 &&
      dlgB6.bodyText.includes('补充到现有规则「疯抢」') &&
      dlgB6.bodyText.includes('已启用') &&
      storedB6.count === BUILTIN_TOTAL + 2 &&
      Boolean(r13B6) &&
      (r13B6.aliases || []).includes(quoteB6) &&
      (r13B6.aliases || []).includes(quoteB5) &&
      String(r13B6.description).includes(`依据【AI 识图补充 · 高 · 平台审核风险】极限夸大：「${quoteB6}」制造虚假抢购氛围`) &&
      toastB6.includes('已补充为规则「疯抢」的别名') &&
      toastB6.includes('当前图片 OCR 文本已命中 +1 处') &&
      (b6Certain || b6LowConf) &&
      hitsB6b.cards.length === 1 &&
      hitsB6b.cards[0].term === quoteB6 &&
      hitsB6b.cards[0].sink === '',
    {
      card: hitsB6a.cards.map((c) => `${c.term}|${c.sink}|${c.cls.includes('origin-ai-direct')}`),
      dialog: { existing: dlgB6.existingChecked, term: dlgB6.term, body: dlgB6.bodyText.slice(0, 180) },
      aliases: r13B6?.aliases,
      toast: toastB6,
      status: itemB6b?.cls,
      cards: hitsB6b.cards.map((c) => `${c.term}|${c.certainty}`),
      branch: b6Certain ? '确定/违规' : b6LowConf ? '低置信度/疑似' : '不一致',
    },
  );

  /* ---- B7 AI 转写命中（origin=ai）卡片无沉淀按钮 ---- */
  await s.waitToastGone();
  const imgQuote = await s.makeImage('pass');
  await s.upload('quote-1.png', imgQuote);
  await s.runAudit();
  const itemB7a = (await s.readQueue()).find((q) => q.name === 'quote-1.png');
  await s.select('quote-1.png');
  s.nextAi({
    body: aiResult({
      findings: [],
      lines: [{ text: '全网最低价', box: [100, 300, 800, 400], confidence: 95 }],
      summary: '未发现违规风险，页面表述可保留',
      conclusion: '合规',
      level: '无',
    }),
  });
  await s.clickAiReview();
  await s.waitStatus('quote-1.png', 'status-suspected');
  const hitsB7 = await s.readHits();
  const aiTabB7 = await s.readAiTab();
  await s.shot('68-rule-sink-ai-quote-no-sink.png');
  check(
    'B7',
    'AI 转写命中（origin=ai）：OCR 未命中但 AI 转写「全网最低价」被本地规则复核命中 → 1 张 origin-ai 卡片（疑似（AI 转写）），卡片底部无「沉淀为规则」按钮（.hit-sink-row 不存在）；AI 页签「AI 未发现疑似违规」也无沉淀按钮',
    Boolean(itemB7a) &&
      itemB7a.cls.includes('status-passed') &&
      hitsB7.cards.length === 1 &&
      hitsB7.cards[0].cls.includes('origin-ai') &&
      !hitsB7.cards[0].cls.includes('origin-ai-direct') &&
      hitsB7.cards[0].hasSinkRow === false &&
      hitsB7.cards[0].sink === '' &&
      hitsB7.cards[0].certainty.includes('AI 转写') &&
      aiTabB7.findings.length === 0 &&
      aiTabB7.panelText.includes('AI 未发现疑似违规'),
    { cards: hitsB7.cards.map((c) => `${c.term}|${c.certainty}|${c.cls}|${c.sink}`), panel: aiTabB7.panelText.slice(0, 80) },
  );

  /* ---- B8 OCR 命中被 AI 补充建议（吸收 ai-direct）的卡片无沉淀按钮 ---- */
  await s.waitToastGone();
  const imgOcrHit = await s.makeImage('ocrhit');
  await s.upload('ocr-hit.png', imgOcrHit);
  await s.runAudit();
  const itemB8a = (await s.readQueue()).find((q) => q.name === 'ocr-hit.png');
  await s.select('ocr-hit.png');
  const hitsB8a = await s.readHits();
  s.nextAi({
    body: aiResult({
      findings: [
        finding({
          quote: '全网最低价',
          issue: '极限夸大',
          riskLevel: '红线',
          riskType: '法律强制要求',
          ruleIds: [],
          reason: '「全网最低价」属绝对化用语',
          suggestion: '改为：近期优惠价',
          box: [0, 0, 1000, 1000],
        }),
      ],
      summary: '发现 1 项绝对化用语风险',
    }),
  });
  await s.clickAiReview();
  await page.waitForSelector('.ai-panel', { timeout: 40000 });
  await page.waitForTimeout(500);
  const hitsB8b = await s.readHits();
  const aiTabB8 = await s.readAiTab();
  await s.shot('69-rule-sink-ocr-hit-advice.png');
  check(
    'B8',
    'OCR 已命中（违规）+ AI finding 同处同文本：direct 命中被吸收进 OCR 命中 → 仍 1 张卡片、origin 非 AI（确定）、补充显示 AI 判定理由/改写建议；该卡片无「沉淀为规则」按钮（只有 ai-direct 卡片才有）；AI 页签的 finding 仍提供「沉淀为规则」',
    Boolean(itemB8a) &&
      itemB8a.cls.includes('status-violation') &&
      hitsB8a.cards.length === 1 &&
      hitsB8a.cards[0].hasSinkRow === false &&
      hitsB8b.cards.length === 1 &&
      !hitsB8b.cards[0].cls.includes('origin-ai') &&
      hitsB8b.cards[0].certainty === '确定' &&
      hitsB8b.cards[0].advice.includes('判定理由：「全网最低价」属绝对化用语') &&
      hitsB8b.cards[0].advice.includes('改写建议：改为：近期优惠价') &&
      hitsB8b.cards[0].sink === '' &&
      hitsB8b.cards[0].hasSinkRow === false &&
      aiTabB8.findings.length === 1 &&
      aiTabB8.findings[0].sinkId === 'ai-finding-sink-0',
    {
      before: hitsB8a.cards.map((c) => `${c.term}|${c.certainty}|${c.sink}`),
      after: hitsB8b.cards.map((c) => `${c.term}|${c.certainty}|${c.cls.includes('origin-ai')}|${c.sink}|${c.advice.slice(0, 70)}`),
      aiSink: aiTabB8.findings.map((f) => f.sinkId),
    },
  );

  /* ---- B9 弹窗打开时：全局粘贴不新增 / 输入框粘贴不被劫持 / 方向键不切换图片 ---- */
  const countBeforePaste = await s.queueCount();
  const selectedBeforeB9 = await s.selectedName();
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  // 1) 全局粘贴（带图片）→ 不新增、事件不被 preventDefault（弹窗内正常粘贴由浏览器处理）
  const evDialogImg = await s.paste([{ name: 'image.png', type: 'image/png', b64: imgQuote.toString('base64') }], {});
  await page.waitForTimeout(500);
  const countAfterDialogPaste = await s.queueCount();
  // 2) 在弹窗输入框内粘贴文本 → 不被劫持
  await page.locator('[data-testid="ai-rule-term"]').click();
  const evDialogText = await s.paste([], { text: '粘贴文本ABC', targetSel: '[data-testid="ai-rule-term"]' });
  await page.waitForTimeout(300);
  const countAfterTextPaste = await s.queueCount();
  // 3) 键盘输入仍正常（聚焦输入框后 insertText）
  const termBefore = await page.locator('[data-testid="ai-rule-term"]').inputValue();
  await page.locator('[data-testid="ai-rule-term"]').fill('');
  await page.keyboard.insertText('输入测试词');
  await page.waitForTimeout(200);
  const termAfter = await page.locator('[data-testid="ai-rule-term"]').inputValue();
  // 4) 弹窗打开时按方向键不切换图片
  await page.locator('[data-testid="ai-rule-quote"]').click();
  await page.waitForTimeout(150);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  const selectedDuringDialog = await s.selectedName();
  await s.cancelDialog();
  // 5) 关闭弹窗后方向键恢复
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(400);
  const selectedAfterClose = await s.selectedName();
  check(
    'B9',
    '弹窗打开时：全局粘贴图片不新增队列、事件未被 preventDefault（不劫持弹窗输入）；弹窗输入框内粘贴文本不被劫持；键盘输入正常；方向键不切换图片（ruleDraft 守卫）；取消关闭后方向键恢复切换图片',
    evDialogImg.ok === true &&
      evDialogImg.prevented === false &&
      countAfterDialogPaste === countBeforePaste &&
      evDialogText.ok === true &&
      evDialogText.prevented === false &&
      countAfterTextPaste === countBeforePaste &&
      termBefore.length > 0 &&
      termAfter === '输入测试词' &&
      selectedDuringDialog === selectedBeforeB9 &&
      selectedAfterClose !== selectedBeforeB9,
    {
      evDialogImg,
      evDialogText,
      count: [countBeforePaste, countAfterDialogPaste, countAfterTextPaste],
      term: [termBefore, termAfter],
      selected: [selectedBeforeB9, selectedDuringDialog, selectedAfterClose],
    },
  );

  /* ---- B10 键盘：命中卡片 div[role=button][tabindex=0]，Enter / Space 可选中 ---- */
  await s.select('ocr-hit.png');
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(320);
  const cardMeta = await page.evaluate(() => {
    const el = document.querySelector('.hit-card');
    return el
      ? { tag: el.tagName, role: el.getAttribute('role'), tabIndex: el.getAttribute('tabindex'), active: el.classList.contains('active') }
      : null;
  });
  await page.locator('.hit-card').first().focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const activeAfterEnter = await page.locator('.hit-card.active').count();
  // 切到别的图再切回来清空 activeHit，然后用 Space 选中
  await s.select('vis-1.png');
  await s.select('ocr-hit.png');
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(320);
  const activeAfterReselect = await page.locator('.hit-card.active').count();
  await page.locator('.hit-card').first().focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  const activeAfterSpace = await page.locator('.hit-card.active').count();
  check(
    'B10',
    '命中卡片为 div[role=button][tabindex=0]：聚焦后 Enter 选中（.hit-card.active = 1）；切换图片后高亮清空；Space 也能选中',
    Boolean(cardMeta) &&
      cardMeta.tag === 'DIV' &&
      cardMeta.role === 'button' &&
      cardMeta.tabIndex === '0' &&
      cardMeta.active === false &&
      activeAfterEnter === 1 &&
      activeAfterReselect === 0 &&
      activeAfterSpace === 1,
    { cardMeta, activeAfterEnter, activeAfterReselect, activeAfterSpace },
  );

  /* ---- B11 AI 复核运行中：命中卡片的沉淀按钮仍可点（记录行为） ---- */
  await s.select('vis-1.png');
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(320);
  const hitsB11Before = await s.readHits();
  s.nextAi({
    delayMs: 2200,
    body: aiResult({
      findings: [
        finding({
          quote: '手工缝制',
          issue: '虚假承诺',
          riskLevel: '高',
          riskType: '平台审核风险',
          ruleIds: [],
          reason: '「手工缝制」无依据',
          suggestion: '改为：精细缝制',
          box: [100, 300, 500, 400],
        }),
      ],
      summary: '发现 1 项风险',
      conclusion: '有风险',
      level: '高',
    }),
  });
  await s.clickAiReview();
  await page.waitForTimeout(450);
  // 切到命中详情（AI 正在运行，命中卡片仍是上一轮 AI 结果）评估沉淀按钮是否可用
  await page.locator('.detail-tab', { hasText: '命中详情' }).click();
  await page.waitForTimeout(260);
  const runningState = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="hit-sink-btn"]');
    return {
      sinkPresent: Boolean(btn),
      sinkDisabled: btn ? Boolean(btn.disabled) : null,
      hitCards: document.querySelectorAll('.hit-card').length,
      dialogsOpen: document.querySelectorAll('[data-testid="ai-rule-dialog"]').length,
    };
  });
  let runningSinkResult = { clicked: false };
  if (runningState.sinkPresent && runningState.sinkDisabled === false) {
    await page.locator('[data-testid="hit-sink-btn"]').first().click();
    await s.waitDialog();
    const dlgRunning = await s.readDialog();
    await s.confirmDialog();
    await s.waitDialogClosed();
    await page.waitForTimeout(450);
    const toastRunning = await s.toastText();
    runningSinkResult = { clicked: true, term: dlgRunning.term, confirm: dlgRunning.confirmText, toast: toastRunning };
  }
  // 等 AI 复核结束（切到 AI 页签，等 AI 审核面板出现）
  await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page.waitForSelector('.ai-panel', { timeout: 40000 });
  await page.waitForTimeout(700);
  const itemB11 = (await s.readQueue()).find((q) => q.name === 'vis-1.png');
  const storedB11 = await s.storedRules();
  info(
    'B11',
    runningState.sinkPresent && runningState.sinkDisabled === false
      ? 'AI 复核运行中（ai.status=running）命中卡片上的「沉淀为规则」按钮未被禁用：实测可打开弹窗并确认（已有规则 → unchanged 提示），随后 AI 结果正常落地、无报错。评估：无需强制禁用（沉淀只写规则库并按当前 OCR 复验，AI 回来后会按最新规则重算 matches）；如追求更保守可在 running 时禁用，属可选优化（P3）'
      : 'AI 复核运行中未出现可点击的沉淀按钮（按钮不可用或已随状态移除）',
    {
      runningState,
      runningSinkResult,
      ruleCount: storedB11.count,
      itemStatus: itemB11?.cls,
      aiRequests: s.aiRequests.length,
    },
  );
  check(
    'B11b',
    'AI 复核运行中触发沉淀（unchanged 路径）后：无 pageerror / console 错误、规则数不变（143）、AI 结果正常落地（图片回到疑似）、弹窗已关闭',
    s.realErrors().length === 0 &&
      storedB11.count === BUILTIN_TOTAL + 2 &&
      Boolean(itemB11) &&
      (itemB11.cls.includes('status-suspected') || itemB11.cls.includes('status-violation')) &&
      (await page.locator('[data-testid="ai-rule-dialog"]').count()) === 0,
    { errors: s.realErrors().slice(0, 3), stored: storedB11.count, status: itemB11?.cls, runningSinkResult },
  );

  /* ---- B12 弹窗布局：1440×900 与 1280×800 不溢出 ---- */
  await s.select('ocr-hit.png');
  await s.waitToastGone();
  await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page.waitForTimeout(320);
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  const measure = async () =>
    page.evaluate(() => {
      const paper = document.querySelector('.ai-rule-dialog');
      const body = document.querySelector('[data-testid="ai-rule-dialog"]');
      if (!paper || !body) return null;
      const r = paper.getBoundingClientRect();
      const inputs = Array.from(body.querySelectorAll('input, select, textarea')).map((el) => {
        const b = el.getBoundingClientRect();
        return { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom) };
      });
      const outOfViewport = inputs.filter(
        (b) => b.left < 0 || b.top < 0 || b.right > window.innerWidth || b.bottom > window.innerHeight,
      ).length;
      const foot = body.querySelector('.ai-rule-actions')?.getBoundingClientRect();
      const confirm = body.querySelector('[data-testid="ai-rule-confirm"]')?.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        vh: window.innerHeight,
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) },
        paperScrollW: paper.scrollWidth,
        paperClientW: paper.clientWidth,
        paperScrollH: paper.scrollHeight,
        paperClientH: paper.clientHeight,
        bodyScrollW: body.scrollWidth,
        bodyClientW: body.clientWidth,
        docScrollW: document.documentElement.scrollWidth,
        docClientW: document.documentElement.clientWidth,
        outOfViewport,
        footInView: foot ? foot.bottom <= window.innerHeight && foot.top >= 0 : null,
        confirmInView: confirm ? confirm.bottom <= window.innerHeight && confirm.top >= 0 : null,
        confirmBottom: confirm ? Math.round(confirm.bottom) : null,
      };
    });
  const layout1440 = await measure();
  await s.shot('64-rule-sink-dialog-1440.png');
  await s.cancelDialog();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(400);
  await page.locator('.detail-tab', { hasText: 'AI 识图' }).click();
  await page.waitForTimeout(300);
  await page.locator('[data-testid="ai-finding-sink-0"]').click();
  await s.waitDialog();
  const layout1280 = await measure();
  await s.shot('64-rule-sink-dialog-1280.png');
  await s.cancelDialog();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  const layoutOk = (m) =>
    Boolean(m) &&
      m.rect.x >= 0 &&
      m.rect.y >= 0 &&
      m.rect.right <= m.vw &&
      m.rect.bottom <= m.vh &&
      m.paperScrollW <= m.paperClientW + 1 &&
      m.bodyScrollW <= m.bodyClientW + 1 &&
      m.docScrollW <= m.docClientW + 1;
  check(
    'B12',
    '弹窗 1440×900 与 1280×800 均不溢出：弹窗完整在视口内、无横向滚动（paper/body/document scrollWidth ≤ clientWidth）；确认按钮在视口内可点（无需滚动）',
    layoutOk(layout1440) && layoutOk(layout1280) && layout1440.confirmInView === true && layout1280.confirmInView === true,
    { layout1440, layout1280 },
  );

  /* ---- B13 刷新后持久化（新规则 + 别名） ---- */
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(750);
  const countB13 = await s.ruleCount();
  const storedB13 = await s.storedRules();
  const r13Final = storedB13.rules.find((r) => r.id === 'builtin-13');
  check(
    'B13',
    '刷新后：规则库 143 条（2 条自建 + 141 条内置全部启用）；builtin-13 别名保留两次沉淀的写法；自建规则「手工缝制」「匠心工艺（phrase / low / 医疗功效 / 两条别名）」持久化',
    countB13 === `${BUILTIN_TOTAL + 2}/${BUILTIN_TOTAL + 2}` &&
      storedB13.count === BUILTIN_TOTAL + 2 &&
      Boolean(r13Final) &&
      JSON.stringify(r13Final.aliases) === JSON.stringify([quoteB5, quoteB6]) &&
      r13Final.enabled === true &&
      storedB13.rules.some((r) => r.term === '手工缝制' && r.source === 'custom' && r.enabled === true) &&
      storedB13.rules.some(
        (r) =>
          r.term === '匠心工艺' &&
          r.source === 'custom' &&
          r.mode === 'phrase' &&
          r.severity === 'low' &&
          r.category === '医疗功效' &&
          JSON.stringify(r.aliases) === JSON.stringify(['匠人精神', '匠心打造']),
      ),
    { count: countB13, stored: storedB13.count, aliases13: r13Final?.aliases, customs: storedB13.rules.filter((r) => r.source === 'custom').map((r) => `${r.term}|${r.mode}|${r.severity}|${r.category}`) },
  );

  check('B14', 'B 会话全程无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 4));
  report.sessionB = { aiRequests: s.aiRequests.length };
  await s.context.close();
} catch (error) {
  check('B', 'B 边界 / 对抗验证执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ================================= 收尾 =================================== */
report.endedAt = new Date().toISOString();
report.mockAiRequestsCount = report.mockAiRequests.length;
report.externalRequestsCount = report.externalRequests.length;

const g1 = check('G1', '零外网：除被 mock 拦截的 api.deepseek.com 外无任何外部请求', report.externalRequests.length === 0, report.externalRequests.slice(0, 5));
const g2 = check('G2', '全程无 pageerror', report.pageErrors.length === 0, report.pageErrors.slice(0, 5));

report.summary = {
  pass: results.filter((r) => r.status === 'PASS').length,
  fail: results.filter((r) => r.status === 'FAIL').length,
  info: results.filter((r) => r.status === 'INFO').length,
};

fs.writeFileSync(path.join(QA, 'verify-rule-sink-result.json'), JSON.stringify(report, null, 2));
const tail = [
  '',
  '================ QA-RULE-SINK SUMMARY ================',
  JSON.stringify(report.summary),
  `mockAiRequests（已拦截，不出网）: ${report.mockAiRequests.length}`,
  `externalRequests: ${report.externalRequests.length}`,
  `pageErrors: ${report.pageErrors.length}`,
  `consoleErrors: ${report.consoleErrors.length}`,
  `g1=${g1} g2=${g2}`,
].join('\n');
console.log(tail);
fs.appendFileSync(LOG_FILE, `${tail}\n`);

const failed = results.filter((r) => r.status === 'FAIL');
if (failed.length) {
  const failTail = `\nFAILED (${failed.length}):\n${failed.map((f) => `- [${f.id}] ${f.desc} :: ${f.detail.slice(0, 500)}`).join('\n')}\n`;
  console.log(failTail);
  fs.appendFileSync(LOG_FILE, failTail);
}
await browser.close();
process.exit(failed.length ? 1 : 0);
