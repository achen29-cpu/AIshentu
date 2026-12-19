import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiAssistResult } from '../types';
import {
  AI_CACHE_MAX_ENTRIES,
  AI_CACHE_SCHEMA_VERSION,
  AI_CACHE_STORAGE_KEY,
  buildAiCacheKey,
  clearAiCache,
  computeImageHash,
  getCachedAiResult,
  hashBytes,
  hashString,
  saveCachedAiResult,
} from '../aiCache';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string): string | null => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string): void => {
      store.set(key, String(value));
    },
    removeItem: (key: string): void => {
      store.delete(key);
    },
    clear: (): void => {
      store.clear();
    },
    key: (index: number): string | null => Array.from(store.keys())[index] ?? null,
    get length(): number {
      return store.size;
    },
  } as Storage;
}

function makeOkResult(overrides: Partial<AiAssistResult> = {}): AiAssistResult {
  return {
    status: 'ok',
    model: 'deepseek-flash',
    ms: 1234,
    attempts: 1,
    usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    readable: 'clear',
    note: '',
    quotes: [{ text: '全网最低价', bbox: { x: 1, y: 2, w: 3, h: 4 }, confidence: 90, stylized: false }],
    overall: { conclusion: 'risky', level: 'high', summary: '存在风险' },
    findings: [
      {
        quote: '全网最低价',
        issue: '绝对化用语',
        riskLevel: 'high',
        riskType: 'legal',
        ruleIds: ['r-1'],
        bbox: { x: 1, y: 2, w: 3, h: 4 },
        confidence: 88,
        reason: '《广告法》',
        suggestion: '改为热销',
        pending: [],
      },
    ],
    pending: [],
    terms: [],
    ...overrides,
  };
}

const KEY_INPUT = {
  imageHash: 'abc123',
  rulesPrompt: '【规则库】r-1|全网最*|极限夸大|高',
  model: 'deepseek-flash',
  detail: 'original' as const,
};

let storage: Storage;

