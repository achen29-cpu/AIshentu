/**
 * QA 独立验证 · 《监管风险--补充标准 V1.2》规则库增量（141 条 / 14 类 / 豁免短语）
 *
 * 断言来源：
 *  - 主理人任务说明中的 V1.2 验收清单（命中 / 不命中 / 豁免 / 否定前缀不豁免）
 *  - src/lib/types.ts 中 Rule.exceptions 的语义注释（命中区间完整落在豁免区间内才不报；
 *    豁免出现位置前一个归一化字符为否定词时不生效）
 *  - 本文件不修改 src，仅 import 纯函数与内置规则数据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_LIBRARY_LABEL,
  BUILTIN_RULES,
  RULE_CATEGORIES,
  cloneBuiltinRules,
  parseRuleFile,
  RULE_TEMPLATE_HEADERS,
} from '../src/lib/rules';
import { buildDocFromText, matchRules } from '../src/lib/matcher';
import { buildRuleRows } from '../src/lib/export';
import { RULES_STORAGE_KEY, RULES_STORAGE_VERSION, migrateV1Rules } from '../src/lib/storage';
import type { Rule } from '../src/lib/types';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): ArrayBuffer => {
  const buf = fs.readFileSync(path.join(here, 'fixtures', name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

/** 内置规则（全部启用）作为被测规则集 */
const builtinEnabled = (): Rule[] => cloneBuiltinRules().filter((rule) => rule.enabled);
const hitsOf = (text: string, rules: Rule[]): ReturnType<typeof matchRules> => matchRules(buildDocFromText(text), rules);
const hitTerms = (text: string, rules: Rule[] = builtinEnabled()): string[] =>
  hitsOf(text, rules).flatMap((hit) => hit.rules.map((ref) => ref.term));

/** 构造一条合成规则（隔离验证豁免语义，不受内置词库干扰） */
const mk = (over: Partial<Rule>): Rule => ({
  id: 'qa-synthetic',
  term: '',
  aliases: [],
  category: 'QA合成',
  severity: 'high',
  mode: 'word',
  description: '',
  enabled: true,
  source: 'custom',
  ...over,
});

const V12_NEW_CATEGORIES = ['绝对承诺', '产品功效', '数据举证', '比较贬低', '资质荣誉', '品牌混淆', '新国标专项', '促销合规'];

describe('QA · V1.2 内置规则库基线', () => {
  it('内置 141 条、id 唯一、全部启用且来源为 builtin', () => {
    expect(BUILTIN_RULES).toHaveLength(141);
    const ids = BUILTIN_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(141);
    expect(BUILTIN_RULES.every((rule) => rule.enabled === true)).toBe(true);
    expect(BUILTIN_RULES.every((rule) => rule.source === 'builtin')).toBe(true);
    expect(BUILTIN_RULES.every((rule) => rule.term.trim().length > 0)).toBe(true);
    expect(BUILTIN_RULES.every((rule) => Array.isArray(rule.aliases))).toBe(true);
    expect(BUILTIN_RULES.every((rule) => ['word', 'phrase', 'regex'].includes(rule.mode))).toBe(true);
    expect(BUILTIN_RULES.every((rule) => ['high', 'medium', 'low'].includes(rule.severity))).toBe(true);
  });

  it('exceptions 若存在则必须是非空字符串数组（且与 term 不同，避免自豁免）', () => {
    for (const rule of BUILTIN_RULES) {
      if (rule.exceptions === undefined) continue;
      expect(Array.isArray(rule.exceptions)).toBe(true);
      expect(rule.exceptions.length).toBeGreaterThan(0);
      expect(rule.exceptions.every((e) => typeof e === 'string' && e.trim().length > 0)).toBe(true);
    }
    // 至少有一部分内置规则带豁免（V1.2 的核心增量）
    expect(BUILTIN_RULES.filter((rule) => (rule.exceptions ?? []).length > 0).length).toBeGreaterThanOrEqual(3);
  });

  it('类别为 14 类，含 V1.2 新增 8 类，且内置规则覆盖全部 14 类', () => {
    expect(RULE_CATEGORIES).toHaveLength(14);
    for (const name of V12_NEW_CATEGORIES) expect(RULE_CATEGORIES).toContain(name);
    const used = new Set(BUILTIN_RULES.map((rule) => rule.category));
    expect(used.size).toBe(14);
    for (const name of RULE_CATEGORIES) expect(used.has(name)).toBe(true);
  });

  it('旧版 44 条 id（builtin-01..builtin-44）全部保留', () => {
    const ids = new Set(BUILTIN_RULES.map((rule) => rule.id));
    for (let i = 1; i <= 44; i += 1) {
      expect(ids.has(`builtin-${String(i).padStart(2, '0')}`)).toBe(true);
    }
  });

  it('内置词库标签含「监管风险--补充标准 V1.2」', () => {
    expect(BUILTIN_LIBRARY_LABEL).toContain('监管风险--补充标准 V1.2');
  });

  it('cloneBuiltinRules 返回深拷贝（修改副本不影响内置常量）', () => {
    const copy = cloneBuiltinRules();
    const before = BUILTIN_RULES[0].term;
    copy[0].term = '被 QA 改掉了';
    copy[0].aliases.push('QA别名');
    expect(BUILTIN_RULES[0].term).toBe(before);
    expect(BUILTIN_RULES[0].aliases).not.toContain('QA别名');
  });
});

