/**
 * 审核判定与统计（纯函数）。
 *
 * v17 判定口径（唯一入口）：
 * - `hitRiskTier(hit)`：单条命中的风险档（红线 4 / 高 3 / 中 2 / 低 1），
 *   取 `max(tier(severity), tier(aiRiskLevel))`，并叠加「低置信度或模糊转写命中封顶中档」一条约束；
 * - `deriveStatusFromAi(ai, hits)`：由 AI 结果 + 命中列表推导图片机器状态（全仓唯一状态入口）；
 * - `describeVerdict(item)`：结论区一句话说明；
 * - `hitIsDefinite` 仅用于展示与导出，**不再参与状态推导**。
 *
 * 注意：本模块不 import `ai.ts`，避免与 `ai.ts` 形成循环依赖。
 */
import type {
  AiAssistResult,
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
import { LOW_CONFIDENCE_THRESHOLD } from './matcher';
import { MODE_LABEL } from './rules';

/* ---------------------------- 展示标签 ---------------------------- */

export const STATUS_LABEL: Record<ImageStatus, string> = {
  pending: '待审核',
  processing: '审核中',
  violation: '违规',
  suspected: '疑似',
  passed: '通过',
  failed: '审核失败',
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
  failed: '审核失败',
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

/**
 * 命中是否为「确定命中」——v17 起仅用于展示与导出（不再参与状态推导）。
 * 语义收窄为：AI 转写命中且精确匹配且非低置信度。
 * `origin` 缺省（历史数据）与 `hitRiskTier` / 导出保持同一兜底：视为 `'ai'`。
 */
export function hitIsDefinite(hit: MatchHit): boolean {
  return (hit.origin ?? 'ai') === 'ai' && hit.certainty === 'exact' && !hit.lowConfidence;
}

/**
 * 命中的展示确定性标签（v17 重定义）：
 * - ai-direct → `AI 判定（红线|高|中|低）`；
 * - ai 且低置信度 → `疑似（AI 转写·低置信度）`；
 * - ai 且精确 → `确定（AI 转写）`；
 * - 其余 → `疑似（AI 转写）`。
 */
export function hitCertaintyLabel(hit: MatchHit): string {
  if (hit.origin === 'ai-direct') {
    return hit.aiRiskLevel ? `AI 判定（${AI_RISK_LEVEL_LABEL[hit.aiRiskLevel]}）` : 'AI 判定';
  }
  if (hit.lowConfidence) return '疑似（AI 转写·低置信度）';
  if (hit.certainty === 'exact') return '确定（AI 转写）';
  return '疑似（AI 转写）';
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

/* ---------------------------- 风险档 ---------------------------- */

/** 风险档：0=无 1=低 2=中 3=高 4=红线 */
export type RiskTier = 0 | 1 | 2 | 3 | 4;
/** 命中档 ≥ 3 → 违规 */
export const RISK_TIER_VIOLATION = 3;
/** 命中档 ≥ 1 → 疑似 */
export const RISK_TIER_SUSPECTED_MIN = 1;
/** 低置信度转写命中封顶「中」档 */
export const RISK_TIER_LOW_CONFIDENCE_CAP = 2;
/** 词平均置信度阈值（与 matcher 共用同一来源） */
export const HIT_LOW_CONFIDENCE_THRESHOLD = LOW_CONFIDENCE_THRESHOLD;

const SEVERITY_TIER: Record<Severity, RiskTier> = { high: 3, medium: 2, low: 1 };
const AI_RISK_TIER: Record<AiRiskLevel, RiskTier> = { redline: 4, high: 3, medium: 2, low: 1, gray: 0 };

/** 风险档 → 展示标签（红线 / 高 / 中 / 低） */
const RISK_TIER_LABEL: Record<RiskTier, string> = { 0: '低', 1: '低', 2: '中', 3: '高', 4: '红线' };

/**
 * 单条命中的风险档（PRD §7.2）：
 *   tier = max(转写档, direct 档)
 *   - 转写档 = tier(severity)；若 `origin === 'ai'`（转写复核命中）且低置信或模糊匹配 → 封顶为 2（中）
 *   - direct 档 = tier(aiRiskLevel)（**不参与低置信度封顶**）
 * 注：origin 缺省（历史数据）视为 'ai'；灰度 finding 不会落成命中（tier 0 仅作兜底）；
 *     低置信度封顶只作用于「转写规则来源」的档位：纯转写低置信度仍封顶 2（中 → 疑似），
 *     但同处吸收了 ai-direct 的红线 / 高发现时，按 aiRiskLevel 档位判违规（不出现「AI 判红线、状态疑似」）。
 */
export function hitRiskTier(hit: MatchHit): RiskTier {
  const severityTier = SEVERITY_TIER[hit.severity] ?? 0;
  const directTier = hit.aiRiskLevel ? (AI_RISK_TIER[hit.aiRiskLevel] ?? 0) : 0;
  const origin = hit.origin ?? 'ai';
  const quoteTier =
    origin === 'ai' && (hit.lowConfidence || hit.certainty === 'fuzzy') ? Math.min(severityTier, RISK_TIER_LOW_CONFIDENCE_CAP) : severityTier;
  return Math.max(quoteTier, directTier) as RiskTier;
}

/**
 * 展示用风险等级：按生效风险档 hitRiskTier 归并为三档（与界面三色一一对应）：
 *   ≥ 3 → 'high'（明确违规 / 红）；2 → 'medium'（中风险 / 橙）；≤ 1 → 'low'（低风险 / 蓝）。
 * 说明：同处合并后的命中（如转写中风险 + direct 红线）按生效档取最高，展示颜色与判定口径保持一致。
 */
export function hitDisplaySeverity(hit: MatchHit): Severity {
  const tier = hitRiskTier(hit);
  if (tier >= RISK_TIER_VIOLATION) return 'high';
  if (tier >= 2) return 'medium';
  return 'low';
}

/** 三档风险展示文案（红=明确违规 / 橙=中风险 / 蓝=低风险） */
export const RISK_DISPLAY_LABEL: Record<Severity, string> = {
  high: '明确违规',
  medium: '中风险',
  low: '低风险',
};

/** 命中列表中的最高风险档 */
function highestRiskTier(hits: MatchHit[]): RiskTier {
  return hits.reduce<RiskTier>((max, hit) => {
    const tier = hitRiskTier(hit);
    return tier > max ? tier : max;
  }, 0);
}

/* ---------------------------- 状态推导（唯一入口） ---------------------------- */

/** AI 不可读且无任何发现时的错误文案（PRD 真值表 #11） */
export const AI_UNREADABLE_MESSAGE = 'AI 未能读出图片文字（readable=unreadable），请人工复核该图片';

/**
 * 由 AI 结果 + 命中列表推导图片机器状态（PRD §7.3，按顺序短路）：
 *  1) ai.status 非 ok：running→processing / cancelled|skipped→pending / error→failed
 *  2) 命中 maxTier ≥ 3 → violation
 *  3) overall.conclusion==='redline' 或 overall.level ∈ {redline, high} → violation
 *  4) 命中 maxTier ≥ 1 → suspected
 *  5) overall.conclusion==='risky' 或 overall.level ∈ {medium, low} → suspected
 *  6) ai.status==='ok' && ai.readable==='unreadable' → failed
 *  7) 部分可读或输出截断 → suspected，其余完整结果 → passed
 * 说明：文件校验 / 解码失败在入队阶段就已置 failed，不会走到这里。
 */
export function deriveStatusFromAi(ai: AiAssistResult | undefined, hits: MatchHit[]): ImageStatus {
  const list = Array.isArray(hits) ? hits : [];
  if (ai) {
    if (ai.status === 'running') return 'processing';
    if (ai.status === 'cancelled' || ai.status === 'skipped') return 'pending';
    if (ai.status === 'error') return 'failed';
  }
  const maxTier = highestRiskTier(list);
  const overall = ai?.overall;
  if (maxTier >= RISK_TIER_VIOLATION) return 'violation';
  if (overall && (overall.conclusion === 'redline' || overall.level === 'redline' || overall.level === 'high')) {
    return 'violation';
  }
  if (maxTier >= RISK_TIER_SUSPECTED_MIN) return 'suspected';
  if (overall && (overall.conclusion === 'risky' || overall.level === 'medium' || overall.level === 'low')) {
    return 'suspected';
  }
  if (ai && ai.status === 'ok' && ai.readable === 'unreadable') return 'failed';
  if (incompleteAudit(ai)) return 'suspected';
  return 'passed';
}

export function incompleteAudit(ai?: AiAssistResult): boolean {
  return ai?.status === 'ok' && (ai.readable === 'partial' || ai.readable === 'unreadable' || !!ai.truncated);
}

/** 由状态推导得到的失败原因（readable=unreadable 且无命中时返回文案，其余 undefined） */
export function aiStatusError(ai: AiAssistResult | undefined, status: ImageStatus): string | undefined {
  if (status !== 'failed') return undefined;
  if (ai?.status === 'ok') return AI_UNREADABLE_MESSAGE;
  return ai?.error ?? undefined;
}

/**
 * 结论区一句话说明（PRD §7.4 模板；供 DetailPanel 与单测共用）。
 * 顺序：pending / processing / failed 直出；passed 按灰度 k>0 / 默认；
 * violation 按 未定位 / 含 direct / 全转写；suspected 按 未定位 / 全低置信度 / 含 direct / 全转写。
 */
export function describeVerdict(
  item: Pick<ImageItem, 'status' | 'ai' | 'matches' | 'error'>,
): string {
  const ai = item.ai;
  const list = Array.isArray(item.matches) ? item.matches : [];
  const quotes = ai?.quotes ?? [];
  const count = list.length;

  if (item.status === 'pending') {
    if (ai?.status === 'cancelled') return '已取消，未完成审核';
    if (ai?.status === 'skipped') return `未执行：${ai.reason ?? '未配置 API Key'}`;
    return '尚未审核，点击下方按钮开始。';
  }
  if (item.status === 'processing') return 'AI 审核中…';
  if (item.status === 'failed') return item.error ?? 'AI 审核失败';

  const directCount = list.filter((hit) => hit.origin === 'ai-direct').length;
  const quoteHitCount = count - directCount;
  const grayCount = (ai?.findings ?? []).filter((finding) => finding.riskLevel === 'gray').length;

  if (item.status === 'passed') {
    if (grayCount > 0) return `AI 审核通过（另有 ${grayCount} 项灰度提醒，可保留需补备注）`;
    return `AI 审核通过：未发现违规风险（转写 ${quotes.length} 行）`;
  }

  if (item.status === 'violation') {
    if (count === 0) return 'AI 判定红线必改（未定位到具体表述），请人工复核';
    if (directCount > 0) {
      return `AI 判定红线必改（红线/高）：${count} 处命中 · 规则命中 ${quoteHitCount} 处 / AI 直接识别 ${directCount} 处`;
    }
    const tierLabel = RISK_TIER_LABEL[highestRiskTier(list)];
    return `${count} 处命中 · 最高风险「${tierLabel}」（AI 转写经规则库复核）`;
  }

  // suspected
  if (incompleteAudit(ai)) return ai?.truncated ? 'AI 输出不完整，请核对原图或重新审核' : '部分文字可读，请核对未读区域或重新审核';
  if (list.length && list.every(hit => hit.origin !== 'ai-direct' && !hit.aiRiskLevel && hit.certainty === 'fuzzy')) return '仅有近似词命中，请结合上下文复核';
  if (count === 0) return 'AI 判定有风险（中/低），未定位到具体表述，请人工复核';
  const allLowConfidence = list.every((hit) => hit.lowConfidence === true);
  if (allLowConfidence && directCount === 0) {
    return `${count} 处疑似命中（AI 转写·低置信度），建议人工复核`;
  }
  if (directCount > 0) return `AI 判定有风险（中/低）：${count} 处命中，建议人工复核`;
  return `${count} 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核`;
}

/* ---------------------------- 结论 / 统计 ---------------------------- */

/** 最终结论：人工复核优先于机器判定；审核失败/未审核不参与复核覆盖 */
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
    const level = hitDisplaySeverity(hit);
    if (!best || SEVERITY_ORDER[level] > SEVERITY_ORDER[best]) best = level;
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

/**
 * 计算审核统计。
 * v17 口径：`aiHits` 累加全部命中（本地 OCR 已移除，命中均来自 AI 转写 / AI 直接识别）；`aiDirectHits` 仅 origin='ai-direct'；
 * `fuzzyHits` = 非确定命中（!hitIsDefinite）；tokens 三项累计不变（不限 ai.status）。
 */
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
      summary.aiHits += 1;
      const level = hitDisplaySeverity(hit);
      if (level === 'high') summary.highHits += 1;
      else if (level === 'medium') summary.mediumHits += 1;
      else summary.lowHits += 1;
      if (!hitIsDefinite(hit)) summary.fuzzyHits += 1;
      if (hit.origin === 'ai-direct') summary.aiDirectHits += 1;
    }
  }
  return summary;
}
