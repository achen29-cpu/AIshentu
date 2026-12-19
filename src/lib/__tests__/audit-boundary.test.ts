/**
 * v17 边界补充测试（QA 独立编写，不改动工程师既有用例）。
 *
 * 覆盖点：
 * 1. 低置信度阈值 54 / 55 边界（走 matchAiQuotes → matcher 的真实链路）；
 * 2. 同一处「转写命中 + AI 直接识别」合并后取更高档（PRD §7.2 合并行）；
 * 3. 低置信度转写命中吸收 direct 红线时的口径边界（记录当前实现行为）；
 * 4. `ai.overall` 缺失（解析兜底）时 deriveStatusFromAi / describeVerdict 不崩、兜底正确；
 * 5. `readable=unreadable` 与命中 / overall 的优先级（命中优先，不可读兜底）；
 * 6. describeVerdict 分支交叉（partial + 灰度、全 direct、低置信度 + direct）；
 * 7. computeReviewSummary：被吸收的 direct 不再计入 aiDirectHits。
 */
import { describe, expect, it } from 'vitest';
import {
  AI_UNREADABLE_MESSAGE,
  aiStatusError,
  computeReviewSummary,
  deriveStatusFromAi,
  describeVerdict,
  hitCertaintyLabel,
  hitIsDefinite,
  hitRiskTier,
} from '../audit';
import { matchAiFindings, matchAiQuotes, mergeAiResults } from '../ai';
import { LOW_CONFIDENCE_THRESHOLD } from '../matcher';
import type { AiAssistResult, AiFinding, AiQuote, ImageItem, Rule } from '../types';

const W = 800;
const H = 800;

