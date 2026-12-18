/**
 * QA 独立单测：v16 方案 A —— 默认全量 AI 主审（always=true）+ token 用量统计
 *
 * 被测实现（工程师 v16 版本，QA 只读复核，不改 src/）：
 *   src/lib/aiSettings.ts  —— AI_SETTINGS_STORAGE_VERSION=2、DEFAULT.always=true、
 *                             normalizeAiSettings 的 always 缺省语义、loadAiSettings 的 v1→v2 一次性迁移、saveAiSettings 写 version 2
 *   src/lib/ai.ts          —— parseAiUsage / requestAiVision 的 onUsage 回调时机 /
 *                             requestAiExtraction 多次尝试 usage 累加（成功与失败）/ runAiAssist 的 ok·error·cancelled usage
 *   src/lib/audit.ts       —— computeReviewSummary 的三项 tokens 累加（不限 ai.status）
 *   src/lib/export.ts      —— XLSX「报告信息」三行 tokens + JSON items[].ai.usage 透传
 *
 * 与工程单测（src/lib/__tests__/ai.test.ts）刻意使用不同夹具，重点做对抗 / 边界：
 *   - 迁移判定：version 缺失 / 非 2 / 数组 / 损坏 JSON / 空串 / 存储抛错 / 回写失败
 *   - always 非布尔值（0 / 'false' / null / undefined / 空串 / NaN）
 *   - parseAiUsage 各类畸形（字符串数字、负数、NaN、Infinity、total 非法、usage 非对象）
 *   - usage 回调时机：内容为空 / 被拒答 / 截断 / 非 2xx / 非 JSON 响应体
 *   - 多次尝试累加（重试 / 400 兼容重试）、失败时 error.usage、取消时不带 usage
 *   - 汇总与导出的 tokens 口径（含 skipped / error 也计成本）
 *
 * 运行：npx vitest run --config qa/vitest.qa.config.ts
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import * as ai from '../src/lib/ai';
import * as aiSettings from '../src/lib/aiSettings';
import * as audit from '../src/lib/audit';
import * as exp from '../src/lib/export';
import type { AiAssistResult, AiUsage, BBox, ImageItem, Rule } from '../src/lib/types';

const aiAny = ai as unknown as Record<string, any>;

const BBOX = (x = 0, y = 0, w = 100, h = 50): BBox => ({ x, y, w, h });

const SETTINGS = {
  apiKey: 'sk-qa-always',
  model: 'deepseek-flash',
  baseUrl: 'https://api.deepseek.com',
  detail: 'original' as const,
};

const DATA_URL = 'data:image/jpeg;base64,QUFBQQ==';

/* --------------------------------- 网络桩 -------------------------------- */

/** 假 Response（不联网）：只实现 requestAiVision 用到的 ok / status / text */
function resp(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

/** 记录请求的假 fetch：按调用序号返回预设响应（最后一个会一直复用） */
function fakeFetch(responses: Array<() => Response>): { fetchImpl: FetchImpl; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    const index = Math.min(calls.length - 1, responses.length - 1);
    return responses[index]();
  };
  return { fetchImpl, calls };
}

/** 成功响应（带可选 usage） */
const okBody = (content: string, usage?: unknown): Record<string, unknown> => ({
  choices: [{ message: { content }, finish_reason: 'stop' }],
  ...(usage === undefined ? {} : { usage }),
});

/** 模型返回的合规意见 JSON（中文枚举值） */
const AI_JSON = JSON.stringify({
  readable: 'clear',
  overall: { conclusion: '有风险', level: '中', summary: '存在一处中风险' },
  findings: [
    {
      quote: '全网最低价',
      issue: '绝对化用语',
      riskLevel: '中',
      riskType: '法律强制要求',
      ruleIds: [],
      box: [100, 100, 600, 200],
      confidence: 80,
      reason: '绝对化用语',
      suggestion: '改为「本店热销」',
      pending: [],
    },
  ],
  pending: [],
  terms: [],
  lines: [{ text: '全网最低价', box: [100, 100, 600, 200], confidence: 90, stylized: false }],
  note: '',
});

const USAGE_A = { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 };
const USAGE_B = { prompt_tokens: 1500, completion_tokens: 300, total_tokens: 1800 };

/** 捕获抛出的异常（断言 code / attempts / usage 用） */
async function captureError(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('[QA] 期望抛出异常，但 Promise 正常 resolve');
}

/* ------------------------------- 存储桩 -------------------------------- */

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  } as Storage;
}

/** 安装 window.localStorage / sessionStorage（node 环境无 DOM）；返回还原函数 */
function installStorage(local: unknown, session: unknown): () => void {
  const g: any = globalThis as any;
  const prev = g.window;
  g.window = { localStorage: local, sessionStorage: session };
  return () => {
    g.window = prev;
  };
}

/** 让 setItem 抛错的存储（隐私模式 / 配额满） */
function throwingStorage(raw: Record<string, string>): Storage {
  return {
    length: 0,
    clear: () => undefined,
    key: () => null,
    getItem: (key: string) => (key in raw ? raw[key] : null),
    removeItem: () => undefined,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  } as unknown as Storage;
}

/* =========================== 1. aiSettings 迁移边界 ======================= */

