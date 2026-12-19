/**
 * QA 独立端到端验证：粘贴上传（Ctrl+V / 粘贴按钮，v14 新契约）
 *   node qa/verify-paste.mjs
 *
 * 独立于工程师的 qa/verify.mjs：自建脚本、自造真实 PNG 字节通过合成 ClipboardEvent 注入，
 * 全部通过 page.route mock / abort，绝不真实联网。
 *
 * 覆盖：
 *   P1 空状态：.empty-drop「粘贴图片（Ctrl+V）」按钮 + 提示文案；按钮空剪贴板 toast；
 *      按钮有图（stub navigator.clipboard.read）添加；全局 Ctrl+V（空状态区域）添加并自动选中、
 *      命名 `粘贴图片-<MMDD-HHmmss>-<n>.<ext>`、toast「已粘贴添加 1 张图片」；
 *      粘贴的 PNG 走完整 OCR 审核可出结果；多图一次粘贴（-1 / -2）；纯文本剪贴板不新增；WebP 粘贴；
 *   P2 有队列 / 审核结果页：队列底部「粘贴」按钮（.queue-paste-btn）；结果页详情区 Ctrl+V 追加
 *      （+1、自动选中新图、筛选重置「全部」、搜索清空、activeHit 清空、toast）；新图可继续审核；
 *      按钮粘贴（stub clipboard）追加并自动选中；
 *   P3 不劫持：搜索框文本粘贴不劫持（不 preventDefault、不新增）、搜索框正常键盘输入；
 *      AI 设置弹窗 / 规则库弹窗打开时 Ctrl+V 不新增；关闭弹窗后恢复；
 *   P4 审核中阻止：.queue-paste-btn disabled、Ctrl+V 被阻止并 toast 警告、不新增；
 *      审核完成后恢复；拖拽遮罩文案含 Ctrl+V；
 *   P5 边界：损坏 PNG → failed + 解码失败 + toast「已粘贴添加 0 张图片…校验未通过」；清空回空状态；
 *      同秒两次粘贴命名（INFO）。
 *
 * 产物：qa/verify-paste-result.json、qa/logs/verify-paste.log、qa/shots/50-*.png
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
const LOG_FILE = path.join(LOGS, 'verify-paste.log');
fs.writeFileSync(LOG_FILE, '');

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
  const line = `${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}${text ? ` :: ${text.slice(0, 280)}` : ''}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, `${line}\n`);
  return pass;
}
function info(id, desc, detail = '') {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, desc, status: 'INFO', detail: text });
  report.notes.push({ id, desc, detail: text });
  const line = `INFO [${id}] ${desc} :: ${text.slice(0, 280)}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, `${line}\n`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------ mock AI 响应内容 ----------------------------- */
/** 审核中阻止场景用：AI 成功但无风险（延迟由 mock delayMs 控制） */
const AI_COMPLIANT = JSON.stringify({
  readable: 'partial',
  lines: [{ text: '纯棉T恤 舒适透气', box: [50, 200, 900, 320], confidence: 92 }],
  findings: [],
  overall: { conclusion: '合规', level: '无', summary: '未发现违规风险，页面表述可保留' },
  pending: [],
  terms: [],
  note: '',
});

/* --------------------------------- 会话工厂 -------------------------------- */