function makeRule(partial: Partial<Rule> = {}): Rule {
  return {
    id: 'r-med',
    term: '限时特惠',
    aliases: [],
    category: '促销合规',
    severity: 'medium',
    mode: 'word',
    description: '',
    enabled: true,
    source: 'builtin',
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

function makeFinding(partial: Partial<AiFinding> = {}): AiFinding {
  return {
    quote: '限时特惠',
    issue: '绝对化用语',
    riskLevel: 'redline',
    riskType: 'legal',
    ruleIds: [],
    bbox: { x: 100, y: 100, w: 400, h: 60 },
    confidence: 90,
    reason: '依据',
    suggestion: '建议',
    pending: [],
    ...partial,
  };
}

/** 构造 AI 结果（默认：ok / 合规 / 无发现 / 无转写） */
function makeAi(partial: Partial<AiAssistResult> = {}): AiAssistResult {
  return {
    status: 'ok',
    readable: 'clear',
    quotes: [],
    findings: [],
    overall: { conclusion: 'compliant', level: 'none', summary: '未发现违规风险' },
    ...partial,
  };
}

function makeItem(partial: Partial<ImageItem>): ImageItem {
  return {
    id: 'img-1',
    name: 'a.png',
    size: 1024,
    type: 'image/png',
    url: 'blob:x',
    width: W,
    height: H,
    status: 'passed',
    matches: [],
    humanReview: 'none',
    addedAt: 0,
    ...partial,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. 低置信度阈值边界（54 / 55）                                               */
/* -------------------------------------------------------------------------- */

describe('低置信度阈值边界（LOW_CONFIDENCE_THRESHOLD = 55）', () => {
  const highRule = makeRule({ id: 'r-high', term: '根治', severity: 'high', category: '医疗功效' });

  it('常量来源唯一：audit 与 matcher 共用 55', () => {
    expect(LOW_CONFIDENCE_THRESHOLD).toBe(55);
  });

  it('转写行置信度 54 → lowConfidence=true → 封顶中档（高规则也只到「疑似」）', () => {
    const ai = makeAi({ quotes: [makeQuote('7天根治痘痘', { confidence: 54 })] });
    const hits = matchAiQuotes(ai, W, H, [highRule]);
    expect(hits).toHaveLength(1);
    expect(hits[0].origin).toBe('ai');
    expect(hits[0].avgConfidence).toBe(54);
    expect(hits[0].lowConfidence).toBe(true);
    expect(hitRiskTier(hits[0])).toBe(2);
    expect(deriveStatusFromAi(ai, hits)).toBe('suspected');
    expect(hitIsDefinite(hits[0])).toBe(false);
    expect(hitCertaintyLabel(hits[0])).toBe('疑似（AI 转写·低置信度）');
  });

  it('转写行置信度 55 → lowConfidence=false → 高规则判「违规」', () => {
    const ai = makeAi({ quotes: [makeQuote('7天根治痘痘', { confidence: 55 })] });
    const hits = matchAiQuotes(ai, W, H, [highRule]);
    expect(hits).toHaveLength(1);
    expect(hits[0].lowConfidence).toBe(false);
    expect(hitRiskTier(hits[0])).toBe(3);
    expect(deriveStatusFromAi(ai, hits)).toBe('violation');
    expect(hitIsDefinite(hits[0])).toBe(true);
    expect(hitCertaintyLabel(hits[0])).toBe('确定（AI 转写）');
  });
});

/* -------------------------------------------------------------------------- */
/* 2. 合并后取更高档（PRD §7.2 合并行）                                         */
/* -------------------------------------------------------------------------- */

describe('同处合并：转写命中 + AI 直接识别取更高档', () => {
  const rule = makeRule({ id: 'r-med', term: '限时特惠', severity: 'medium', category: '促销合规' });

  it('转写命中「中」+ 同处 direct「红线」→ 合并为 1 条，风险档 4 → 违规', () => {
    const ai = makeAi({
      quotes: [makeQuote('限时特惠 最后一天')],
      findings: [makeFinding({ quote: '限时特惠', riskLevel: 'redline', ruleIds: ['r-med'] })],
      overall: { conclusion: 'compliant', level: 'none', summary: '无风险' },
    });
    const quoteHits = matchAiQuotes(ai, W, H, [rule]);
    const directHits = matchAiFindings(ai.findings, [rule], W, H);
    expect(quoteHits).toHaveLength(1);
    expect(directHits).toHaveLength(1);

    const merged = mergeAiResults([], quoteHits, directHits);
    expect(merged).toHaveLength(1);
    expect(merged[0].origin).toBe('ai');
    expect(merged[0].severity).toBe('medium');
    expect(merged[0].aiRiskLevel).toBe('redline');
    expect(hitRiskTier(merged[0])).toBe(4);
    // 即使 overall 说「合规」，命中优先 → 违规
    expect(deriveStatusFromAi(ai, merged)).toBe('violation');
    // 合并后 origin 仍是 ai，direct 计数为 0 → verdict 走「全转写」分支，最高风险取 hitRiskTier
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: merged }))).toBe(
      '1 处命中 · 最高风险「红线」（AI 转写经规则库复核）',
    );
    // 被吸收的 direct 不再计入 aiDirectHits
    const summary = computeReviewSummary([makeItem({ status: 'violation', ai, matches: merged })]);
    expect(summary.totalHits).toBe(1);
    expect(summary.aiHits).toBe(1);
    expect(summary.aiDirectHits).toBe(0);
  });

  it('口径边界：低置信度转写行吸收 direct「红线」→ 低置信度只封顶转写档，direct 红线档不受影响 → 4 → 违规', () => {
    // absorbDirectHit 不改 origin / lowConfidence，但 hitRiskTier 的低置信度封顶**只作用于转写 severity 档**，
    // direct 档（aiRiskLevel）不封顶：低置信度转写（中，封顶 2）+ 同处 direct 红线（4）→ max(2, 4) = 4 → 违规。
    // 与 PRD §7.2「同处合并后的命中两者取更高档」一致，禁止出现「AI 判红线、状态疑似」。
    const ai = makeAi({
      quotes: [makeQuote('限时特惠 最后一天', { confidence: 40 })],
      findings: [makeFinding({ quote: '限时特惠', riskLevel: 'redline', ruleIds: ['r-med'] })],
    });
    const quoteHits = matchAiQuotes(ai, W, H, [rule]);
    const directHits = matchAiFindings(ai.findings, [rule], W, H);
    expect(quoteHits[0].lowConfidence).toBe(true);
    const merged = mergeAiResults([], quoteHits, directHits);
    expect(merged).toHaveLength(1);
    expect(merged[0].origin).toBe('ai');
    expect(merged[0].lowConfidence).toBe(true);
    expect(merged[0].aiRiskLevel).toBe('redline');
    expect(hitRiskTier(merged[0])).toBe(4);
    expect(deriveStatusFromAi(ai, merged)).toBe('violation');
    // 对照：纯转写低置信度（无 direct 发现）仍封顶 2 → 疑似
    const quoteOnly = matchAiQuotes(ai, W, H, [rule]);
    expect(hitRiskTier(quoteOnly[0])).toBe(2);
    expect(deriveStatusFromAi(ai, quoteOnly)).toBe('suspected');
  });
});

