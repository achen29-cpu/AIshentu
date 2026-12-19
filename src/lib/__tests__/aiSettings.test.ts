import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_KEY_STORAGE_KEY,
  AI_SETTINGS_STORAGE_KEY,
  AI_SETTINGS_STORAGE_VERSION,
  DEFAULT_AI_SETTINGS,
  clearAiSettings,
  isAiReady,
  loadAiSettings,
  normalizeAiBaseUrl,
  normalizeAiDetail,
  normalizeAiModel,
  normalizeAiSettings,
  saveAiSettings,
} from '../aiSettings';
import type { AiSettings } from '../aiSettings';
import { DEEPSEEK_DEFAULT_BASE_URL, DEEPSEEK_DEFAULT_MODEL } from '../ai';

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

function readSettingsPayload(): Record<string, unknown> {
  const raw = local.getItem(AI_SETTINGS_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

describe('AI 设置 v3：默认值与清洗', () => {
  it('空存储返回默认值（无 enabled / always，版本 3）', () => {
    const settings = loadAiSettings();
    expect(settings).toEqual(DEFAULT_AI_SETTINGS);
    expect(settings.apiKey).toBe('');
    expect(settings.model).toBe('deepseek-flash');
    expect(settings.baseUrl).toBe('https://api.deepseek.com');
    expect(settings.detail).toBe('original');
    expect(settings.rememberKey).toBe(true);
    expect(AI_SETTINGS_STORAGE_VERSION).toBe(3);
    // v17：enabled / always 两个开关已移除
    expect(settings).not.toHaveProperty('enabled');
    expect(settings).not.toHaveProperty('always');
    expect(Object.keys(DEFAULT_AI_SETTINGS).sort()).toEqual(
      ['apiKey', 'baseUrl', 'detail', 'model', 'rememberKey'].sort(),
    );
  });

  it('normalizeAiSettings：静默丢弃 enabled / always（旧调用点 / 旧脚本传入也不报错）', () => {
    const legacyInput = {
      enabled: true,
      always: false,
      apiKey: '  sk-x  ',
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com/',
      detail: 'low',
      rememberKey: false,
    } as unknown as Partial<AiSettings>;
    const normalized = normalizeAiSettings(legacyInput);
    expect(normalized).toEqual({
      apiKey: 'sk-x',
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'low',
      rememberKey: false,
    });
    expect(normalized).not.toHaveProperty('enabled');
    expect(normalized).not.toHaveProperty('always');
    // 空入参：只返回 5 个字段，rememberKey 默认 true
    expect(normalizeAiSettings(undefined)).toEqual({
      apiKey: '',
      model: DEEPSEEK_DEFAULT_MODEL,
      baseUrl: DEEPSEEK_DEFAULT_BASE_URL,
      detail: 'original',
      rememberKey: true,
    });
    expect(normalizeAiSettings(null)).toEqual(DEFAULT_AI_SETTINGS);
    expect(normalizeAiSettings({})).toEqual(DEFAULT_AI_SETTINGS);
    // rememberKey 只有显式 false 才为 false
    expect(normalizeAiSettings({ rememberKey: 0 as unknown as boolean }).rememberKey).toBe(true);
  });

  it('normalize：model 空回退默认、baseUrl 仅 http/https 并去尾斜杠、detail 仅 low/original', () => {
    expect(normalizeAiModel('')).toBe(DEEPSEEK_DEFAULT_MODEL);
    expect(normalizeAiModel('  deepseek-x  ')).toBe('deepseek-x');
    expect(normalizeAiBaseUrl('https://api.deepseek.com///')).toBe('https://api.deepseek.com');
    expect(normalizeAiBaseUrl('http://127.0.0.1:8080/v1/')).toBe('http://127.0.0.1:8080/v1');
    expect(normalizeAiBaseUrl('ftp://example.com')).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(normalizeAiBaseUrl('javascript:alert(1)')).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(normalizeAiBaseUrl('not a url')).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(normalizeAiBaseUrl('')).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(normalizeAiDetail('low')).toBe('low');
    expect(normalizeAiDetail('original')).toBe('original');
    expect(normalizeAiDetail('high')).toBe('original');
    expect(normalizeAiDetail(undefined)).toBe('original');
  });

  it('模型别名归一：DeepSeek-V4.1-Flash / deepseek-v4-flash 等显示名 → deepseek-flash；deepseek-v4-pro 与自定义保持', () => {
    for (const alias of [
      'deepseek-v4.1-flash',
      'DeepSeek-V4.1-Flash',
      'DeepSeek-V4.1-Flash-1214',
      'deepseek-v4-flash',
      'deepseek-v4-flash-vision-exp',
      'deepseek_v4.1_flash',
      'deepseek v4.1 flash',
    ]) {
      expect(normalizeAiModel(alias)).toBe('deepseek-flash');
    }
    expect(normalizeAiModel('deepseek-v4-pro')).toBe('deepseek-v4-pro');
    expect(normalizeAiModel('deepseek-chat')).toBe('deepseek-chat');
    expect(normalizeAiModel('my-gateway/qwen-vl-max')).toBe('my-gateway/qwen-vl-max');
  });

  it('损坏的 JSON / 非对象载荷回退默认值（不抛错）', () => {
    local.setItem(AI_SETTINGS_STORAGE_KEY, '{broken json');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    local.setItem(AI_SETTINGS_STORAGE_KEY, '"just a string"');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    local.setItem(AI_SETTINGS_STORAGE_KEY, 'null');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    local.setItem(AI_SETTINGS_STORAGE_KEY, '[1,2,3]');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
  });

  it('加载时清洗非法字段（model/baseUrl/detail/布尔值）', () => {
    local.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        enabled: 'yes',
        model: '   ',
        baseUrl: 'ftp://evil',
        detail: 'ultra',
        always: 1,
        rememberKey: 0,
      }),
    );
    const settings = loadAiSettings();
    expect(settings.model).toBe(DEEPSEEK_DEFAULT_MODEL);
    expect(settings.baseUrl).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(settings.detail).toBe('original');
    // rememberKey 只有显式 false 才为 false；0 / 'yes' 等按默认 true
    expect(settings.rememberKey).toBe(true);
    const payload = readSettingsPayload();
    expect(payload.version).toBe(3);
    expect('apiKey' in payload).toBe(false);
  });
});

