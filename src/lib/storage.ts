/**
 * localStorage 持久化：规则库（含 v1 → v2 迁移）与并发设置。
 *
 * 存储约定：
 * - key 固定为 `tushan.rules.v1`（不换 key），payload 内 `version` 标识结构版本；
 * - version 1 → 2：内置规则库由 44 条扩展为 141 条（新增 8 个类别）并引入 exemptions（豁免短语）。
 *   迁移策略：以新内置 141 条为基础；旧数据中仍存在的旧内置 id（builtin-01..44）沿用用户当时的
 *   enabled 状态；旧数据中已被删除的旧内置 id 不恢复；旧数据中的 imported / custom 规则原样保留
 *   并追加；迁移完成后立即写回 version 2。
 * - 版本不符 / JSON 损坏 / rules 非数组 / 过滤后为空：回退内置 141 条。
 * - 并发设置 `tushan.concurrency.v1`：1–4 的整数，默认 2（旧值 1 / 2 原样沿用，非法回退 2）。
 */
import type { Rule } from './types';
import { BUILTIN_RULES, cloneBuiltinRules } from './rules';

export const RULES_STORAGE_KEY = 'tushan.rules.v1';
export const RULES_STORAGE_VERSION = 2;
export const CONCURRENCY_STORAGE_KEY = 'tushan.concurrency.v1';

/** 初版（v1）内置规则的 id 集合：builtin-01 .. builtin-44 */
const LEGACY_BUILTIN_IDS: ReadonlySet<string> = new Set(
  Array.from({ length: 44 }, (_, index) => `builtin-${String(index + 1).padStart(2, '0')}`),
);

function isRuleLike(value: unknown): value is Rule {
  if (!value || typeof value !== 'object') return false;
  const rule = value as Record<string, unknown>;
  return (
    typeof rule.id === 'string' &&
    typeof rule.term === 'string' &&
    (rule.mode === 'word' || rule.mode === 'phrase' || rule.mode === 'regex') &&
    (rule.severity === 'high' || rule.severity === 'medium' || rule.severity === 'low') &&
    typeof rule.category === 'string'
  );
}

/** 字符串数组归一化：仅保留非空字符串、trim、去重 */
function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/** 归一化一条已存储的规则：补齐 exceptions / aliases / description / enabled / source */
function normalizeStoredRule(rule: Rule): Rule {
  const source: Rule['source'] =
    rule.source === 'builtin' || rule.source === 'imported' ? rule.source : 'custom';
  const exceptions = normalizeStringList(rule.exceptions);
  if (source === 'builtin' && (rule.id === 'builtin-05' || rule.id === 'builtin-77')) {
    const base = BUILTIN_RULES.find(r => r.id === rule.id && r.term === rule.term);
    for (const text of base?.exceptions ?? []) if (!exceptions.includes(text)) exceptions.push(text);
  }
  return {
    ...rule,
    aliases: normalizeStringList(rule.aliases),
    exceptions,
    description: typeof rule.description === 'string' ? rule.description : '',
    enabled: rule.enabled !== false,
    source,
  };
}

/**
 * v1 → v2 迁移：
 * - 基础库 = 新的内置 141 条；
 * - 旧数据里存在的旧内置 id（builtin-01..44）→ 沿用旧 enabled（其余字段用新内置定义）；
 * - 旧数据里缺失的旧内置 id（用户删除过）→ 从结果中剔除，不恢复；
 * - 旧数据里的 imported / custom 规则原样保留并追加在末尾；
 * - 旧数据里 source 为 builtin 但 id 不在旧内置集合中的条目忽略（正常不会出现）。
 */
