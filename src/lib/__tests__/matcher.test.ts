import { describe, expect, it } from 'vitest';
import {
  buildDocFromOcr,
  buildDocFromText,
  boundedLevenshtein,
  mapMatchToBBox,
  matchRules,
  normalizeText,
} from '../matcher';
import { deriveStatusFromAi } from '../audit';
import type { OcrLine, OcrResult, OcrWord, Rule } from '../types';

function makeRule(partial: Partial<Rule> & Pick<Rule, 'term'>): Rule {
  return {
    id: partial.id ?? `r-${partial.term}`,
    term: partial.term,
    aliases: partial.aliases ?? [],
    category: partial.category ?? '测试',
    severity: partial.severity ?? 'high',
    mode: partial.mode ?? 'word',
    description: partial.description ?? '',
    enabled: partial.enabled ?? true,
    source: partial.source ?? 'custom',
  };
}

interface OcrLineSpec {
  words: string[];
  text?: string;
  y: number;
  x?: number;
  conf?: number;
  wordConf?: number[];
}

/** 构造 OCR 结果：每行按给定 y 排列，词框按 20px/字 水平累加 */
function makeOcr(lines: OcrLineSpec[], width = 800, height = 800): OcrResult {
  const words: OcrWord[] = [];
  const ocrLines: OcrLine[] = [];
  for (const line of lines) {
    const lineStart = words.length;
    let x = line.x ?? 10;
    const indexes: number[] = [];
    line.words.forEach((text, wi) => {
      const w = Math.max(20, text.length * 20);
      const confidence = line.wordConf?.[wi] ?? line.conf ?? 92;
      indexes.push(words.length);
      words.push({ text, bbox: { x, y: line.y, w, h: 40 }, confidence });
      x += w + 8;
    });
    ocrLines.push({
      text: line.text ?? line.words.join(' '),
      bbox: { x: line.x ?? 10, y: line.y, w: x - (line.x ?? 10), h: 40 },
      wordIndexes: indexes,
      confidence: line.conf ?? 92,
    });
    expect(lineStart).toBeGreaterThanOrEqual(0);
  }
  return {
    text: ocrLines.map((l) => l.text).join('\n'),
    words,
    lines: ocrLines,
    width,
    height,
    confidence: 90,
  };
}

describe('normalizeText 归一化', () => {
  it('全角转半角、去空白标点、英文小写、保留 %', () => {
    expect(normalizeText('最　便宜！！')).toBe('最便宜');
    expect(normalizeText('１００％')).toBe('100%');
    expect(normalizeText('ＡＢＣ-123')).toBe('abc123');
    expect(normalizeText('  全网最低价，错过等一年！ ')).toBe('全网最低价错过等一年');
  });

  it('常见 OCR 混淆字等价（破折号/形近字/数字字母）', () => {
    expect(normalizeText('加—微信')).toBe('加一微信');
    expect(normalizeText('薇信')).toBe('微信');
    expect(normalizeText('1OO%')).toBe('100%');
    expect(normalizeText('l00%')).toBe('100%');
    expect(normalizeText('笫一名')).toBe('第一名');
  });
});

