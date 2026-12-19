import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  buildRuleTemplateCsv,
  cloneBuiltinRules,
  decodeTextBytes,
  detectDelimiter,
  parseDelimited,
  parseMode,
  parseSeverity,
  BUILTIN_RULES,
  RULE_TEMPLATE_HEADERS,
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

describe('内置规则库', () => {
  it('至少 25 条，覆盖各类别，字段完整', () => {
    expect(BUILTIN_RULES.length).toBeGreaterThanOrEqual(25);
    const categories = new Set(BUILTIN_RULES.map((r) => r.category));
    for (const required of ['极限夸大', '医疗功效', '虚假承诺', '诱导交易', '低俗敏感', '联系方式']) {
      expect(categories.has(required)).toBe(true);
    }
    for (const rule of BUILTIN_RULES) {
      expect(rule.term.length).toBeGreaterThan(0);
      expect(rule.description.length).toBeGreaterThan(0);
      expect(['high', 'medium', 'low']).toContain(rule.severity);
      expect(['word', 'phrase', 'regex']).toContain(rule.mode);
      expect(rule.enabled).toBe(true);
      expect(rule.source).toBe('builtin');
    }
    // 覆盖需求中列举的关键词
    const terms = BUILTIN_RULES.map((r) => r.term);
    for (const term of ['最便宜', '顶级', '国家级', '100%', '绝对', '根治', '治愈', '抗癌', '降血压', '消炎', '无副作用', '无效退款', '永不反弹', '立马见效', '加V', '私下交易', '全网最*', '加*微信']) {
      expect(terms).toContain(term);
    }
  });

  it('cloneBuiltinRules 返回深拷贝', () => {
    const copy = cloneBuiltinRules();
    copy[0].aliases.push('x');
    copy[0].enabled = false;
    expect(BUILTIN_RULES[0].aliases).not.toContain('x');
    expect(BUILTIN_RULES[0].enabled).toBe(true);
  });
});

describe('文本解码与 CSV 解析', () => {
  it('UTF-8 BOM 可正常解码', () => {
    const bytes = new TextEncoder().encode('\uFEFF违禁词,类别\n最便宜,极限夸大');
    const decoded = decodeTextBytes(bytes);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.text.replace(/^\uFEFF/, '')).toContain('最便宜');
  });

  it('非法 UTF-8 时回退 GBK', () => {
    const gbk = new Uint8Array([0xd7, 0xee, 0xb1, 0xe3, 0xd2, 0xcb]);
    const decoded = decodeTextBytes(gbk);
    expect(decoded.encoding).toBe('gbk');
    expect(decoded.text).toBe('最便宜');
  });

  it('parseDelimited 支持引号、逗号与换行', () => {
    const rows = parseDelimited('词,说明\n"最便宜","含,逗号"\n"带""引号""",x', ',');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual(['最便宜', '含,逗号']);
    expect(rows[2]).toEqual(['带"引号"', 'x']);
  });

  it('detectDelimiter 识别分号与制表符', () => {
    expect(detectDelimiter('词;类别;级别\n最便宜;极限夸大;高')).toBe(';');
    expect(detectDelimiter('词\t类别\n最便宜\t极限夸大')).toBe('\t');
    expect(detectDelimiter('词,类别\n最便宜,极限夸大')).toBe(',');
  });
});

describe('字段解析', () => {
  it('parseSeverity 支持中英文与数字', () => {
    expect(parseSeverity('高')).toBe('high');
    expect(parseSeverity('严重')).toBe('high');
    expect(parseSeverity('High')).toBe('high');
    expect(parseSeverity('中')).toBe('medium');
    expect(parseSeverity('medium')).toBe('medium');
    expect(parseSeverity('低')).toBe('low');
    expect(parseSeverity('low')).toBe('low');
    expect(parseSeverity('')).toBe('medium');
    expect(parseSeverity('未知值', 'low')).toBe('low');
  });

  it('parseMode 支持显式指定与自动推断', () => {
    expect(parseMode('正则', 'abc')).toBe('regex');
    expect(parseMode('话术', '加微信')).toBe('phrase');
    expect(parseMode('词', '加微信')).toBe('word');
    expect(parseMode('', '/1[3-9]\\d{9}/g')).toBe('regex');
    expect(parseMode('', '最*便宜')).toBe('phrase');
    expect(parseMode('', '最便宜')).toBe('word');
  });
});

describe('parseRuleFile - TXT', () => {
  it('带表头 + 竖线分隔', () => {
    const text = '违禁词|类别|级别|说明\n全网最低|极限夸大|高|绝对化用语\n加微信|诱导交易|高|引导私下交易\n';
    const parsed = parseRuleFile('rules.txt', toBuffer(text));
    expect(parsed.format).toBe('txt');
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules[0]).toMatchObject({
      term: '全网最低',
      category: '极限夸大',
      severity: 'high',
      description: '绝对化用语',
      mode: 'word',
      enabled: true,
      source: 'imported',
    });
    expect(parsed.rules[1].term).toBe('加微信');
  });

  it('无表头纯文本：每行一条，使用默认值', () => {
    const parsed = parseRuleFile('plain.txt', toBuffer('# 注释\n最便宜\n\n根治\n无效退款\n'));
    expect(parsed.rules).toHaveLength(3);
    expect(parsed.rules[0]).toMatchObject({ term: '最便宜', category: '未分类', severity: 'medium', mode: 'word' });
    expect(parsed.rules[1].term).toBe('根治');
    expect(parsed.totalRows).toBe(3);
  });

  it('无表头 词|类别|级别|说明 四列', () => {
    const parsed = parseRuleFile('four.txt', toBuffer('最便宜|极限夸大|高|绝对化用语\n'));
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0]).toMatchObject({
      term: '最便宜',
      category: '极限夸大',
      severity: 'high',
      description: '绝对化用语',
    });
  });

  it('无效正则行进入错误列表但不阻断其他行', () => {
    const text = '违禁词|类别|级别|匹配方式|说明\n([a-z|正则|高|正则|非法\n根治|医疗功效|高|词|正常\n';
    const parsed = parseRuleFile('bad.txt', toBuffer(text));
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0].term).toBe('根治');
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].message).toContain('正则');
  });
});