describe('QA · aiSettings v16 迁移边界（always 默认 true / version 1→2）', () => {
  it('常量契约：AI_SETTINGS_STORAGE_VERSION=2、DEFAULT.always=true、DEFAULT.enabled=false', () => {
    expect(aiSettings.AI_SETTINGS_STORAGE_VERSION).toBe(2);
    expect(aiSettings.DEFAULT_AI_SETTINGS.always).toBe(true);
    expect(aiSettings.DEFAULT_AI_SETTINGS.enabled).toBe(false);
  });

  it('旧版 v1 always:false → 迁移为 true 且回写 version 2', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, always: false, enabled: true }));
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      const stored = JSON.parse(local.getItem('tushan.ai.v1') as string);
      expect(stored.version).toBe(2);
      expect(stored.always).toBe(true);
    } finally {
      restore();
    }
  });

  it('缺 version 字段的旧载荷 → 迁移（always=true + version 2 回写）', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ always: false, enabled: true }));
      expect(aiSettings.loadAiSettings().always).toBe(true);
      expect(JSON.parse(local.getItem('tushan.ai.v1') as string).version).toBe(2);
    } finally {
      restore();
    }
  });

  it('version 为字符串 "2" 也算旧版（严格 !==）→ 迁移并回写数字 2', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ version: '2', always: false, enabled: true }));
      expect(aiSettings.loadAiSettings().always).toBe(true);
      expect(JSON.parse(local.getItem('tushan.ai.v1') as string).version).toBe(2);
    } finally {
      restore();
    }
  });

  it('已 v2 且显式 always:false → 不回改，也不重写存储（字节级不变）', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      const raw = JSON.stringify({
        version: 2,
        enabled: true,
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        detail: 'original',
        always: false,
        rememberKey: true,
      });
      local.setItem('tushan.ai.v1', raw);
      expect(aiSettings.loadAiSettings().always).toBe(false);
      expect(local.getItem('tushan.ai.v1')).toBe(raw);
      // 连续加载两次结果一致（幂等，不会第二次被「迁移」翻回 true）
      expect(aiSettings.loadAiSettings().always).toBe(false);
    } finally {
      restore();
    }
  });

  it('已 v2 但缺 always 字段 → 缺省视为 true，且不回写', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      const raw = JSON.stringify({ version: 2, enabled: true, model: 'deepseek-flash' });
      local.setItem('tushan.ai.v1', raw);
      expect(aiSettings.loadAiSettings().always).toBe(true);
      expect(local.getItem('tushan.ai.v1')).toBe(raw);
    } finally {
      restore();
    }
  });

  it('损坏 JSON → 回退默认（always=true、enabled=false），不抛异常、不写脏数据', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', '{broken-json');
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(loaded.enabled).toBe(false);
      expect(loaded.model).toBe('deepseek-flash');
      expect(loaded.baseUrl).toBe('https://api.deepseek.com');
      expect(local.getItem('tushan.ai.v1')).toBe('{broken-json');
    } finally {
      restore();
    }
  });

  it('空串载荷 → 回退默认（always=true）', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', '');
      expect(aiSettings.loadAiSettings().always).toBe(true);
    } finally {
      restore();
    }
  });

  it('非对象载荷（数组 / 字符串 / 数字 / null / true）→ 回退默认（always=true）', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      for (const raw of ['[]', '"text"', '123', 'null', 'true']) {
        local.setItem('tushan.ai.v1', raw);
        const loaded = aiSettings.loadAiSettings();
        expect(loaded.always, `raw=${raw}`).toBe(true);
        expect(loaded.enabled, `raw=${raw}`).toBe(false);
        expect(loaded.model, `raw=${raw}`).toBe('deepseek-flash');
      }
    } finally {
      restore();
    }
  });

  it('getItem 抛异常（禁用存储）→ 回退默认（always=true），不抛出', () => {
    const broken = {
      length: 0,
      clear: () => undefined,
      key: () => null,
      removeItem: () => undefined,
      setItem: () => undefined,
      getItem: () => {
        throw new Error('SecurityError');
      },
    } as unknown as Storage;
    const restore = installStorage(broken, broken);
    try {
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(loaded.enabled).toBe(false);
    } finally {
      restore();
    }
  });

  it('回写抛异常（setItem 失败）→ 加载仍返回 always=true 且不抛出', () => {
    const storage = throwingStorage({ 'tushan.ai.v1': JSON.stringify({ version: 1, always: false, enabled: true }) });
    const restore = installStorage(storage, memoryStorage());
    try {
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(loaded.enabled).toBe(true);
    } finally {
      restore();
    }
  });

  it('迁移保留 enabled / model / baseUrl / detail / rememberKey，且回写不含 apiKey', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem(
        'tushan.ai.v1',
        JSON.stringify({
          version: 1,
          enabled: true,
          apiKey: 'sk-should-be-dropped',
          model: 'deepseek-v4-pro',
          baseUrl: 'http://127.0.0.1:8080/v1/',
          detail: 'low',
          always: false,
          rememberKey: false,
        }),
      );
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.enabled).toBe(true);
      expect(loaded.model).toBe('deepseek-v4-pro');
      expect(loaded.baseUrl).toBe('http://127.0.0.1:8080/v1');
      expect(loaded.detail).toBe('low');
      expect(loaded.rememberKey).toBe(false);
      expect(loaded.always).toBe(true);

      const raw = local.getItem('tushan.ai.v1') as string;
      const stored = JSON.parse(raw);
      expect(raw).not.toContain('sk-should-be-dropped');
      expect('apiKey' in stored).toBe(false);
      expect(stored.model).toBe('deepseek-v4-pro');
      expect(stored.detail).toBe('low');
      expect(stored.rememberKey).toBe(false);
      expect(stored.version).toBe(2);
    } finally {
      restore();
    }
  });

  it('迁移不破坏已保存的 Key（localStorage / sessionStorage 两侧都不动）', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const restore = installStorage(local, session);
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, always: false, rememberKey: true }));
      local.setItem('tushan.ai.key.v1', 'sk-keep-local');
      const s1 = aiSettings.loadAiSettings();
      expect(s1.apiKey).toBe('sk-keep-local');
      expect(local.getItem('tushan.ai.key.v1')).toBe('sk-keep-local');

      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, always: false, rememberKey: false }));
      session.setItem('tushan.ai.key.v1', 'sk-keep-session');
      const s2 = aiSettings.loadAiSettings();
      expect(s2.apiKey).toBe('sk-keep-session');
      expect(s2.rememberKey).toBe(false);
      expect(session.getItem('tushan.ai.key.v1')).toBe('sk-keep-session');
    } finally {
      restore();
    }
  });

  it('v1 且 always 缺失 → 迁移后仍为 true（不因缺字段而变 false）', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, rememberKey: true }));
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(JSON.parse(local.getItem('tushan.ai.v1') as string).always).toBe(true);
    } finally {
      restore();
    }
  });

  it('v1 且 always 为真值但非布尔（1 / "false" / 0）→ 迁移为布尔 true', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      for (const value of [1, 'false', 0, null, 'true']) {
        local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, always: value, enabled: true }));
        const loaded = aiSettings.loadAiSettings();
        expect(loaded.always, `always=${JSON.stringify(value)}`).toBe(true);
        expect(JSON.parse(local.getItem('tushan.ai.v1') as string).always).toBe(true);
      }
    } finally {
      restore();
    }
  });

  it('normalizeAiSettings：always 非布尔值（0 / "false" / null / undefined / "" / NaN / []）→ true', () => {
    for (const value of [0, 'false', null, undefined, '', Number.NaN, [], {}]) {
      const s = aiSettings.normalizeAiSettings({ always: value } as any);
      expect(s.always, `always=${String(value)}`).toBe(true);
    }
    expect(aiSettings.normalizeAiSettings({ always: false } as any).always).toBe(false);
  });

  it('normalizeAiSettings：null / undefined 入参 → 全部默认（always=true、enabled=false）', () => {
    const a = aiSettings.normalizeAiSettings(null as any);
    const b = aiSettings.normalizeAiSettings(undefined as any);
    expect(a.always).toBe(true);
    expect(b.always).toBe(true);
    expect(a.enabled).toBe(false);
    expect(b.rememberKey).toBe(true);
  });

  it('saveAiSettings：写 version 2；显式 always=false 被保留', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      aiSettings.saveAiSettings({ ...aiSettings.DEFAULT_AI_SETTINGS, enabled: true, always: false });
      const stored = JSON.parse(local.getItem('tushan.ai.v1') as string);
      expect(stored.version).toBe(2);
      expect(stored.always).toBe(false);
      expect('apiKey' in stored).toBe(false);
    } finally {
      restore();
    }
  });

  it('saveAiSettings：未传 always（undefined）→ 落盘 always=true', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      aiSettings.saveAiSettings({ ...aiSettings.DEFAULT_AI_SETTINGS, enabled: true, always: undefined as any });
      expect(JSON.parse(local.getItem('tushan.ai.v1') as string).always).toBe(true);
    } finally {
      restore();
    }
  });

  it('saveAiSettings → loadAiSettings 往返：v2 always=false 不被迁移翻回 true', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      aiSettings.saveAiSettings({ ...aiSettings.DEFAULT_AI_SETTINGS, enabled: true, always: false, detail: 'low' });
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(false);
      expect(loaded.enabled).toBe(true);
      expect(loaded.detail).toBe('low');
    } finally {
      restore();
    }
  });

  it('window 不存在（无 DOM 环境）→ loadAiSettings 返回默认（always=true）不抛异常', () => {
    const g: any = globalThis as any;
    const prev = g.window;
    delete g.window;
    try {
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(loaded.enabled).toBe(false);
    } finally {
      g.window = prev;
    }
  });
});

