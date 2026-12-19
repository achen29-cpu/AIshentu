/**
 * 同图 AI 结果缓存（图片内容 hash + 规则库版本 + 模型 + detail → 成功的 AI 结果）。
 *
 * 目标：
 * - 同一张图、同一规则库版本、同一模型 / 清晰度下，重复审核 / 重新上传同图直接复用上次结果：
 *   零请求、零 token 消耗、跳过图片压缩编码与网络往返；
 * - 持久化到 localStorage，刷新页面 / 重新上传同一文件仍可命中；容量受限（条数 + 字符数双上限），
 *   按最近使用时间（LRU）淘汰最旧条目；单条结果过大或存储不可用时自动跳过，不影响审核主流程；
 * - 无 localStorage（隐私模式 / 单测 node 环境）时退回进程内 Map。
 *
 * 失效条件（任一变化即换 key，不会误用旧结果）：
 * - 图片内容变化 → imageHash 变化；
 * - 启用规则 / 规则内容 / 别名 / 豁免 / 严重级别变化 → rulesPrompt hash 变化；
 * - 模型变化、detail（low / original）变化；
 * - 提示词模板或缓存结构升级 → 递增 AI_CACHE_SCHEMA_VERSION。
 */
import type { AiAssistResult } from './types';

export const AI_CACHE_STORAGE_KEY = 'tushan.aiCache.v1';
/** 缓存结构 / 提示词模板版本：提示词或结果结构变更时递增，旧缓存自动失效 */
export const AI_CACHE_SCHEMA_VERSION = 2;
/** 最多保留的缓存条数（超出按最久未使用淘汰） */
export const AI_CACHE_MAX_ENTRIES = 60;
/** 单条结果序列化后的最大字符数（超出不缓存） */
export const AI_CACHE_MAX_ENTRY_CHARS = 160_000;
/** 缓存总字符上限（超出从最旧条目开始淘汰） */
export const AI_CACHE_MAX_TOTAL_CHARS = 1_800_000;

export interface AiCacheEntry {
  /** 最近一次写入 / 命中时间（毫秒时间戳，用于 LRU 淘汰） */
  at: number;
  result: AiAssistResult;
}

interface AiCachePayload {
  version: number;
  entries: Record<string, AiCacheEntry>;
}

/** 进程内回退存储（无 localStorage 时使用；也便于单测隔离） */
let memoryPayload: AiCachePayload | null = null;

function emptyPayload(): AiCachePayload {
  return { version: AI_CACHE_SCHEMA_VERSION, entries: {} };
}

function getLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    /* 隐私模式 / 沙箱可能直接抛错 */
  }
  return null;
}

/** 是否为可用的成功结果（只有 status='ok' 才进入缓存） */
function isCacheableResult(result: AiAssistResult | null | undefined): result is AiAssistResult {
  if (!result || result.status !== 'ok' || result.truncated || result.readable !== 'clear') return false;
  return Boolean(
    result.overall &&
      Array.isArray(result.quotes) &&
      Array.isArray(result.findings) &&
      Array.isArray(result.pending) &&
      Array.isArray(result.terms),
  );
}

/** 读取缓存载荷：结构 / 版本不符或 JSON 损坏一律视为空缓存 */
function readPayload(): AiCachePayload {
  const storage = getLocalStorage();
  if (!storage) {
    if (!memoryPayload || memoryPayload.version !== AI_CACHE_SCHEMA_VERSION) memoryPayload = emptyPayload();
    return memoryPayload;
  }
  try {
    const raw = storage.getItem(AI_CACHE_STORAGE_KEY);
    if (!raw) {
      // 存储为空但内存里有（例如配额不足写盘失败）：会话内仍可命中
      if (memoryPayload && memoryPayload.version === AI_CACHE_SCHEMA_VERSION) return memoryPayload;
      return emptyPayload();
    }
    const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown };
    if (!parsed || parsed.version !== AI_CACHE_SCHEMA_VERSION) return emptyPayload();
    if (!parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) return emptyPayload();
    const entries: Record<string, AiCacheEntry> = {};
    for (const [key, value] of Object.entries(parsed.entries as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const entry = value as { at?: unknown; result?: unknown };
      if (typeof entry.at !== 'number' || !Number.isFinite(entry.at)) continue;
      if (!isCacheableResult(entry.result as AiAssistResult)) continue;
      entries[key] = { at: entry.at, result: entry.result as AiAssistResult };
    }
    return { version: AI_CACHE_SCHEMA_VERSION, entries };
  } catch {
    return emptyPayload();
  }
}

/** 按 LRU + 容量上限裁剪条目（保留最新使用的条目） */
function prunePayload(payload: AiCachePayload): AiCachePayload {
  const keys = Object.keys(payload.entries).sort((a, b) => payload.entries[b].at - payload.entries[a].at);
  const kept: Record<string, AiCacheEntry> = {};
  let totalChars = 0;
  let count = 0;
  for (const key of keys) {
    if (count >= AI_CACHE_MAX_ENTRIES) break;
    const entry = payload.entries[key];
    let size = 0;
    try {
      size = JSON.stringify(entry).length;
    } catch {
      continue;
    }
    if (size > AI_CACHE_MAX_ENTRY_CHARS) continue;
    if (count > 0 && totalChars + size > AI_CACHE_MAX_TOTAL_CHARS) continue;
    kept[key] = entry;
    totalChars += size;
    count += 1;
  }
  return { version: AI_CACHE_SCHEMA_VERSION, entries: kept };
}

