import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_KEY_STORAGE_KEY,
  AI_SETTINGS_STORAGE_KEY,
  DEFAULT_AI_SETTINGS,
  clearAiSettings,
  isAiReady,
  loadAiSettings,
  normalizeAiBaseUrl,
  normalizeAiDetail,
  normalizeAiModel,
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

describe('AI 设置：默认值与清洗', () => {
  it('空存储返回默认值（默认关闭、deepseek-flash、官方 Base URL、original、rememberKey=true）', () => {
    const settings = loadAiSettings();
    expect(settings).toEqual(DEFAULT_AI_SETTINGS);
    expect(settings.enabled).toBe(false);
    expect(settings.apiKey).toBe('');
    expect(settings.model).toBe('deepseek-flash');
    expect(settings.baseUrl).toBe('https://api.deepseek.com');
    expect(settings.detail).toBe('original');
    expect(settings.always).toBe(false);
    expect(settings.rememberKey).toBe(true);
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

  it('损坏的 JSON / 非对象载荷回退默认值', () => {
    local.setItem(AI_SETTINGS_STORAGE_KEY, '{broken json');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    local.setItem(AI_SETTINGS_STORAGE_KEY, '"just a string"');
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    local.setItem(AI_SETTINGS_STORAGE_KEY, 'null');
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
    expect(settings.enabled).toBe(false);
    expect(settings.model).toBe(DEEPSEEK_DEFAULT_MODEL);
    expect(settings.baseUrl).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(settings.detail).toBe('original');
    expect(settings.always).toBe(false);
    // rememberKey 只有显式 false 才为 false；0 / 'yes' 等按默认 true
    expect(settings.rememberKey).toBe(true);
  });
});

describe('AI 设置：保存 / 加载往返', () => {
  const full: AiSettings = {
    enabled: true,
    apiKey: 'sk-test-fake-key',
    model: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com/',
    detail: 'low',
    always: true,
    rememberKey: true,
  };

  it('保存后加载得到同一配置（key 存 localStorage，配置载荷不含 apiKey）', () => {
    saveAiSettings(full);
    const loaded = loadAiSettings();
    expect(loaded).toEqual({ ...full, baseUrl: 'https://api.deepseek.com' });
    const payload = readSettingsPayload();
    expect(payload.version).toBe(1);
    expect(payload.enabled).toBe(true);
    expect(payload.model).toBe('deepseek-flash');
    expect(payload.baseUrl).toBe('https://api.deepseek.com');
    expect(payload.detail).toBe('low');
    expect(payload.always).toBe(true);
    expect(payload.rememberKey).toBe(true);
    // 配置载荷里绝不含 apiKey
    expect('apiKey' in payload).toBe(false);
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
});

describe('AI 设置：clearAiSettings 与 isAiReady', () => {
  it('clearAiSettings 清空配置与两侧 Key', () => {
    saveAiSettings({
      enabled: true,
      apiKey: 'sk-clear',
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      detail: 'original',
      always: false,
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

  it('isAiReady：需同时 enabled 且有非空 Key', () => {
    expect(isAiReady({ ...DEFAULT_AI_SETTINGS, enabled: true, apiKey: 'sk-x' })).toBe(true);
    expect(isAiReady({ ...DEFAULT_AI_SETTINGS, enabled: true, apiKey: '   ' })).toBe(false);
    expect(isAiReady({ ...DEFAULT_AI_SETTINGS, enabled: false, apiKey: 'sk-x' })).toBe(false);
    expect(isAiReady(DEFAULT_AI_SETTINGS)).toBe(false);
  });

  it('存储不可用（无 window / 抛异常）时静默降级，不抛错', () => {
    vi.unstubAllGlobals();
    expect(loadAiSettings()).toEqual(DEFAULT_AI_SETTINGS);
    expect(() =>
      saveAiSettings({ ...DEFAULT_AI_SETTINGS, enabled: true, apiKey: 'sk-x' }),
    ).not.toThrow();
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