describe('AI 设置 v3：v1 / v2 → v3 一次性迁移', () => {
  it('v1 载荷（enabled/always 均为 true）+ 已存 Key → v3 载荷、无两字段、Key 仍在、可直接审核', () => {
    local.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        enabled: true,
        model: 'deepseek-v4.1-flash',
        baseUrl: 'https://api.deepseek.com/',
        detail: 'low',
        always: false,
        rememberKey: true,
      }),
    );
    local.setItem(AI_KEY_STORAGE_KEY, 'sk-legacy-key');
    const settings = loadAiSettings();
    expect(settings.model).toBe('deepseek-flash');
    expect(settings.baseUrl).toBe('https://api.deepseek.com');
    expect(settings.detail).toBe('low');
    expect(settings.rememberKey).toBe(true);
    expect(settings.apiKey).toBe('sk-legacy-key');
    expect(settings).not.toHaveProperty('enabled');
    expect(settings).not.toHaveProperty('always');
    // v17：填过 Key 即「已就绪」，不再需要「启用」
    expect(isAiReady(settings)).toBe(true);

    const payload = readSettingsPayload();
    expect(payload).toEqual({
      version: 3,
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'low',
      rememberKey: true,
    });
    expect('enabled' in payload).toBe(false);
    expect('always' in payload).toBe(false);
    expect('apiKey' in payload).toBe(false);
    expect(JSON.stringify(payload)).not.toContain('sk-legacy-key');
  });

  it('v2 载荷（enabled=false / always=true）→ v3 载荷，两字段被静默丢弃', () => {
    local.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        enabled: false,
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        detail: 'original',
        always: true,
        rememberKey: true,
      }),
    );
    local.setItem(AI_KEY_STORAGE_KEY, 'sk-v2-key');
    const settings = loadAiSettings();
    expect(settings.apiKey).toBe('sk-v2-key');
    expect(settings).not.toHaveProperty('enabled');
    expect(settings).not.toHaveProperty('always');
    expect(readSettingsPayload()).toEqual({
      version: 3,
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      rememberKey: true,
    });
  });

  it('缺少 version 字段的载荷同样按旧版迁移（回写 version 3）', () => {
    local.setItem(
      AI_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        enabled: false,
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        detail: 'original',
        always: false,
        rememberKey: true,
      }),
    );
    loadAiSettings();
    const payload = readSettingsPayload();
    expect(payload.version).toBe(3);
    expect('enabled' in payload).toBe(false);
    expect('always' in payload).toBe(false);
  });

  it('已是 v3 时不重复回写（setItem 不被调用）', () => {
    const raw = JSON.stringify({
      version: 3,
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      rememberKey: true,
    });
    local.setItem(AI_SETTINGS_STORAGE_KEY, raw);
    const setItemSpy = vi.spyOn(local, 'setItem');
    loadAiSettings();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBe(raw);
  });

  it('旧版载荷迁移时会回写一次（setItem 被调用 1 次）', () => {
    local.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 2, enabled: true, always: false }));
    const setItemSpy = vi.spyOn(local, 'setItem');
    loadAiSettings();
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readSettingsPayload().version).toBe(3);
  });

  it('迁移回写失败（存储抛异常）时静默忽略，本次会话仍以内存态生效', () => {
    const throwing: Storage = {
      getItem: (key: string): string | null =>
        key === AI_SETTINGS_STORAGE_KEY ? JSON.stringify({ version: 1, enabled: false, always: false }) : null,
      setItem: (): void => {
        throw new Error('QuotaExceededError');
      },
      removeItem: (): void => {},
      clear: (): void => {},
      key: (): string | null => null,
      length: 0,
    } as Storage;
    vi.stubGlobal('window', { localStorage: throwing, sessionStorage: session });
    expect(() => loadAiSettings()).not.toThrow();
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
  });
});

