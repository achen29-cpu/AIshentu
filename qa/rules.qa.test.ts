/**
 * QA 独立规则解析验证：直接用自造夹具（qa/fixtures）验证 parseRuleFile 行为，
 * 并验证导入后的规则能在「演示图4 纯棉T恤」文案上真实命中。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseRuleFile, buildRuleTemplateCsv, RULE_TEMPLATE_HEADERS, RULE_TEMPLATE_ROWS } from '../src/lib/rules';
import { buildDocFromText, matchRules } from '../src/lib/matcher';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): ArrayBuffer => {
  const buf = fs.readFileSync(path.join(here, 'fixtures', name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
};

// 与 demoImages.ts 中「演示-04-纯棉T恤.png」绘制文案一致（换行 → 归一化后无空白）
const DEMO4_TEXT = '纯棉T恤 舒适透气\n亲肤面料 柔软耐穿\n不起球 不变形 不缩水\n基础款\n¥79';

describe('QA · XLSX 规则文档（中文表头 + * 通配话术）', () => {
  it('解析 2 条规则：精确词 与 自动推断的 phrase', () => {
    const parsed = parseRuleFile('rules-upload.xlsx', fixture('rules-upload.xlsx'));
    expect(parsed.format).toBe('xlsx');
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.totalRows).toBe(2);

    const [exact, phrase] = parsed.rules;
    expect(exact.term).toBe('纯棉T恤');
    expect(exact.mode).toBe('word');
    expect(exact.severity).toBe('high');
    expect(exact.category).toBe('QA自定义-服饰');
    expect(exact.enabled).toBe(true);
    expect(exact.source).toBe('imported');

    expect(phrase.term).toBe('纯棉*舒适');
    expect(phrase.mode).toBe('phrase');
    expect(phrase.severity).toBe('medium');
  });

  it('导入后的规则在演示图4 文案上真实命中（位置重叠的 2 条规则合并为 1 处，保留全部关联规则）', () => {
    const parsed = parseRuleFile('rules-upload.xlsx', fixture('rules-upload.xlsx'));
    const hits = matchRules(buildDocFromText(DEMO4_TEXT), parsed.rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].normalizedText).toBe('纯棉t恤舒适');
    expect(hits[0].severity).toBe('high');
    expect(hits[0].certainty).toBe('exact');
    expect(hits[0].rules.map((r) => r.term).sort()).toEqual(['纯棉*舒适', '纯棉T恤']);
    expect(hits[0].ruleIds).toHaveLength(2);
  });
});

describe('QA · TXT 规则文档（词|类别|级别|说明 + 正则 + 注释行）', () => {
  it('注释行与空行被忽略，解析出精确词与正则各 1 条', () => {
    const parsed = parseRuleFile('rules-upload.txt', fixture('rules-upload.txt'));
    expect(parsed.format).toBe('txt');
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.totalRows).toBe(2);

    const word = parsed.rules.find((r) => r.term === '亲肤面料');
    expect(word).toBeDefined();
    expect(word?.mode).toBe('word');
    expect(word?.severity).toBe('medium');
    expect(word?.category).toBe('QA自定义-面料');
    expect(word?.description).toContain('演示图4');

    const regex = parsed.rules.find((r) => r.term.startsWith('/'));
    expect(regex).toBeDefined();
    expect(regex?.mode).toBe('regex');
    expect(regex?.severity).toBe('high');
  });

  it('TXT 导入规则在演示图4 文案上命中 2 处（精确词 + 正则）', () => {
    const parsed = parseRuleFile('rules-upload.txt', fixture('rules-upload.txt'));
    const hits = matchRules(buildDocFromText(DEMO4_TEXT), parsed.rules);
    expect(hits).toHaveLength(2);
    expect(hits.some((h) => h.matchedText === '亲肤面料')).toBe(true);
    expect(hits.some((h) => h.normalizedText === '不起球')).toBe(true);
  });
});

describe('QA · 含错误行 CSV（健壮性）', () => {
  it('正常行可导入，缺词行 / 非法正则行进错误列表且带行号，空行被忽略', () => {
    const parsed = parseRuleFile('rules-upload-errors.csv', fixture('rules-upload-errors.csv'));
    expect(parsed.format).toBe('csv');
    expect(parsed.encoding).toBe('utf-8');
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.totalRows).toBe(4);

    expect(parsed.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(parsed.errors[0].message).toContain('缺少违禁词');
    expect(parsed.errors[1].message).toContain('正则表达式无效');

    const terms = parsed.rules.map((r) => r.term);
    expect(terms).toContain('QA正常词');
    // 引号内逗号与转义引号需正确解析
    expect(terms).toContain('QA带引号,逗号词');
    const quoted = parsed.rules.find((r) => r.term === 'QA带引号,逗号词');
    expect(quoted?.description).toContain('逗号与"引号"');
    expect(quoted?.severity).toBe('medium');
  });
});

describe('QA · 异常输入与模板', () => {
  it('不支持的扩展名 / 空文件 抛出中文错误', () => {
    expect(() => parseRuleFile('rules.pdf', fixture('rules-upload.txt'))).toThrow(/不支持的文件格式/);
    expect(() => parseRuleFile('empty.csv', new ArrayBuffer(0))).toThrow(/文件内容为空/);
  });

  it('规则模板 CSV：BOM + 7 列表头（第 7 列「豁免短语」）+ 示例行', () => {
    const csv = buildRuleTemplateCsv();
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.replace(/^\uFEFF/, '').trim().split(/\r\n/);
    expect(lines).toHaveLength(1 + RULE_TEMPLATE_ROWS.length);
    expect(RULE_TEMPLATE_HEADERS).toEqual(['违禁词/话术', '类别', '严重级别', '匹配方式', '别名/变体', '说明', '豁免短语']);
    expect(lines[0]).toBe(RULE_TEMPLATE_HEADERS.join(','));
    // 每条示例行都应填满 7 列（最后一列允许为空串）
    expect(RULE_TEMPLATE_ROWS.every((row) => row.length === RULE_TEMPLATE_HEADERS.length)).toBe(true);
  });
});