/* ============================= 2. parseAiUsage =========================== */

describe('QA · parseAiUsage 畸形输入', () => {
  const parse = (payload: unknown): AiUsage | null => ai.parseAiUsage(payload);

  it('标准 usage → 三项正确', () => {
    expect(parse({ usage: USAGE_A })).toEqual({ promptTokens: 1000, completionTokens: 200, totalTokens: 1200 });
  });

  it('usage 缺失 / 非对象（字符串 / 数字 / 数组 / null / undefined / true）→ null', () => {
    expect(parse(null)).toBeNull();
    expect(parse(undefined)).toBeNull();
    expect(parse({})).toBeNull();
    expect(parse({ usage: undefined })).toBeNull();
    expect(parse({ usage: null })).toBeNull();
    expect(parse({ usage: 'usage' })).toBeNull();
    expect(parse({ usage: 42 })).toBeNull();
    expect(parse({ usage: [] })).toBeNull();
    expect(parse({ usage: true })).toBeNull();
    expect(parse('not-an-object')).toBeNull();
  });

  it('prompt_tokens 为字符串数字 / 布尔 / null → 整体 null（不做隐式转换）', () => {
    expect(parse({ usage: { prompt_tokens: '1000', completion_tokens: 200, total_tokens: 1200 } })).toBeNull();
    expect(parse({ usage: { prompt_tokens: true, completion_tokens: 200, total_tokens: 201 } })).toBeNull();
    expect(parse({ usage: { prompt_tokens: null, completion_tokens: 200, total_tokens: 200 } })).toBeNull();
  });

  it('completion_tokens 非法（字符串 / 缺失）→ 整体 null', () => {
    expect(parse({ usage: { prompt_tokens: 1000, completion_tokens: '200', total_tokens: 1200 } })).toBeNull();
    expect(parse({ usage: { prompt_tokens: 1000, total_tokens: 1200 } })).toBeNull();
  });

  it('负数 prompt / completion → 整体 null', () => {
    expect(parse({ usage: { prompt_tokens: -1, completion_tokens: 10, total_tokens: 9 } })).toBeNull();
    expect(parse({ usage: { prompt_tokens: 10, completion_tokens: -5, total_tokens: 5 } })).toBeNull();
  });

  it('NaN / Infinity / -Infinity → 整体 null', () => {
    expect(parse({ usage: { prompt_tokens: Number.NaN, completion_tokens: 1, total_tokens: 1 } })).toBeNull();
    expect(parse({ usage: { prompt_tokens: 1, completion_tokens: Number.POSITIVE_INFINITY, total_tokens: 1 } })).toBeNull();
    expect(parse({ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: Number.NEGATIVE_INFINITY } })?.totalTokens).toBe(2);
  });

  it('total_tokens 缺失 → prompt + completion', () => {
    expect(parse({ usage: { prompt_tokens: 7, completion_tokens: 3 } })).toEqual({
      promptTokens: 7,
      completionTokens: 3,
      totalTokens: 10,
    });
  });

  it('total_tokens 非法（字符串 / 负数 / NaN / null / 对象）→ 用 prompt + completion', () => {
    for (const bad of ['1200', -1, Number.NaN, null, {}, [], true]) {
      const parsed = parse({ usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: bad } });
      expect(parsed, `total=${String(bad)}`).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
    }
  });

  it('prompt=0 / completion=0 合法（0 是有限非负数）', () => {
    expect(parse({ usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    });
    expect(parse({ usage: { prompt_tokens: 0, completion_tokens: 5, total_tokens: 5 } })).toEqual({
      promptTokens: 0,
      completionTokens: 5,
      totalTokens: 5,
    });
  });

  it('usage 内多余字段被忽略，返回对象仅含三项', () => {
    const parsed = parse({
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_cache_hit_tokens: 8, extra: 'x' },
    });
    expect(Object.keys(parsed as object).sort()).toEqual(['completionTokens', 'promptTokens', 'totalTokens']);
    expect(parsed).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });
  });

  it('total_tokens 小于 prompt+completion 时按接口原值（不做一致性校正）', () => {
    expect(parse({ usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 1 } })?.totalTokens).toBe(1);
  });
});

