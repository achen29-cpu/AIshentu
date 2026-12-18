/**
 * QA 独立引擎验证（不参考工程师单测，按 README / PRD 行为独立断言）。
 * 运行：npx vitest run --config qa/vitest.qa.config.ts
 */
import { describe, expect, it } from 'vitest';
import {
  LOW_CONFIDENCE_THRESHOLD,
  MAX_WILDCARD_GAP,
  boundedLevenshtein,
  buildDocFromText,
  mapMatchToBBox,
  matchOcr,
  matchRules,
  normalizeText,
} from '../src/lib/matcher';
import { computeReviewSummary, deriveStatus, finalConclusion } from '../src/lib/audit';
import type { ImageItem, MatchHit, OcrResult, OcrWord, Rule } from '../src/lib/types';

function makeRule(partial: Partial<Rule> & Pick<Rule, 'term'>): Rule {
  return {
    id: partial.id ?? `qa-${partial.term}`,
    term: partial.term,
    aliases: partial.aliases ?? [],
    category: partial.category ?? 'QA',
    severity: partial.severity ?? 'high',
    mode: partial.mode ?? 'word',
    description: partial.description ?? '',
    enabled: partial.enabled ?? true,
    source: partial.source ?? 'custom',
  };
}

interface LineSpec {
  y: number;
  h?: number;
  words: Array<{ text: string; x: number; w: number; conf?: number }>;
}

/** 独立构造 OCR 结果：词框坐标由调用方显式给定，行框取词框并集 */
function makeOcr(lines: LineSpec[], width = 800, height = 800): OcrResult {
  const words: OcrWord[] = [];
  const ocrLines = lines.map((line) => {
    const h = line.h ?? 40;
    const indexes: number[] = [];
    for (const w of line.words) {
      indexes.push(words.length);
      words.push({
        text: w.text,
        bbox: { x: w.x, y: line.y, w: w.w, h },
        confidence: w.conf ?? 90,
      });
    }
    const minX = Math.min(...line.words.map((w) => w.x));
    const maxX = Math.max(...line.words.map((w) => w.x + w.w));
    return {
      text: line.words.map((w) => w.text).join(' '),
      bbox: { x: minX, y: line.y, w: maxX - minX, h },
      wordIndexes: indexes,
      confidence: 90,
    };
  });
  return {
    text: ocrLines.map((l) => l.text).join('\n'),
    words,
    lines: ocrLines,
    width,
    height,
    confidence: 90,
  };
}

function hitsOfText(text: string, rules: Rule[]): MatchHit[] {
  return matchRules(buildDocFromText(text), rules);
}

describe('QA · 归一化', () => {
  it('全角/空白/标点/大小写/混淆字统一，保留百分号', () => {
    expect(normalizeText('最　便宜！！')).toBe('最便宜');
    expect(normalizeText('１００％')).toBe('100%');
    expect(normalizeText('加—微信')).toBe('加一微信');
    expect(normalizeText('薇信 VX：AbC_123')).toBe('微信vxabc123');
    expect(normalizeText('1OO%')).toBe('100%');
    expect(normalizeText('ＡＢＣ-123')).toBe('abc123');
  });
});

describe('QA · 精确词 / 别名 / 停用规则', () => {
  it('精确命中与别名都生效，且严重级别、确定性与原文正确', () => {
    const rules = [makeRule({ term: '顶级', aliases: ['顶尖'], severity: 'high' })];
    const ocr = makeOcr([
      {
        y: 100,
        words: [
          { text: '顶尖', x: 40, w: 80 },
          { text: '面料', x: 130, w: 80 },
          { text: '顶级', x: 40, w: 80 },
        ],
      },
      { y: 200, words: [{ text: '工艺', x: 40, w: 80 }] },
    ]);
    const hits = matchOcr(ocr, rules);
    expect(hits).toHaveLength(2);
    expect(hits[0].term).toBe('顶尖');
    expect(hits[0].matchedText).toContain('顶尖');
    expect(hits[1].term).toBe('顶级');
    expect(hits[1].certainty).toBe('exact');
    expect(hits.every((h) => h.severity === 'high')).toBe(true);
    expect(deriveStatus(hits)).toBe('violation');
  });

  it('停用规则、空词规则不参与匹配', () => {
    const rules = [
      makeRule({ term: '顶级', enabled: false }),
      makeRule({ term: '   ' }),
    ];
    expect(hitsOfText('顶级面料', rules)).toHaveLength(0);
  });
});

