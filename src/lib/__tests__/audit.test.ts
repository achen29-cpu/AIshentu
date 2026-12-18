import { describe, expect, it } from 'vitest';
import {
  computeReviewSummary,
  deriveStatus,
  finalConclusion,
  highestSeverity,
  hitIsDefinite,
  matchesFilter,
  summarizeHitTerms,
  STATUS_LABEL,
} from '../audit';
import { buildDocFromText, matchRules } from '../matcher';
import type { ImageItem, MatchHit, Rule } from '../types';

function makeHit(partial: Partial<MatchHit>): MatchHit {
  return {
    id: 'hit-1',
    ruleId: 'r1',
    ruleIds: ['r1'],
    rules: [],
    term: '根治',
    category: '医疗功效',
    severity: 'high',
    mode: 'word',
    certainty: 'exact',
    similarity: 1,
    matchedText: '根治',
    normalizedText: '根治',
    context: '7天根治痘痘',
    start: 2,
    end: 4,
    bbox: { x: 10, y: 10, w: 60, h: 40 },
    wordIndexes: [0],
    avgConfidence: 90,
    lowConfidence: false,
    ...partial,
  };
}

function makeItem(partial: Partial<ImageItem>): ImageItem {
  return {
    id: partial.id ?? 'img-1',
    name: partial.name ?? 'a.png',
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

describe('deriveStatus / hitIsDefinite', () => {
  it('精确命中=违规，仅疑似=疑似，无命中=通过', () => {
    const exact = makeHit({});
    const fuzzy = makeHit({ certainty: 'fuzzy', similarity: 0.75 });
    const lowConf = makeHit({ lowConfidence: true, avgConfidence: 40 });
    expect(deriveStatus([])).toBe('passed');
    expect(deriveStatus([fuzzy])).toBe('suspected');
    expect(deriveStatus([lowConf])).toBe('suspected');
    expect(deriveStatus([fuzzy, exact])).toBe('violation');
    expect(hitIsDefinite(exact)).toBe(true);
    expect(hitIsDefinite(fuzzy)).toBe(false);
    expect(hitIsDefinite(lowConf)).toBe(false);
  });
});

describe('finalConclusion 人工复核', () => {
  it('人工确认违规优先于机器通过', () => {
    expect(finalConclusion(makeItem({ status: 'passed', humanReview: 'confirmed' }))).toBe('violation');
  });
  it('人工标记误报优先于机器违规', () => {
    expect(finalConclusion(makeItem({ status: 'violation', humanReview: 'false_positive' }))).toBe('passed');
  });
  it('未复核时沿用机器结论；失败/待审核不参与复核覆盖', () => {
    expect(finalConclusion(makeItem({ status: 'violation' }))).toBe('violation');
    expect(finalConclusion(makeItem({ status: 'suspected' }))).toBe('suspected');
    expect(finalConclusion(makeItem({ status: 'failed', humanReview: 'confirmed' }))).toBe('failed');
    expect(finalConclusion(makeItem({ status: 'pending', humanReview: 'confirmed' }))).toBe('pending');
    expect(finalConclusion(makeItem({ status: 'processing' }))).toBe('pending');
  });
});

describe('computeReviewSummary', () => {
  it('汇总机器状态、人工复核、最终结论与命中级别', () => {
    const items: ImageItem[] = [
      makeItem({
        id: '1',
        status: 'violation',
        matches: [makeHit({ severity: 'high' }), makeHit({ id: 'hit-2', severity: 'medium', term: '无副作用' })],
      }),
      makeItem({
        id: '2',
        status: 'violation',
        humanReview: 'false_positive',
        matches: [makeHit({ severity: 'high' })],
      }),
      makeItem({
        id: '3',
        status: 'suspected',
        matches: [makeHit({ certainty: 'fuzzy', similarity: 0.75, severity: 'medium', term: '无效退款' })],
      }),
      makeItem({ id: '4', status: 'suspected', humanReview: 'confirmed', matches: [makeHit({ certainty: 'fuzzy', severity: 'low' })] }),
      makeItem({ id: '5', status: 'passed' }),
      makeItem({ id: '6', status: 'failed', error: '文件为空' }),
      makeItem({ id: '7', status: 'pending' }),
      makeItem({ id: '8', status: 'processing' }),
    ];
    const summary = computeReviewSummary(items);
    expect(summary.total).toBe(8);
    expect(summary.violation).toBe(2);
    expect(summary.suspected).toBe(2);
    expect(summary.passed).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.pending).toBe(1);
    expect(summary.processing).toBe(1);
    // 违规/疑似且未复核：item1（违规未复核）、item3（疑似未复核）
    expect(summary.unreviewed).toBe(2);
    expect(summary.confirmed).toBe(1);
    expect(summary.falsePositive).toBe(1);
    // 最终：1 违规（未复核）、2 通过（误报）、3 疑似、4 违规（人工确认）
    expect(summary.finalViolation).toBe(2);
    // 最终通过：item2（人工误报）+ item5（机器通过）
    expect(summary.finalPassed).toBe(2);
    expect(summary.finalSuspected).toBe(1);
    expect(summary.totalHits).toBe(5);
    expect(summary.highHits).toBe(2);
    expect(summary.mediumHits).toBe(2);
    expect(summary.lowHits).toBe(1);
    // fuzzy 命中：item3 一条 + item4 一条（lowConfidence 无）
    expect(summary.fuzzyHits).toBe(2);
  });

  it('空列表返回全 0', () => {
    const summary = computeReviewSummary([]);
    expect(summary.total).toBe(0);
    expect(summary.totalHits).toBe(0);
    expect(summary.unreviewed).toBe(0);
    expect(summary.aiPromptTokens).toBe(0);
    expect(summary.aiCompletionTokens).toBe(0);
    expect(summary.aiTotalTokens).toBe(0);
  });

  it('AI tokens 汇总：累加各图 ai.usage 三项（不限 ai.status，失败尝试也计入）', () => {
    const items: ImageItem[] = [
      makeItem({
        id: 'ai-1',
        status: 'suspected',
        ai: {
          status: 'ok',
          trigger: 'always',
          usage: { promptTokens: 1234, completionTokens: 234, totalTokens: 1468 },
        },
      }),
      makeItem({
        id: 'ai-2',
        status: 'passed',
        ai: {
          status: 'error',
          trigger: 'always',
          error: 'AI 输出被截断（finish_reason=length）',
          attempts: 2,
          usage: { promptTokens: 300, completionTokens: 110, totalTokens: 410 },
        },
      }),
      makeItem({
        id: 'ai-3',
        status: 'passed',
        ai: { status: 'ok', trigger: 'no-text', usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } },
      }),
      // 无 usage / 无 ai / skipped：不计入
      makeItem({ id: 'ai-4', status: 'passed', ai: { status: 'ok', trigger: 'no-text' } }),
      makeItem({ id: 'ai-5', status: 'passed', ai: { status: 'skipped', trigger: 'no-text', reason: '未配置 API Key' } }),
      makeItem({ id: 'ai-6', status: 'passed' }),
    ];
    const summary = computeReviewSummary(items);
    expect(summary.aiPromptTokens).toBe(1234 + 300 + 100);
    expect(summary.aiCompletionTokens).toBe(234 + 110 + 20);
    expect(summary.aiTotalTokens).toBe(1468 + 410 + 120);
    // 既有统计口径不受影响（ai-1 / ai-3 / ai-4 为 ok）
    expect(summary.aiAssisted).toBe(3);
    expect(summary.aiFailed).toBe(1);
  });
});