describe('parseRuleFile - CSV', () => {
  it('带表头（关键词/分类/严重级别/匹配方式/别名/备注）', () => {
    const csv = [
      '关键词,分类,严重级别,匹配方式,别名,备注',
      '加*微信,诱导交易,高,话术,加我微信|加V,引导加微信',
      '1[3-9]\\d{9},联系方式,高,正则,,手机号',
      '根治,医疗功效,高,词,彻底根治,医疗功效断言',
    ].join('\n');
    const parsed = parseRuleFile('rules.csv', toBuffer(csv));
    expect(parsed.rules).toHaveLength(3);
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules[0]).toMatchObject({ term: '加*微信', category: '诱导交易', severity: 'high', mode: 'phrase' });
    expect(parsed.rules[0].aliases).toEqual(['加我微信', '加V']);
    expect(parsed.rules[1].mode).toBe('regex');
    expect(parsed.rules[2].aliases).toEqual(['彻底根治']);
  });

  it('无表头时按 [词, 类别, 级别, 说明] 兜底', () => {
    const parsed = parseRuleFile('noheader.csv', toBuffer('最便宜,极限夸大,高,绝对化用语\n顶级,极限夸大,中,等级用语\n'));
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.rules[0]).toMatchObject({ term: '最便宜', category: '极限夸大', severity: 'high', description: '绝对化用语' });
    expect(parsed.rules[1].severity).toBe('medium');
  });

  it('列缺失时使用默认类别与级别', () => {
    const parsed = parseRuleFile('partial.csv', toBuffer('违禁词,类别\n根治,医疗功效\n'));
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0]).toMatchObject({ term: '根治', category: '医疗功效', severity: 'medium', mode: 'word' });
  });

  it('表头缺少违禁词列时给出错误且不导入', () => {
    const parsed = parseRuleFile('wrong.csv', toBuffer('类别,级别\n极限夸大,高\n'));
    expect(parsed.rules).toHaveLength(0);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].message).toContain('违禁词');
  });

  it('缺少违禁词的行记录错误行号', () => {
    const parsed = parseRuleFile('emptyterm.csv', toBuffer('违禁词,类别,级别\n最便宜,极限夸大,高\n,极限夸大,高\n根治,医疗功效,高\n'));
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].row).toBe(3);
  });
});

describe('parseRuleFile - XLSX', () => {
  it('解析 Excel 规则表', () => {
    const buffer = xlsxBuffer([
      ['违禁词', '类别', '级别', '别名', '匹配方式', '说明'],
      ['无效退款', '虚假承诺', '高', '无效退全款', '词', '效果承诺'],
      ['加*微信', '诱导交易', '高', '', '话术', '引导加微信'],
      ['1[3-9]\\d{9}', '联系方式', '中', '', '正则', '手机号'],
    ]);
    const parsed = parseRuleFile('rules.xlsx', buffer);
    expect(parsed.format).toBe('xlsx');
    expect(parsed.rules).toHaveLength(3);
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules[0]).toMatchObject({ term: '无效退款', category: '虚假承诺', severity: 'high', mode: 'word' });
    expect(parsed.rules[0].aliases).toEqual(['无效退全款']);
    expect(parsed.rules[1].mode).toBe('phrase');
    expect(parsed.rules[2].mode).toBe('regex');
    expect(parsed.rules[2].severity).toBe('medium');
  });

  it('不支持的格式抛出明确错误', () => {
    expect(() => parseRuleFile('rules.pdf', toBuffer('abc'))).toThrow('不支持的文件格式');
  });
});

describe('规则模板', () => {
  it('模板 CSV 可被自身解析器无损解析（7 列，含豁免短语）', () => {
    const csv = buildRuleTemplateCsv();
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const parsed = parseRuleFile('template.csv', toBuffer(csv));
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.rules).toHaveLength(7);
    expect(parsed.rules[0].term).toBe('全网最低');
    expect(parsed.rules[1]).toMatchObject({ term: '最*便宜', mode: 'phrase' });
    expect(parsed.rules[3]).toMatchObject({ term: '1[3-9]\\d{9}', mode: 'regex' });
    expect(parsed.rules[0].exceptions).toEqual([]);
    expect(parsed.rules[6].term).toBe('官方');
    expect(parsed.rules[6].exceptions).toEqual([
      '官方正品',
      '官方店铺',
      '官方旗舰店',
      '官方立减',
      '官方PD认证',
    ]);
    expect(RULE_TEMPLATE_HEADERS).toHaveLength(7);
    expect(RULE_TEMPLATE_HEADERS[0]).toBe('违禁词/话术');
    expect(RULE_TEMPLATE_HEADERS[6]).toBe('豁免短语');
  });
});
