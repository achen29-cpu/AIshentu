/**
 * AI 兜底配置的本地持久化。
 *
 * 存储约定：
 * - localStorage `tushan.ai.v1` 存 `{ version: 2, enabled, model, baseUrl, detail, always, rememberKey }`（**不含 apiKey**）；
 * - API Key 单独存：rememberKey=true → localStorage `tushan.ai.key.v1`；false → sessionStorage `tushan.ai.key.v1`
 *   （保存时会清掉另一侧的旧 key，避免残留）；
 * - 加载时做清洗：model 为空回退默认；baseUrl 必须 http/https 否则回退默认并去尾斜杠；
 *   detail 仅接受 low / original；异常 / 损坏一律回退默认；
 * - **v16 默认全量 AI 主审**：`always` 缺省视为 true（显式 false 保留），`enabled` 默认仍为 false；
 * - **v1 → v2 一次性迁移**：读到 `version !== 2` 的旧载荷（旧版 v1 或没有 version 字段）时，加载后强制 `always = true`
 *   并以 version 2 回写（保留其余字段、不含 apiKey）；已经是 version 2 且显式 `always: false` 的用户保持 false；
 * - 所有存储访问都包 try/catch（隐私模式 / 禁用存储时静默降级为内存态）。
 */
import { DEEPSEEK_DEFAULT_BASE_URL, DEEPSEEK_DEFAULT_MODEL, resolveAiModel } from './ai';

export interface AiSettings {
  enabled: boolean;
  apiKey: string;
  model: string;
  baseUrl: string;
  detail: 'low' | 'original';
  always: boolean;
  rememberKey: boolean;
}

export const AI_SETTINGS_STORAGE_KEY = 'tushan.ai.v1';
export const AI_KEY_STORAGE_KEY = 'tushan.ai.key.v1';
/** 存储版本：1 = v15 及以前（默认仅兜底触发）；2 = v16 起（默认全量 AI 主审） */
export const AI_SETTINGS_STORAGE_VERSION = 2;

export const DEFAULT_AI_SETTINGS: AiSettings = {
  enabled: false,
  apiKey: '',
  model: DEEPSEEK_DEFAULT_MODEL,
  baseUrl: DEEPSEEK_DEFAULT_BASE_URL,
  detail: 'original',
  always: true,
  rememberKey: true,
};

/** 落盘的配置载荷（不含 apiKey） */
interface StoredAiSettings {
  version: number;
  enabled: boolean;
  model: string;
  baseUrl: string;
  detail: 'low' | 'original';
  always: boolean;
  rememberKey: boolean;
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** 清洗 Base URL：必须 http/https，去掉尾部斜杠；非法回退默认 */
export function normalizeAiBaseUrl(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return DEEPSEEK_DEFAULT_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return DEEPSEEK_DEFAULT_BASE_URL;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return DEEPSEEK_DEFAULT_BASE_URL;
  const normalized = raw.replace(/\/+$/, '');
  return normalized || DEEPSEEK_DEFAULT_BASE_URL;
}

/**
 * 清洗模型名：
 * - 空串回退默认 `deepseek-flash`；
 * - 常见显示名 / 旧名（`DeepSeek-V4.1-Flash-1214`、`deepseek-v4-flash`、`deepseek_v4.1_flash` 等）归一为 `deepseek-flash`
 *   （`deepseek-v4.1-flash` 不是合法 API 模型 ID，直接发送会 400）；
 * - 其他自定义模型名（如 `deepseek-v4-pro`、第三方网关模型名）保持原样。
 */
export function normalizeAiModel(input: unknown): string {
  return resolveAiModel(input);
}

/** 清洗 detail：仅接受 low / original，其余回退 original */
export function normalizeAiDetail(input: unknown): 'low' | 'original' {
  return input === 'low' ? 'low' : 'original';
}

/** 清洗配置对象（用于加载与保存前的统一归一化）；always 缺省视为 true，显式 false 保留 */
export function normalizeAiSettings(input: Partial<AiSettings> | null | undefined): AiSettings {
  const source = input && typeof input === 'object' ? input : {};
  return {
    enabled: source.enabled === true,
    apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : '',
    model: normalizeAiModel(source.model),
    baseUrl: normalizeAiBaseUrl(source.baseUrl),
    detail: normalizeAiDetail(source.detail),
    always: source.always !== false,
    rememberKey: source.rememberKey !== false,
  };
}

function readApiKey(rememberKey: boolean): string {
  try {
    if (rememberKey) {
      const stored = safeLocalStorage()?.getItem(AI_KEY_STORAGE_KEY);
      return typeof stored === 'string' ? stored.trim() : '';
    }
    const sessionKey = safeSessionStorage()?.getItem(AI_KEY_STORAGE_KEY);
    if (typeof sessionKey === 'string' && sessionKey.trim()) return sessionKey.trim();
    return '';
  } catch {
    return '';
  }
}

/** 组装落盘载荷（不含 apiKey） */
function buildStoredPayload(settings: AiSettings): StoredAiSettings {
  return {
    version: AI_SETTINGS_STORAGE_VERSION,
    enabled: settings.enabled,
    model: settings.model,
    baseUrl: settings.baseUrl,
    detail: settings.detail,
    always: settings.always,
    rememberKey: settings.rememberKey,
  };
}

/** 回写配置载荷（失败静默忽略：存储不可用时本次会话仍以内存态生效） */
function writeStoredPayload(storage: Storage | null, settings: AiSettings): void {
  if (!storage) return;
  try {
    storage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(buildStoredPayload(settings)));
  } catch {
    /* 存储不可用：忽略 */
  }
}

