/** 审核判定与统计（纯函数） */
import type {
  AiConclusion,
  AiRiskLevel,
  AiRiskType,
  HumanReview,
  ImageItem,
  ImageStatus,
  MatchHit,
  QueueFilter,
  ReviewSummary,
  Severity,
} from './types';
import { MODE_LABEL } from './rules';

export const STATUS_LABEL: Record<ImageStatus, string> = {
  pending: '待审核',
  processing: '识别中',
  violation: '违规',
  suspected: '疑似',
  passed: '通过',
  failed: '识别失败',
};

export const HUMAN_REVIEW_LABEL: Record<HumanReview, string> = {
  none: '未复核',
  confirmed: '已确认违规',
  false_positive: '已标记误报',
};

/** 最终结论（机器判定 + 人工复核） */
export type FinalConclusion = 'violation' | 'suspected' | 'passed' | 'failed' | 'pending';

export const FINAL_LABEL: Record<FinalConclusion, string> = {
  violation: '违规',
  suspected: '疑似',
  passed: '通过',
  failed: '识别失败',
  pending: '待审核',
};

/** AI 风险等级展示标签（红线 / 高 / 中 / 低 / 灰度） */
export const AI_RISK_LEVEL_LABEL: Record<AiRiskLevel, string> = {
  redline: '红线',
  high: '高',
  medium: '中',
  low: '低',
  gray: '灰度',
};

/** AI 风险类型展示标签（法律强制要求 / 平台审核风险 / 商业建议） */
export const AI_RISK_TYPE_LABEL: Record<AiRiskType, string> = {
  legal: '法律强制要求',
  platform: '平台审核风险',
  business: '商业建议',
};

/** AI 结论展示标签（合规 / 有风险 / 红线必改） */
export const AI_CONCLUSION_LABEL: Record<AiConclusion, string> = {
  compliant: '合规',
  risky: '有风险',
  redline: '红线必改',
};

/** AI 整体等级标签（无 / 红线 / 高 / 中 / 低 / 灰度） */
export function aiOverallLevelLabel(level: AiRiskLevel | 'none'): string {
  return level === 'none' ? '无' : AI_RISK_LEVEL_LABEL[level];
}

/** 命中是否为「确定命中」：精确匹配且 OCR 置信度不低；AI 相关命中（转写 / 直接识别）一律按疑似处理 */
export function hitIsDefinite(hit: MatchHit): boolean {
  if (hit.origin === 'ai' || hit.origin === 'ai-direct') return false;
  return hit.certainty === 'exact' && !hit.lowConfidence;
}

/** 命中的展示确定性：确定 / 疑似 / 疑似（AI 转写）/ 疑似（AI 直接识别） */
export function hitCertaintyLabel(hit: MatchHit): string {
  if (hit.origin === 'ai-direct') return '疑似（AI 直接识别）';
  if (hit.origin === 'ai') return '疑似（AI 转写）';
  if (hit.certainty === 'fuzzy') return '疑似';
  if (hit.lowConfidence) return '疑似（低置信度）';
  return '确定';
}

/**
 * 命中的匹配方式标签：
 * AI 直接识别且未对应到规则库任何规则（虚拟规则 ai-direct）→「AI 语义判定」；
 * 其余沿用规则匹配方式（精确词 / 话术通配 / 正则）。
 */
export function hitModeLabel(hit: MatchHit): string {
  if (hit.origin === 'ai-direct' && hit.ruleId === 'ai-direct') return 'AI 语义判定';
  return MODE_LABEL[hit.mode];
}

/** 由命中列表推导图片的机器状态 */
export function deriveStatus(hits: MatchHit[]): ImageStatus {
  if (!hits.length) return 'passed';
  return hits.some(hitIsDefinite) ? 'violation' : 'suspected';
}

/** 最终结论：人工复核优先于机器判定；识别失败/未审核不参与复核覆盖 */
export function finalConclusion(item: ImageItem): FinalConclusion {
  if (item.status === 'failed') return 'failed';
  if (item.status === 'pending' || item.status === 'processing') return 'pending';
  if (item.humanReview === 'confirmed') return 'violation';
  if (item.humanReview === 'false_positive') return 'passed';
  return item.status;
}