/* ===================== 3. requestAiVision 的 usage 时机 =================== */

describe('QA · requestAiVision 的 onUsage 回调时机', () => {
  it('正常内容 → 回调一次 usage，返回值仍是 string 文本', async () => {
    const { fetchImpl } = fakeFetch([() => resp(200, okBody('{"lines":[]}', USAGE_A))]);
    const seen: AiUsage[] = [];
    const content = await ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) });
    expect(typeof content).toBe('string');
    expect(content).toBe('{"lines":[]}');
    expect(seen).toEqual([{ promptTokens: 1000, completionTokens: 200, totalTokens: 1200 }]);
  });

  it('内容为空（empty，可重试错误）→ 先回调 usage，再抛 AiRequestError(empty)', async () => {
    const { fetchImpl } = fakeFetch([() => resp(200, okBody('', USAGE_A))]);
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) }),
    );
    expect(error.name).toBe('AiRequestError');
    expect(error.code).toBe('empty');
    expect(seen).toHaveLength(1);
    expect(seen[0].totalTokens).toBe(1200);
  });

  it('finish_reason=length（截断）→ 先回调 usage，再抛 truncated', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_A }),
    ]);
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) }),
    );
    expect(error.code).toBe('truncated');
    expect(seen).toHaveLength(1);
  });

  it('finish_reason=content_filter（拒答）→ 先回调 usage，再抛 filtered', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'content_filter' }], usage: USAGE_B }),
    ]);
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) }),
    );
    expect(error.code).toBe('filtered');
    expect(seen).toEqual([{ promptTokens: 1500, completionTokens: 300, totalTokens: 1800 }]);
  });

  it('payload.error 且带 usage → 仍先回调 usage，再抛 server 错误', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, { error: { message: '内部错误' }, choices: [], usage: USAGE_A }),
    ]);
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) }),
    );
    expect(error.code).toBe('server');
    expect(seen).toHaveLength(1);
  });

  it('usage 非法（prompt 为字符串）→ 不回调 onUsage，内容仍正常返回', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, okBody('{"lines":[]}', { prompt_tokens: '1000', completion_tokens: 200, total_tokens: 1200 })),
    ]);
    const seen: AiUsage[] = [];
    const content = await ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) });
    expect(content).toBe('{"lines":[]}');
    expect(seen).toEqual([]);
  });

  it('响应体非 JSON → 不回调 onUsage，抛 parse', async () => {
    const { fetchImpl } = fakeFetch([() => resp(200, 'not-json')]);
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) }),
    );
    expect(error.code).toBe('parse');
    expect(seen).toEqual([]);
  });

  it('HTTP 429（响应体即便带 usage）→ 不回调 onUsage，抛 rate-limit', async () => {
    const { fetchImpl } = fakeFetch([() => resp(429, { error: { message: '限流' }, usage: USAGE_A })]);
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (u) => seen.push(u) }),
    );
    expect(error.code).toBe('rate-limit');
    expect(error.status).toBe(429);
    expect(seen).toEqual([]);
  });

  it('外部 signal 已 abort → 不发请求、不回调 usage，抛 AiCancelledError', async () => {
    const { fetchImpl, calls } = fakeFetch([() => resp(200, okBody('{"lines":[]}', USAGE_A))]);
    const controller = new AbortController();
    controller.abort();
    const seen: AiUsage[] = [];
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, { fetchImpl, signal: controller.signal, onUsage: (u) => seen.push(u) }),
    );
    expect(ai.isAiCancelledError(error)).toBe(true);
    expect(calls).toHaveLength(0);
    expect(seen).toEqual([]);
  });

  it('onUsage 自身抛错 → 异常向上传播（不被吞掉，也不会返回内容）', async () => {
    const { fetchImpl } = fakeFetch([() => resp(200, okBody('{"lines":[]}', USAGE_A))]);
    const error = await captureError(
      ai.requestAiVision(DATA_URL, SETTINGS, {
        fetchImpl,
        onUsage: () => {
          throw new Error('qa-onusage-boom');
        },
      }),
    );
    expect(error.message).toBe('qa-onusage-boom');
  });
});