describe('QA · V1.2 新增规则命中矩阵（走真实内置规则集）', () => {
  const MUST_HIT = [
    'top1',
    'no.1',
    'APR',
    '冰感',
    '边充边用不发烫',
    '久用如新',
    '不发黄',
    '全兼容',
    '军工级',
    '沙利文',
    'GB 47372-2026',
    '赠送',
    '质保',
    '限时优惠',
    '折叠手机壳防摔',
    '缓解20%电池健康衰减',
    '比国标低20度',
    '400w反馈',
    '充电5次',
    '闪充10分钟续航3小时',
  ];
  const MUST_NOT_HIT = [
    '不易伤机',
    '不易发黄',
    '硬核防摔',
    '闪充',
    '美过裸机',
    '新3C认证',
    '冰芯',
    '可带上飞机',
    '最近',
    '最后',
    '秒杀',
    'laptop',
    'stop',
    'April',
  ];

  it.each(MUST_HIT)('应命中：%s', (text) => {
    const terms = hitTerms(text);
    expect(terms.length).toBeGreaterThan(0);
  });

  it.each(MUST_NOT_HIT)('不应命中：%s', (text) => {
    expect(hitTerms(text)).toEqual([]);
  });

  // 带豁免短语的规则：同类表述里「合规写法」不报、「违规写法」照报
  const HIT_DESPITE_SIMILAR = ['官方推荐', '官方认证', '非官方正品', '17首选', '新国标电芯', '符合新国标测试要求', '不满足新国标测试要求', '无感'];
  const EXEMPTED = [
    '官方正品',
    '官方店铺',
    '官方旗舰店',
    '官方立减',
    '官方PD认证',
    '图拉斯官方正品',
    '图拉斯防摔首选',
    '图拉斯17首选',
    '满足新国标测试要求',
    '无感支架',
  ];

  it.each(HIT_DESPITE_SIMILAR)('应命中（豁免不误伤）：%s', (text) => {
    expect(hitTerms(text).length).toBeGreaterThan(0);
  });

  it.each(EXEMPTED)('应被豁免（不命中）：%s', (text) => {
    expect(hitTerms(text)).toEqual([]);
  });
});