beforeEach(() => {
  storage = createMemoryStorage();
  clearAiCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('hash / cache key', () => {
  it('hashString 确定性且对不同输入区分', () => {
    expect(hashString('规则库 A')).toBe(hashString('规则库 A'));
    expect(hashString('规则库 A')).not.toBe(hashString('规则库 B'));
    expect(hashString('')).toMatch(/^[0-9a-f]{16}$/);
    expect(hashString('x')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('hashBytes 包含长度，内容或长度不同 → hash 不同', () => {
    const a = hashBytes(new Uint8Array([1, 2, 3]));
    const b = hashBytes(new Uint8Array([1, 2, 3]));
    const c = hashBytes(new Uint8Array([1, 2, 4]));
    const d = hashBytes(new Uint8Array([1, 2, 3, 0]));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
    expect(a.startsWith('3-')).toBe(true);
    expect(d.startsWith('4-')).toBe(true);
  });

  it('buildAiCacheKey：图片 hash / 规则库 / 模型 / detail 任一变化 → key 变化', () => {
    const base = buildAiCacheKey(KEY_INPUT);
    expect(base).toBe(buildAiCacheKey({ ...KEY_INPUT }));
    expect(base).toContain(`v${AI_CACHE_SCHEMA_VERSION}:`);
    expect(base).not.toBe(buildAiCacheKey({ ...KEY_INPUT, imageHash: 'abc124' }));
    expect(base).not.toBe(buildAiCacheKey({ ...KEY_INPUT, rulesPrompt: '【规则库】r-1|全网最牛|极限夸大|高' }));
    expect(base).not.toBe(buildAiCacheKey({ ...KEY_INPUT, model: 'deepseek-v4-pro' }));
    expect(base).not.toBe(buildAiCacheKey({ ...KEY_INPUT, detail: 'low' }));
    // detail 缺省等价 original
    const { detail: _detail, ...withoutDetail } = KEY_INPUT;
    expect(buildAiCacheKey(withoutDetail)).toBe(base);
  });

  it('computeImageHash：读取字节计算 hash；读取失败返回 undefined', async () => {
    const file = {
      arrayBuffer: async () => new Uint8Array([9, 8, 7, 6]).buffer,
    } as unknown as Blob;
    const hash = await computeImageHash(file);
    expect(hash).toBe(hashBytes(new Uint8Array([9, 8, 7, 6])));

    const broken = {
      arrayBuffer: async () => {
        throw new Error('read failed');
      },
    } as unknown as Blob;
    expect(await computeImageHash(broken)).toBeUndefined();
  });
});

describe('同图结果缓存读写（无 localStorage 时退回内存）', () => {
  it('保存成功后读取命中；剥离 ms / attempts / usage / cached，仅保留可复用内容', () => {
    const key = buildAiCacheKey(KEY_INPUT);
    expect(getCachedAiResult(key)).toBeNull();

    const result = makeOkResult();
    expect(saveCachedAiResult(key, result)).toBe(true);
    const hit = getCachedAiResult(key);
    expect(hit).not.toBeNull();
    expect(hit?.status).toBe('ok');
    expect(hit?.overall).toEqual(result.overall);
    expect(hit?.quotes).toEqual(result.quotes);
    expect(hit?.findings).toEqual(result.findings);
    expect(hit?.ms).toBeUndefined();
    expect(hit?.attempts).toBeUndefined();
    expect(hit?.usage).toBeUndefined();
    expect(hit?.cached).toBeUndefined();
    expect('usage' in (hit ?? {})).toBe(false);
  });

  it('非成功结果（error / cancelled / running）不写入缓存', () => {
    const key = buildAiCacheKey(KEY_INPUT);
    expect(saveCachedAiResult(key, makeOkResult({ status: 'error', error: '失败' }))).toBe(false);
    expect(saveCachedAiResult(key, makeOkResult({ status: 'cancelled' }))).toBe(false);
    expect(saveCachedAiResult(key, makeOkResult({ status: 'running' }))).toBe(false);
    expect(getCachedAiResult(key)).toBeNull();
  });

  it('结果过大（超过单条字符上限）跳过缓存', () => {
    const key = buildAiCacheKey(KEY_INPUT);
    const huge = makeOkResult({
      quotes: [{ text: 'x'.repeat(200_000), bbox: { x: 0, y: 0, w: 0, h: 0 }, confidence: 90, stylized: false }],
    });
    expect(saveCachedAiResult(key, huge)).toBe(false);
    expect(getCachedAiResult(key)).toBeNull();
  });

  it('不同 key 互不串用；clearAiCache 清空', () => {
    const keyA = buildAiCacheKey(KEY_INPUT);
    const keyB = buildAiCacheKey({ ...KEY_INPUT, imageHash: 'other-image' });
    saveCachedAiResult(keyA, makeOkResult({ model: 'model-a' }));
    expect(getCachedAiResult(keyA)?.model).toBe('model-a');
    expect(getCachedAiResult(keyB)).toBeNull();
    clearAiCache();
    expect(getCachedAiResult(keyA)).toBeNull();
  });
});

describe('localStorage 持久化与 LRU 淘汰', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { localStorage: storage });
    clearAiCache();
  });

  it('写入 localStorage（tushan.aiCache.v1），可跨「刷新」读取（内存清空后仍命中）', () => {
    const key = buildAiCacheKey(KEY_INPUT);
    saveCachedAiResult(key, makeOkResult());
    const raw = storage.getItem(AI_CACHE_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(String(raw)) as { version: number; entries: Record<string, unknown> };
    expect(parsed.version).toBe(AI_CACHE_SCHEMA_VERSION);
    expect(Object.keys(parsed.entries)).toEqual([key]);

    // 模拟页面刷新：仅内存态清空，localStorage 仍在 → 仍可命中
    clearAiCache(); // 这里会同时清 localStorage，改为直接重建 window 但保留存储文本
    storage.setItem(AI_CACHE_STORAGE_KEY, raw as string);
    const hit = getCachedAiResult(key);
    expect(hit?.overall).toEqual(makeOkResult().overall);
  });

  it('超过最大条数时按 LRU 淘汰最旧条目', () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 10;
      return now;
    });
    const total = AI_CACHE_MAX_ENTRIES + 5;
    for (let i = 0; i < total; i += 1) {
      const key = buildAiCacheKey({ ...KEY_INPUT, imageHash: `img-${i}` });
      saveCachedAiResult(key, makeOkResult());
    }
    const parsed = JSON.parse(String(storage.getItem(AI_CACHE_STORAGE_KEY))) as {
      entries: Record<string, { at: number }>;
    };
    const keys = Object.keys(parsed.entries);
    expect(keys.length).toBe(AI_CACHE_MAX_ENTRIES);
    // 最旧 5 条被淘汰，最新一条保留
    for (let i = 0; i < 5; i += 1) {
      expect(getCachedAiResult(buildAiCacheKey({ ...KEY_INPUT, imageHash: `img-${i}` }))).toBeNull();
    }
    expect(getCachedAiResult(buildAiCacheKey({ ...KEY_INPUT, imageHash: `img-${total - 1}` }))).not.toBeNull();
  });

  it('命中会刷新 LRU 时间：早先写入但最近命中的条目不被淘汰', () => {
    let now = 2_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 10;
      return now;
    });
    const firstKey = buildAiCacheKey({ ...KEY_INPUT, imageHash: 'img-first' });
    saveCachedAiResult(firstKey, makeOkResult());
    for (let i = 0; i < AI_CACHE_MAX_ENTRIES - 1; i += 1) {
      saveCachedAiResult(buildAiCacheKey({ ...KEY_INPUT, imageHash: `img-${i}` }), makeOkResult());
    }
    // 此时 firstKey 最旧；命中一次刷新时间
    expect(getCachedAiResult(firstKey)).not.toBeNull();
    // 再写入一条触发淘汰：firstKey 已刷新，被淘汰的应是最旧的 img-0
    saveCachedAiResult(buildAiCacheKey({ ...KEY_INPUT, imageHash: 'img-new' }), makeOkResult());
    expect(getCachedAiResult(firstKey)).not.toBeNull();
    expect(getCachedAiResult(buildAiCacheKey({ ...KEY_INPUT, imageHash: 'img-0' }))).toBeNull();
  });

  it('存储损坏 / 版本不符 → 视为空缓存，不抛错；写入可恢复', () => {
    const key = buildAiCacheKey(KEY_INPUT);
    storage.setItem(AI_CACHE_STORAGE_KEY, '{not-json');
    expect(getCachedAiResult(key)).toBeNull();

    storage.setItem(AI_CACHE_STORAGE_KEY, JSON.stringify({ version: 999, entries: { [key]: { at: 1, result: makeOkResult() } } }));
    expect(getCachedAiResult(key)).toBeNull();

    storage.setItem(AI_CACHE_STORAGE_KEY, JSON.stringify({ version: AI_CACHE_SCHEMA_VERSION, entries: 'oops' }));
    expect(getCachedAiResult(key)).toBeNull();

    // 损坏条目被过滤
    storage.setItem(
      AI_CACHE_STORAGE_KEY,
      JSON.stringify({
        version: AI_CACHE_SCHEMA_VERSION,
        entries: {
          [key]: { at: 1, result: { status: 'error' } },
          bad: { at: 'x', result: makeOkResult() },
        },
      }),
    );
    expect(getCachedAiResult(key)).toBeNull();

    expect(saveCachedAiResult(key, makeOkResult())).toBe(true);
    expect(getCachedAiResult(key)?.status).toBe('ok');
  });

  it('localStorage 写入抛错（配额满）时不抛出；至少保留内存可读', () => {
    const key = buildAiCacheKey(KEY_INPUT);
    vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => saveCachedAiResult(key, makeOkResult())).not.toThrow();
    // 写入失败退回内存：仍能命中，不影响主流程
    expect(getCachedAiResult(key)?.status).toBe('ok');
  });
});