describe('精确词与别名', () => {
  it('精确词命中（含全半角/空格容错）', () => {
    const doc = buildDocFromText('全网最低价，错过等一年！');
    const hits = matchRules(doc, [makeRule({ term: '最便宜' }), makeRule({ term: '错过等一年' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].term).toBe('错过等一年');
    expect(hits[0].certainty).toBe('exact');
    expect(hits[0].similarity).toBe(1);
    expect(hits[0].mode).toBe('word');
  });

  it('别名命中时保留别名原文', () => {
    const doc = buildDocFromText('加我微信领福利');
    const hits = matchRules(doc, [makeRule({ term: '加微信', aliases: ['加我微信'] })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].term).toBe('加我微信');
    expect(hits[0].certainty).toBe('exact');
    expect(hits[0].matchedText).toBe('加我微信');
  });

  it('停用的规则不参与匹配', () => {
    const doc = buildDocFromText('全网最低价');
    const hits = matchRules(doc, [makeRule({ term: '全网最低价', enabled: false })]);
    expect(hits).toHaveLength(0);
  });
});

describe('话术通配符 *', () => {
  it('* 匹配 0-4 个字符，超过 4 个不命中', () => {
    const doc = buildDocFromText('最便宜 最最便宜 最划算便宜 最非常非常非常便宜');
    const hits = matchRules(doc, [makeRule({ term: '最*便宜', mode: 'phrase' })]);
    expect(hits.map((h) => h.matchedText)).toEqual(['最便宜', '最最便宜', '最划算便宜']);
    expect(hits.every((h) => h.mode === 'phrase' && h.certainty === 'exact')).toBe(true);
  });

  it('尾随通配 全网最* 取最短前缀，带后缀的 全网最*价 覆盖完整片段', () => {
    const doc = buildDocFromText('全网最低价，错过等一年');
    const hits = matchRules(doc, [
      makeRule({ term: '全网最*', mode: 'phrase' }),
      makeRule({ term: '错过*等一年', mode: 'phrase' }),
    ]);
    expect(hits.map((h) => h.matchedText)).toEqual(['全网最', '错过等一年']);

    const full = matchRules(buildDocFromText('全网最低价'), [makeRule({ term: '全网最*价', mode: 'phrase' })]);
    expect(full).toHaveLength(1);
    expect(full[0].matchedText).toBe('全网最低价');
  });

  it('前导通配符 *微信 可匹配 加我微信', () => {
    const doc = buildDocFromText('加我微信');
    const hits = matchRules(doc, [makeRule({ term: '*微信', mode: 'phrase' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedText).toBe('加我微信');
  });
});

describe('正则规则', () => {
  it('归一化文本上的正则（手机号 / 微信号）', () => {
    const doc = buildDocFromText('联系电话 13812345678 微信 abc12345');
    const hits = matchRules(doc, [
      makeRule({ id: 'phone', term: '1[3-9]\\d{9}', mode: 'regex' }),
      makeRule({ id: 'wx', term: '(微信|vx)[a-z0-9]{5,}', mode: 'regex' }),
    ]);
    expect(hits).toHaveLength(2);
    expect(hits[0].matchedText).toBe('13812345678');
    expect(hits[0].mode).toBe('regex');
    expect(hits[1].matchedText).toBe('微信abc12345');
  });

  it('支持 /pattern/flags 写法', () => {
    const doc = buildDocFromText('订单号 A1B2C3 请核对');
    const hits = matchRules(doc, [makeRule({ term: '/a1b2c3/i', mode: 'regex' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedText).toBe('a1b2c3');
  });

  it('非法正则不会抛出异常', () => {
    const doc = buildDocFromText('全网最低价');
    expect(() => matchRules(doc, [makeRule({ term: '([a-z', mode: 'regex' })])).not.toThrow();
    expect(matchRules(doc, [makeRule({ term: '([a-z', mode: 'regex' })])).toHaveLength(0);
  });

  it('归一化流匹配不到时回退 OCR 原文行（URL 含标点）', () => {
    const ocr = makeOcr([
      { words: ['访问', 'https://shop.example.com', '领券'], text: '访问 https://shop.example.com 领券', y: 100 },
    ]);
    const hits = matchRules(buildDocFromOcr(ocr), [
      makeRule({ id: 'url', term: '(https?://|www\\.)[a-z0-9.-]+', mode: 'regex', category: '联系方式' }),
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedText).toBe('https://shop.example.com');
    expect(hits[0].start).toBe(-1);
    expect(hits[0].bbox.w).toBeGreaterThan(0);
    expect(hits[0].wordIndexes.length).toBeGreaterThan(0);
  });
});

describe('OCR 容错（编辑距离 + 混淆字）', () => {
  it('4 字词允许 1 个字符替换，标记为 fuzzy，相似度 0.75（纯容错命中转疑似）', () => {
    const doc = buildDocFromText('无效退欵 请放心购买');
    const hits = matchRules(doc, [makeRule({ term: '无效退款' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('fuzzy');
    expect(hits[0].similarity).toBeCloseTo(0.75, 2);
    expect(hits[0].matchedText).toBe('无效退欵');
    expect(deriveStatusFromAi(undefined, hits)).toBe('suspected');

    const mediumHits = matchRules(doc, [makeRule({ term: '无效退款', severity: 'medium' })]);
    expect(deriveStatusFromAi(undefined, mediumHits)).toBe('suspected');
  });

  it('漏字（3 字窗口）也能容错命中', () => {
    const doc = buildDocFromText('本品无效退');
    const hits = matchRules(doc, [makeRule({ term: '无效退款' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('fuzzy');
    expect(hits[0].matchedText).toBe('无效退');
  });

  it('长词（≥6 字）允许 2 个字符编辑', () => {
    const doc = buildDocFromText('无效退欵请放心');
    expect(boundedLevenshtein('无效退欵请放心', '无效退款请放心', 2)).toBe(1);
    const hits = matchRules(doc, [makeRule({ term: '无效退款请放心' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('fuzzy');
    expect(hits[0].similarity).toBeCloseTo(1 - 1 / 7, 2);
  });

  it('2 字短词不做容错，避免误报', () => {
    const doc = buildDocFromText('7天根冶痘痘，弟一名');
    const hits = matchRules(doc, [makeRule({ term: '根治' }), makeRule({ term: '第一' })]);
    expect(hits).toHaveLength(0);
  });

  it('混淆字等价后仍视为精确命中（笫→第、薇→微）', () => {
    const doc = buildDocFromText('笫一名 薇信联系');
    const hits = matchRules(doc, [makeRule({ term: '第一' }), makeRule({ term: '微信' })]);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.certainty === 'exact')).toBe(true);
  });
});

describe('跨行拼接与坐标映射', () => {
  it('跨行词组命中，bbox 为涉及词框的并集', () => {
    const ocr = makeOcr([
      { words: ['全网最'], y: 100, x: 10 },
      { words: ['低价'], y: 150, x: 10 },
    ]);
    const doc = buildDocFromOcr(ocr);
    const hits = matchRules(doc, [makeRule({ term: '全网最*价', mode: 'phrase' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedText).toBe('全网最低价');
    expect(hits[0].wordIndexes).toEqual([0, 1]);
    // 第一行词框 x=10,y=100,w=60,h=40；第二行 x=10,y=150,w=40,h=40
    expect(hits[0].bbox).toEqual({ x: 10, y: 100, w: 60, h: 90 });
  });

  it('词框外扩（中文单字带偏旁）时以行框定垂直范围，命中框紧贴文字', () => {
    const words: OcrWord[] = [
      { text: '错过', bbox: { x: 91, y: 348, w: 387, h: 75 }, confidence: 96 },
      { text: '等', bbox: { x: 269, y: 344, w: 88, h: 108 }, confidence: 96 },
      { text: '一', bbox: { x: 357, y: 344, w: 75, h: 108 }, confidence: 96 },
      { text: '年', bbox: { x: 431, y: 344, w: 48, h: 108 }, confidence: 96 },
    ];
    const ocr: OcrResult = {
      text: '错过等一年',
      words,
      lines: [
        {
          text: '错过等一年',
          bbox: { x: 91, y: 348, w: 387, h: 75 },
          wordIndexes: [0, 1, 2, 3],
          confidence: 96,
        },
      ],
      width: 800,
      height: 800,
      confidence: 96,
    };
    const doc = buildDocFromOcr(ocr);
    const hits = matchRules(doc, [makeRule({ term: '错过等一年' })]);
    expect(hits).toHaveLength(1);
    // 词框并集本应为 y=344,h=108；行框定垂直范围后紧贴文字行
    expect(hits[0].bbox).toEqual({ x: 91, y: 348, w: 387, h: 75 });

    const single = matchRules(doc, [makeRule({ term: '等一年' })]);
    expect(single).toHaveLength(1);
    // 词框并集 x 269..479，裁剪到行框右边界 478 后宽 209
    expect(single[0].bbox).toEqual({ x: 269, y: 348, w: 209, h: 75 });
  });

  it('词框向右外扩时，命中框右边界收敛到行内下一个未命中词的起始位置', () => {
    // 真实词框向右外扩：词「根治」的框向右覆盖到行尾（含「辣症」）
    const words: OcrWord[] = [
      { text: '7', bbox: { x: 94, y: 253, w: 41, h: 59 }, confidence: 96 },
      { text: '天', bbox: { x: 150, y: 251, w: 64, h: 71 }, confidence: 96 },
      { text: '根治', bbox: { x: 217, y: 247, w: 310, h: 76 }, confidence: 93 },
      { text: '辣', bbox: { x: 407, y: 247, w: 68, h: 76 }, confidence: 0 },
      { text: '症', bbox: { x: 474, y: 247, w: 55, h: 76 }, confidence: 7 },
    ];
    const ocr: OcrResult = {
      text: '7天根治辣症',
      words,
      lines: [
        {
          text: '7天根治辣症',
          bbox: { x: 94, y: 247, w: 433, h: 76 },
          wordIndexes: [0, 1, 2, 3, 4],
          confidence: 50,
        },
      ],
      width: 800,
      height: 800,
      confidence: 50,
    };
    const doc = buildDocFromOcr(ocr);
    const hits = matchRules(doc, [makeRule({ term: '根治' })]);
    expect(hits).toHaveLength(1);
    // 词框 217..527 → 收敛到下一个词「辣」的起始 x=407
    expect(hits[0].bbox).toEqual({ x: 217, y: 247, w: 190, h: 76 });
  });

  it('mapMatchToBBox 精确映射单行中的部分词', () => {
    const ocr = makeOcr([
      { words: ['正品', '全网最低价', '保障'], y: 200, x: 0 },
      { words: ['第二行'], y: 300, x: 0 },
    ]);
    const doc = buildDocFromOcr(ocr);
    const hits = matchRules(doc, [makeRule({ term: '全网最*', mode: 'phrase' })]);
    expect(hits).toHaveLength(1);
    // 第二个词：x = 40 + 8 = 48, w = 5 * 20 = 100
    expect(hits[0].bbox).toEqual({ x: 48, y: 200, w: 100, h: 40 });
    // 直接调用映射函数结果一致
    const direct = mapMatchToBBox(doc, hits[0].start, hits[0].end);
    expect(direct).toEqual(hits[0].bbox);
  });

  it('OCR 词被拆开（全网最 / 低 / 价）仍可跨词命中', () => {
    const ocr = makeOcr([{ words: ['全网最', '低', '价'], y: 50, x: 0 }]);
    const hits = matchRules(buildDocFromOcr(ocr), [makeRule({ term: '全网最*价', mode: 'phrase' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedText).toBe('全网最低价');
    expect(hits[0].wordIndexes).toEqual([0, 1, 2]);
  });
});

describe('重叠命中合并与低置信度', () => {
  it('同一位置被多条规则命中时合并，保留最高级别与全部规则', () => {
    const doc = buildDocFromText('全网最低价');
    const hits = matchRules(doc, [
      makeRule({ id: 'a', term: '全网最低', severity: 'medium' }),
      makeRule({ id: 'b', term: '最低价', severity: 'high' }),
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0].ruleIds.sort()).toEqual(['a', 'b']);
    expect(hits[0].severity).toBe('high');
    expect(hits[0].matchedText).toBe('全网最低价');
    expect(hits[0].rules).toHaveLength(2);
  });

  it('相邻但不重叠的命中不会被合并', () => {
    const doc = buildDocFromText('全网最低价错过等一年');
    const hits = matchRules(doc, [
      makeRule({ id: 'a', term: '全网最*', mode: 'phrase' }),
      makeRule({ id: 'b', term: '错过*等一年', mode: 'phrase' }),
    ]);
    expect(hits).toHaveLength(2);
  });

  it('低置信度词（<55）的精确命中按疑似处理', () => {
    const ocrLow = makeOcr([{ words: ['全网最低价'], y: 100, x: 0, conf: 40 }]);
    const hitsLow = matchRules(buildDocFromOcr(ocrLow), [makeRule({ term: '全网最*', mode: 'phrase' })]);
    expect(hitsLow).toHaveLength(1);
    expect(hitsLow[0].lowConfidence).toBe(true);
    expect(hitsLow[0].avgConfidence).toBe(40);
    expect(deriveStatusFromAi(undefined, hitsLow)).toBe('suspected');

    const ocrHigh = makeOcr([{ words: ['全网最低价'], y: 100, x: 0, conf: 90 }]);
    const hitsHigh = matchRules(buildDocFromOcr(ocrHigh), [makeRule({ term: '全网最*', mode: 'phrase' })]);
    expect(hitsHigh[0].lowConfidence).toBe(false);
    expect(deriveStatusFromAi(undefined, hitsHigh)).toBe('violation');
  });

  it('无命中时状态为通过', () => {
    const doc = buildDocFromText('纯棉T恤 舒适透气 亲肤面料');
    const hits = matchRules(doc, [makeRule({ term: '根治' }), makeRule({ term: '全网最*', mode: 'phrase' })]);
    expect(hits).toHaveLength(0);
    expect(deriveStatusFromAi(undefined, hits)).toBe('passed');
  });
});
