/**
 * v17 规则沉淀复验边界补充测试（QA 独立编写，基于 ai.quotes 的新链路）。
 *
 * 覆盖点：
 * 1. 低置信度转写行（< 55）命中高规则 → 封顶中档 → 疑似（不误判违规）；
 * 2. 复验可「降级」：原有违规来自旧规则，新规则库只命中中档 → 状态重算为疑似；
 * 3. ai.status 非 ok 的异常数据（error 但带 quotes）→ 状态按 deriveStatusFromAi 短路为 failed；
 * 4. 复验不改 humanReview / ai / 其他字段，且不重新请求 AI。
 */
import { describe, expect, it } from 'vitest';
import { rematchItemWithRules } from '../ruleSuggestion';
import type { AiQuote, ImageItem, MatchHit, Rule } from '../types';

function makeRule(partial: Partial<Rule> = {}): Rule {
  return {
    id: 'rule-1',
    term: '航天级钛合金',
    aliases: [],
    category: '极限夸大',
    severity: 'high',
    mode: 'word',
    description: '',
    enabled: true,
    source: 'custom',
    ...partial,
  };
}

function makeQuote(text: string, partial: Partial<AiQuote> = {}): AiQuote {
  return {
    text,
    bbox: { x: 100, y: 100, w: 400, h: 60 },
    confidence: 92,
    stylized: false,
    ...partial,
  };
}

function makeHit(partial: Partial<MatchHit> = {}): MatchHit {
  return {
    id: 'hit-1',
    ruleId: 'ai-direct',
    ruleIds: ['ai-direct'],
    rules: [],
    term: 'AI 语义识别',
    category: '其他',
    severity: 'high',
    mode: 'word',
    certainty: 'fuzzy',
    similarity: 0.8,
    matchedText: '航天级钛合金',
    normalizedText: '航天级钛合金',
    context: 'AI 直接识别',
    start: -1,
    end: -1,
    bbox: { x: 100, y: 100, w: 400, h: 60 },
    wordIndexes: [],
    avgConfidence: null,
    lowConfidence: false,
    origin: 'ai-direct',
    aiRiskLevel: 'redline',
    ...partial,
  };
}

function makeItem(partial: Partial<ImageItem> = {}): ImageItem {
  return {
    id: 'img-1',
    name: 'a.png',
    size: 1024,
    type: 'image/png',
    url: 'blob:x',
    width: 800,
    height: 800,
    status: 'passed',
    matches: [],
    humanReview: 'none',
    addedAt: 0,
    ...partial,
  };
}

describe('rematchItemWithRules 边界（v17：基于 ai.quotes）', () => {
  it('低置信度转写行（confidence 40）命中高规则 → 封顶中档 → 疑似', () => {
    const item = makeItem({
      status: 'passed',
      ai: { status: 'ok', quotes: [makeQuote('航天级钛合金 终身换新', { confidence: 40 })] },
    });
    const result = rematchItemWithRules(item, [makeRule()]);
    expect(result.transcriptHitsBefore).toBe(0);
    expect(result.transcriptHitsAfter).toBe(1);
    expect(result.item.status).toBe('suspected');
    expect(result.changed).toBe(true);
    const hit = result.item.matches[0];
    expect(hit.origin).toBe('ai');
    expect(hit.lowConfidence).toBe(true);
    expect(hit.avgConfidence).toBe(40);
    expect(hit.severity).toBe('high');
  });

  it('状态按新规则库重算：原违规（旧规则）→ 新规则只命中中档 → 降级为疑似', () => {
    const item = makeItem({
      status: 'violation',
      matches: [makeHit({ origin: 'ai', ruleId: 'old', ruleIds: ['old'], aiRiskLevel: undefined })],
      ai: { status: 'ok', quotes: [makeQuote('限时特惠 最后一天')] },
    });
    const medium = makeRule({ id: 'r-med', term: '限时特惠', severity: 'medium', category: '促销合规' });
    const result = rematchItemWithRules(item, [medium]);
    expect(result.item.status).toBe('suspected');
    expect(result.transcriptHitsBefore).toBe(1);
    expect(result.transcriptHitsAfter).toBe(1);
    expect(result.changed).toBe(true);
    expect(result.item.matches).toHaveLength(1);
    expect(result.item.matches[0].severity).toBe('medium');
  });

  it('ai.status=error 但带 quotes 的异常数据：状态按 deriveStatusFromAi 短路为 failed，error 保留', () => {
    const item = makeItem({
      status: 'pending',
      matches: [],
      error: 'AI 服务限流（429）',
      ai: {
        status: 'error',
        error: 'AI 服务限流（429）',
        quotes: [makeQuote('航天级钛合金 终身换新')],
      },
    });
    const result = rematchItemWithRules(item, [makeRule()]);
    expect(result.item.status).toBe('failed');
    expect(result.changed).toBe(true);
    // failed 状态下保留原 error（App 在失败时写入 item.error）
    expect(result.item.error).toBe('AI 服务限流（429）');
  });

  it('状态从 failed 恢复为非 failed 时清空 error', () => {
    const item = makeItem({
      status: 'failed',
      error: 'AI 未能读出图片文字（readable=unreadable），请人工复核该图片',
      matches: [],
      ai: { status: 'ok', quotes: [makeQuote('航天级钛合金 终身换新')] },
    });
    const result = rematchItemWithRules(item, [makeRule()]);
    expect(result.item.status).toBe('violation');
    expect(result.item.error).toBeUndefined();
    expect(result.changed).toBe(true);
  });

  it('复验不修改 ai / humanReview / 其它字段，也不触碰原 item', () => {
    const ai = { status: 'ok' as const, quotes: [makeQuote('航天级钛合金 终身换新')] };
    const item = makeItem({
      status: 'passed',
      humanReview: 'false_positive',
      ai,
      matches: [],
    });
    const snapshot = JSON.stringify(item);
    const result = rematchItemWithRules(item, [makeRule()]);
    expect(JSON.stringify(item)).toBe(snapshot);
    expect(result.item.ai).toBe(ai);
    expect(result.item.humanReview).toBe('false_positive');
    expect(result.item.id).toBe('img-1');
    expect(result.item.name).toBe('a.png');
    expect(result.item.width).toBe(800);
  });

  it('同处 ai-direct 被新转写命中吸收：absorbedDirect=1，风险档取更高（红线仍违规）', () => {
    const item = makeItem({
      status: 'violation',
      matches: [makeHit()],
      ai: { status: 'ok', quotes: [makeQuote('航天级钛合金 终身换新')], findings: [] },
    });
    const result = rematchItemWithRules(item, [makeRule()]);
    expect(result.absorbedDirect).toBe(1);
    expect(result.item.matches).toHaveLength(1);
    expect(result.item.matches[0].origin).toBe('ai');
    expect(result.item.matches[0].aiRiskLevel).toBe('redline');
    expect(result.item.status).toBe('violation');
  });
});