/* -------------------------------------------------------------------------- */
/* 3. ai.overall 缺失（解析兜底路径）                                           */
/* -------------------------------------------------------------------------- */

describe('ai.overall 缺失时不得崩溃且兜底正确', () => {
  const highHit = {
    id: 'hit-1',
    ruleId: 'r-high',
    ruleIds: ['r-high'],
    rules: [],
    term: '根治',
    category: '医疗功效',
    severity: 'high' as const,
    mode: 'word' as const,
    certainty: 'exact' as const,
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
    origin: 'ai' as const,
  };
  const mediumHit = { ...highHit, id: 'hit-2', severity: 'medium' as const };

  it('无 overall 且无命中 → passed；verdict 用转写行数兜底', () => {
    const ai: AiAssistResult = { status: 'ok', quotes: [makeQuote('纯棉T恤')] };
    expect(ai.overall).toBeUndefined();
    expect(deriveStatusFromAi(ai, [])).toBe('passed');
    expect(describeVerdict(makeItem({ status: 'passed', ai, matches: [] }))).toBe(
      'AI 审核通过：未发现违规风险（转写 1 行）',
    );
  });

  it('无 overall 但有命中 → 按命中档判（高 → 违规 / 中 → 疑似）', () => {
    const ai: AiAssistResult = { status: 'ok' };
    expect(deriveStatusFromAi(ai, [highHit])).toBe('violation');
    expect(deriveStatusFromAi(ai, [mediumHit])).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: [highHit] }))).toBe(
      '1 处命中 · 最高风险「高」（AI 转写经规则库复核）',
    );
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: [mediumHit] }))).toBe(
      '1 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核',
    );
  });

  it('无 overall + readable=unreadable + 无命中 → failed；ai 完全缺失时按命中兜底', () => {
    const unreadable: AiAssistResult = { status: 'ok', readable: 'unreadable' };
    expect(deriveStatusFromAi(unreadable, [])).toBe('failed');
    expect(aiStatusError(unreadable, 'failed')).toBe(AI_UNREADABLE_MESSAGE);
    // ai 缺失（历史数据 / 无 ai 字段）时命中仍然生效
    expect(deriveStatusFromAi(undefined, [highHit])).toBe('violation');
    expect(deriveStatusFromAi(undefined, [mediumHit])).toBe('suspected');
    expect(deriveStatusFromAi(undefined, [])).toBe('passed');
  });
});

/* -------------------------------------------------------------------------- */
/* 4. readable=unreadable 与命中 / overall 的优先级                             */
/* -------------------------------------------------------------------------- */