/** 加载 AI 设置：任何异常 / 损坏都回退默认值；旧版（version !== 2）载荷做一次性迁移 */
export function loadAiSettings(): AiSettings {
  const storage = safeLocalStorage();
  let parsed: Record<string, unknown> | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(AI_SETTINGS_STORAGE_KEY);
      if (raw) {
        const value: unknown = JSON.parse(raw);
        if (value && typeof value === 'object') parsed = value as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  }
  // 一次性迁移判定：存在旧载荷且 version 不是当前版本（旧版 v1 / 缺少 version 字段）
  const legacy = parsed !== null && parsed.version !== AI_SETTINGS_STORAGE_VERSION;
  const base = normalizeAiSettings({
    enabled: parsed?.enabled === true,
    model: typeof parsed?.model === 'string' ? parsed.model : DEFAULT_AI_SETTINGS.model,
    baseUrl: typeof parsed?.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_AI_SETTINGS.baseUrl,
    detail: parsed?.detail === 'low' ? 'low' : 'original',
    always: parsed?.always !== false,
    rememberKey: parsed?.rememberKey !== false,
  });
  // 旧版用户（v15 及以前默认「仅兜底」）一次性切到「全量 AI 主审」；已是 v2 的用户尊重其显式选择
  const settings: AiSettings = legacy ? { ...base, always: true } : base;
  if (legacy) writeStoredPayload(storage, settings);
  return { ...settings, apiKey: readApiKey(settings.rememberKey) };
}

/** 保存 AI 设置：配置写 localStorage（不含 key），key 按 rememberKey 写 localStorage / sessionStorage */
export function saveAiSettings(settings: AiSettings): void {
  const normalized = normalizeAiSettings(settings);
  const local = safeLocalStorage();
  const session = safeSessionStorage();
  writeStoredPayload(local, normalized);
  try {
    const key = normalized.apiKey.trim();
    if (!key) {
      local?.removeItem(AI_KEY_STORAGE_KEY);
      session?.removeItem(AI_KEY_STORAGE_KEY);
    } else if (normalized.rememberKey) {
      local?.setItem(AI_KEY_STORAGE_KEY, key);
      session?.removeItem(AI_KEY_STORAGE_KEY);
    } else {
      session?.setItem(AI_KEY_STORAGE_KEY, key);
      local?.removeItem(AI_KEY_STORAGE_KEY);
    }
  } catch {
    /* 存储不可用：忽略 */
  }
}

/** 清空 AI 设置与已保存的 API Key（localStorage + sessionStorage 都清） */
export function clearAiSettings(): void {
  const local = safeLocalStorage();
  const session = safeSessionStorage();
  try {
    local?.removeItem(AI_SETTINGS_STORAGE_KEY);
    local?.removeItem(AI_KEY_STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
  try {
    session?.removeItem(AI_KEY_STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
}

/** AI 是否就绪：已开启且填写了 API Key */
export function isAiReady(settings: AiSettings): boolean {
  return settings.enabled === true && (settings.apiKey ?? '').trim() !== '';
}
