import { describe, expect, it } from 'vitest';
import {
  AI_UNREADABLE_MESSAGE,
  computeReviewSummary,
  deriveStatusFromAi,
  describeVerdict,
  finalConclusion,
  FINAL_LABEL,
  highestSeverity,
  hitCertaintyLabel,
  hitDisplaySeverity,
  hitIsDefinite,
  hitRiskTier,
  matchesFilter,
  RISK_DISPLAY_LABEL,
  RISK_TIER_LOW_CONFIDENCE_CAP,
  RISK_TIER_SUSPECTED_MIN,
  RISK_TIER_VIOLATION,
  STATUS_LABEL,
  summarizeHitTerms,
  aiStatusError,
} from '../audit';
import { buildDocFromText, matchRules } from '../matcher';
import type { AiAssistResult, AiFinding, AiQuote, ImageItem, MatchHit, Rule } from '../types';

function makeHit(partial: Partial<MatchHit> = {}): MatchHit {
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
    origin: 'ai',
    ...partial,
  };
}

/** AI 直接识别命中（ai-direct，带 aiRiskLevel） */
function makeDirectHit(riskLevel: 'redline' | 'high' | 'medium' | 'low', partial: Partial<MatchHit> = {}): MatchHit {
  const severity = riskLevel === 'redline' || riskLevel === 'high' ? 'high' : riskLevel === 'low' ? 'low' : 'medium';
  return makeHit({
    id: 'hit-direct',
    ruleId: 'ai-direct',
    ruleIds: ['ai-direct'],
    term: 'AI 语义识别',
    category: '其他',
    severity,
    certainty: 'fuzzy',
    similarity: 0.8,
    matchedText: '全网最低价',
    normalizedText: '全网最低价',
    context: 'AI 直接识别：绝对化用语',
    start: -1,
    end: -1,
    wordIndexes: [],
    origin: 'ai-direct',
    aiRiskLevel: riskLevel,
    ...partial,
  });
}

function makeQuote(text: string, partial: Partial<AiQuote> = {}): AiQuote {
  return {
    text,
    bbox: { x: 10, y: 10, w: 400, h: 60 },
    confidence: 92,
    stylized: false,
    ...partial,
  };
}

function makeFinding(partial: Partial<AiFinding> = {}): AiFinding {
  return {
    quote: '全网最低价',
    issue: '绝对化用语',
    riskLevel: 'redline',
    riskType: 'legal',
    ruleIds: [],
    bbox: { x: 10, y: 10, w: 200, h: 60 },
    confidence: 90,
    reason: '广告法禁用绝对化表述',
    suggestion: '改为「活动价」',
    pending: [],
    ...partial,
  };
}

interface MakeAiOptions {
  status?: AiAssistResult['status'];
  conclusion?: 'compliant' | 'risky' | 'redline';
  level?: 'none' | 'redline' | 'high' | 'medium' | 'low' | 'gray';
  findings?: AiFinding[];
  quotes?: AiQuote[];
  readable?: 'clear' | 'partial' | 'unreadable';
  error?: string;
  reason?: string;
}