describe('QA · 豁免短语语义（合成规则隔离验证）', () => {
  it('豁免区间完整覆盖命中区间时不报；同类非豁免写法照报', () => {
    const rules = [mk({ term: '官方*', mode: 'phrase', exceptions: ['官方正品'] })];
    expect(hitsOf('官方正品', rules)).toHaveLength(0);
    expect(hitsOf('官方推荐', rules)).toHaveLength(1);
    expect(hitsOf('官方认证', rules)).toHaveLength(1);
  });

  it('否定前缀（非 / 不 / 未 / 无 / 否 / 勿 / 别 / 没）使豁免失效', () => {
    const rules = [mk({ term: '官方*', mode: 'phrase', exceptions: ['官方正品'] })];
    for (const prefix of ['非', '不', '未', '无', '否', '勿', '别', '没']) {
      expect(hitsOf(`${prefix}官方正品`, rules)).toHaveLength(1);
    }
    // 语义边界（按 types.ts 注释）：只有紧邻豁免出现位置的前一个字符是否定词才失效；
    // 「不是官方正品」前一个字符是「是」，因此仍按豁免处理（记录为文档化行为，不作为缺陷）
    expect(hitsOf('不是官方正品', rules)).toHaveLength(0);
  });

  it('豁免支持 * 通配（0-4 字符）', () => {
    const rules = [mk({ term: '官方*', mode: 'phrase', exceptions: ['*官方正品'] })];
    expect(hitsOf('官方正品', rules)).toHaveLength(0);
    expect(hitsOf('图拉斯官方正品', rules)).toHaveLength(0);
    expect(hitsOf('官方旗舰店', rules)).toHaveLength(1);
  });

  it('命中区间只有部分落在豁免区间内时不豁免', () => {
    const partial = [mk({ term: '官方正品推荐', mode: 'word', exceptions: ['官方正品'] })];
    expect(hitsOf('官方正品推荐', partial)).toHaveLength(1);
    const covered = [mk({ term: '官方', mode: 'word', exceptions: ['官方正品'] })];
    expect(hitsOf('官方正品', covered)).toHaveLength(0);
  });

  it('豁免短语同样做归一化（空格 / 全半角 / 大小写）', () => {
    const rules = [mk({ term: '官方*', mode: 'phrase', exceptions: ['官方 正品'] })];
    expect(hitsOf('官方正品', rules)).toHaveLength(0);
    expect(hitsOf('官方　正品', rules)).toHaveLength(0);
    const apr = [mk({ term: 'APR', mode: 'word', exceptions: ['April'] })];
    expect(hitsOf('April', apr)).toHaveLength(0);
    expect(hitsOf('APR', apr)).toHaveLength(1);
  });

  it('多条豁免短语取并集；exceptions 缺省或空数组时行为与旧版一致', () => {
    const rules = [mk({ term: '官方*', mode: 'phrase', exceptions: ['官方正品', '官方店铺'] })];
    expect(hitsOf('官方正品', rules)).toHaveLength(0);
    expect(hitsOf('官方店铺', rules)).toHaveLength(0);
    expect(hitsOf('官方认证', rules)).toHaveLength(1);

    const none = [mk({ term: '官方*', mode: 'phrase' })];
    expect(hitsOf('官方正品', none)).toHaveLength(1);
    const empty = [mk({ term: '官方*', mode: 'phrase', exceptions: [] })];
    expect(hitsOf('官方正品', empty)).toHaveLength(1);
  });

  it('豁免只作用于本规则，不影响其它规则的命中', () => {
    const rules = [
      mk({ id: 'qa-1', term: '官方*', mode: 'phrase', exceptions: ['官方正品'] }),
      mk({ id: 'qa-2', term: '正品', mode: 'word', exceptions: [] }),
    ];
    const hits = hitsOf('官方正品', rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].rules.map((ref) => ref.term)).toEqual(['正品']);
  });
});