describe('QA · 通配话术（* 匹配 0-4 字符，非贪婪）', () => {
  it('* 可匹配 0~4 个字符，超过 4 个不命中', () => {
    expect(MAX_WILDCARD_GAP).toBe(4);
    const rules = [makeRule({ term: '加*微信', mode: 'phrase' })];
    for (const text of ['加微信', '加我微信', '加客服微信', '加一二三四微信']) {
      const hits = hitsOfText(text, rules);
      expect(hits, `应命中：${text}`).toHaveLength(1);
      expect(hits[0].mode).toBe('phrase');
      expect(hits[0].certainty).toBe('exact');
    }
    expect(hitsOfText('加一二三四五微信', rules)).toHaveLength(0);
  });

  it('非贪婪：同一句话里两处话术各自成命中', () => {
    const rules = [makeRule({ term: '加*微信', mode: 'phrase' })];
    const hits = hitsOfText('加A微信，再加B微信', rules);
    expect(hits).toHaveLength(2);
    expect(hits[0].normalizedText).toBe('加a微信');
    expect(hits[1].normalizedText).toBe('加b微信');
  });
});

describe('QA · 正则（归一化流 + OCR 原文回退）', () => {
  it('手机号正则作用于归一化文本', () => {
    const rules = [makeRule({ term: '1[3-9]\\d{9}', mode: 'regex', category: '联系方式' })];
    const hits = hitsOfText('联系电话 138-0013-8000 请查收', rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('exact');
    expect(hits[0].normalizedText).toBe('13800138000');
    expect(hits[0].start).toBeGreaterThanOrEqual(0);
  });

  it('含标点正则（URL）回退到 OCR 原文行，start 记为 -1 且框落在该行', () => {
    const rules = [makeRule({ term: '(https?://|www\\.)[a-z0-9.-]+', mode: 'regex' })];
    const ocr = makeOcr([
      {
        y: 100,
        words: [
          { text: '访问', x: 10, w: 80 },
          { text: 'https://shop.example.com', x: 100, w: 300 },
          { text: '领券', x: 410, w: 80 },
        ],
      },
    ]);
    const hits = matchOcr(ocr, rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].matchedText).toBe('https://shop.example.com');
    expect(hits[0].start).toBe(-1);
    // README 约定：回退命中框取「涉及行内全部词框并集」，因此覆盖整行文字区域
    expect(hits[0].bbox).toEqual({ x: 10, y: 100, w: 480, h: 40 });
    expect(hits[0].wordIndexes).toEqual([0, 1, 2]);
  });

  it('非法正则不抛异常、不产生命中', () => {
    const rules = [makeRule({ term: '[unclosed', mode: 'regex' })];
    expect(() => hitsOfText('任意文本', rules)).not.toThrow();
    expect(hitsOfText('任意文本', rules)).toHaveLength(0);
  });
});