/** 构造一份 AI 结果（默认：ok / 合规 / 无发现 / 2 行转写） */
function makeAi(options: MakeAiOptions = {}): AiAssistResult {
  const conclusion = options.conclusion ?? 'compliant';
  const level = options.level ?? 'none';
  return {
    status: options.status ?? 'ok',
    model: 'deepseek-flash',
    ms: 1200,
    readable: options.readable ?? 'clear',
    quotes: options.quotes ?? [makeQuote('7天根治痘痘'), makeQuote('无效退款')],
    overall: { conclusion, level, summary: '一句话结论' },
    findings: options.findings ?? [],
    pending: [],
    terms: [],
    ...(options.error ? { error: options.error } : {}),
    ...(options.reason ? { reason: options.reason } : {}),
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

/* -------------------------------------------------------------------------- */
/* hitRiskTier（PRD §7.2）                                                     */
/* -------------------------------------------------------------------------- */

describe('hitRiskTier：命中风险档', () => {
  it('常量与档位阈值', () => {
    expect(RISK_TIER_VIOLATION).toBe(3);
    expect(RISK_TIER_SUSPECTED_MIN).toBe(1);
    expect(RISK_TIER_LOW_CONFIDENCE_CAP).toBe(2);
  });

  it('ai-direct：红线→4 / 高→3 / 中→2 / 低→1', () => {
    expect(hitRiskTier(makeDirectHit('redline'))).toBe(4);
    expect(hitRiskTier(makeDirectHit('high'))).toBe(3);
    expect(hitRiskTier(makeDirectHit('medium'))).toBe(2);
    expect(hitRiskTier(makeDirectHit('low'))).toBe(1);
  });

  it('AI 转写命中：取规则 severity（高→3 / 中→2 / 低→1，本地规则无红线档）', () => {
    expect(hitRiskTier(makeHit({ severity: 'high' }))).toBe(3);
    expect(hitRiskTier(makeHit({ severity: 'medium' }))).toBe(2);
    expect(hitRiskTier(makeHit({ severity: 'low' }))).toBe(1);
  });

  it('同处合并（severity 中 + aiRiskLevel 红线）取更高档 → 4', () => {
    expect(hitRiskTier(makeHit({ severity: 'medium', aiRiskLevel: 'redline', origin: 'ai' }))).toBe(4);
    expect(hitRiskTier(makeHit({ severity: 'low', aiRiskLevel: 'high' }))).toBe(3);
  });

  it('低置信度转写命中（origin=ai）只封顶转写档：severity 高 → 2；带 aiRiskLevel 时不封顶（取更高档）', () => {
    expect(hitRiskTier(makeHit({ severity: 'high', lowConfidence: true }))).toBe(2);
    // 同处吸收 ai-direct 的红线 / 高发现（aiRiskLevel 档不受低置信度封顶）→ 4 / 3
    expect(hitRiskTier(makeHit({ severity: 'high', lowConfidence: true, aiRiskLevel: 'redline' }))).toBe(4);
    expect(hitRiskTier(makeHit({ severity: 'high', lowConfidence: true, aiRiskLevel: 'high' }))).toBe(3);
    expect(hitRiskTier(makeHit({ severity: 'high', lowConfidence: true, aiRiskLevel: 'medium' }))).toBe(2);
  });

  it('低置信度封顶只作用于 origin=ai：ai-direct 低置信度红线仍为 4', () => {
    expect(hitRiskTier(makeDirectHit('redline', { lowConfidence: true }))).toBe(4);
    expect(hitRiskTier(makeDirectHit('high', { lowConfidence: true }))).toBe(3);
    expect(hitRiskTier(makeDirectHit('medium', { lowConfidence: true }))).toBe(2);
  });

  it('origin 缺省（历史数据）按 ai 处理：低置信度 + 高 → 2', () => {
    expect(hitRiskTier(makeHit({ severity: 'high', lowConfidence: true, origin: undefined }))).toBe(2);
    expect(hitRiskTier(makeHit({ severity: 'high', origin: undefined }))).toBe(3);
  });

  it('aiRiskLevel 为 gray 不抬档', () => {
    expect(hitRiskTier(makeHit({ severity: 'low', aiRiskLevel: 'gray' }))).toBe(1);
    expect(hitRiskTier(makeHit({ severity: 'medium', aiRiskLevel: 'gray' }))).toBe(2);
  });
});

describe('hitDisplaySeverity / RISK_DISPLAY_LABEL：三档展示口径', () => {
  it('展示文案：明确违规 / 中风险 / 低风险', () => {
    expect(RISK_DISPLAY_LABEL).toEqual({ high: '明确违规', medium: '中风险', low: '低风险' });
  });

  it('按生效风险档归并三档：≥3 明确违规、2 中风险、1 低风险', () => {
    expect(hitDisplaySeverity(makeHit({ severity: 'high' }))).toBe('high');
    expect(hitDisplaySeverity(makeHit({ severity: 'medium' }))).toBe('medium');
    expect(hitDisplaySeverity(makeHit({ severity: 'low' }))).toBe('low');
    expect(hitDisplaySeverity(makeDirectHit('redline'))).toBe('high');
    expect(hitDisplaySeverity(makeDirectHit('high'))).toBe('high');
    expect(hitDisplaySeverity(makeDirectHit('medium'))).toBe('medium');
    expect(hitDisplaySeverity(makeDirectHit('low'))).toBe('low');
  });

  it('同处合并按更高档展示：转写中风险 + direct 红线 → 明确违规（红）', () => {
    expect(hitDisplaySeverity(makeHit({ severity: 'medium', aiRiskLevel: 'redline' }))).toBe('high');
    expect(hitDisplaySeverity(makeHit({ severity: 'medium', aiRiskLevel: 'high' }))).toBe('high');
    expect(hitDisplaySeverity(makeHit({ severity: 'medium', aiRiskLevel: 'medium' }))).toBe('medium');
  });

  it('低置信度转写命中封顶为中 → 中风险；带 direct 红线不封顶 → 明确违规', () => {
    expect(hitDisplaySeverity(makeHit({ severity: 'high', lowConfidence: true }))).toBe('medium');
    expect(hitDisplaySeverity(makeHit({ severity: 'high', lowConfidence: true, aiRiskLevel: 'redline' }))).toBe('high');
    expect(hitDisplaySeverity(makeDirectHit('redline', { lowConfidence: true }))).toBe('high');
  });
});

/* -------------------------------------------------------------------------- */
/* 真值表 19 行（PRD §7.4 / 架构 §7.2）                                         */
/* -------------------------------------------------------------------------- */

describe('deriveStatusFromAi + describeVerdict：真值表 19 行', () => {
  it('#1 合规 + 无发现 + 无命中 → 通过', () => {
    const ai = makeAi();
    const hits: MatchHit[] = [];
    expect(deriveStatusFromAi(ai, hits)).toBe('passed');
    expect(describeVerdict(makeItem({ status: 'passed', ai, matches: hits }))).toBe(
      'AI 审核通过：未发现违规风险（转写 2 行）',
    );
  });

  it('#2 合规 + 转写命中（中） → 疑似', () => {
    const ai = makeAi();
    const hits = [makeHit({ severity: 'medium' })];
    expect(deriveStatusFromAi(ai, hits)).toBe('suspected');
    const verdict = describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }));
    expect(verdict).toContain('AI 转写经规则库复核，中/低风险');
    expect(verdict).toBe('1 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核');
  });

  it('#3 合规 + 转写命中（高） → 违规', () => {
    const ai = makeAi();
    const hits = [makeHit({ severity: 'high' })];
    expect(deriveStatusFromAi(ai, hits)).toBe('violation');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: hits }))).toBe(
      '1 处命中 · 最高风险「高」（AI 转写经规则库复核）',
    );
  });

  it('#4 合规 + 低置信度转写命中（高） → 疑似（封顶中档）', () => {
    const ai = makeAi();
    const hits = [makeHit({ severity: 'high', lowConfidence: true, avgConfidence: 40 })];
    expect(deriveStatusFromAi(ai, hits)).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }))).toBe(
      '1 处疑似命中（AI 转写·低置信度），建议人工复核',
    );
  });

  it('#5 合规 + 1 条灰度 finding → 通过（灰度只提醒）', () => {
    const ai = makeAi({ findings: [makeFinding({ riskLevel: 'gray' })] });
    const hits: MatchHit[] = [];
    expect(deriveStatusFromAi(ai, hits)).toBe('passed');
    expect(describeVerdict(makeItem({ status: 'passed', ai, matches: hits }))).toBe(
      'AI 审核通过（另有 1 项灰度提醒，可保留需补备注）',
    );
  });

  it('#6 有风险（中）+ 1 条 direct → 疑似', () => {
    const ai = makeAi({ conclusion: 'risky', level: 'medium' });
    const hits = [makeDirectHit('medium')];
    expect(deriveStatusFromAi(ai, hits)).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }))).toBe(
      'AI 判定有风险（中/低）：1 处命中，建议人工复核',
    );
  });

  it('#7 有风险（中）但未定位到命中 → 疑似', () => {
    const ai = makeAi({ conclusion: 'risky', level: 'medium' });
    expect(deriveStatusFromAi(ai, [])).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: [] }))).toBe(
      'AI 判定有风险（中/低），未定位到具体表述，请人工复核',
    );
  });

  it('#8 红线必改 + direct 1 + 转写 1 → 违规', () => {
    const ai = makeAi({ conclusion: 'redline', level: 'redline' });
    const hits = [makeDirectHit('redline'), makeHit({ id: 'hit-2', severity: 'high' })];
    expect(deriveStatusFromAi(ai, hits)).toBe('violation');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: hits }))).toBe(
      'AI 判定红线必改（红线/高）：2 处命中 · 规则命中 1 处 / AI 直接识别 1 处',
    );
  });

  it('#9 红线必改（高）但未定位到命中 → 违规', () => {
    const ai = makeAi({ conclusion: 'redline', level: 'high' });
    expect(deriveStatusFromAi(ai, [])).toBe('violation');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: [] }))).toBe(
      'AI 判定红线必改（未定位到具体表述），请人工复核',
    );
  });

  it('#10 overall 有风险 + direct 中 + 转写高 → 取最高档（违规）', () => {
    const ai = makeAi({ conclusion: 'risky', level: 'medium' });
    const hits = [makeDirectHit('medium'), makeHit({ id: 'hit-2', severity: 'high' })];
    expect(deriveStatusFromAi(ai, hits)).toBe('violation');
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: hits }))).toContain('2 处命中');
  });

  it('#11 readable=unreadable 且无命中无发现 → 审核失败（不是通过）', () => {
    const ai = makeAi({ readable: 'unreadable', quotes: [] });
    expect(deriveStatusFromAi(ai, [])).toBe('failed');
    expect(aiStatusError(ai, 'failed')).toBe(AI_UNREADABLE_MESSAGE);
    const item = makeItem({ status: 'failed', ai, matches: [], error: aiStatusError(ai, 'failed') });
    expect(describeVerdict(item)).toBe('AI 未能读出图片文字（readable=unreadable），请人工复核该图片');
  });

  it('#12 readable=partial 且无命中 → 待复核', () => {
    const ai = makeAi({ readable: 'partial' });
    expect(deriveStatusFromAi(ai, [])).toBe('suspected');
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: [] }))).toBe(
      '部分文字可读，请核对未读区域或重新审核',
    );
  });

  it('#13 ai.status=error → 审核失败，verdict 为中文错误原因', () => {
    const ai = makeAi({ status: 'error', error: 'AI 服务限流（429）：请求过于频繁，请稍后重试' });
    expect(deriveStatusFromAi(ai, [])).toBe('failed');
    expect(aiStatusError(ai, 'failed')).toBe('AI 服务限流（429）：请求过于频繁，请稍后重试');
    expect(
      describeVerdict(makeItem({ status: 'failed', ai, matches: [], error: ai.error })),
    ).toBe('AI 服务限流（429）：请求过于频繁，请稍后重试');
  });

  it('#14 ai.status=cancelled → 待审核（不计失败）', () => {
    const ai = makeAi({ status: 'cancelled' });
    expect(deriveStatusFromAi(ai, [])).toBe('pending');
    expect(describeVerdict(makeItem({ status: 'pending', ai, matches: [] }))).toBe('已取消，未完成审核');
  });

  it('#15 ai.status=skipped（历史兼容）→ 待审核', () => {
    const ai = makeAi({ status: 'skipped', reason: '未配置 API Key' });
    expect(deriveStatusFromAi(ai, [])).toBe('pending');
    expect(describeVerdict(makeItem({ status: 'pending', ai, matches: [] }))).toBe('未执行：未配置 API Key');
  });

  it('#16 ai.status=running → 审核中', () => {
    const ai = makeAi({ status: 'running' });
    expect(deriveStatusFromAi(ai, [])).toBe('processing');
    expect(describeVerdict(makeItem({ status: 'processing', ai, matches: [] }))).toBe('AI 审核中…');
  });

  it('#17 无 ai + 文件校验 / 解码失败 → 审核失败（入队直接置 failed，不调用状态推导）', () => {
    const item = makeItem({ status: 'failed', error: '图片解码失败，文件可能已损坏' });
    expect(item.ai).toBeUndefined();
    expect(describeVerdict(item)).toBe('图片解码失败，文件可能已损坏');
    // 无 ai 且无命中时，deriveStatusFromAi 按兜底路径返回 passed（该路径不会走到）
    expect(deriveStatusFromAi(undefined, [])).toBe('passed');
  });

  it('#18 人工复核 confirmed：机器状态不变，最终结论=违规', () => {
    const ai = makeAi();
    const item = makeItem({ status: 'passed', ai, matches: [], humanReview: 'confirmed' });
    expect(finalConclusion(item)).toBe('violation');
    expect(item.status).toBe('passed');
  });

  it('#19 人工复核 false_positive：机器状态不变，最终结论=通过', () => {
    const ai = makeAi({ conclusion: 'redline', level: 'redline' });
    const item = makeItem({
      status: 'violation',
      ai,
      matches: [makeDirectHit('redline')],
      humanReview: 'false_positive',
    });
    expect(finalConclusion(item)).toBe('passed');
    expect(item.status).toBe('violation');
  });
});