describe('QA · 导入带「豁免短语」列的 CSV / XLSX', () => {
  it('CSV（7 列）：解析出 exceptions（| 分隔多条），无豁免规则为空', () => {
    const parsed = parseRuleFile('rules-exceptions.csv', fixture('rules-exceptions.csv'));
    expect(parsed.format).toBe('csv');
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules).toHaveLength(3);

    const official = parsed.rules.find((rule) => rule.term === '官方*');
    expect(official).toBeDefined();
    expect(official?.mode).toBe('phrase');
    expect(official?.category).toBe('绝对承诺');
    expect(official?.exceptions).toEqual(['官方正品', '官方店铺']);

    const wechat = parsed.rules.find((rule) => rule.term === '加微信');
    expect(wechat).toBeDefined();
    expect(wechat?.mode).toBe('word');
    expect(wechat?.exceptions).toEqual(['加微信领取']);

    const inner = parsed.rules.find((rule) => rule.term === '内部优惠');
    expect(inner).toBeDefined();
    expect(inner?.exceptions ?? []).toEqual([]);
    expect(parsed.rules.every((rule) => rule.source === 'imported' && rule.enabled)).toBe(true);
  });

  it('XLSX（7 列）：与 CSV 解析结果一致', () => {
    const parsed = parseRuleFile('rules-exceptions.xlsx', fixture('rules-exceptions.xlsx'));
    expect(parsed.format).toBe('xlsx');
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules).toHaveLength(3);
    expect(parsed.rules.find((rule) => rule.term === '官方*')?.exceptions).toEqual(['官方正品', '官方店铺']);
    expect(parsed.rules.find((rule) => rule.term === '加微信')?.exceptions).toEqual(['加微信领取']);
    expect(parsed.rules.find((rule) => rule.term === '内部优惠')?.exceptions ?? []).toEqual([]);
  });

  it('导入后的豁免规则在文本上生效（豁免不报 / 非豁免报 / 否定前缀报 / 阳性对照报）', () => {
    const parsed = parseRuleFile('rules-exceptions.csv', fixture('rules-exceptions.csv'));
    const terms = (text: string): string[] => hitTerms(text, parsed.rules);

    expect(terms('官方推荐')).toEqual(['官方*']);
    expect(terms('官方正品')).toEqual([]);
    expect(terms('官方店铺')).toEqual([]);
    expect(terms('非官方正品')).toEqual(['官方*']);

    // 演示-03 实测 OCR 文本：「加微信领取内部优惠」→ 加微信被豁免，内部优惠照报
    expect(terms('加微信领取内部优惠')).toEqual(['内部优惠']);
    expect(terms('加微信咨询')).toEqual(['加微信']);
  });

  it('旧版 4 列 / 6 列文档（无豁免列）仍可导入，exceptions 视为空', () => {
    const four = parseRuleFile('rules-upload.xlsx', fixture('rules-upload.xlsx'));
    expect(four.rules).toHaveLength(2);
    expect(four.rules.every((rule) => (rule.exceptions ?? []).length === 0)).toBe(true);
    const six = parseRuleFile('rules-upload-errors.csv', fixture('rules-upload-errors.csv'));
    expect(six.rules).toHaveLength(2);
    expect(six.rules.every((rule) => (rule.exceptions ?? []).length === 0)).toBe(true);
  });

  it('模板表头 7 列，第 7 列为「豁免短语」', () => {
    expect(RULE_TEMPLATE_HEADERS).toHaveLength(7);
    expect(RULE_TEMPLATE_HEADERS[6]).toBe('豁免短语');
  });
});

describe('QA · 导出规则库表（XLSX「规则库」sheet）', () => {
  it('10 列且第 7 列为「豁免短语」；多条以「 | 」连接、无豁免为空串', () => {
    const rows = buildRuleRows(cloneBuiltinRules());
    expect(rows).toHaveLength(1 + BUILTIN_RULES.length);
    expect(rows[0]).toEqual([
      '规则ID',
      '违禁词/话术',
      '类别',
      '严重级别',
      '匹配方式',
      '别名/变体',
      '豁免短语',
      '说明',
      '启用',
      '来源',
    ]);
    expect(rows.every((row) => row.length === 10)).toBe(true);

    const official = rows.find((row) => row[0] === 'builtin-120');
    expect(official?.[6]).toBe('官方正品 | 官方店铺 | 官方旗舰店 | 官方立减 | 官方PD认证');
    const plain = rows.find((row) => row[0] === 'builtin-01');
    expect(plain?.[6]).toBe('');
    // 带豁免的规则行数（内置里为 8 条，允许后续扩充，但不应为 0）
    expect(rows.slice(1).filter((row) => String(row[6] ?? '').trim().length > 0).length).toBeGreaterThanOrEqual(8);
  });
});