async function openSession(browser, opts = {}) {
  const name = opts.name || 'session';
  const viewport = opts.viewport || { width: 1440, height: 900 };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
  if (opts.seed) {
    await context.addInitScript((payload) => {
      try {
        window.localStorage.setItem('tushan.ai.v1', payload.settings);
        if (payload.localKey) window.localStorage.setItem('tushan.ai.key.v1', payload.localKey);
      } catch {
        /* ignore */
      }
    }, opts.seed);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  const s = { name, context, page, errors: [], aiSpecs: [], aiCursor: 0 };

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
    const spec = s.aiSpecs[Math.min(s.aiCursor, s.aiSpecs.length - 1)] || { delayMs: 0, content: AI_COMPLIANT };
    s.aiCursor += 1;
    if (spec.delayMs > 0) await sleep(spec.delayMs);
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'mock-chatcmpl',
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: spec.content || AI_COMPLIANT } }],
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
  s.previewName = async () => {
    const el = await page.$('.preview-name');
    return el ? ((await el.textContent()) ?? '').trim() : '';
  };
  s.previewSub = async () => {
    const el = await page.$('.preview-sub');
    return el ? ((await el.textContent()) ?? '').replace(/\s+/g, ' ').trim() : '';
  };
  s.activeFilter = async () => {
    const el = await page.$('.filter-chip.active');
    return el ? ((await el.textContent()) ?? '').replace(/\s+/g, ' ').trim() : '';
  };
  s.searchValue = async () => page.locator('.queue-search input').inputValue();
  s.toastText = async () => {
    const el = await page.$('.app-toast');
    return el ? ((await el.innerText()) ?? '').replace(/\s+/g, ' ').trim() : '';
  };
  s.waitToast = async (re, timeout = 6000) => {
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
    await page.waitForTimeout(120);
    return s.toastText();
  };
  s.waitToastGone = async (timeout = 7000) => {
    await page.waitForFunction(() => !document.querySelector('.app-toast'), null, { timeout, polling: 100 }).catch(() => undefined);
  };

  /** 用 canvas 生成真实 PNG 字节（与 verify-ai / verify 相同的字体与排版，保证 OCR 可读） */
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
        if (k === 'hit') {
          g.fillStyle = '#141d26';
          g.font = `800 76px ${FONT}`;
          g.fillText('全网最低价', 90, 270);
          g.fillText('限时特惠', 90, 400);
        } else if (k === 'pass') {
          g.fillStyle = '#141d26';
          g.font = `800 68px ${FONT}`;
          g.fillText('纯棉T恤 舒适透气', 84, 270);
          g.fillText('亲肤面料 柔软耐穿', 84, 400);
        } else {
          g.fillStyle = '#fbfbfb';
          g.font = `10px ${FONT}`;
          g.fillText('·', 20, height - 8);
        }
        return c.toDataURL('image/png').split(',')[1];
      },
      { kind, w, h },
    );
    return Buffer.from(b64, 'base64');
  };

  /** 用 canvas 生成 WebP 字节 */
  s.makeWebp = async (w = 640, h = 480) => {
    const b64 = await page.evaluate(
      ({ w: width, h: height }) => {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, width, height);
        g.fillStyle = '#141d26';
        g.font = '800 56px "Microsoft YaHei", "PingFang SC", sans-serif';
        g.fillText('纯棉T恤 舒适透气', 60, 240);
        return c.toDataURL('image/webp').split(',')[1];
      },
      { w, h },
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
    await page.waitForTimeout(320);
  };

  /**
   * 合成真实 ClipboardEvent('paste') 注入（携带真实图片字节）。
   * files: [{ name, type, b64 }]；opts: { targetSel?, text? }
   * targetSel 为空时派发到 window（全局 Ctrl+V）；否则派发到对应元素（冒泡到 window）。
   */
  s.paste = async (files, opts = {}) => {
    return page.evaluate(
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
  };
  /** 便捷：粘贴单张 PNG（Buffer） */
  s.pastePng = async (buffer, fileName = 'image.png', opts = {}) =>
    s.paste([{ name: fileName, type: 'image/png', b64: buffer.toString('base64') }], opts);

  /** 安装 navigator.clipboard.read stub（files 为空数组 → 模拟「剪贴板没有图片」） */
  s.stubClipboard = async (files = []) => {
    return page.evaluate((list) => {
      const items = list.map((f) => ({
        types: [f.type],
        getType: async (t) => {
          const bin = atob(f.b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
          return new Blob([arr], { type: t });
        },
      }));
      const stub = { read: async () => items };
      let installed = false;
      try {
        Object.defineProperty(navigator, 'clipboard', { value: stub, configurable: true });
        installed = navigator.clipboard === stub;
      } catch {
        /* fallthrough */
      }
      if (!installed) {
        try {
          Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => stub, configurable: true });
          installed = navigator.clipboard === stub;
        } catch {
          /* ignore */
        }
      }
      return { installed, hasRead: typeof navigator.clipboard?.read === 'function' };
    }, files);
  };

  s.clickEmptyPaste = async () => {
    await page.locator('.empty-drop button', { hasText: '粘贴图片' }).first().click();
    await page.waitForTimeout(350);
  };
  s.clickQueuePaste = async () => {
    await page.locator('.queue-paste-btn').click();
    await page.waitForTimeout(350);
  };
  s.startAudit = async () => {
    await page.locator('.topbar .btn', { hasText: '开始审核' }).click();
  };
  s.waitAuditDone = async (timeout = 180000) => {
    await page
      .waitForFunction(() => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')), null, {
        timeout: 10000,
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
  s.selectQueueItem = async (fileName) => {
    const idx = await page.$$eval(
      '.queue-item',
      (els, n) => els.findIndex((el) => (el.querySelector('.queue-name')?.textContent ?? '').trim() === n),
      fileName,
    );
    if (idx < 0) throw new Error(`队列中未找到 ${fileName}`);
    await page.locator('.queue-item').nth(idx).click();
    await page.waitForTimeout(340);
  };
  s.readTab = async (label) => {
    const re = label instanceof RegExp ? label : new RegExp(label);
    await page.locator('.detail-tab', { hasText: re }).first().click();
    await page.waitForTimeout(320);
    return (await page.evaluate(() => (document.querySelector('.detail-body')?.innerText ?? '').replace(/\s+/g, ' ').trim())) || '';
  };
  s.realErrors = () => s.errors.filter((t) => !/Failed to load resource/i.test(t));

  return s;
}

// v16 适配：本脚本验证「全量主审」下的粘贴 → 审核链路，seed 直接写当前存储版本 version: 2 + always: true
const AI_SEED = {
  settings: JSON.stringify({ version: 2, enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original', always: true, rememberKey: true }),
  localKey: 'sk-test-qa',
};

/* --------------------------------- 启动 ------------------------------------ */
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

/* ============================ P1 空状态粘贴入口 ============================ */
try {
  const s = await openSession(browser, { name: 'P1-空状态粘贴' });
  const { page } = s;
  await s.goto();

  const emptyUi = await page.evaluate(() => {
    const drop = document.querySelector('.empty-drop');
    if (!drop) return { found: false };
    const buttons = Array.from(drop.querySelectorAll('button')).map((b) => ({
      text: (b.textContent ?? '').replace(/\s+/g, ' ').trim(),
      title: b.getAttribute('title') || '',
      disabled: b.disabled,
    }));
    return {
      found: true,
      hint: (drop.querySelector('.empty-drop-hint')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      buttons,
    };
  });
  await s.shot('50-paste-empty.png');
  const pasteBtn = (emptyUi.buttons || []).find((b) => b.text.includes('粘贴图片'));
  check(
    'P1.1',
    '空状态 .empty-drop 有「粘贴图片（Ctrl+V）」按钮（可用、title 含 Ctrl+V），提示文案含 Ctrl+V',
    emptyUi.found === true &&
      Boolean(pasteBtn) &&
      pasteBtn.text.includes('Ctrl+V') &&
      pasteBtn.title.includes('Ctrl+V') &&
      pasteBtn.disabled === false &&
      emptyUi.hint.includes('Ctrl+V'),
    { hint: emptyUi.hint, buttons: emptyUi.buttons },
  );

  /* ---- P1.2 按钮 + 空剪贴板（真实 navigator.clipboard.read，无授权/无图） → toast 且不新增 ---- */
  await s.clickEmptyPaste();
  const toastNoImg = await s.waitToast(/剪贴板中没有图片/);
  await s.shot('52-paste-noimage-toast.png');
  const afterNoImg = await s.queueCount();
  check(
    'P1.2',
    '点击「粘贴图片（Ctrl+V）」且剪贴板无图 → toast「剪贴板中没有图片：请先截图或复制图片，再按 Ctrl+V 粘贴」，队列不新增',
    toastNoImg.includes('剪贴板中没有图片') && toastNoImg.includes('Ctrl+V') && toastNoImg.includes('粘贴') && afterNoImg === 0,
    { toast: toastNoImg, queue: afterNoImg },
  );
  await s.waitToastGone();

  /* ---- P1.3 按钮 + stub 剪贴板有图 → 添加、命名、自动选中、toast ---- */
  const imgHit = await s.makeImage('hit');
  const stub = await s.stubClipboard([{ name: 'image.png', type: 'image/png', b64: imgHit.toString('base64') }]);
  await s.clickEmptyPaste();
  const toastBtn = await s.waitToast(/已粘贴添加/);
  await page.waitForTimeout(300);
  const q1 = await s.readQueue();
  const nameRe = /^粘贴图片-\d{4}-\d{6}-1\.png$/;
  const previewAfterBtn = await s.previewName();
  check(
    'P1.3',
    '按钮粘贴（stub 剪贴板有图）→ 队列 +1、名称匹配 粘贴图片-<MMDD-HHmmss>-1.png、自动选中、预览区显示该图、toast「已粘贴添加 1 张图片」',
    stub.installed === true &&
      q1.length === 1 &&
      nameRe.test(q1[0].name) &&
      q1[0].selected === true &&
      q1[0].status === '待审核' &&
      previewAfterBtn === q1[0].name &&
      toastBtn.includes('已粘贴添加 1 张图片') &&
      (await page.locator('.empty-state').count()) === 0,
    { stub, toast: toastBtn, queue: q1, preview: previewAfterBtn },
  );
  await s.waitToastGone();
  await s.shot('51-paste-after-paste.png');

  /* ---- P1.4 清空回空状态 → 全局 Ctrl+V（在 .empty-drop 上派发） ---- */
  await page.locator('.queue-foot .btn', { hasText: '清空' }).click();
  await page.waitForTimeout(320);
  const backEmpty = (await page.locator('.empty-state').count()) === 1 && (await s.queueCount()) === 0;

  const imgPass = await s.makeImage('pass');
  const evEmpty = await s.pastePng(imgHit, 'image.png', { targetSel: '.empty-drop' });
  const toastKey = await s.waitToast(/已粘贴添加/);
  await page.waitForTimeout(300);
  const q2 = await s.readQueue();
  check(
    'P1.4',
    '空状态区域 Ctrl+V（合成 ClipboardEvent 带真实 PNG 字节）→ 队列 +1、名称 粘贴图片-<stamp>-1.png、自动选中、toast「已粘贴添加 1 张图片」、空状态消失',
    backEmpty === true &&
      evEmpty.ok === true &&
      evEmpty.prevented === true &&
      q2.length === 1 &&
      nameRe.test(q2[0].name) &&
      q2[0].selected === true &&
      (await s.previewName()) === q2[0].name &&
      toastKey.includes('已粘贴添加 1 张图片') &&
      (await page.locator('.empty-state').count()) === 0,
    { backEmpty, ev: evEmpty, toast: toastKey, queue: q2 },
  );
  await s.waitToastGone();

  /* ---- P1.5 粘贴的 PNG 走完整 OCR 审核（纯本地，不触发 AI） ---- */
  const reqBefore = report.mockAiRequests.length;
  await s.runAudit();
  const q3 = await s.readQueue();
  const pasted = q3[0];
  const ocrTab = await s.readTab(/OCR 全文/);
  const ocrCompact = ocrTab.replace(/\s+/g, '');
  const reqAfter = report.mockAiRequests.length;
  check(
    'P1.5',
    '粘贴的 PNG 可直接「开始审核」并出结果：OCR 命中违规（status-violation + 命中处数），OCR 页签可读「全网最低价」，未触发 AI 请求',
    Boolean(pasted) &&
      pasted.cls.includes('status-violation') &&
      /\d+\s*处/.test(pasted.hits) &&
      ocrCompact.includes('全网最低价') &&
      reqAfter === reqBefore,
    { queue: q3, ocr: ocrTab.slice(0, 220), aiRequests: reqAfter - reqBefore },
  );

  /* ---- P1.6 多图一次粘贴 ---- */
  const evMulti = await s.paste(
    [
      { name: 'image.png', type: 'image/png', b64: imgHit.toString('base64') },
      { name: 'blob', type: 'image/png', b64: imgPass.toString('base64') },
    ],
    { targetSel: '.detail-body' },
  );
  const toastMulti = await s.waitToast(/已粘贴添加 2 张图片/);
  await page.waitForTimeout(300);
  const q4 = await s.readQueue();
  const lastTwo = q4.slice(-2).map((q) => q.name);
  await s.shot('56-paste-multi.png');
  check(
    'P1.6',
    '一次粘贴多图 → 全部添加（+2），命名为 粘贴图片-<stamp>-1.png / -2.png，toast「已粘贴添加 2 张图片」，第一张新图自动选中',
    evMulti.ok === true &&
      q4.length === q3.length + 2 &&
      /-1\.png$/.test(lastTwo[0]) &&
      /-2\.png$/.test(lastTwo[1]) &&
      lastTwo[0].startsWith('粘贴图片-') &&
      lastTwo[1].startsWith('粘贴图片-') &&
      (await s.selectedName()) === lastTwo[0] &&
      toastMulti.includes('已粘贴添加 2 张图片'),
    { ev: evMulti, toast: toastMulti, added: lastTwo, selected: await s.selectedName(), total: q4.length },
  );
  await s.waitToastGone();

  /* ---- P1.7 纯文本剪贴板（无图）→ 不新增、不报错、不弹 toast ---- */
  const beforeText = await s.queueCount();
  const evTextOnly = await s.paste([], { text: 'hello 这是一段纯文本', targetSel: '.detail-body' });
  await page.waitForTimeout(600);
  const afterText = await s.queueCount();
  const toastAfterText = await s.toastText();
  check(
    'P1.7',
    '剪贴板只有文本（无图片）→ 不新增图片、不 preventDefault、不弹 toast、无报错',
    evTextOnly.ok === true && evTextOnly.prevented === false && afterText === beforeText && toastAfterText === '' && s.realErrors().length === 0,
    { ev: evTextOnly, before: beforeText, after: afterText, toast: toastAfterText, errors: s.realErrors() },
  );

  /* ---- P1.8 WebP 粘贴 ---- */
  const webp = await s.makeWebp();
  const evWebp = await s.paste([{ name: 'image.webp', type: 'image/webp', b64: webp.toString('base64') }], { targetSel: '.queue-foot' });
  const toastWebp = await s.waitToast(/已粘贴添加 1 张图片/);
  await page.waitForTimeout(300);
  const q5 = await s.readQueue();
  const webpItem = q5[q5.length - 1];
  check(
    'P1.8',
    '粘贴 WebP 图片 → 命名 粘贴图片-<stamp>-1.webp、解码成功（非失败态）、自动选中',
    evWebp.ok === true &&
      /^粘贴图片-\d{4}-\d{6}-1\.webp$/.test(webpItem.name) &&
      !webpItem.cls.includes('status-failed') &&
      webpItem.selected === true &&
      toastWebp.includes('已粘贴添加 1 张图片'),
    { ev: evWebp, toast: toastWebp, item: webpItem },
  );
  await s.waitToastGone();

  check('P1.9', 'P1 会话无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 5));
  await s.context.close();
} catch (error) {
  check('P1', 'P1 空状态粘贴验证执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ====================== P2 有队列 / 审核结果页追加 ======================== */
try {
  const s = await openSession(browser, { name: 'P2-结果页追加' });
  const { page } = s;
  await s.goto();
  const baseImg = await s.makeImage('hit');
  await s.upload('base.png', baseImg);
  await s.runAudit();
  const afterBase = await s.readQueue();

  /* ---- P2.1 队列底部「粘贴」按钮 ---- */
  const pasteBtnInfo = await page.evaluate(() => {
    const btn = document.querySelector('.queue-paste-btn');
    if (!btn) return { found: false };
    return {
      found: true,
      text: (btn.textContent ?? '').replace(/\s+/g, ' ').trim(),
      title: btn.getAttribute('title') || '',
      disabled: btn.disabled,
    };
  });
  check(
    'P2.1',
    '有队列时左侧队列底部有「粘贴」按钮（.queue-paste-btn，文案含「粘贴」、title 含 Ctrl+V、非审核中可用）',
    afterBase.length === 1 &&
      afterBase[0].cls.includes('status-violation') &&
      pasteBtnInfo.found === true &&
      pasteBtnInfo.text.includes('粘贴') &&
      pasteBtnInfo.title.includes('Ctrl+V') &&
      pasteBtnInfo.disabled === false,
    { queue: afterBase, btn: pasteBtnInfo },
  );

  /* ---- P2.2 结果页（详情区）Ctrl+V 追加：+1 / 自动选中 / 筛选重置 / 搜索清空 / activeHit 清空 ---- */
  // 先点一张命中卡（设置 activeHit，并切到命中详情 tab），再把筛选切到「违规」、搜索填 base
  await page.locator('.detail-tab', { hasText: /命中详情/ }).first().click();
  await page.waitForTimeout(280);
  const hitCardCount = await page.locator('.hit-card').count();
  if (hitCardCount > 0) {
    await page.locator('.hit-card').first().click();
    await page.waitForTimeout(300);
  }
  const activeBefore = await page.locator('.hit-card.active').count();
  await page.locator('.filter-chip', { hasText: '违规' }).first().click();
  await page.waitForTimeout(250);
  await page.locator('.queue-search input').fill('base');
  await page.waitForTimeout(300);
  const filterBefore = await s.activeFilter();
  const queryBefore = await s.searchValue();
  const visibleBefore = await s.queueCount();

  const addImg = await s.makeImage('pass');
  const evAppend = await s.pastePng(addImg, 'image.png', { targetSel: '.detail-body' });
  const toastAppend = await s.waitToast(/已粘贴添加 1 张图片/);
  await page.waitForTimeout(400);
  const qAfter = await s.readQueue();
  const newItem = qAfter[qAfter.length - 1];
  const filterAfter = await s.activeFilter();
  const queryAfter = await s.searchValue();
  const activeAfter = await page.locator('.hit-card.active').count();
  await s.shot('53-paste-result-append.png');
  check(
    'P2.2',
    '审核结果页（详情区，非可编辑）Ctrl+V → 队列 +1、新图自动选中（预览区显示新图）、筛选重置为「全部」、搜索框清空、已选中的命中卡高亮清空、toast「已粘贴添加 1 张图片」',
    evAppend.ok === true &&
      evAppend.prevented === true &&
      activeBefore >= 1 &&
      filterBefore.includes('违规') &&
      queryBefore === 'base' &&
      visibleBefore === 1 &&
      qAfter.length === 2 &&
      /^粘贴图片-\d{4}-\d{6}-1\.png$/.test(newItem.name) &&
      newItem.selected === true &&
      (await s.selectedName()) === newItem.name &&
      (await s.previewName()) === newItem.name &&
      filterAfter.includes('全部') &&
      queryAfter === '' &&
      activeAfter === 0 &&
      toastAppend.includes('已粘贴添加 1 张图片'),
    {
      ev: evAppend,
      toast: toastAppend,
      before: { filter: filterBefore, query: queryBefore, visible: visibleBefore, active: activeBefore },
      after: { filter: filterAfter, query: queryAfter, active: activeAfter, total: qAfter.length },
      queue: qAfter.map((q) => ({ name: q.name, status: q.status, selected: q.selected })),
      preview: await s.previewName(),
    },
  );
  await s.waitToastGone();

  /* ---- P2.3 新粘贴的图可继续审核（pass 图 → 通过） ---- */
  const startDisabled = await page.locator('.topbar .btn', { hasText: '开始审核' }).isDisabled();
  await s.runAudit();
  const qFinal = await s.readQueue();
  const audited = qFinal.find((q) => q.name === newItem.name);
  check(
    'P2.3',
    '粘贴的新图可继续「开始审核」并出结果（无违规文字 → 通过），不因粘贴而卡住/失败',
    startDisabled === false && Boolean(audited) && audited.cls.includes('status-passed') && !audited.cls.includes('status-failed'),
    { startDisabled, audited, queue: qFinal.map((q) => ({ name: q.name, cls: q.cls })) },
  );

  /* ---- P2.4 队列底部「粘贴」按钮（stub 剪贴板有图）→ 追加并自动选中 ---- */
  const btnImg = await s.makeImage('pass');
  const stub2 = await s.stubClipboard([{ name: 'image.png', type: 'image/png', b64: btnImg.toString('base64') }]);
  await s.selectQueueItem('base.png');
  const countBeforeBtn = await s.queueCount();
  await s.clickQueuePaste();
  const toastBtn2 = await s.waitToast(/已粘贴添加 1 张图片/);
  await page.waitForTimeout(350);
  const qBtn = await s.readQueue();
  const btnItem = qBtn[qBtn.length - 1];
  const sub = await s.previewSub();
  check(
    'P2.4',
    '队列底部「粘贴」按钮（stub 剪贴板有图）→ 队列 +1、新图自动选中、预览区显示尺寸信息、toast「已粘贴添加 1 张图片」',
    stub2.installed === true &&
      qBtn.length === countBeforeBtn + 1 &&
      /^粘贴图片-\d{4}-\d{6}-1\.png$/.test(btnItem.name) &&
      btnItem.selected === true &&
      (await s.selectedName()) === btnItem.name &&
      sub.length > 0 &&
      toastBtn2.includes('已粘贴添加 1 张图片'),
    { stub: stub2, toast: toastBtn2, added: btnItem, total: qBtn.length, sub },
  );
  await s.waitToastGone();

  check('P2.6', 'P2 会话无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 5));
  await s.context.close();
} catch (error) {
  check('P2', 'P2 结果页追加验证执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ====================== P3 不劫持（文本 / 弹窗） =========================== */
try {
  const s = await openSession(browser, { name: 'P3-不劫持' });
  const { page } = s;
  await s.goto();
  const img = await s.makeImage('pass');
  await s.upload('keep.png', img);
  const count0 = await s.queueCount();

  /* ---- P3.1 搜索框键盘输入正常 + 纯文本 paste 不劫持 ---- */
  const input = page.locator('.queue-search input');
  await input.click();
  await page.keyboard.type('keep');
  await page.waitForTimeout(320);
  const typed = await s.searchValue();
  const filtered = await s.queueCount();
  await input.fill('');
  await page.waitForTimeout(260);
  await input.click();
  const evText = await s.paste([], { text: '一段文本', targetSel: '.queue-search input' });
  await page.waitForTimeout(500);
  const countAfterText = await s.queueCount();
  check(
    'P3.1',
    '搜索框聚焦：键盘输入正常过滤（输入 keep → 命中 1 条）；纯文本粘贴不被劫持（defaultPrevented=false）且不新增图片',
    typed === 'keep' && filtered === 1 && evText.ok === true && evText.prevented === false && countAfterText === count0,
    { typed, filtered, ev: evText, count0, countAfterText },
  );

  /* ---- P3.2 搜索框聚焦 + 剪贴板同时含文本与图片 → 按文本处理，不新增 ---- */
  await input.fill('');
  await page.waitForTimeout(200);
  await input.click();
  const evMixed = await s.paste([{ name: 'image.png', type: 'image/png', b64: img.toString('base64') }], {
    text: 'hello',
    targetSel: '.queue-search input',
  });
  await page.waitForTimeout(500);
  const countAfterMixed = await s.queueCount();
  check(
    'P3.2',
    '搜索框聚焦且剪贴板同时含文本与图片 → 让用户正常粘贴文本，不新增图片（defaultPrevented=false）',
    evMixed.ok === true && evMixed.prevented === false && countAfterMixed === count0,
    { ev: evMixed, count0, countAfterMixed },
  );
  await input.fill('');
  await page.waitForTimeout(200);

  /* ---- P3.3 AI 设置弹窗打开时 Ctrl+V 不劫持 ---- */
  await page.locator('.ai-status').click();
  await page.waitForSelector('[data-testid="ai-dialog"]', { timeout: 8000 });
  await page.waitForTimeout(320);
  const evAi = await s.paste([{ name: 'image.png', type: 'image/png', b64: img.toString('base64') }], {
    targetSel: '[data-testid="ai-dialog"]',
  });
  await page.waitForTimeout(500);
  const countDuringAi = await s.queueCount();
  const aiDialogOpen = (await page.locator('[data-testid="ai-dialog"]').count()) === 1;
  await page.locator('.dialog-head .icon-btn[title="关闭"]').first().click();
  await page.waitForTimeout(350);
  check(
    'P3.3',
    'AI 设置弹窗打开时 Ctrl+V 图片 → 不新增图片、弹窗保持打开（不劫持弹窗内的粘贴）',
    evAi.ok === true && evAi.prevented === false && countDuringAi === count0 && aiDialogOpen === true,
    { ev: evAi, count0, countDuringAi, aiDialogOpen },
  );

  /* ---- P3.4 规则库弹窗打开时 Ctrl+V 不劫持 ---- */
  await page.locator('.rules-status').click();
  await page.waitForTimeout(600);
  const rulesOpen = (await page.locator('.dialog-head').count()) > 0;
  const evRules = await s.paste([{ name: 'image.png', type: 'image/png', b64: img.toString('base64') }], { targetSel: 'body' });
  await page.waitForTimeout(500);
  const countDuringRules = await s.queueCount();
  await page.locator('.dialog-head .icon-btn[title="关闭"]').first().click();
  await page.waitForTimeout(400);
  check(
    'P3.4',
    '规则库弹窗打开时 Ctrl+V 图片 → 不新增图片（弹窗打开期间不劫持粘贴）',
    rulesOpen === true && evRules.ok === true && evRules.prevented === false && countDuringRules === count0,
    { rulesOpen, ev: evRules, count0, countDuringRules },
  );

  /* ---- P3.5 关闭弹窗后恢复 ---- */
  const evRestore = await s.paste([{ name: 'image.png', type: 'image/png', b64: img.toString('base64') }], { targetSel: 'body' });
  const toastRestore = await s.waitToast(/已粘贴添加 1 张图片/);
  await page.waitForTimeout(300);
  const countAfterRestore = await s.queueCount();
  check(
    'P3.5',
    '关闭弹窗后 Ctrl+V 恢复可用 → 队列 +1、toast「已粘贴添加 1 张图片」',
    evRestore.ok === true && evRestore.prevented === true && countAfterRestore === count0 + 1 && toastRestore.includes('已粘贴添加 1 张图片'),
    { ev: evRestore, toast: toastRestore, count0, countAfterRestore },
  );

  check('P3.6', 'P3 会话无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 5));
  await s.context.close();
} catch (error) {
  check('P3', 'P3 不劫持验证执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ====================== P4 审核中阻止 + 拖拽遮罩 ========================== */
try {
  const s = await openSession(browser, { name: 'P4-审核中阻止', seed: AI_SEED });
  const { page } = s;
  s.aiSpecs = [{ delayMs: 3000, content: AI_COMPLIANT }];
  await s.goto();
  const img = await s.makeImage('blank');
  await s.upload('slow.png', img);
  const countBeforeRun = await s.queueCount();

  await s.startAudit();
  await page
    .waitForFunction(() => Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')), null, {
      timeout: 10000,
      polling: 80,
    })
    .catch(() => undefined);

  /* ---- P4.1 审核中粘贴按钮禁用 ---- */
  const runningBtn = await page.evaluate(() => {
    const btn = document.querySelector('.queue-paste-btn');
    if (!btn) return { found: false };
    return { found: true, disabled: btn.disabled, title: btn.getAttribute('title') || '', cls: btn.className };
  });
  const runningNow = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('取消审核')),
  );
  check(
    'P4.1',
    '审核进行中：队列底部「粘贴」按钮 disabled（title 提示等待完成或取消审核）',
    runningNow === true && runningBtn.found === true && runningBtn.disabled === true && runningBtn.title.includes('审核'),
    { runningNow, btn: runningBtn },
  );

  /* ---- P4.2 审核中 Ctrl+V 被阻止并 toast 警告 ---- */
  const evRun = await s.pastePng(img, 'image.png', { targetSel: '.detail-body' });
  const toastRun = await s.waitToast(/正在审核中/);
  await page.waitForTimeout(300);
  const countDuringRun = await s.queueCount();
  await s.shot('54-paste-running-blocked.png');
  check(
    'P4.2',
    '审核进行中 Ctrl+V → 被阻止并 toast「正在审核中，请等待完成或取消审核后再粘贴添加」，队列不新增',
    toastRun.includes('正在审核中') && toastRun.includes('粘贴') && countDuringRun === countBeforeRun,
    { ev: evRun, toast: toastRun, countBeforeRun, countDuringRun },
  );

  /* ---- P4.3 审核中程序化点击粘贴按钮不新增 ---- */
  await page.evaluate(() => {
    const btn = document.querySelector('.queue-paste-btn');
    if (btn) btn.click();
  });
  await page.waitForTimeout(400);
  const countAfterForceClick = await s.queueCount();
  check(
    'P4.3',
    '审核进行中程序化点击「粘贴」按钮不新增图片（disabled 生效）',
    countAfterForceClick === countBeforeRun,
    { countBeforeRun, countAfterForceClick },
  );

  /* ---- P4.4 审核完成后恢复，未卡死 ---- */
  await s.waitAuditDone(120000);
  const qDone = await s.readQueue();
  const toastGone = await page.locator('.app-toast').count();
  const evAfter = await s.pastePng(img, 'image.png', { targetSel: '.detail-body' });
  const toastAfter = await s.waitToast(/已粘贴添加 1 张图片/);
  await page.waitForTimeout(300);
  const qAfterRun = await s.readQueue();
  check(
    'P4.4',
    '审核完成后恢复：队列状态为终态（非 processing/pending）、可再次 Ctrl+V 追加 +1、toast「已粘贴添加 1 张图片」',
    qDone.length === 1 &&
      !/status-processing|status-pending/.test(qDone[0].cls) &&
      evAfter.ok === true &&
      evAfter.prevented === true &&
      qAfterRun.length === 2 &&
      toastAfter.includes('已粘贴添加 1 张图片'),
    { done: qDone, toastLeft: toastGone, ev: evAfter, toast: toastAfter, total: qAfterRun.length },
  );
  await s.waitToastGone();

  /* ---- P4.5 拖拽遮罩文案含 Ctrl+V ---- */
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array([1, 2, 3])], 'drag.png', { type: 'image/png' }));
    return d;
  });
  await page.dispatchEvent('.app', 'dragenter', { dataTransfer: dt });
  await page.waitForTimeout(350);
  const overlay = await page.evaluate(() => {
    const el = document.querySelector('.drop-overlay');
    return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : '';
  });
  await s.shot('55-paste-drag-overlay.png');
  await page.dispatchEvent('.app', 'dragleave', { dataTransfer: dt }).catch(() => undefined);
  await page.waitForTimeout(300);
  const overlayGone = (await page.locator('.drop-overlay').count()) === 0;
  check(
    'P4.5',
    '拖拽遮罩（.drop-overlay）文案含「也可直接 Ctrl+V 粘贴截图」，dragleave 后遮罩消失',
    overlay.includes('Ctrl+V') && overlay.includes('粘贴') && overlayGone === true,
    { overlay, overlayGone },
  );

  check('P4.6', 'P4 会话无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 5));
  await s.context.close();
} catch (error) {
  check('P4', 'P4 审核中阻止验证执行完成', false, String(error && error.stack ? error.stack : error));
}

/* ============================== P5 边界 =================================== */
try {
  const s = await openSession(browser, { name: 'P5-边界' });
  const { page } = s;
  await s.goto();

  /* ---- P5.1 损坏 PNG → failed + 解码失败 + toast 0 张/校验未通过 ---- */
  const garbage = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);
  const evBad = await s.pastePng(garbage, 'image.png', { targetSel: '.empty-drop' });
  const toastBad = await s.waitToast(/校验未通过/);
  await page.waitForTimeout(350);
  const qBad = await s.readQueue();
  check(
    'P5.1',
    '粘贴损坏 PNG（无法解码）→ 仍进入队列但标记失败（status-failed + 原因「图片解码失败」），toast「已粘贴添加 0 张图片，1 个文件校验未通过…」',
    evBad.ok === true &&
      qBad.length === 1 &&
      qBad[0].cls.includes('status-failed') &&
      qBad[0].err.includes('图片解码失败') &&
      toastBad.includes('已粘贴添加 0 张图片') &&
      toastBad.includes('校验未通过'),
    { ev: evBad, toast: toastBad, queue: qBad },
  );
  await s.waitToastGone();

  /* ---- P5.2 清空回空状态 ---- */
  await page.locator('.queue-foot .btn', { hasText: '清空' }).click();
  await page.waitForTimeout(400);
  const cleared = (await s.queueCount()) === 0 && (await page.locator('.empty-state').count()) === 1;
  check('P5.2', '清空队列（无确认框）→ 队列 0 条并回到空状态（粘贴入口仍可用）', cleared, { cleared });

  /* ---- P5.3 同秒两次粘贴命名（INFO） ---- */
  const png = await s.makeImage('pass');
  const ev1 = await s.pastePng(png, 'image.png', { targetSel: '.empty-drop' });
  await s.waitToast(/已粘贴添加 1 张图片/);
  await s.waitToastGone();
  // 第二次粘贴时已有队列（空状态已消失），在详情区派发
  const ev2 = await s.pastePng(png, 'image.png', { targetSel: '.detail-body' });
  const toast2 = await s.waitToast(/已粘贴添加 1 张图片/);
  await page.waitForTimeout(300);
  const qNames = await s.readQueue();
  const names = qNames.map((q) => q.name);
  const dup = names.length === 2 && names[0] === names[1];
  info(
    'P5.3',
    dup
      ? '同一秒内两次粘贴会生成同名文件（粘贴图片-<stamp>-1.png ×2）；队列用 id 区分、功能不受影响，仅文件名重复（P3 观察项）'
      : '同一秒内两次粘贴命名不冲突',
    { names, ev1, ev2, toast2 },
  );
  check(
    'P5.3b',
    '两次粘贴后队列 2 条且各有独立 id（可分别选中/移除），选中态唯一',
    ev1.ok === true && ev1.prevented === true && ev2.ok === true && ev2.prevented === true && toast2.includes('已粘贴添加 1 张图片') && qNames.length === 2 && qNames.filter((q) => q.selected).length === 1,
    { ev1, ev2, toast2, queue: qNames.map((q) => ({ name: q.name, selected: q.selected })) },
  );

  check('P5.4', 'P5 会话无 pageerror / 真实 console 错误', s.realErrors().length === 0, s.realErrors().slice(0, 5));
  await s.context.close();
} catch (error) {
  check('P5', 'P5 边界验证执行完成', false, String(error && error.stack ? error.stack : error));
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

const g1 = check('G1', '零外网：除被 mock 拦截的 api.deepseek.com 外无任何外部请求', report.externalRequests.length === 0, report.externalRequests.slice(0, 5));
const g2 = check('G2', '全程无 pageerror', report.pageErrors.length === 0, report.pageErrors.slice(0, 5));

report.summary = {
  pass: results.filter((r) => r.status === 'PASS').length,
  fail: results.filter((r) => r.status === 'FAIL').length,
  info: results.filter((r) => r.status === 'INFO').length,
};

fs.writeFileSync(path.join(QA, 'verify-paste-result.json'), JSON.stringify(report, null, 2));
const tail = [
  '',
  '================ QA-PASTE SUMMARY ================',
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
  const failTail = `\nFAILED (${failed.length}):\n${failed.map((f) => `- [${f.id}] ${f.desc} :: ${f.detail.slice(0, 400)}`).join('\n')}\n`;
  console.log(failTail);
  fs.appendFileSync(LOG_FILE, failTail);
}
await browser.close();
process.exit(failed.length ? 1 : 0);