/* ====================== 4. requestAiExtraction 累加 ====================== */

describe('QA · requestAiExtraction 的 usage 累加（重试 / 兼容重试 / 失败）', () => {
  it('单次成功且带 usage → result.usage 与 attempts=1', async () => {
    const { fetchImpl, calls } = fakeFetch([() => resp(200, okBody(AI_JSON, USAGE_A))]);
    const result = await ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, width: 800, height: 800 });
    expect(result.attempts).toBe(1);
    expect(result.usage).toEqual({ promptTokens: 1000, completionTokens: 200, totalTokens: 1200 });
    expect(calls).toHaveLength(1);
  });

  it('单次成功但接口无 usage → result 不带 usage 字段（undefined，不是 0）', async () => {
    const { fetchImpl } = fakeFetch([() => resp(200, okBody(AI_JSON))]);
    const result = await ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl });
    expect(result.usage).toBeUndefined();
    expect('usage' in result).toBe(false);
  });

  it('截断后重试成功 → 两次 usage 累加，attempts=2', async () => {
    const { fetchImpl, calls } = fakeFetch([
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_A }),
      () => resp(200, okBody(AI_JSON, USAGE_B)),
    ]);
    const result = await ai.requestAiExtraction(DATA_URL, SETTINGS, [], {
      fetchImpl,
      retryDelayMs: 0,
      width: 800,
      height: 800,
    });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 2500, completionTokens: 500, totalTokens: 3000 });
  });

  it('首次无 usage、重试有 usage → 只保留重试那次的 usage', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, okBody('')),
      () => resp(200, okBody(AI_JSON, USAGE_B)),
    ]);
    const result = await ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 0 });
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 1500, completionTokens: 300, totalTokens: 1800 });
  });

  it('400 → 兼容请求体重试成功，usage 累加，且第二次请求体去掉 thinking / response_format', async () => {
    const { fetchImpl, calls } = fakeFetch([
      () => resp(400, { error: { message: 'unknown field thinking' } }),
      () => resp(200, okBody(AI_JSON, USAGE_B)),
    ]);
    const result = await ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 0 });
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 1500, completionTokens: 300, totalTokens: 1800 });
    const first = JSON.parse(String(calls[0].init?.body));
    const second = JSON.parse(String(calls[1].init?.body));
    expect(first.thinking).toEqual({ type: 'disabled' });
    expect(first.response_format).toEqual({ type: 'json_object' });
    expect(second.thinking).toBeUndefined();
    expect(second.response_format).toBeUndefined();
  });

  it('两次都失败（截断 + 截断）→ 抛出错误带 attempts=2 与累加 usage', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_A }),
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_B }),
    ]);
    const error = await captureError(ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 0 }));
    expect(error.name).toBe('AiRequestError');
    expect(error.code).toBe('truncated');
    expect(error.attempts).toBe(2);
    expect(error.usage).toEqual({ promptTokens: 2500, completionTokens: 500, totalTokens: 3000 });
  });

  it('两次都失败且均无 usage → error.usage 为 undefined', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
    ]);
    const error = await captureError(ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 0 }));
    expect(error.attempts).toBe(2);
    expect(error.usage).toBeUndefined();
  });

  it('401 不重试：attempts=1、无 usage（响应体带 usage 也不采）', async () => {
    const { fetchImpl, calls } = fakeFetch([() => resp(401, { error: { message: 'bad key' }, usage: USAGE_A })]);
    const error = await captureError(ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 0 }));
    expect(error.code).toBe('auth');
    expect(error.attempts).toBe(1);
    expect(error.usage).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('截断后重试仍解析失败（parse）→ error.code=parse 且 usage 已累加', async () => {
    const { fetchImpl } = fakeFetch([
      () => resp(200, okBody('{"lines":[', USAGE_A)),
      () => resp(200, okBody('{"lines":[', USAGE_B)),
    ]);
    const error = await captureError(ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 0 }));
    expect(error.code).toBe('parse');
    expect(error.attempts).toBe(2);
    expect(error.usage.totalTokens).toBe(3000);
  });

  it('取消（等待重试期间 abort）→ 抛 AiCancelledError，不产出 error.usage', async () => {
    const controller = new AbortController();
    const { fetchImpl } = fakeFetch([
      () => {
        controller.abort();
        return resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_A });
      },
      () => resp(200, okBody(AI_JSON, USAGE_B)),
    ]);
    const error = await captureError(
      ai.requestAiExtraction(DATA_URL, SETTINGS, [], { fetchImpl, retryDelayMs: 50, signal: controller.signal }),
    );
    expect(ai.isAiCancelledError(error)).toBe(true);
  });
});

