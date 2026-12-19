/**
 * v17 AI 设置边界补充测试（QA 独立编写）。
 *
 * 覆盖点：
 * 1. 已是 v3 但载荷里仍残留 enabled / always（手工编辑 / 旧构建）→ 静默忽略且不回写；
 * 2. v1 载荷 rememberKey=false + Key 在 sessionStorage → 迁移后 Key 仍在、可直接审核；
 * 3. 旧版载荷字段非法（model / baseUrl / detail）→ 回退默认后回写，回写载荷恰好 5 个键且不含 apiKey；
 * 4. version 为字符串 / 缺失 → 仍按旧版迁移；
 * 5. JSON 非法时不回写（无法迁移，直接回退默认）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_KEY_STORAGE_KEY,
  AI_SETTINGS_STORAGE_KEY,
  DEFAULT_AI_SETTINGS,
  isAiReady,
  loadAiSettings,
} from '../aiSettings';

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

let local: Storage;
let session: Storage;

beforeEach(() => {
  local = createMemoryStorage();
  session = createMemoryStorage();
  vi.stubGlobal('window', { localStorage: local, sessionStorage: session });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function readPayload(): Record<string, unknown> {
  const raw = local.getItem(AI_SETTINGS_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

describe('AI 设置 v3 边界：残留字段与迁移回写', () => {
  it('v3 载荷残留 enabled / always：静默忽略、不回写、返回值只有 5 个字段', () => {
    const raw = JSON.stringify({
      version: 3,
      enabled: false,
      always: true,
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      rememberKey: true,
    });
    local.setItem(AI_SETTINGS_STORAGE_KEY, raw);
    const spy = vi.spyOn(local, 'setItem');
    const settings = loadAiSettings();
    expect(spy).not.toHaveBeenCalled();
    expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBe(raw);
    expect(settings).not.toHaveProperty('enabled');
    expect(settings).not.toHaveProperty('always');
    expect(Object.keys(settings).sort()).toEqual(
      ['apiKey', 'baseUrl', 'detail', 'model', 'rememberKey'].sort(),
    );
  });

  it('v1 载荷 rememberKey=false + Key 在 sessionStorage：迁移后 Key 保留且可直接审核', () => {
    local.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: 1, enabled: false, always: false, rememberKey: false, detail: 'low' }),
    );
    session.setItem(AI_KEY_STORAGE_KEY, 'sk-session-key');
    const settings = loadAiSettings();
    expect(settings.rememberKey).toBe(false);
    expect(settings.detail).toBe('low');
    expect(settings.apiKey).toBe('sk-session-key');
    expect(isAiReady(settings)).toBe(true);
    const payload = readPayload();
    expect(payload.version).toBe(3);
    expect('enabled' in payload).toBe(false);
    expect('always' in payload).toBe(false);
    expect('apiKey' in payload).toBe(false);
  });

  it('旧版载荷字段非法（model/baseUrl/detail）→ 归一为默认并回写，回写载荷恰好 5 个键', () => {
    local.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: 2, model: '', baseUrl: 'ftp://bad', detail: 'high', enabled: true }),
    );
    const settings = loadAiSettings();
    expect(settings.model).toBe(DEFAULT_AI_SETTINGS.model);
    expect(settings.baseUrl).toBe(DEFAULT_AI_SETTINGS.baseUrl);
    expect(settings.detail).toBe('original');
    const payload = readPayload();
    expect(Object.keys(payload).sort()).toEqual(
      ['baseUrl', 'detail', 'model', 'rememberKey', 'version'].sort(),
    );
    expect(payload.version).toBe(3);
  });

  it('version 为字符串 / 缺失 / null 都按旧版迁移并回写 v3', () => {
    for (const version of ['2', undefined, null, 0]) {
      local.clear();
      const payload: Record<string, unknown> = { enabled: true, always: true, model: 'deepseek-flash' };
      if (version !== undefined) payload.version = version;
      local.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(payload));
      loadAiSettings();
      expect(readPayload().version).toBe(3);
    }
  });

  it('JSON 非法时不回写（无法迁移），直接回退默认', () => {
    local.setItem(AI_SETTINGS_STORAGE_KEY, '{not-json');
    const spy = vi.spyOn(local, 'setItem');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    expect(spy).not.toHaveBeenCalled();
    expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBe('{not-json');
  });

  it('v3 载荷缺少字段：缺省字段用默认值补齐，且不重复回写', () => {
    local.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 3 }));
    const spy = vi.spyOn(local, 'setItem');
    const settings = loadAiSettings();
    expect(settings.model).toBe(DEFAULT_AI_SETTINGS.model);
    expect(settings.baseUrl).toBe(DEFAULT_AI_SETTINGS.baseUrl);
    expect(settings.detail).toBe('original');
    expect(settings.rememberKey).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });
});
