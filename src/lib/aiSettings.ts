/**
 * AI 设置（DeepSeek）的本地持久化。
 *
 * v17 结论：AI 是唯一审核引擎，**没有离线 / 纯本地路径**，因此不再有 `enabled` / `always` 两个开关，
 * `apiKey` 是唯一的前置条件（`isAiReady` 只看 Key 是否非空）。
 *
 * 存储约定：
 * - localStorage `tushan.ai.v1` 存 `{ version: 3, model, baseUrl, detail, rememberKey }`（**不含 apiKey**）；
 * - API Key 单独存：rememberKey=true → localStorage `tushan.ai.key.v1`；false → sessionStorage `tushan.ai.key.v1`
 *   （保存时会清掉另一侧的旧 key，避免残留）；
 * - 加载时做清洗：model 为空回退默认；baseUrl 必须 http/https 否则回退默认并去尾斜杠；
 *   detail 仅接受 low / original；异常 / 损坏一律回退默认；
 * - **v1 / v2 → v3 一次性迁移**：读到 `version !== 3` 的旧载荷时，归一化 model / baseUrl / detail / rememberKey，
 *   静默丢弃 `enabled` / `always`，以 version 3 回写（保留其余字段、不含 apiKey）；Key 独立存储、不参与迁移；
 * - 所有存储访问都包 try/catch（隐私模式 / 禁用存储时静默降级为内存态）。
 */
import { DEEPSEEK_DEFAULT_BASE_URL, DEEPSEEK_DEFAULT_MODEL, resolveAiModel } from './ai';

export interface AiSettings {
  /** 必填（唯一前置条件）：为空时无法开始任何审核 */
  apiKey: string;
  model: string;
  baseUrl: string;
  detail: 'low' | 'original';
  rememberKey: boolean;
}

export const AI_SETTINGS_STORAGE_KEY = 'tushan.ai.v1';
export const AI_KEY_STORAGE_KEY = 'tushan.ai.key.v1';
/** 存储版本：1 / 2 = v16 及以前（含 enabled / always）；3 = v17 起（AI 唯一审核引擎） */
export const AI_SETTINGS_STORAGE_VERSION = 3;

export const DEFAULT_AI_SETTINGS: AiSettings = {
  apiKey: '',
  model: DEEPSEEK_DEFAULT_MODEL,
  baseUrl: DEEPSEEK_DEFAULT_BASE_URL,
  detail: 'original',
  rememberKey: true,
};

/** 落盘的配置载荷（不含 apiKey；v17 起无 enabled / always） */
interface StoredAiSettings {
  version: number;
  model: string;
  baseUrl: string;
  detail: 'low' | 'original';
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

/**
 * 清洗配置对象（用于加载与保存前的统一归一化）。
 * 入参类型为 `Partial<AiSettings>`：旧调用点 / 旧测试 / 旧 QA 脚本传入的 `enabled` / `always`
 * 等未知字段被**静默丢弃**，返回值只含 5 个字段（向后兼容的关键，请勿改成严格校验抛错）。
 */
export function normalizeAiSettings(input: Partial<AiSettings> | null | undefined): AiSettings {
  const source = input && typeof input === 'object' ? input : {};
  return {
    apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : '',
    model: normalizeAiModel(source.model),
    baseUrl: normalizeAiBaseUrl(source.baseUrl),
    detail: normalizeAiDetail(source.detail),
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
    model: settings.model,
    baseUrl: settings.baseUrl,
    detail: settings.detail,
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

/**
 * 加载 AI 设置：任何异常 / 损坏都回退默认值。
 * - 读到 `version !== 3`（v1 / v2 / 无 version / 载荷非法）→ 归一化后以 v3 回写（忽略 enabled / always）；
 * - 已是 version 3 → 直接归一化读取，不重复回写（避免每次启动写盘）；
 * - apiKey 始终从 `tushan.ai.key.v1` 读取，不参与迁移。
 */
export function loadAiSettings(): AiSettings {
  const storage = safeLocalStorage();
  let parsed: Record<string, unknown> | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(AI_SETTINGS_STORAGE_KEY);
      if (raw) {
        const value: unknown = JSON.parse(raw);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          parsed = value as Record<string, unknown>;
        }
      }
    } catch {
      parsed = null;
    }
  }
  // 一次性迁移判定：存在载荷且 version 不是当前版本（v1 / v2 / 缺少 version 字段）
  const legacy = parsed !== null && parsed.version !== AI_SETTINGS_STORAGE_VERSION;
  const settings = normalizeAiSettings({
    model: typeof parsed?.model === 'string' ? parsed.model : DEFAULT_AI_SETTINGS.model,
    baseUrl: typeof parsed?.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_AI_SETTINGS.baseUrl,
    detail: parsed?.detail === 'low' ? 'low' : 'original',
    rememberKey: parsed?.rememberKey !== false,
  });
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

/** AI 是否就绪：只看 API Key 是否已填写（v17 起没有「启用 / 停用」开关） */
export function isAiReady(settings: AiSettings): boolean {
  return (settings?.apiKey ?? '').trim() !== '';
}