/* ============================ 5. runAiAssist ============================= */

/** 给 runAiAssist 用的极简 canvas / Image 桩（node 环境无 DOM） */
function stubCanvasEnv(): void {
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    decoding = '';
    naturalWidth = 640;
    naturalHeight = 480;
    width = 640;
    height = 480;
    set src(_value: string) {
      setTimeout(() => this.onload?.(), 0);
    }
  }
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillStyle: '', fillRect: () => undefined, drawImage: () => undefined }),
    toDataURL: () => 'data:image/jpeg;base64,QUFBQQ==',
  };
  vi.stubGlobal('Image', FakeImage as unknown);
  vi.stubGlobal('document', { createElement: () => canvas });
}

describe('QA · runAiAssist 的 usage 表现（ok / error / cancelled）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const baseInput = (fetchImpl: FetchImpl, over: Record<string, unknown> = {}): any => ({
    url: 'blob:qa-image',
    width: 640,
    height: 480,
    trigger: 'always' as const,
    settings: SETTINGS,
    fetchImpl,
    retryDelayMs: 0,
    ...over,
  });

  it('ok：带 usage（含 attempts），trigger=always 原样回传', async () => {
    stubCanvasEnv();
    const { fetchImpl } = fakeFetch([() => resp(200, okBody(AI_JSON, USAGE_A))]);
    const result = await ai.runAiAssist(baseInput(fetchImpl));
    expect(result.status).toBe('ok');
    expect(result.trigger).toBe('always');
    expect(result.attempts).toBe(1);
    expect(result.usage).toEqual({ promptTokens: 1000, completionTokens: 200, totalTokens: 1200 });
    expect(result.ms).toBeTypeOf('number');
  });

  it('ok 但接口无 usage → 结果对象不含 usage 键', async () => {
    stubCanvasEnv();
    const { fetchImpl } = fakeFetch([() => resp(200, okBody(AI_JSON))]);
    const result = await ai.runAiAssist(baseInput(fetchImpl));
    expect(result.status).toBe('ok');
    expect('usage' in result).toBe(false);
  });

  it('error：两次失败尝试的 usage 累加挂到结果上（attempts=2）', async () => {
    stubCanvasEnv();
    const { fetchImpl } = fakeFetch([
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_A }),
      () => resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: USAGE_B }),
    ]);
    const result = await ai.runAiAssist(baseInput(fetchImpl));
    expect(result.status).toBe('error');
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 2500, completionTokens: 500, totalTokens: 3000 });
    expect(result.error).toContain('截断');
  });

  it('error 且无 usage → 结果不含 usage 键', async () => {
    stubCanvasEnv();
    const { fetchImpl } = fakeFetch([() => resp(401, { error: { message: 'bad key' } })]);
    const result = await ai.runAiAssist(baseInput(fetchImpl));
    expect(result.status).toBe('error');
    expect('usage' in result).toBe(false);
    expect(result.attempts).toBe(1);
  });

  it('cancelled：结果不带 usage（即便响应体里已经带回 usage）', async () => {
    stubCanvasEnv();
    const controller = new AbortController();
    const { fetchImpl } = fakeFetch([
      () => {
        controller.abort();
        return resp(200, okBody(AI_JSON, USAGE_A));
      },
    ]);
    const result = await ai.runAiAssist(baseInput(fetchImpl, { signal: controller.signal }));
    expect(result.status).toBe('cancelled');
    expect(result.usage).toBeUndefined();
    expect('usage' in result).toBe(false);
  });

  it('进入前已 abort → cancelled，且 0 次请求', async () => {
    stubCanvasEnv();
    const controller = new AbortController();
    controller.abort();
    const { fetchImpl, calls } = fakeFetch([() => resp(200, okBody(AI_JSON, USAGE_A))]);
    const result = await ai.runAiAssist(baseInput(fetchImpl, { signal: controller.signal }));
    expect(result.status).toBe('cancelled');
    expect(calls).toHaveLength(0);
  });
});

/* ======================= 6. computeReviewSummary tokens =================== */

function mkItem(over: Partial<ImageItem> = {}): ImageItem {
  return {
    id: over.id ?? 'img-1',
    name: over.name ?? 'qa.png',
    size: 2048,
    type: 'image/png',
    url: 'blob:qa',
    width: over.width ?? 800,
    height: over.height ?? 800,
    status: over.status ?? 'passed',
    matches: over.matches ?? [],
    humanReview: over.humanReview ?? 'none',
    addedAt: 1,
    ...over,
  };
}

const mkAi = (over: Partial<AiAssistResult> = {}): AiAssistResult => ({
  status: 'ok',
  trigger: 'always',
  model: 'deepseek-flash',
  ms: 900,
  attempts: 1,
  ...over,
});

