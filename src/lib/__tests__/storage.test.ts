import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rule } from '../types';
import { BUILTIN_RULES, cloneBuiltinRules } from '../rules';
import {
  RULES_STORAGE_KEY,
  RULES_STORAGE_VERSION,
  clearStoredRules,
  loadStoredRules,
  migrateV1Rules,
  saveStoredRules,
} from '../storage';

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

let storage: Storage;

function readRaw(): { version?: number; rules?: Rule[] } {
  const raw = storage.getItem(RULES_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as { version?: number; rules?: Rule[] }) : {};
}

function writeRaw(payload: unknown): void {
  storage.setItem(RULES_STORAGE_KEY, JSON.stringify(payload));
}

function legacyBuiltins(count: number, disabledId = ''): Rule[] {
  return BUILTIN_RULES.slice(0, count).map((rule) => ({
    ...rule,
    aliases: [...rule.aliases],
    enabled: rule.id !== disabledId,
  }));
}

beforeEach(() => {
  storage = createMemoryStorage();
  vi.stubGlobal('window', { localStorage: storage });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('规则库 localStorage 迁移（v1 → v2）', () => {
  it('无存储数据时返回内置 141 条', () => {
    const rules = loadStoredRules();
    expect(rules).toHaveLength(141);
    expect(rules.every((rule) => rule.source === 'builtin')).toBe(true);
    expect(rules[0].id).toBe('builtin-01');
    expect(rules[140].id).toBe('builtin-141');
  });

  it('v1 夹具（43 条旧内置含 1 条停用 + 1 条 custom）迁移后：140 内置 + 1 custom', () => {
    const legacy = legacyBuiltins(43, 'builtin-05'); // builtin-01..43，缺 builtin-44；05 停用
    const customRule: Rule = {
      id: 'rule-custom-1',
      term: '自定义词',
      aliases: ['自定义别名'],
      category: '自定义',
      severity: 'low',
      mode: 'word',
      description: '用户自建',
      enabled: true,
      source: 'custom',
    };
    writeRaw({ version: 1, rules: [...legacy, customRule] });

    const rules = loadStoredRules();
    expect(rules).toHaveLength(141);
    const builtin = rules.filter((rule) => rule.source === 'builtin');
    expect(builtin).toHaveLength(140);
    // 被删除的旧内置 builtin-44 不恢复
    expect(builtin.some((rule) => rule.id === 'builtin-44')).toBe(false);
    // 停用的旧内置保持停用
    expect(builtin.find((rule) => rule.id === 'builtin-05')?.enabled).toBe(false);
    // 其余旧内置保持启用
    expect(builtin.find((rule) => rule.id === 'builtin-01')?.enabled).toBe(true);
    // 新增 45-141 全部出现
    expect(builtin.some((rule) => rule.id === 'builtin-141')).toBe(true);
    expect(builtin.some((rule) => rule.id === 'builtin-45')).toBe(true);
    // 新内置带 exceptions
    expect(builtin.find((rule) => rule.id === 'builtin-120')?.exceptions).toEqual([
      '官方正品',
      '官方店铺',
      '官方旗舰店',
      '官方立减',
      '官方PD认证',
    ]);
    // custom 原样保留并追加在末尾
    const last = rules[rules.length - 1];
    expect(last).toMatchObject({ id: 'rule-custom-1', term: '自定义词', source: 'custom', severity: 'low' });
    expect(last.aliases).toEqual(['自定义别名']);
    expect(last.exceptions).toEqual([]);
  });

  it('v1 迁移后立即写回 version 2', () => {
    writeRaw({ version: 1, rules: legacyBuiltins(44, 'builtin-02') });
    loadStoredRules();
    const stored = readRaw();
    expect(stored.version).toBe(RULES_STORAGE_VERSION);
    expect(stored.version).toBe(2);
    expect(stored.rules).toHaveLength(141);
    expect(stored.rules?.find((rule) => rule.id === 'builtin-02')?.enabled).toBe(false);
  });

  it('v1 迁移：旧内置被改过文案时采用新内置定义，仅沿用 enabled', () => {
    const legacy = legacyBuiltins(44);
    const first = legacy[0];
    legacy[0] = { ...first, term: '旧文案', description: '旧说明', enabled: false };
    writeRaw({ version: 1, rules: legacy });
    const rules = loadStoredRules();
    const rebuilt = rules.find((rule) => rule.id === 'builtin-01');
    expect(rebuilt?.term).toBe('最便宜');
    expect(rebuilt?.description).toBe(BUILTIN_RULES[0].description);
    expect(rebuilt?.enabled).toBe(false);
  });

  it('v1 迁移：旧数据没有内置规则时只保留新增 97 条 + 用户规则', () => {
    const imported: Rule = {
      id: 'rule-imported-1',
      term: '导入词',
      aliases: [],
      exceptions: ['导入豁免'],
      category: '导入类别',
      severity: 'high',
      mode: 'word',
      description: '导入',
      enabled: true,
      source: 'imported',
    };
    writeRaw({ version: 1, rules: [imported] });
    const rules = loadStoredRules();
    expect(rules).toHaveLength(98);
    expect(rules.filter((rule) => rule.source === 'builtin')).toHaveLength(97);
    expect(rules.some((rule) => rule.id === 'builtin-44')).toBe(false);
    expect(rules.some((rule) => rule.id === 'builtin-45')).toBe(true);
    const kept = rules[rules.length - 1];
    expect(kept.id).toBe('rule-imported-1');
    expect(kept.exceptions).toEqual(['导入豁免']);
  });

  it('migrateV1Rules 纯函数：id 不在旧内置集合的 builtin 条目被忽略', () => {
    const stray: Rule = {
      id: 'builtin-999',
      term: '野条目',
      aliases: [],
      exceptions: [],
      category: '测试',
      severity: 'low',
      mode: 'word',
      description: '',
      enabled: true,
      source: 'builtin',
    };
    const migrated = migrateV1Rules([...legacyBuiltins(44), stray]);
    expect(migrated).toHaveLength(141);
    expect(migrated.some((rule) => rule.id === 'builtin-999')).toBe(false);
  });

  it('v2 读取：归一化补齐 exceptions / aliases / description / enabled / source', () => {
    writeRaw({
      version: 2,
      rules: [
        {
          id: 'rule-1',
          term: '官方',
          mode: 'word',
          severity: 'medium',
          category: '品牌混淆',
          exceptions: ['官方正品', ' 官方正品 ', '官方店铺', ''],
        },
        { id: 'rule-2', term: '冰感', mode: 'word', severity: 'high', category: '产品功效', enabled: false, source: 'imported' },
      ],
    });
    const rules = loadStoredRules();
    expect(rules).toHaveLength(2);
    expect(rules[0]).toMatchObject({
      id: 'rule-1',
      aliases: [],
      exceptions: ['官方正品', '官方店铺'],
      description: '',
      enabled: true,
      source: 'custom',
    });
    expect(rules[1]).toMatchObject({ id: 'rule-2', enabled: false, source: 'imported', exceptions: [], aliases: [] });
  });

  it('版本不符 / 结构损坏 / 空数组时回退内置 141 条', () => {
    writeRaw({ version: 3, rules: legacyBuiltins(44) });
    expect(loadStoredRules()).toHaveLength(141);
    expect(loadStoredRules()[0].id).toBe('builtin-01');

    writeRaw({ rules: legacyBuiltins(44) });
    expect(loadStoredRules()).toHaveLength(141);

    storage.setItem(RULES_STORAGE_KEY, '{not-json');
    expect(loadStoredRules()).toHaveLength(141);

    writeRaw({ version: 2, rules: 'oops' });
    expect(loadStoredRules()).toHaveLength(141);

    writeRaw({ version: 2, rules: [] });
    expect(loadStoredRules()).toHaveLength(141);

    writeRaw({ version: 2, rules: [{ id: 1, term: 2 }] });
    expect(loadStoredRules()).toHaveLength(141);
  });

  it('saveStoredRules 写入 version 2；clearStoredRules 后回退内置 141 条', () => {
    saveStoredRules(cloneBuiltinRules());
    expect(readRaw().version).toBe(2);
    expect(readRaw().rules).toHaveLength(141);

    saveStoredRules([{ ...cloneBuiltinRules()[0], enabled: false }]);
    expect(loadStoredRules()).toHaveLength(1);
    expect(loadStoredRules()[0].enabled).toBe(false);

    clearStoredRules();
    expect(storage.getItem(RULES_STORAGE_KEY)).toBeNull();
    const restored = loadStoredRules();
    expect(restored).toHaveLength(141);
    expect(restored[0].enabled).toBe(true);
  });
});