/* -------------------------------------------------------------------------- */
/* describeVerdict 模板（架构 §6.4）                                           */
/* -------------------------------------------------------------------------- */

describe('describeVerdict：结论区文案模板', () => {
  it('pending（无 ai）', () => {
    expect(describeVerdict(makeItem({ status: 'pending' }))).toBe('尚未审核，点击下方按钮开始。');
  });

  it('failed（无 error 时兜底文案）', () => {
    expect(describeVerdict(makeItem({ status: 'failed' }))).toBe('AI 审核失败');
    expect(describeVerdict(makeItem({ status: 'failed', error: '文件为空（0 字节）' }))).toBe('文件为空（0 字节）');
  });

  it('passed 默认文案带转写行数', () => {
    const ai = makeAi({ quotes: [makeQuote('a'), makeQuote('b'), makeQuote('c')] });
    expect(describeVerdict(makeItem({ status: 'passed', ai, matches: [] }))).toBe(
      'AI 审核通过：未发现违规风险（转写 3 行）',
    );
  });

  it('violation 含 direct：N / X / Y 三个数字', () => {
    const ai = makeAi({ conclusion: 'redline', level: 'redline' });
    const hits = [
      makeDirectHit('redline', { id: 'hit-1' }),
      makeDirectHit('high', { id: 'hit-2' }),
      makeHit({ id: 'hit-3', severity: 'high' }),
      makeHit({ id: 'hit-4', severity: 'medium' }),
      makeHit({ id: 'hit-5', severity: 'low' }),
    ];
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: hits }))).toBe(
      'AI 判定红线必改（红线/高）：5 处命中 · 规则命中 3 处 / AI 直接识别 2 处',
    );
  });

  it('violation 全转写命中：最高风险标签取 hitRiskTier 最大者', () => {
    const ai = makeAi();
    const hits = [makeHit({ severity: 'medium' }), makeHit({ id: 'hit-2', severity: 'high' })];
    expect(describeVerdict(makeItem({ status: 'violation', ai, matches: hits }))).toBe(
      '2 处命中 · 最高风险「高」（AI 转写经规则库复核）',
    );
  });

  it('suspected 全低置信度（2 处）', () => {
    const ai = makeAi();
    const hits = [
      makeHit({ severity: 'high', lowConfidence: true }),
      makeHit({ id: 'hit-2', severity: 'medium', lowConfidence: true }),
    ];
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }))).toBe(
      '2 处疑似命中（AI 转写·低置信度），建议人工复核',
    );
  });

  it('suspected 默认（全转写）', () => {
    const ai = makeAi();
    const hits = [makeHit({ severity: 'medium' }), makeHit({ id: 'hit-2', severity: 'low' })];
    expect(describeVerdict(makeItem({ status: 'suspected', ai, matches: hits }))).toBe(
      '2 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 标签与确定性                                                                */
/* -------------------------------------------------------------------------- */

describe('hitCertaintyLabel / hitIsDefinite / 状态标签', () => {
  it('hitCertaintyLabel 四种取值', () => {
    expect(hitCertaintyLabel(makeDirectHit('redline'))).toBe('AI 判定（红线）');
    expect(hitCertaintyLabel(makeDirectHit('low'))).toBe('AI 判定（低）');
    expect(hitCertaintyLabel(makeHit({ certainty: 'exact' }))).toBe('确定（AI 转写）');
    expect(hitCertaintyLabel(makeHit({ certainty: 'fuzzy', similarity: 0.8 }))).toBe('疑似（AI 转写）');
    expect(hitCertaintyLabel(makeHit({ certainty: 'exact', lowConfidence: true }))).toBe(
      '疑似（AI 转写·低置信度）',
    );
    // ai-direct 无 aiRiskLevel 时兜底
    expect(hitCertaintyLabel(makeHit({ origin: 'ai-direct' }))).toBe('AI 判定');
  });

  it('hitIsDefinite 收窄为「ai + exact + 非低置信度」（仅展示/导出用；origin 缺省兜底视为 ai）', () => {
    expect(hitIsDefinite(makeHit({ certainty: 'exact' }))).toBe(true);
    expect(hitIsDefinite(makeHit({ certainty: 'fuzzy' }))).toBe(false);
    expect(hitIsDefinite(makeHit({ lowConfidence: true }))).toBe(false);
    expect(hitIsDefinite(makeDirectHit('redline'))).toBe(false);
    // origin 缺省（历史数据）与 hitRiskTier / 导出一致，按 'ai' 兜底
    expect(hitIsDefinite(makeHit({ origin: undefined, certainty: 'exact' }))).toBe(true);
    expect(hitIsDefinite(makeHit({ origin: undefined, certainty: 'exact', lowConfidence: true }))).toBe(false);
  });

  it('STATUS_LABEL / FINAL_LABEL 文案', () => {
    expect(STATUS_LABEL.pending).toBe('待审核');
    expect(STATUS_LABEL.processing).toBe('审核中');
    expect(STATUS_LABEL.violation).toBe('违规');
    expect(STATUS_LABEL.suspected).toBe('疑似');
    expect(STATUS_LABEL.passed).toBe('通过');
    expect(STATUS_LABEL.failed).toBe('审核失败');
    expect(FINAL_LABEL.failed).toBe('审核失败');
    expect(FINAL_LABEL.pending).toBe('待审核');
    expect(FINAL_LABEL.violation).toBe('违规');
  });
});

/* -------------------------------------------------------------------------- */
/* finalConclusion / 统计                                                      */
/* -------------------------------------------------------------------------- */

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
      makeItem({
        id: '4',
        status: 'suspected',
        humanReview: 'confirmed',
        matches: [makeHit({ certainty: 'fuzzy', severity: 'low' })],
      }),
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
    expect(summary.unreviewed).toBe(2);
    expect(summary.confirmed).toBe(1);
    expect(summary.falsePositive).toBe(1);
    expect(summary.finalViolation).toBe(2);
    expect(summary.finalPassed).toBe(2);
    expect(summary.finalSuspected).toBe(1);
    expect(summary.totalHits).toBe(5);
    expect(summary.highHits).toBe(2);
    expect(summary.mediumHits).toBe(2);
    expect(summary.lowHits).toBe(1);
    // v17：aiHits 累加全部命中（已无本地 OCR 命中）；aiDirectHits 仅 ai-direct
    expect(summary.aiHits).toBe(5);
    expect(summary.aiDirectHits).toBe(0);
    // fuzzyHits = 非确定命中（!hitIsDefinite）：item3 一条 + item4 一条
    expect(summary.fuzzyHits).toBe(2);
  });

  it('aiHits / aiDirectHits / fuzzyHits 口径（含 direct 与低置信度）', () => {
    const items: ImageItem[] = [
      makeItem({
        id: '1',
        status: 'violation',
        matches: [
          makeDirectHit('redline'),
          makeHit({ id: 'hit-2', certainty: 'exact' }),
          makeHit({ id: 'hit-3', certainty: 'fuzzy', similarity: 0.8 }),
          makeHit({ id: 'hit-4', certainty: 'exact', lowConfidence: true }),
        ],
      }),
    ];
    const summary = computeReviewSummary(items);
    expect(summary.totalHits).toBe(4);
    expect(summary.aiHits).toBe(4);
    expect(summary.aiDirectHits).toBe(1);
    // direct（fuzzy）+ fuzzy + lowConfidence 均为非确定命中
    expect(summary.fuzzyHits).toBe(3);
  });

  it('空列表返回全 0', () => {
    const summary = computeReviewSummary([]);
    expect(summary.total).toBe(0);
    expect(summary.totalHits).toBe(0);
    expect(summary.aiHits).toBe(0);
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
        ai: { status: 'ok', usage: { promptTokens: 1234, completionTokens: 234, totalTokens: 1468 } },
      }),
      makeItem({
        id: 'ai-2',
        status: 'failed',
        ai: {
          status: 'error',
          error: 'AI 输出被截断（finish_reason=length）',
          attempts: 2,
          usage: { promptTokens: 300, completionTokens: 110, totalTokens: 410 },
        },
      }),
      makeItem({
        id: 'ai-3',
        status: 'passed',
        ai: { status: 'ok', usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } },
      }),
      // 无 usage / 无 ai / skipped：不计入
      makeItem({ id: 'ai-4', status: 'passed', ai: { status: 'ok' } }),
      makeItem({ id: 'ai-5', status: 'pending', ai: { status: 'skipped', reason: '未配置 API Key' } }),
      makeItem({ id: 'ai-6', status: 'passed' }),
    ];
    const summary = computeReviewSummary(items);
    expect(summary.aiPromptTokens).toBe(1234 + 300 + 100);
    expect(summary.aiCompletionTokens).toBe(234 + 110 + 20);
    expect(summary.aiTotalTokens).toBe(1468 + 410 + 120);
    // ai-1 / ai-3 / ai-4 为 ok
    expect(summary.aiAssisted).toBe(3);
    expect(summary.aiFailed).toBe(1);
  });

  it('灰度提醒单独统计（不生成命中、不影响状态）', () => {
    const items: ImageItem[] = [
      makeItem({
        id: '1',
        status: 'passed',
        ai: makeAi({
          findings: [
            makeFinding({ riskLevel: 'gray' }),
            makeFinding({ riskLevel: 'gray', quote: '第二项' }),
            makeFinding({ riskLevel: 'redline' }),
          ],
        }),
        matches: [],
      }),
    ];
    const summary = computeReviewSummary(items);
    expect(summary.aiGrayFindings).toBe(2);
    expect(summary.totalHits).toBe(0);
    expect(summary.passed).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* 辅助函数                                                                    */
/* -------------------------------------------------------------------------- */

describe('辅助函数', () => {
  it('highestSeverity / summarizeHitTerms', () => {
    const hits = [
      makeHit({ severity: 'low', term: 'A' }),
      makeHit({ severity: 'high', term: 'B' }),
      makeHit({ severity: 'medium', term: 'C' }),
    ];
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

  it('aiStatusError：仅 failed 且 ai.status=ok（不可读）时返回文案', () => {
    const unreadable = makeAi({ readable: 'unreadable' });
    expect(aiStatusError(unreadable, 'failed')).toBe(AI_UNREADABLE_MESSAGE);
    expect(aiStatusError(unreadable, 'passed')).toBeUndefined();
    expect(aiStatusError(makeAi({ status: 'running' }), 'failed')).toBeUndefined();
    expect(aiStatusError(undefined, 'failed')).toBeUndefined();
    expect(aiStatusError(makeAi({ status: 'error', error: 'AI 请求参数错误（400）' }), 'failed')).toBe(
      'AI 请求参数错误（400）',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 端到端（匹配 → 状态）                                                        */
/* -------------------------------------------------------------------------- */

describe('端到端（匹配 → 状态）', () => {
  it('演示文案「7天根治痘痘 无效退款」命中并判定违规', () => {
    const rules: Rule[] = [
      {
        id: '1',
        term: '根治',
        aliases: [],
        category: '医疗功效',
        severity: 'high',
        mode: 'word',
        description: '',
        enabled: true,
        source: 'builtin',
      },
      {
        id: '2',
        term: '无效退款',
        aliases: [],
        category: '虚假承诺',
        severity: 'high',
        mode: 'word',
        description: '',
        enabled: true,
        source: 'builtin',
      },
      {
        id: '3',
        term: '无副作用',
        aliases: [],
        category: '医疗功效',
        severity: 'high',
        mode: 'word',
        description: '',
        enabled: true,
        source: 'builtin',
      },
    ];
    const doc = buildDocFromText('7天根治痘痘 无效退款 无副作用');
    const hits = matchRules(doc, rules);
    expect(hits.map((h) => h.term).sort()).toEqual(['根治', '无副作用', '无效退款'].sort());
    // 规则命中未标 origin（历史数据形态）→ 视为 'ai' 转写命中，severity=high → tier 3 → 违规
    expect(deriveStatusFromAi(undefined, hits)).toBe('violation');
  });
});