describe('QA · computeReviewSummary 的 tokens 累加', () => {
  it('空队列 → 三项 tokens 均为 0', () => {
    const summary = audit.computeReviewSummary([]);
    expect(summary.aiPromptTokens).toBe(0);
    expect(summary.aiCompletionTokens).toBe(0);
    expect(summary.aiTotalTokens).toBe(0);
  });

  it('单图 ok 带 usage → 三项正确', () => {
    const summary = audit.computeReviewSummary([
      mkItem({ ai: mkAi({ usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 } }) }),
    ]);
    expect(summary.aiPromptTokens).toBe(1000);
    expect(summary.aiCompletionTokens).toBe(200);
    expect(summary.aiTotalTokens).toBe(1200);
    expect(summary.aiAssisted).toBe(1);
  });

  it('error 图带 usage 也计入（失败尝试的 token 同样是成本）', () => {
    const summary = audit.computeReviewSummary([
      mkItem({
        id: 'img-err',
        status: 'failed',
        ai: mkAi({ status: 'error', error: 'AI 服务鉴权失败（401）', usage: { promptTokens: 300, completionTokens: 0, totalTokens: 300 } }),
      }),
    ]);
    expect(summary.aiPromptTokens).toBe(300);
    expect(summary.aiTotalTokens).toBe(300);
    expect(summary.aiFailed).toBe(1);
    expect(summary.aiAssisted).toBe(0);
  });

  it('skipped 图若带 usage 也计入（统计口径不限 ai.status）', () => {
    const summary = audit.computeReviewSummary([
      mkItem({ ai: mkAi({ status: 'skipped', reason: '未配置 API Key', usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 } }) }),
    ]);
    expect(summary.aiPromptTokens).toBe(5);
    expect(summary.aiCompletionTokens).toBe(6);
    expect(summary.aiTotalTokens).toBe(11);
    expect(summary.aiAssisted).toBe(0);
    expect(summary.aiFailed).toBe(0);
  });

  it('无 usage 的图不计入（不是 0 之外的默认值）', () => {
    const summary = audit.computeReviewSummary([
      mkItem({ id: 'a', ai: mkAi() }),
      mkItem({ id: 'b', ai: undefined }),
      mkItem({ id: 'c', ai: mkAi({ status: 'cancelled' }) }),
    ]);
    expect(summary.aiPromptTokens).toBe(0);
    expect(summary.aiCompletionTokens).toBe(0);
    expect(summary.aiTotalTokens).toBe(0);
    expect(summary.aiAssisted).toBe(1);
  });

  it('多图累加（ok / error / skipped 混合）', () => {
    const items = [
      mkItem({ id: '1', ai: mkAi({ usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 } }) }),
      mkItem({
        id: '2',
        ai: mkAi({ status: 'error', usage: { promptTokens: 2500, completionTokens: 500, totalTokens: 3000 } }),
      }),
      mkItem({
        id: '3',
        ai: mkAi({ status: 'skipped', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }),
      }),
      mkItem({ id: '4', ai: mkAi({ status: 'ok' }) }),
    ];
    const summary = audit.computeReviewSummary(items);
    expect(summary.aiPromptTokens).toBe(3501);
    expect(summary.aiCompletionTokens).toBe(701);
    expect(summary.aiTotalTokens).toBe(4202);
  });

  it('totalTokens 取 usage.totalTokens 原值（不按 prompt+completion 重算）', () => {
    const summary = audit.computeReviewSummary([
      mkItem({ ai: mkAi({ usage: { promptTokens: 10, completionTokens: 10, totalTokens: 999 } }) }),
    ]);
    expect(summary.aiTotalTokens).toBe(999);
    expect(summary.aiPromptTokens + summary.aiCompletionTokens).toBe(20);
  });

  it('tokens 统计不影响其它 AI 统计（aiHits / aiDirectHits / aiGrayFindings 不因 usage 改变）', () => {
    const summary = audit.computeReviewSummary([
      mkItem({
        ai: mkAi({
          usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110 },
          findings: [
            {
              quote: '全网最低价',
              issue: '绝对化用语',
              riskLevel: 'gray',
              riskType: 'business',
              ruleIds: [],
              bbox: BBOX(),
              confidence: 70,
              reason: '',
              suggestion: '',
              pending: [],
            },
          ],
        }),
      }),
    ]);
    expect(summary.aiGrayFindings).toBe(1);
    expect(summary.aiHits).toBe(0);
    expect(summary.aiDirectHits).toBe(0);
    expect(summary.aiTotalTokens).toBe(110);
  });
});

/* ============================ 7. 导出 tokens ============================= */

const META = { exportedAt: '2026-12-18 18:30:00', ruleTotal: 141, ruleEnabled: 140 };

const RULES: Rule[] = [];

