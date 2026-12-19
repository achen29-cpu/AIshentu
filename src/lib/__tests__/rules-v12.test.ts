import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import type { Rule } from '../types';
import {
  BUILTIN_LIBRARY_LABEL,
  BUILTIN_LIBRARY_SOURCES,
  BUILTIN_RULES,
  RULE_CATEGORIES,
  RULE_TEMPLATE_HEADERS,
  RULE_TEMPLATE_ROWS,
  cloneBuiltinRules,
} from '../rules';
import { parseRuleFile } from '../ruleFiles';

function toBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function xlsxBuffer(rows: string[][]): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '规则');
  return XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
}

function byId(id: string): Rule {
  const rule = BUILTIN_RULES.find((item) => item.id === id);
  if (!rule) throw new Error(`内置规则不存在：${id}`);
  return rule;
}

describe('内置规则库 V1.2 结构', () => {
  it('共 141 条，编号 builtin-01 .. builtin-141 连续且唯一', () => {
    expect(BUILTIN_RULES).toHaveLength(141);
    const ids = BUILTIN_RULES.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(141);
    const expected = Array.from({ length: 141 }, (_, i) => `builtin-${String(i + 1).padStart(2, '0')}`);
    expect(ids).toEqual(expected);
  });

  it('覆盖 14 个类别，与 RULE_CATEGORIES 完全一致且顺序固定', () => {
    expect(RULE_CATEGORIES).toHaveLength(14);
    expect(RULE_CATEGORIES).toEqual([
      '极限夸大',
      '绝对承诺',
      '产品功效',
      '数据举证',
      '比较贬低',
      '资质荣誉',
      '品牌混淆',
      '新国标专项',
      '促销合规',
      '医疗功效',
      '虚假承诺',
      '诱导交易',
      '低俗敏感',
      '联系方式',
    ]);
    const used = new Set(BUILTIN_RULES.map((rule) => rule.category));
    expect(used.size).toBe(14);
    for (const category of RULE_CATEGORIES) {
      expect(used.has(category)).toBe(true);
    }
    // 每个类别至少 2 条
    for (const category of RULE_CATEGORIES) {
      expect(BUILTIN_RULES.filter((rule) => rule.category === category).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('每条规则字段完整，exceptions 若存在则为去重后的非空字符串数组', () => {
    for (const rule of BUILTIN_RULES) {
      expect(rule.term.length).toBeGreaterThan(0);
      expect(rule.description.length).toBeGreaterThan(0);
      expect(['high', 'medium', 'low']).toContain(rule.severity);
      expect(['word', 'phrase', 'regex']).toContain(rule.mode);
      expect(rule.enabled).toBe(true);
      expect(rule.source).toBe('builtin');
      if (rule.exceptions === undefined) continue;
      expect(Array.isArray(rule.exceptions)).toBe(true);
      expect(rule.exceptions.length).toBeGreaterThan(0);
      for (const exception of rule.exceptions) {
        expect(typeof exception).toBe('string');
        expect(exception.trim()).toBe(exception);
        expect(exception.length).toBeGreaterThan(0);
      }
      expect(new Set(rule.exceptions).size).toBe(rule.exceptions.length);
    }
  });

  it('45-141 的说明均以「依据【…】」标注口径来源', () => {
    const added = BUILTIN_RULES.filter((rule) => Number(rule.id.replace('builtin-', '')) >= 45);
    expect(added).toHaveLength(97);
    for (const rule of added) {
      expect(rule.description).toMatch(/^依据【(严格执行|争议|同频 2026-12-10)·[^】]+】/);
    }
  });

  it('01-44 初版内置规则语义保持不变', () => {
    expect(byId('builtin-01')).toMatchObject({ term: '最便宜', category: '极限夸大', severity: 'high', mode: 'word' });
    expect(byId('builtin-06')).toMatchObject({ term: '顶级', aliases: ['顶尖'] });
    expect(byId('builtin-15')).toMatchObject({ term: '根治', category: '医疗功效' });
    expect(byId('builtin-30')).toMatchObject({ term: '加*微信', mode: 'phrase' });
    expect(byId('builtin-41')).toMatchObject({ term: '1[3-9]\\d{9}', mode: 'regex' });
    expect(byId('builtin-44')).toMatchObject({ term: '(https?://|www\\.)[a-z0-9.-]+', category: '联系方式' });
  });

  it('新增规则的 term / mode / severity 与清单一致（抽样）', () => {
    const cases: Array<[string, string, string, string, string]> = [
      ['builtin-45', '天花板', '极限夸大', 'high', 'word'],
      ['builtin-47', '极速', '极限夸大', 'medium', 'word'],
      ['builtin-54', '首选', '极限夸大', 'medium', 'word'],
      ['builtin-57', '(?<![a-z])top(?![a-z])', '极限夸大', 'high', 'regex'],
      ['builtin-58', '(?<![a-z])(top|no)1(?![a-z0-9])', '极限夸大', 'high', 'regex'],
      ['builtin-62', '0划痕', '极限夸大', 'high', 'word'],
      ['builtin-64', '0缝隙', '极限夸大', 'high', 'word'],
      ['builtin-67', '永不', '绝对承诺', 'high', 'word'],
      ['builtin-75', '任意*卡顿', '绝对承诺', 'high', 'phrase'],
      ['builtin-78', '边充*不发烫', '绝对承诺', 'high', 'phrase'],
      ['builtin-81', '冰感', '产品功效', 'high', 'word'],
      ['builtin-85', '不伤机', '产品功效', 'high', 'word'],
      ['builtin-91', '无感', '产品功效', 'medium', 'word'],
      ['builtin-95', 'AR增透', '产品功效', 'high', 'word'],
      ['builtin-97', '折叠*防摔', '产品功效', 'high', 'phrase'],
      ['builtin-103', '强过裸机', '比较贬低', 'high', 'word'],
      ['builtin-105', '远超*', '比较贬低', 'medium', 'phrase'],
      ['builtin-106', '缓解*电池健康衰减', '数据举证', 'medium', 'phrase'],
      ['builtin-108', '\\d+w反馈', '数据举证', 'medium', 'regex'],
      ['builtin-109', '(充电|可充)\\d+次', '数据举证', 'medium', 'regex'],
      ['builtin-110', '续航\\d+小时', '数据举证', 'medium', 'regex'],
      ['builtin-112', 'CCTV', '资质荣誉', 'high', 'word'],
      ['builtin-115', '(?<![a-z])apr(?![a-z])', '资质荣誉', 'high', 'regex'],
      ['builtin-120', '官方', '品牌混淆', 'medium', 'word'],
      ['builtin-129', '苹果PD认证', '品牌混淆', 'high', 'word'],
      ['builtin-130', '新国标', '新国标专项', 'high', 'word'],
      ['builtin-131', 'GB 47372', '新国标专项', 'high', 'word'],
      ['builtin-132', '限时(优惠|特惠|折扣|秒杀|抢购|赠送|立减|活动|福利|促销)', '促销合规', 'medium', 'regex'],
      ['builtin-134', '买即送', '促销合规', 'medium', 'word'],
      ['builtin-137', '运费险', '促销合规', 'low', 'word'],
      ['builtin-141', '次日达', '促销合规', 'medium', 'word'],
    ];
    for (const [id, term, category, severity, mode] of cases) {
      expect(byId(id)).toMatchObject({ term, category, severity, mode });
    }
  });

  it('别名与豁免短语与清单一致', () => {
    expect(byId('builtin-54').exceptions).toEqual(['图拉斯*首选']);
    expect(byId('builtin-62').aliases).toEqual(['无划痕']);
    expect(byId('builtin-64').aliases).toEqual(['无缝隙']);
    expect(byId('builtin-73').aliases).toEqual(['不粘指纹']);
    expect(byId('builtin-74').aliases).toEqual(['跌落无损']);
    expect(byId('builtin-84').aliases).toEqual(['不损伤电池', '不伤电池健康', '不损伤电池健康']);
    expect(byId('builtin-85').aliases).toEqual(['不伤手机']);
    expect(byId('builtin-87').aliases).toEqual(['不划伤手机']);
    expect(byId('builtin-91').exceptions).toEqual(['无感支架']);
    expect(byId('builtin-113').aliases).toEqual(['中央电视台']);
    expect(byId('builtin-114').aliases).toEqual(['弗若斯特沙利文']);
    expect(byId('builtin-120').exceptions).toEqual([
      '官方正品',
      '官方店铺',
      '官方旗舰店',
      '官方立减',
      '官方PD认证',
    ]);
    expect(byId('builtin-130').exceptions).toEqual(['满足新国标测试要求', '满足新国标测试要求电芯']);
    expect(byId('builtin-129').exceptions).toEqual(['官方PD认证']);
    expect(byId('builtin-134').aliases).toEqual(['下单即送', '购买即送']);
    expect(byId('builtin-136').aliases).toEqual(['保修', '延保']);
    expect(byId('builtin-139').aliases).toEqual(['价保']);
    // 无豁免的规则不写 exceptions 字段
    expect(byId('builtin-01').exceptions).toBeUndefined();
    expect(byId('builtin-141').exceptions).toBeUndefined();
  });

  it('cloneBuiltinRules 深拷贝 aliases 与 exceptions', () => {
    const copy = cloneBuiltinRules();
    const official = copy.find((rule) => rule.id === 'builtin-120');
    const first = copy.find((rule) => rule.id === 'builtin-54');
    expect(official?.exceptions).toEqual(byId('builtin-120').exceptions);
    official?.exceptions?.push('篡改');
    first?.exceptions?.push('篡改');
    expect(byId('builtin-120').exceptions).not.toContain('篡改');
    expect(byId('builtin-54').exceptions).not.toContain('篡改');
  });

  it('内置词库元信息：标签与三张来源子表', () => {
    expect(BUILTIN_LIBRARY_LABEL).toBe('监管风险--补充标准 V1.2（2026-12-10）');
    expect(BUILTIN_LIBRARY_LABEL).toContain('监管风险--补充标准 V1.2');
    expect(BUILTIN_LIBRARY_SOURCES).toHaveLength(3);
    expect(BUILTIN_LIBRARY_SOURCES.join('|')).toContain('严格执行');
    expect(BUILTIN_LIBRARY_SOURCES.join('|')).toContain('争议');
    expect(BUILTIN_LIBRARY_SOURCES.join('|')).toContain('同频');
  });
});

describe('规则模板与豁免列导入', () => {
  it('模板 7 列，第 7 列为「豁免短语」，数据行 7 条', () => {
    expect(RULE_TEMPLATE_HEADERS).toEqual([
      '违禁词/话术',
      '类别',
      '严重级别',
      '匹配方式',
      '别名/变体',
      '说明',
      '豁免短语',
    ]);
    expect(RULE_TEMPLATE_ROWS).toHaveLength(7);
    for (const row of RULE_TEMPLATE_ROWS) {
      expect(row).toHaveLength(7);
    }
    expect(RULE_TEMPLATE_ROWS[6][0]).toBe('官方');
    expect(RULE_TEMPLATE_ROWS[6][6]).toBe('官方正品|官方店铺|官方旗舰店|官方立减|官方PD认证');
  });

  it('CSV 表头「豁免短语」列解析为 exceptions（| 分隔）', () => {
    const csv = [
      '违禁词,类别,级别,匹配方式,说明,豁免短语',
      '官方,品牌混淆,中,词,官方授权表述,官方正品|官方店铺|官方旗舰店',
      '首选,极限夸大,中,词,排他推荐,图拉斯*首选',
      '冰感,产品功效,高,词,功效宣称,',
    ].join('\n');
    const parsed = parseRuleFile('exceptions.csv', toBuffer(csv));
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules).toHaveLength(3);
    expect(parsed.rules[0].exceptions).toEqual(['官方正品', '官方店铺', '官方旗舰店']);
    expect(parsed.rules[1].exceptions).toEqual(['图拉斯*首选']);
    expect(parsed.rules[2].exceptions).toEqual([]);
  });

  it('表头别名：豁免词 / 白名单 / 例外短语 / whitelist 均可识别', () => {
    const headers = ['违禁词', '类别', '级别', '豁免词', '白名单', '例外短语', 'whitelist'];
    for (const header of headers.slice(3)) {
      const csv = `违禁词,类别,级别,${header}\n官方,品牌混淆,中,官方正品|官方店铺\n`;
      const parsed = parseRuleFile('alias.csv', toBuffer(csv));
      expect(parsed.rules).toHaveLength(1);
      expect(parsed.rules[0].exceptions).toEqual(['官方正品', '官方店铺']);
    }
  });

  it('无表头 CSV 第 7 列兜底为豁免短语', () => {
    const csv = '官方,品牌混淆,中,官方授权表述,官方店铺,精确词,官方正品|官方店铺\n';
    const parsed = parseRuleFile('noheader7.csv', toBuffer(csv));
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0]).toMatchObject({ term: '官方', category: '品牌混淆', mode: 'word' });
    expect(parsed.rules[0].exceptions).toEqual(['官方正品', '官方店铺']);
  });

  it('XLSX 导入豁免短语列', () => {
    const buffer = xlsxBuffer([
      ['违禁词', '类别', '级别', '匹配方式', '别名', '说明', '豁免短语'],
      ['新国标', '新国标专项', '高', '词', '', '需与实际标准一致', '满足新国标测试要求|满足新国标测试要求电芯'],
    ]);
    const parsed = parseRuleFile('rules.xlsx', buffer);
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0].exceptions).toEqual(['满足新国标测试要求', '满足新国标测试要求电芯']);
  });

  it('TXT 带表头时识别「豁免短语」列', () => {
    const text = '违禁词|类别|级别|说明|豁免短语\n官方|品牌混淆|中|官方授权|官方正品、官方店铺\n';
    const parsed = parseRuleFile('rules.txt', toBuffer(text));
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0].exceptions).toEqual(['官方正品', '官方店铺']);
  });
});
