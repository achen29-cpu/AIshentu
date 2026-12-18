import { describe, expect, it } from 'vitest';
import { csvEscape, toCsvText } from '../utils';

describe('csvEscape 公式注入防护', () => {
  it('以 = + - @ 开头的字符串前置单引号', () => {
    expect(csvEscape('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvEscape('+1+1')).toBe("'+1+1");
    expect(csvEscape('-1+1')).toBe("'-1+1");
    expect(csvEscape('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('以 Tab / CR 开头的字符串同样前置单引号', () => {
    expect(csvEscape('\t=1+1')).toBe("'\t=1+1");
    expect(csvEscape('\r=1+1')).toBe('"\'\r=1+1"');
  });

  it('前置空格后再接公式字符也会被中和', () => {
    // 前置单引号后不再以空白开头，因此无需再加引号包裹
    expect(csvEscape('  =cmd|calc')).toBe("'  =cmd|calc");
  });

  it('数值类型直接输出数字，不加引号也不加前缀', () => {
    expect(csvEscape(-5)).toBe('-5');
    expect(csvEscape(0)).toBe('0');
    expect(csvEscape(12.5)).toBe('12.5');
    expect(csvEscape(-0.25)).toBe('-0.25');
  });

  it('普通字符串保持原有转义规则', () => {
    expect(csvEscape('全网最低价')).toBe('全网最低价');
    expect(csvEscape('含,逗号')).toBe('"含,逗号"');
    expect(csvEscape('含"引号"')).toBe('"含""引号"""');
    expect(csvEscape('第一行\n第二行')).toBe('"第一行\n第二行"');
    expect(csvEscape(' 首尾空白 ')).toBe('" 首尾空白 "');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
    expect(csvEscape(NaN)).toBe('');
  });

  it('注入字符与逗号同时出现时：先加单引号再整体加引号', () => {
    expect(csvEscape('=HYPERLINK("http://x","点我")')).toBe('"\'=HYPERLINK(""http://x"",""点我"")"');
  });

  it('toCsvText：数字列保持数字，危险字符串被中和', () => {
    const text = toCsvText([
      ['规则词', 'x', '说明'],
      ['=cmd', 91, '-危险'],
    ]);
    const lines = text.split('\r\n');
    expect(lines[0]).toBe('规则词,x,说明');
    expect(lines[1]).toBe("'=cmd,91,'-危险");
  });
});