describe('AI 设置 v3：保存 / 加载往返', () => {
  const full: AiSettings = {
    apiKey: 'sk-test-fake-key',
    model: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com/',
    detail: 'low',
    rememberKey: true,
  };

  it('保存后加载得到同一配置（key 存 localStorage，配置载荷不含 apiKey、version 写 3）', () => {
    saveAiSettings(full);
    const loaded = loadAiSettings();
    expect(loaded).toEqual({ ...full, baseUrl: 'https://api.deepseek.com' });
    const payload = readSettingsPayload();
    expect(payload.version).toBe(3);
    expect(payload.model).toBe('deepseek-flash');
    expect(payload.baseUrl).toBe('https://api.deepseek.com');
    expect(payload.detail).toBe('low');
    expect(payload.rememberKey).toBe(true);
    // 配置载荷里绝不含 apiKey，也没有 enabled / always
    expect('apiKey' in payload).toBe(false);
    expect('enabled' in payload).toBe(false);
    expect('always' in payload).toBe(false);
    expect(local.getItem(AI_KEY_STORAGE_KEY)).toBe('sk-test-fake-key');
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
  });

  it('rememberKey=false：key 存 sessionStorage，localStorage 不残留', () => {
    saveAiSettings(full);
    expect(local.getItem(AI_KEY_STORAGE_KEY)).toBe('sk-test-fake-key');
    saveAiSettings({ ...full, rememberKey: false });
    expect(local.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBe('sk-test-fake-key');
    const loaded = loadAiSettings();
    expect(loaded.rememberKey).toBe(false);
    expect(loaded.apiKey).toBe('sk-test-fake-key');
  });

  it('从 rememberKey=false 切回 true：session 中的 key 被清除', () => {
    saveAiSettings({ ...full, rememberKey: false });
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBe('sk-test-fake-key');
    saveAiSettings({ ...full, rememberKey: true });
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
    expect(local.getItem(AI_KEY_STORAGE_KEY)).toBe('sk-test-fake-key');
  });

  it('保存空 Key 时清除两侧已存 Key', () => {
    saveAiSettings(full);
    saveAiSettings({ ...full, apiKey: '   ' });
    expect(local.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
    expect(loadAiSettings().apiKey).toBe('');
  });

  it('保存时 trim Key / Base URL / 模型', () => {
    saveAiSettings({
      ...full,
      apiKey: '  sk-trim  ',
      model: '  deepseek-flash  ',
      baseUrl: '  https://api.deepseek.com/  ',
    });
    const loaded = loadAiSettings();
    expect(loaded.apiKey).toBe('sk-trim');
    expect(loaded.model).toBe('deepseek-flash');
    expect(loaded.baseUrl).toBe('https://api.deepseek.com');
  });

  it('保存时把模型别名归一为 deepseek-flash（DeepSeek-V4.1-Flash-1214 → deepseek-flash）', () => {
    saveAiSettings({ ...full, model: 'DeepSeek-V4.1-Flash-1214' });
    expect(loadAiSettings().model).toBe('deepseek-flash');
    expect(readSettingsPayload().model).toBe('deepseek-flash');
    // deepseek-v4-pro 等非别名模型保持原样
    saveAiSettings({ ...full, model: 'deepseek-v4-pro' });
    expect(loadAiSettings().model).toBe('deepseek-v4-pro');
  });

  it('重复保存幂等（不会触发 v3 迁移逻辑）', () => {
    saveAiSettings(full);
    saveAiSettings(full);
    expect(readSettingsPayload().version).toBe(3);
    expect(loadAiSettings()).toEqual({ ...full, baseUrl: 'https://api.deepseek.com' });
  });
});

describe('AI 设置 v3：clearAiSettings 与 isAiReady', () => {
  it('clearAiSettings 清空配置与两侧 Key', () => {
    saveAiSettings({
      apiKey: 'sk-clear',
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      rememberKey: false,
    });
    expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).not.toBeNull();
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBe('sk-clear');
    clearAiSettings();
    expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(local.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
    expect(session.getItem(AI_KEY_STORAGE_KEY)).toBeNull();
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
  });

  it('isAiReady：只看 apiKey 是否非空（没有 enabled 概念）', () => {
    expect(isAiReady({ ...DEFAULT_AI_SETTINGS, apiKey: 'sk-x' })).toBe(true);
    expect(isAiReady({ ...DEFAULT_AI_SETTINGS, apiKey: '   ' })).toBe(false);
    expect(isAiReady(DEFAULT_AI_SETTINGS)).toBe(false);
    // 旧载荷里 enabled=false 也不再影响就绪判定
    const legacy = { ...DEFAULT_AI_SETTINGS, apiKey: 'sk-x', enabled: false } as unknown as AiSettings;
    expect(isAiReady(legacy)).toBe(true);
  });

  it('存储不可用（无 window / 抛异常）时静默降级，不抛错', () => {
    vi.unstubAllGlobals();
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    expect(() => saveAiSettings({ ...DEFAULT_AI_SETTINGS, apiKey: 'sk-x' })).not.toThrow();
    expect(() => clearAiSettings()).not.toThrow();
    // window 存在但 localStorage 访问抛异常
    vi.stubGlobal('window', {
      get localStorage(): Storage {
        throw new Error('SecurityError');
      },
      get sessionStorage(): Storage {
        throw new Error('SecurityError');
      },
    });
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    expect(() => saveAiSettings(DEFAULT_AI_SETTINGS)).not.toThrow();
  });
});