const SEVERITY_ORDER: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

/** 命中列表中的最高严重级别 */
export function highestSeverity(hits: MatchHit[]): Severity | null {
  let best: Severity | null = null;
  for (const hit of hits) {
    if (!best || SEVERITY_ORDER[hit.severity] > SEVERITY_ORDER[best]) best = hit.severity;
  }
  return best;
}

/** 命中词摘要：去重后的规则词，逗号分隔，超出截断 */
export function summarizeHitTerms(hits: MatchHit[], max = 4): string {
  const terms: string[] = [];
  for (const hit of hits) {
    if (!terms.includes(hit.term)) terms.push(hit.term);
    if (terms.length >= max) break;
  }
  if (!terms.length) return '';
  const suffix = hits.length > terms.length ? ` 等 ${hits.length} 处` : '';
  return `${terms.join('、')}${suffix}`;
}

/** 队列筛选 */
export function matchesFilter(item: ImageItem, filter: QueueFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'pending':
      return item.status === 'pending' || item.status === 'processing';
    case 'unreviewed':
      return (item.status === 'violation' || item.status === 'suspected') && item.humanReview === 'none';
    default:
      return item.status === filter;
  }
}

/** 计算审核统计 */
export function computeReviewSummary(items: ImageItem[]): ReviewSummary {
  const summary: ReviewSummary = {
    total: items.length,
    pending: 0,
    processing: 0,
    violation: 0,
    suspected: 0,
    passed: 0,
    failed: 0,
    unreviewed: 0,
    confirmed: 0,
    falsePositive: 0,
    finalViolation: 0,
    finalPassed: 0,
    finalSuspected: 0,
    totalHits: 0,
    highHits: 0,
    mediumHits: 0,
    lowHits: 0,
    fuzzyHits: 0,
    aiAssisted: 0,
    aiFailed: 0,
    aiHits: 0,
    aiDirectHits: 0,
    aiGrayFindings: 0,
    aiPromptTokens: 0,
    aiCompletionTokens: 0,
    aiTotalTokens: 0,
  };

  for (const item of items) {
    if (item.status === 'pending') summary.pending += 1;
    else if (item.status === 'processing') summary.processing += 1;
    else if (item.status === 'violation') summary.violation += 1;
    else if (item.status === 'suspected') summary.suspected += 1;
    else if (item.status === 'passed') summary.passed += 1;
    else if (item.status === 'failed') summary.failed += 1;

    if ((item.status === 'violation' || item.status === 'suspected') && item.humanReview === 'none') {
      summary.unreviewed += 1;
    }
    if (item.humanReview === 'confirmed') summary.confirmed += 1;
    if (item.humanReview === 'false_positive') summary.falsePositive += 1;

    const final = finalConclusion(item);
    if (final === 'violation') summary.finalViolation += 1;
    else if (final === 'passed') summary.finalPassed += 1;
    else if (final === 'suspected') summary.finalSuspected += 1;

    if (item.ai?.status === 'ok') summary.aiAssisted += 1;
    if (item.ai?.status === 'error') summary.aiFailed += 1;
    // token 用量累计：只要有 usage 就计入（不限 ai.status——失败尝试消耗的 token 同样是成本）
    const usage = item.ai?.usage;
    if (usage) {
      summary.aiPromptTokens += usage.promptTokens;
      summary.aiCompletionTokens += usage.completionTokens;
      summary.aiTotalTokens += usage.totalTokens;
    }
    // AI 灰度提醒（riskLevel='gray'）只做提醒、不生成命中，单独统计
    for (const finding of item.ai?.findings ?? []) {
      if (finding.riskLevel === 'gray') summary.aiGrayFindings += 1;
    }

    for (const hit of item.matches) {
      summary.totalHits += 1;
      if (hit.severity === 'high') summary.highHits += 1;
      else if (hit.severity === 'medium') summary.mediumHits += 1;
      else summary.lowHits += 1;
      if (!hitIsDefinite(hit)) summary.fuzzyHits += 1;
      if (hit.origin === 'ai' || hit.origin === 'ai-direct') summary.aiHits += 1;
      if (hit.origin === 'ai-direct') summary.aiDirectHits += 1;
    }
  }
  return summary;
}