/** 写回缓存载荷：裁剪后写 localStorage；配额不足时再减半重试一次；失败时退回内存 */
function writePayload(payload: AiCachePayload): void {
  const pruned = prunePayload(payload);
  // 内存始终保留一份镜像：写盘失败时本次会话仍可命中
  memoryPayload = pruned;
  const storage = getLocalStorage();
  if (!storage) return;
  const text = JSON.stringify(pruned);
  try {
    storage.setItem(AI_CACHE_STORAGE_KEY, text);
    return;
  } catch {
    /* 可能超出 localStorage 配额：减半重试 */
  }
  try {
    const keys = Object.keys(pruned.entries).sort((a, b) => pruned.entries[b].at - pruned.entries[a].at);
    const half = Math.max(1, Math.floor(keys.length / 2));
    const smaller: AiCachePayload = { version: AI_CACHE_SCHEMA_VERSION, entries: {} };
    for (const key of keys.slice(0, half)) smaller.entries[key] = pruned.entries[key];
    storage.setItem(AI_CACHE_STORAGE_KEY, JSON.stringify(smaller));
    memoryPayload = smaller;
  } catch {
    /* 写盘失败：保留内存镜像 */
  }
}

/** 32 位 FNV-1a + 混合 hash，返回 16 位十六进制字符串（确定性、同步、无依赖） */
export function hashString(input: string): string {
  const text = typeof input === 'string' ? input : String(input ?? '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** 图片字节内容 hash：长度 + 双 32 位混合 hash（确定性、同步） */
export function hashBytes(bytes: Uint8Array): string {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(0);
  const len = data.length;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < len; i += 1) {
    const byte = data[i];
    h1 ^= byte;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ byte, 0x85ebca6b);
    h2 ^= h2 >>> 15;
  }
  h1 ^= len;
  h1 = Math.imul(h1, 0x01000193);
  h2 ^= len;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  return `${len.toString(16)}-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** 计算图片文件内容 hash（读 arrayBuffer）；读取失败返回 undefined（不阻断添加图片，仅不启用缓存） */
export async function computeImageHash(file: Blob): Promise<string | undefined> {
  try {
    if (!file || typeof file.arrayBuffer !== 'function') return undefined;
    const buffer = await file.arrayBuffer();
    return hashBytes(new Uint8Array(buffer));
  } catch {
    return undefined;
  }
}

/** 缓存 key 输入 */
export interface AiCacheKeyInput {
  /** 图片内容 hash（computeImageHash） */
  imageHash: string;
  /** 规则库 prompt 块（buildRulesPrompt 的输出，已只含启用规则） */
  rulesPrompt: string;
  /** 归一后的模型 ID */
  model: string;
  /** 图片清晰度档位 */
  detail?: 'low' | 'original';
}

/** 构造缓存 key：v{模板版本}:{图片hash}:{规则库版本}:{模型}:{detail} */
export function buildAiCacheKey(input: AiCacheKeyInput): string {
  const detail = input.detail === 'low' ? 'low' : 'original';
  return `v${AI_CACHE_SCHEMA_VERSION}:${input.imageHash}:${hashString(input.rulesPrompt)}:${input.model}:${detail}`;
}

/** 主动重审失效旧结论，避免随后从缓存恢复被部分识别取代的旧结果。 */
export function invalidateAiResult(key: string): void {
  const payload = readPayload();
  if (!payload.entries[key]) return;
  delete payload.entries[key];
  writePayload(payload);
}

/** 读取缓存命中结果（命中会刷新 LRU 时间）；未命中返回 null */
export function getCachedAiResult(key: string): AiAssistResult | null {
  if (!key) return null;
  const payload = readPayload();
  const entry = payload.entries[key];
  if (!entry || !isCacheableResult(entry.result)) return null;
  entry.at = Date.now();
  writePayload(payload);
  return entry.result;
}

/**
 * 写入一条成功的 AI 结果（只缓存 status='ok'；结果过大或存储失败时静默跳过）。
 * 存储前剥离 ms / attempts / usage / cached 等一次性字段，保证缓存体只含可复用内容。
 */
export function saveCachedAiResult(key: string, result: AiAssistResult): boolean {
  if (!key || !isCacheableResult(result)) return false;
  const cached: AiAssistResult = {
    status: 'ok',
    model: result.model,
    readable: result.readable,
    note: result.note,
    quotes: result.quotes,
    overall: result.overall,
    findings: result.findings,
    pending: result.pending,
    terms: result.terms,
    ...(result.truncated ? { truncated: true } : {}),
  };
  let size = 0;
  try {
    size = JSON.stringify(cached).length;
  } catch {
    return false;
  }
  if (size > AI_CACHE_MAX_ENTRY_CHARS) return false;
  const payload = readPayload();
  payload.entries[key] = { at: Date.now(), result: cached };
  writePayload(payload);
  return true;
}

/** 清空缓存（内存与 localStorage）；单测与「清空缓存」入口使用 */
export function clearAiCache(): void {
  memoryPayload = emptyPayload();
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(AI_CACHE_STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
}
