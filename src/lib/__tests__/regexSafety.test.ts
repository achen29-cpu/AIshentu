import { describe, expect, it } from 'vitest';
import { MAX_REGEX_LENGTH, checkRegexSafety, isRegexSafe } from '../regexSafety';
import { parseRuleFile } from '../ruleFiles';
import { buildDocFromText, matchRules } from '../matcher';
import type { Rule } from '../types';

function csvBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function makeRegexRule(term: string): Rule {
  return {
    id: `r-${term}`,
    term,
    aliases: [],
    category: '测试',
    severity: 'high',
    mode: 'regex',
    description: '',
    enabled: true,
    source: 'custom',
  };
}

describe('checkRegexSafety 回溯风险校验', () => {
  it('拒绝嵌套量词：组内量词 + 组外量词', () => {
    for (const pattern of ['(a+)+', '(.*)+', '(.+)*', '(a+|b)+', '(\\d+)+', '(a+)*$', '([a-z]+){2,}', '((a+))+']) {
      const result = checkRegexSafety(pattern);
      expect(result.safe, `应判定为危险：${pattern}`).toBe(false);
      expect(result.reason).toContain('回溯风险');
    }
  });

  it('拒绝超长正则（> 300 字符）', () => {
    const long = `a{1,3}${'b'.repeat(MAX_REGEX_LENGTH)}`;
    const result = checkRegexSafety(long);
    expect(result.safe).toBe(false);
    expect(result.reason).toContain('回溯风险');
    expect(result.reason).toContain(String(MAX_REGEX_LENGTH));
  });

  it('合法正则不受影响（内置规则 + 常见模式）', () => {
    const safePatterns = [
      '1[3-9]\\d{9}',
      '(微信|vx|wx|v信)[a-z0-9]{5,}',
      'qq\\d{5,}',
      '(https?://|www\\.)[a-z0-9.-]+',
      '(a|b)+',
      '^(abc)+$',
      '\\d{4}-\\d{2}-\\d{2}',
      '最[低廉价]',
      '(?:加|添加)[\\s\\S]{0,4}微信',
    ];
    for (const pattern of safePatterns) {
      expect(isRegexSafe(pattern), `应判定为安全：${pattern}`).toBe(true);
    }
  });

  it('长度恰好等于上限时仍视为安全', () => {
    const exact = 'a'.repeat(MAX_REGEX_LENGTH);
    expect(checkRegexSafety(exact).safe).toBe(true);
    expect(checkRegexSafety(`${exact}a`).safe).toBe(false);
  });
});

describe('危险正则的端到端防护', () => {
  it('matchRules 跳过危险正则：不命中、不卡死', () => {
    const start = Date.now();
    const hits = matchRules(buildDocFromText('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaab'), [
      makeRegexRule('(a+)+'),
    ]);
    expect(hits).toHaveLength(0);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('parseRuleFile：危险正则进入错误行并提示回溯风险，合法行照常导入', () => {
    const csv = [
      '违禁词/话术,类别,严重级别,匹配方式,说明',
      '(a+)+,测试,高,正则,嵌套量词',
      '(\\d+)+,测试,高,正则,嵌套量词',
      '1[3-9]\\d{9},联系方式,高,正则,合法手机号',
      '全网最*,极限夸大,高,话术通配,合法通配',
    ].join('\n');
    const parsed = parseRuleFile('rules.csv', csvBuffer(csv));
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors.map((e) => e.row)).toEqual([2, 3]);
    expect(parsed.errors.every((e) => e.message.includes('回溯风险'))).toBe(true);
    expect(parsed.errors[0].message).toContain('(a+)+');
    expect(parsed.rules.map((r) => r.term)).toEqual(['1[3-9]\\d{9}', '全网最*']);
  });

  it('parseRuleFile：超长正则同样进入错误行', () => {
    const longPattern = `x${'a'.repeat(MAX_REGEX_LENGTH + 10)}`;
    const csv = ['违禁词/话术,匹配方式', `${longPattern},正则`].join('\n');
    const parsed = parseRuleFile('long.csv', csvBuffer(csv));
    expect(parsed.rules).toHaveLength(0);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].message).toContain('回溯风险');
  });
});