describe('QA · 导出的 tokens 口径（JSON 透传 + XLSX 报告信息三行）', () => {
  it('JSON：items[].ai.usage 数值透传', () => {
    const item = mkItem({
      name: 'usage-ok.png',
      ai: mkAi({ usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 } }),
    });
    const json: any = exp.buildReportJson([item], RULES, META);
    expect(json.items[0].ai.usage).toEqual({ promptTokens: 1000, completionTokens: 200, totalTokens: 1200 });
    expect(json.summary.aiPromptTokens).toBe(1000);
    expect(json.summary.aiCompletionTokens).toBe(200);
    expect(json.summary.aiTotalTokens).toBe(1200);
  });

  it('JSON：无 usage 的图 → items[].ai.usage 为 null（字段存在）', () => {
    const item = mkItem({ name: 'usage-none.png', ai: mkAi() });
    const json: any = exp.buildReportJson([item], RULES, META);
    expect(json.items[0].ai.usage).toBeNull();
    expect('usage' in json.items[0].ai).toBe(true);
  });

  it('JSON：无 ai 的图 → items[].ai 为 null', () => {
    const json: any = exp.buildReportJson([mkItem({ name: 'no-ai.png' })], RULES, META);
    expect(json.items[0].ai).toBeNull();
  });

  it('XLSX「报告信息」含三行 tokens 且数值正确（多图累加）', async () => {
    const items = [
      mkItem({
        name: 'a.png',
        ai: mkAi({ usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 } }),
      }),
      mkItem({
        id: 'img-2',
        name: 'b.png',
        status: 'failed',
        ai: mkAi({ status: 'error', usage: { promptTokens: 2500, completionTokens: 500, totalTokens: 3000 } }),
      }),
    ];
    const captured: Blob[] = [];
    const g: any = globalThis as any;
    const origDoc = g.document;
    const origWin = g.window;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    g.document = {
      createElement: () => ({ href: '', download: '', rel: '', style: {}, click() {} }),
      body: { appendChild() {}, removeChild() {} },
    };
    g.window = { setTimeout: () => 0 };
    (URL as any).createObjectURL = (blob: Blob) => {
      captured.push(blob);
      return 'blob:qa-export';
    };
    (URL as any).revokeObjectURL = () => undefined;
    try {
      exp.exportXlsx(items, RULES, META);
    } finally {
      g.document = origDoc;
      g.window = origWin;
      (URL as any).createObjectURL = origCreate;
      (URL as any).revokeObjectURL = origRevoke;
    }
    expect(captured).toHaveLength(1);
    const wb = XLSX.read(await captured[0].arrayBuffer(), { type: 'array' });
    const info = XLSX.utils.sheet_to_json(wb.Sheets['报告信息'], { header: 1, defval: '' }) as any[][];
    const map = new Map<string, any>();
    for (const row of info) map.set(String(row[0]), row[1]);
    expect(map.get('AI 输入 tokens')).toBe(3500);
    expect(map.get('AI 输出 tokens')).toBe(700);
    expect(map.get('AI 累计 tokens')).toBe(4200);
    // 三行必须同时存在（不能只加了一行）
    expect(info.some((row) => row[0] === 'AI 输入 tokens')).toBe(true);
    expect(info.some((row) => row[0] === 'AI 输出 tokens')).toBe(true);
    expect(info.some((row) => row[0] === 'AI 累计 tokens')).toBe(true);
  });

  it('XLSX「报告信息」：全队列无 usage → 三行均为 0（不是空单元格）', async () => {
    const captured: Blob[] = [];
    const g: any = globalThis as any;
    const origDoc = g.document;
    const origWin = g.window;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    g.document = {
      createElement: () => ({ href: '', download: '', rel: '', style: {}, click() {} }),
      body: { appendChild() {}, removeChild() {} },
    };
    g.window = { setTimeout: () => 0 };
    (URL as any).createObjectURL = (blob: Blob) => {
      captured.push(blob);
      return 'blob:qa-export';
    };
    (URL as any).revokeObjectURL = () => undefined;
    try {
      exp.exportXlsx([mkItem({ name: 'plain.png' })], RULES, META);
    } finally {
      g.document = origDoc;
      g.window = origWin;
      (URL as any).createObjectURL = origCreate;
      (URL as any).revokeObjectURL = origRevoke;
    }
    const wb = XLSX.read(await captured[0].arrayBuffer(), { type: 'array' });
    const info = XLSX.utils.sheet_to_json(wb.Sheets['报告信息'], { header: 1, defval: '' }) as any[][];
    const map = new Map<string, any>();
    for (const row of info) map.set(String(row[0]), row[1]);
    expect(map.get('AI 输入 tokens')).toBe(0);
    expect(map.get('AI 输出 tokens')).toBe(0);
    expect(map.get('AI 累计 tokens')).toBe(0);
  });
});

/* ================= 8. 全量主审下的命中语义（疑似不升级） ================== */

describe('QA · 全量主审下 AI 命中仍为疑似（不升级违规）', () => {
  it('ai 与 ai-direct 命中 hitIsDefinite 恒为 false', () => {
    const direct = {
      id: 'direct-1',
      ruleId: 'ai-direct',
      ruleIds: ['ai-direct'],
      rules: [],
      term: 'AI 语义识别',
      category: '其他',
      severity: 'high',
      mode: 'word',
      certainty: 'fuzzy',
      similarity: 0.8,
      matchedText: '全网最低价',
      normalizedText: '全网最低价',
      context: 'AI 直接识别',
      start: -1,
      end: -1,
      bbox: BBOX(10, 10, 100, 30),
      wordIndexes: [],
      avgConfidence: 90,
      lowConfidence: false,
      origin: 'ai-direct',
    } as any;
    const quoteHit = { ...direct, id: 'hit-2', origin: 'ai', ruleId: 'builtin-03', ruleIds: ['builtin-03'] } as any;
    expect(audit.hitIsDefinite(direct)).toBe(false);
    expect(audit.hitIsDefinite(quoteHit)).toBe(false);
  });

  it('shouldTriggerAi：always=true 时返回 always；ocrFailed 仍优先返回 ocr-failed', () => {
    const ocr = {
      text: '全网最低价',
      words: [{ text: '全网最低价', bbox: BBOX(), confidence: 95 }],
      lines: [{ text: '全网最低价', bbox: BBOX(), wordIndexes: [0], confidence: 95 }],
      width: 800,
      height: 800,
      confidence: 95,
    };
    expect(ai.shouldTriggerAi({ ocr, ocrFailed: false, hits: [], always: true })).toBe('always');
    expect(ai.shouldTriggerAi({ ocr, ocrFailed: true, hits: [], always: true })).toBe('ocr-failed');
    expect(ai.shouldTriggerAi({ ocr, ocrFailed: false, hits: [], always: false })).toBeNull();
  });

  it('runAiAssist 结果 usage 字段为可选：与 AiAssistResult 类型一致（编译期检查）', () => {
    const result: AiAssistResult = { status: 'ok', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
    const noUsage: AiAssistResult = { status: 'ok' };
    expect(result.usage?.totalTokens).toBe(2);
    expect(noUsage.usage).toBeUndefined();
    expect(typeof aiAny.parseAiUsage).toBe('function');
  });
});