describe('辅助函数', () => {
  it('highestSeverity / summarizeHitTerms', () => {
    const hits = [makeHit({ severity: 'low', term: 'A' }), makeHit({ severity: 'high', term: 'B' }), makeHit({ severity: 'medium', term: 'C' })];
    expect(highestSeverity(hits)).toBe('high');
    expect(highestSeverity([])).toBeNull();
    expect(summarizeHitTerms(hits)).toBe('A、B、C');
    expect(summarizeHitTerms(hits, 2)).toBe('A、B 等 3 处');
  });

  it('matchesFilter 覆盖各筛选条件', () => {
    const violation = makeItem({ status: 'violation' });
    const confirmed = makeItem({ status: 'violation', humanReview: 'confirmed' });
    const pending = makeItem({ status: 'pending' });
    const processing = makeItem({ status: 'processing' });
    expect(matchesFilter(violation, 'all')).toBe(true);
    expect(matchesFilter(violation, 'violation')).toBe(true);
    expect(matchesFilter(violation, 'unreviewed')).toBe(true);
    expect(matchesFilter(confirmed, 'unreviewed')).toBe(false);
    expect(matchesFilter(pending, 'pending')).toBe(true);
    expect(matchesFilter(processing, 'pending')).toBe(true);
    expect(matchesFilter(violation, 'passed')).toBe(false);
  });

  it('状态标签完整', () => {
    expect(STATUS_LABEL.violation).toBe('违规');
    expect(STATUS_LABEL.suspected).toBe('疑似');
    expect(STATUS_LABEL.passed).toBe('通过');
    expect(STATUS_LABEL.failed).toBe('识别失败');
  });
});

describe('端到端（匹配 → 状态）', () => {
  it('演示文案「7天根治痘痘 无效退款」命中并判定违规', () => {
    const rules: Rule[] = [
      { id: '1', term: '根治', aliases: [], category: '医疗功效', severity: 'high', mode: 'word', description: '', enabled: true, source: 'builtin' },
      { id: '2', term: '无效退款', aliases: [], category: '虚假承诺', severity: 'high', mode: 'word', description: '', enabled: true, source: 'builtin' },
      { id: '3', term: '无副作用', aliases: [], category: '医疗功效', severity: 'high', mode: 'word', description: '', enabled: true, source: 'builtin' },
    ];
    const doc = buildDocFromText('7天根治痘痘 无效退款 无副作用');
    const hits = matchRules(doc, rules);
    expect(hits.map((h) => h.term).sort()).toEqual(['根治', '无副作用', '无效退款'].sort());
    expect(deriveStatus(hits)).toBe('violation');
  });
});