describe('readable=unreadable 的优先级（命中 > overall > 不可读）', () => {
  const highHit = {
    id: 'hit-1',
    ruleId: 'r-high',
    ruleIds: ['r-high'],
    rules: [],
    term: '根治',
    category: '医疗功效',
    severity: 'high' as const,
    mode: 'word' as const,
    certainty: 'exact' as const,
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
    origin: 'ai' as const,
  };

  it('unreadable + 高命中 → 违规（命中优先于不可读）', () => {
    const ai = makeAi({ readable: 'unreadable', quotes: [], findings: [] });
    expect(deriveStatusFromAi(ai, [highHit])).toBe('violation');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: [highHit] }))).toContain('最高风险「高」');
  });

  it('unreadable + overall 红线（无命中）→ 违规（overall 优先于不可读）', () => {
    const ai = makeAi({
      readable: 'unreadable',
      overall: { conclusion: 'redline', level: 'redline', summary: '无法识别但疑似红线' },
    });
    expect(deriveStatusFromAi(ai, [])).toBe('violation');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: [] }))).toBe(
      'AI 判定红线必改（未定位到具体表述），请人工复核',
    );
  });

  it('unreadable + 合规 + 无命中 → failed，且 aiStatusError 给固定文案', () => {
    const ai = makeAi({ readable: 'unreadable', quotes: [] });
    const status = deriveStatusFromAi(ai, []);
    expect(status).toBe('failed');
    const error = aiStatusError(ai, status);
    expect(error).toBe(AI_UNREADABLE_MESSAGE);
    expect(describeVerdict(makeItem({ status: 'failed', ai, matches: [], error }))).toBe(AI_UNREADABLE_MESSAGE);
    // 非 failed 状态不产生 error
    expect(aiStatusError(ai, 'passed')).toBeUndefined();
  });

  it('readable=partial + 灰度 + 无命中 → 待复核，verdict 优先「部分文字可读」', () => {
    const ai = makeAi({
      readable: 'partial',
      findings: [makeFinding({ riskLevel: 'gray', quote: '可保留表述' })],
    });
    expect(deriveStatusFromAi(ai, [])).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: [] }))).toBe(
      '部分文字可读，请核对未读区域或重新审核',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 5. describeVerdict 分支交叉                                                 */
/* -------------------------------------------------------------------------- */

describe('describeVerdict 分支交叉', () => {
  function directHit(riskLevel: 'redline' | 'high' | 'medium' | 'low') {
    return {
      id: 'hit-d',
      ruleId: 'ai-direct',
      ruleIds: ['ai-direct'],
      rules: [],
      term: 'AI 语义识别',
      category: '其他',
      severity: riskLevel === 'redline' || riskLevel === 'high' ? ('high' as const) : ('medium' as const),
      mode: 'word' as const,
      certainty: 'fuzzy' as const,
      similarity: 0.8,
      matchedText: '全网最低价',
      normalizedText: '全网最低价',
      context: 'AI 直接识别',
      start: -1,
      end: -1,
      bbox: { x: 10, y: 10, w: 60, h: 40 },
      wordIndexes: [],
      avgConfidence: null,
      lowConfidence: false,
      origin: 'ai-direct' as const,
      aiRiskLevel: riskLevel,
    };
  }
  function quoteHit(lowConfidence: boolean) {
    return {
      id: 'hit-q',
      ruleId: 'r-med',
      ruleIds: ['r-med'],
      rules: [],
      term: '限时特惠',
      category: '促销合规',
      severity: 'medium' as const,
      mode: 'word' as const,
      certainty: 'exact' as const,
      similarity: 1,
      matchedText: '限时特惠',
      normalizedText: '限时特惠',
      context: '限时特惠 最后一天',
      start: 0,
      end: 4,
      bbox: { x: 100, y: 100, w: 200, h: 40 },
      wordIndexes: [0],
      avgConfidence: lowConfidence ? 40 : 90,
      lowConfidence,
      origin: 'ai' as const,
    };
  }

  it('violation 全部为 direct（0 条转写命中）→ 规则命中 0 处', () => {
    const ai = makeAi({ overall: { conclusion: 'redline', level: 'redline', summary: 's' } });
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: [directHit('redline')] }))).toBe(
      'AI 判定红线必改（红线/高）：1 处命中 · 规则命中 0 处 / AI 直接识别 1 处',
    );
  });

  it('suspected 全低置信度但含 direct → 走「含 direct」分支（不误报为纯低置信度）', () => {
    const ai = makeAi();
    const hits = [quoteHit(true), directHit('medium')];
    expect(deriveStatusFromAi(ai, hits)).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }))).toBe(
      'AI 判定有风险（中/低）：2 处命中，建议人工复核',
    );
  });

  it('suspected 低置信度 + 非低置信度混合 → 走默认「中/低风险」文案', () => {
    const ai = makeAi();
    const hits = [quoteHit(true), { ...quoteHit(false), id: 'hit-q2' }];
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }))).toBe(
      '2 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核',
    );
  });

  it('pending + skipped 且无 reason → 兜底「未配置 API Key」', () => {
    const ai = makeAi({ status: 'skipped' });
    expect(describeVerdict(makeItem({ status: 'pending', ai, matches: [] }))).toBe('未执行：未配置 API Key');
  });

  it('failed 优先输出 item.error；无 error 时兜底「AI 审核失败」', () => {
    expect(describeVerdict(makeItem({ status: 'failed' }))).toBe('AI 审核失败');
    expect(describeVerdict(makeItem({ status: 'failed', error: 'AI 服务限流（429）' }))).toBe(
      'AI 服务限流（429）',
    );
  });
});