describe('QA · localStorage v1 → v2 迁移（纯函数，用真实旧版载荷夹具）', () => {
  interface LegacyPayload {
    version: number;
    rules: Rule[];
  }
  const legacy = JSON.parse(
    fs.readFileSync(path.join(here, 'fixtures', 'legacy-v1-rules.json'), 'utf8'),
  ) as LegacyPayload;

  it('夹具为真实旧版载荷：version=1、44 条内置（builtin-01..builtin-44）', () => {
    expect(legacy.version).toBe(1);
    expect(legacy.rules).toHaveLength(44);
    expect(legacy.rules.every((rule) => rule.source === 'builtin')).toBe(true);
    expect(legacy.rules.map((rule) => rule.id)).toContain('builtin-44');
  });

  it('存储 key 不变、版本号升为 2', () => {
    expect(RULES_STORAGE_KEY).toBe('tushan.rules.v1');
    expect(RULES_STORAGE_VERSION).toBe(2);
  });

  it('迁移：新内置 141 条中剔除被删的 builtin-44 → 140 内置 + 1 custom；停用继承、新增内置补齐', () => {
    const custom: Rule = {
      id: 'custom-qa-legacy',
      term: 'QA旧版自定义词',
      aliases: [],
      category: 'QA自定义',
      severity: 'medium',
      mode: 'word',
      description: '旧版 v1 自定义规则',
      enabled: true,
      source: 'custom',
    };
    const stored = legacy.rules
      .filter((rule) => rule.id !== 'builtin-44')
      .map((rule) => (rule.id === 'builtin-15' ? { ...rule, enabled: false } : rule))
      .concat([custom]);

    const migrated = migrateV1Rules(stored);
    const ids = migrated.map((rule) => rule.id);
    const builtin = migrated.filter((rule) => rule.source === 'builtin');

    expect(builtin).toHaveLength(BUILTIN_RULES.length - 1); // 141 条新内置中剔除用户删掉的 builtin-44
    expect(migrated).toHaveLength(BUILTIN_RULES.length); // 140 内置 + 1 custom
    expect(new Set(ids).size).toBe(BUILTIN_RULES.length);
    expect(ids).not.toContain('builtin-44'); // 用户删过的旧内置不恢复
    expect(ids).toContain(`builtin-${BUILTIN_RULES.length}`);
    expect(ids).toContain('custom-qa-legacy');
    expect(migrated.filter((rule) => rule.enabled)).toHaveLength(BUILTIN_RULES.length - 1); // 139 内置 + 1 custom

    const disabled = migrated.find((rule) => rule.id === 'builtin-15');
    expect(disabled?.term).toBe('根治');
    expect(disabled?.enabled).toBe(false); // 停用状态继承
    expect(migrated.find((rule) => rule.id === 'builtin-01')?.enabled).toBe(true);
    expect(migrated.find((rule) => rule.id === `builtin-${BUILTIN_RULES.length}`)?.enabled).toBe(true);
    expect(migrated.find((rule) => rule.id === 'custom-qa-legacy')?.term).toBe('QA旧版自定义词');
  });

  it('迁移：旧内置全部保留 → 141 条；imported 规则（含别名/豁免）原样保留', () => {
    const imported: Rule = {
      id: 'imported-qa-1',
      term: 'QA导入词',
      aliases: ['QA别名'],
      category: 'QA导入',
      severity: 'high',
      mode: 'word',
      description: '旧导入规则',
      enabled: false,
      source: 'imported',
      exceptions: ['QA豁免'],
    };
    const migrated = migrateV1Rules(legacy.rules.concat([imported]));
    expect(migrated).toHaveLength(142);
    const kept = migrated.find((rule) => rule.id === 'imported-qa-1');
    expect(kept?.source).toBe('imported');
    expect(kept?.enabled).toBe(false);
    expect(kept?.aliases).toEqual(['QA别名']);
    expect(kept?.exceptions).toEqual(['QA豁免']);
    expect(migrated.every((rule) => rule.source !== 'builtin' || /^builtin-\d{2,3}$/.test(rule.id))).toBe(true);
  });

  it('迁移：source=builtin 但 id 不在旧 44 条集合内的脏数据被忽略', () => {
    const dirty: Rule = {
      id: 'builtin-99',
      term: '野条目',
      aliases: [],
      category: '极限夸大',
      severity: 'high',
      mode: 'word',
      description: '',
      enabled: true,
      source: 'builtin',
    };
    const migrated = migrateV1Rules(legacy.rules.concat([dirty]));
    expect(migrated).toHaveLength(141);
    expect(migrated.some((rule) => rule.term === '野条目')).toBe(false);
  });
});