describe('QA · OCR 容错：确定 vs 疑似', () => {
  it('精确命中 → 确定（violation）', () => {
    const rules = [makeRule({ term: '无效退款' })];
    const hits = hitsOfText('承诺无效退款', rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('exact');
    expect(hits[0].similarity).toBe(1);
    expect(deriveStatus(hits)).toBe('violation');
  });

  it('单字错别（同长度替换）→ fuzzy 疑似，且相似度合理', () => {
    const rules = [makeRule({ term: '无效退款' })];
    const hits = hitsOfText('承诺无效退欹', rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('fuzzy');
    expect(hits[0].similarity).toBeCloseTo(0.75, 2);
    expect(deriveStatus(hits)).toBe('suspected');
  });

  it('漏字（少 1 字）→ 仍可容错命中为疑似', () => {
    const rules = [makeRule({ term: '无效退款' })];
    const hits = hitsOfText('承诺无效退', rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].certainty).toBe('fuzzy');
    expect(hits[0].normalizedText).toBe('无效退');
  });

  it('长度 ≥6 的词允许 2 个字符编辑；3-5 字允许 1 个', () => {
    expect(boundedLevenshtein('永久有效承诺', '永久有校承若', 2)).toBe(2);
    const longRule = [makeRule({ term: '永久有效承诺' })];
    const longHits = hitsOfText('永久有校承若', longRule);
    expect(longHits).toHaveLength(1);
    expect(longHits[0].certainty).toBe('fuzzy');
    expect(longHits[0].similarity).toBeCloseTo(0.67, 2);

    const shortRule = [makeRule({ term: '国家级' })];
    expect(hitsOfText('国家及品质', shortRule)).toHaveLength(1);
    expect(hitsOfText('国家及品质', shortRule)[0].certainty).toBe('fuzzy');
  });

  it('短词（≤2 字）不容错，避免误报', () => {
    expect(hitsOfText('顶极面料', [makeRule({ term: '顶级' })])).toHaveLength(0);
    expect(hitsOfText('根冶痘痘', [makeRule({ term: '根治' })])).toHaveLength(0);
  });
});

describe('QA · 低置信度按疑似处理', () => {
  it('词平均置信度 < 55 的精确命中 → 疑似；= 55 不算低', () => {
    expect(LOW_CONFIDENCE_THRESHOLD).toBe(55);
    const rules = [makeRule({ term: '根治' })];
    const lowOcr = makeOcr([
      { y: 100, words: [{ text: '7天根治痘痘', x: 40, w: 240, conf: 54 }] },
    ]);
    const lowHits = matchOcr(lowOcr, rules);
    expect(lowHits).toHaveLength(1);
    expect(lowHits[0].certainty).toBe('exact');
    expect(lowHits[0].lowConfidence).toBe(true);
    expect(deriveStatus(lowHits)).toBe('suspected');

    const okOcr = makeOcr([
      { y: 100, words: [{ text: '7天根治痘痘', x: 40, w: 240, conf: 55 }] },
    ]);
    const okHits = matchOcr(okOcr, rules);
    expect(okHits[0].lowConfidence).toBe(false);
    expect(deriveStatus(okHits)).toBe('violation');
  });
});

describe('QA · 跨行拼接与坐标映射', () => {
  it('跨行命中：文本可跨行拼接，框取两行并集', () => {
    const ocr = makeOcr([
      { y: 100, words: [{ text: '全网最低', x: 100, w: 160 }] },
      { y: 200, words: [{ text: '价', x: 100, w: 40 }] },
    ]);
    const hits = matchOcr(ocr, [makeRule({ term: '全网最低价' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].normalizedText).toBe('全网最低价');
    expect(hits[0].wordIndexes).toEqual([0, 1]);
    expect(hits[0].bbox).toEqual({ x: 100, y: 100, w: 160, h: 140 });
  });

  it('垂直用行框、水平用词框并集并收敛到下一个未命中词的起点', () => {
    const ocr = makeOcr([
      {
        y: 100,
        h: 40,
        words: [
          { text: '全网', x: 100, w: 60 },
          { text: '最低价', x: 170, w: 120 }, // 词框向右外扩到 290，超出下一词起点 270
          { text: '限时', x: 270, w: 60 },
        ],
      },
    ]);
    const hits = matchOcr(ocr, [makeRule({ term: '最低价' })]);
    expect(hits).toHaveLength(1);
    expect(hits[0].bbox).toEqual({ x: 170, y: 100, w: 100, h: 40 });
    expect(hits[0].bbox.x + hits[0].bbox.w).toBe(270);
  });

  it('mapMatchToBBox 对非法区间返回零框', () => {
    const doc = buildDocFromText('abc');
    expect(mapMatchToBBox(doc, -1, 2)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(mapMatchToBBox(doc, 2, 2)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});

describe('QA · 重叠合并与重复命中', () => {
  it('位置重叠的多条规则合并为一条，保留最高级别与全部关联规则', () => {
    const rules = [
      makeRule({ id: 'r-phrase', term: '加*微信', mode: 'phrase', severity: 'high' }),
      makeRule({ id: 'r-word', term: '加微信', mode: 'word', severity: 'medium' }),
      makeRule({ id: 'r-short', term: '微信', mode: 'word', severity: 'low' }),
    ];
    const hits = hitsOfText('加微信', rules);
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe('high');
    expect(hits[0].term).toBe('加*微信');
    expect(new Set(hits[0].ruleIds)).toEqual(new Set(['r-phrase', 'r-word', 'r-short']));
    expect(hits[0].rules.map((r) => r.severity)).toEqual(['high', 'medium', 'low']);
    expect(hits[0].certainty).toBe('exact');
  });

  it('同一规则的多次出现不重叠、各自成命中', () => {
    const hits = hitsOfText('最低价 最低价', [makeRule({ term: '最低价' })]);
    expect(hits).toHaveLength(2);
    expect(hits[0].end).toBeLessThanOrEqual(hits[1].start);
  });
});

describe('QA · 状态派生与人工复核最终结论', () => {
  const baseItem = (patch: Partial<ImageItem>): ImageItem => ({
    id: 'i1',
    name: 'a.png',
    size: 1,
    type: 'image/png',
    url: 'blob:x',
    width: 800,
    height: 800,
    status: 'violation',
    matches: [],
    humanReview: 'none',
    addedAt: 0,
    ...patch,
  });

  it('无命中 → 通过；仅疑似 → 疑似；有确定 → 违规', () => {
    expect(deriveStatus([])).toBe('passed');
    const fuzzyHit = hitsOfText('无效退欹', [makeRule({ term: '无效退款' })]);
    expect(deriveStatus(fuzzyHit)).toBe('suspected');
    const exactHit = hitsOfText('无效退款', [makeRule({ term: '无效退款' })]);
    expect(deriveStatus(exactHit)).toBe('violation');
  });

  it('人工复核优先于机器判定；失败/未审核不被复核覆盖', () => {
    expect(finalConclusion(baseItem({ status: 'violation', humanReview: 'false_positive' }))).toBe('passed');
    expect(finalConclusion(baseItem({ status: 'passed', humanReview: 'confirmed' }))).toBe('violation');
    expect(finalConclusion(baseItem({ status: 'failed', humanReview: 'confirmed' }))).toBe('failed');
    expect(finalConclusion(baseItem({ status: 'pending', humanReview: 'confirmed' }))).toBe('pending');
    expect(finalConclusion(baseItem({ status: 'suspected', humanReview: 'confirmed' }))).toBe('violation');
    expect(finalConclusion(baseItem({ status: 'violation', humanReview: 'none' }))).toBe('violation');
  });

  it('统计汇总：人工复核不改变机器计数，但影响最终结论计数', () => {
    const hit = hitsOfText('无效退款', [makeRule({ term: '无效退款' })]);
    const items: ImageItem[] = [
      baseItem({ id: 'a', status: 'violation', matches: hit, humanReview: 'false_positive' }),
      baseItem({ id: 'b', status: 'violation', matches: hit, humanReview: 'confirmed' }),
      baseItem({ id: 'c', status: 'passed', matches: [] }),
      baseItem({ id: 'd', status: 'failed', matches: [], error: 'x' }),
    ];
    const summary = computeReviewSummary(items);
    expect(summary.total).toBe(4);
    expect(summary.violation).toBe(2);
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.unreviewed).toBe(0);
    expect(summary.confirmed).toBe(1);
    expect(summary.falsePositive).toBe(1);
    expect(summary.finalViolation).toBe(1);
    expect(summary.finalPassed).toBe(2);
    expect(summary.totalHits).toBe(2);
    expect(summary.fuzzyHits).toBe(0);
  });
});