export function migrateV1Rules(storedRules: Rule[]): Rule[] {
  const storedBuiltin = new Map<string, Rule>();
  const extras: Rule[] = [];
  for (const rule of storedRules) {
    if (rule.source === 'builtin') {
      if (LEGACY_BUILTIN_IDS.has(rule.id)) storedBuiltin.set(rule.id, rule);
      continue;
    }
    extras.push(rule);
  }

  const base = cloneBuiltinRules()
    .filter((rule) => {
      if (!LEGACY_BUILTIN_IDS.has(rule.id)) return true; // 新增的 45-141 全部加入
      return storedBuiltin.has(rule.id); // 被用户删除的旧内置不恢复
    })
    .map((rule) => {
      const previous = storedBuiltin.get(rule.id);
      return previous ? { ...rule, enabled: previous.enabled } : rule;
    });

  return [...base, ...extras];
}

/**
 * 读取已保存的规则库。
 * - 无数据：内置 141 条；
 * - version 2：归一化后返回（过滤后为空时回退内置）；
 * - version 1：迁移到 v2 并写回，返回迁移结果；
 * - 其他版本 / 结构损坏 / 解析异常：回退内置 141 条。
 */
export function loadStoredRules(): Rule[] {
  try {
    const raw = window.localStorage.getItem(RULES_STORAGE_KEY);
    if (!raw) return cloneBuiltinRules();
    const parsed = JSON.parse(raw) as { version?: number; rules?: unknown };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.rules)) {
      return cloneBuiltinRules();
    }
    const stored = parsed.rules.filter(isRuleLike).map(normalizeStoredRule);

    if (parsed.version === RULES_STORAGE_VERSION) {
      return stored.length ? stored : cloneBuiltinRules();
    }
    if (parsed.version === 1) {
      if (!stored.length) return cloneBuiltinRules();
      const migrated = migrateV1Rules(stored);
      saveStoredRules(migrated);
      return migrated;
    }
    return cloneBuiltinRules();
  } catch {
    return cloneBuiltinRules();
  }
}

/** 保存规则库（失败时静默，例如隐私模式禁用存储） */
export function saveStoredRules(rules: Rule[]): void {
  try {
    window.localStorage.setItem(
      RULES_STORAGE_KEY,
      JSON.stringify({ version: RULES_STORAGE_VERSION, rules }),
    );
  } catch {
    /* 忽略存储异常 */
  }
}

/** 清除已保存规则（恢复默认时调用；下次读取即内置 141 条） */
export function clearStoredRules(): void {
  try {
    window.localStorage.removeItem(RULES_STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
}

/** 并发通道数范围：1–4（默认 2；3–4 更快，配合 429 指数退避重试） */
export const AI_CONCURRENCY_MIN = 1;
export const AI_CONCURRENCY_MAX = 4;
export const AI_CONCURRENCY_DEFAULT = 2;

/** 归一化并发数：仅接受 1–4 的整数，其余回退默认 2 */
export function normalizeConcurrency(value: unknown): number {
  const n = typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value);
  if (!Number.isInteger(n) || n < AI_CONCURRENCY_MIN || n > AI_CONCURRENCY_MAX) return AI_CONCURRENCY_DEFAULT;
  return n;
}

/** 读取并发设置（1–4，默认 2；非法 / 损坏回退默认） */
export function loadConcurrency(): number {
  try {
    const raw = window.localStorage.getItem(CONCURRENCY_STORAGE_KEY);
    if (raw === null) return AI_CONCURRENCY_DEFAULT;
    return normalizeConcurrency(raw);
  } catch {
    return AI_CONCURRENCY_DEFAULT;
  }
}

/** 保存并发设置（写入前 clamp 到 1–4；非整数回退默认 2） */
export function saveConcurrency(value: number): void {
  try {
    const n = Number(value);
    const safe = Number.isInteger(n)
      ? Math.min(AI_CONCURRENCY_MAX, Math.max(AI_CONCURRENCY_MIN, n))
      : AI_CONCURRENCY_DEFAULT;
    window.localStorage.setItem(CONCURRENCY_STORAGE_KEY, String(safe));
  } catch {
    /* 忽略 */
  }
}
