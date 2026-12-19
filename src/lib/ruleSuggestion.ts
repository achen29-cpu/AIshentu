/**
 * AI 发现 → 一键沉淀为规则（自优化闭环，纯函数、无 DOM 依赖、可单测）。
 *
 * 场景：AI 审核给出发现（AI 直接识别命中，或「问题清单」里的非灰度项），用户点击「沉淀为规则」
 * 把该表述写进规则库；下次审核时规则库会随提示词一起给 AI 作为判断依据，
 * 同时 AI 转写文本仍会由本地规则引擎逐条复核 —— 双通道生效。
 *
 * 模块职责：
 * 1. inferRuleCategory / severityFromAiRisk / buildAiRuleDescription：AI 发现 → 规则字段映射；
 * 2. buildRuleDraftFromFinding / buildRuleDraftFromHit：组装弹窗草稿（新建 / 补充现有规则）；
 * 3. validateRuleDraft：弹窗校验（空词 / 非法正则 / 不安全正则 / 空类别）；
 * 4. upsertRuleFromDraft：把草稿写入规则库（去重合并、启用、追加 AI 说明，不修改入参）；
 * 5. rematchItemWithRules：用当前图片已有的 AI 转写文本 + 新规则库立即复验（不重新请求 AI）；
 * 6. findFindingForHit：按 quote / ruleIds 找回命中对应的 AI finding。
 *
 * 约束：
 * - 全部导出为纯函数：不修改传入的 rules / rule / item 对象（返回新数组与新对象）；
 * - 不依赖 DOM / localStorage，可在 node 环境单测；
 * - 新规则来源固定为 `custom`（自建），由调用方经 saveStoredRules 落到 `tushan.rules.v1`。
 */
import type {
  AiAssistResult,
  AiFinding,
  AiRiskLevel,
  AiRiskType,
  ImageItem,
  MatchHit,
  MatchMode,
  Rule,
  Severity,
} from './types';
import { AI_DIRECT_RULE_ID, matchAiQuotes, mergeAiResults } from './ai';
import { AI_RISK_LEVEL_LABEL, AI_RISK_TYPE_LABEL, deriveStatusFromAi } from './audit';
import { normalizeText } from './matcher';
import { RULE_CATEGORIES } from './rules';
import { checkRegexSafety } from './regexSafety';
import { makeId } from './utils';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

/** 规则词 / 话术 / 正则源最大长度 */
export const RULE_TERM_MAX = 120;
/** 单条别名 / 变体 / 豁免短语最大长度 */
export const RULE_ALIAS_MAX = 120;
/** 规则说明最大长度 */
export const RULE_DESCRIPTION_MAX = 500;
/** 由 AI 发现生成的「依据」说明最大长度 */
export const AI_RULE_DESCRIPTION_MAX = 300;
/** 无法归类时的默认类别（与内置词库类别保持一致） */
export const DEFAULT_RULE_CATEGORY = '虚假承诺';
/** AI 风险等级 → 规则严重级别（红线 / 高 → high，中 → medium，低 / 灰度 → low） */
export const AI_RISK_TO_SEVERITY: Record<AiRiskLevel, Severity> = {
  redline: 'high',
  high: 'high',
  medium: 'medium',
  low: 'low',
  gray: 'low',
};

/* -------------------------------------------------------------------------- */
/* 内部小工具（纯函数）                                                         */
/* -------------------------------------------------------------------------- */

/** 折叠连续空白并去首尾空白 */
function collapse(text: string): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** 截断到 max 字符（超出时以 … 结尾，总长不超过 max） */
function clip(text: string, max: number): string {
  const value = text ?? '';
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

/** 是否为合法类别（RULE_CATEGORIES 之一） */
function isValidCategory(category: string): boolean {
  return (RULE_CATEGORIES as readonly string[]).includes(category);
}

/**
 * AI「问题定性」→ 规则类别 的关键词映射表。
 * 顺序从具体到宽泛（避免误映射）：
 * - 「绝对化用语」先判极限夸大，再轮到绝对承诺（含「承诺」）；
 * - 「虚假承诺」先判虚假承诺，再轮到绝对承诺；
 * - 「加微信」先判诱导交易，最后才是联系方式（含「微信」）。
 */
const CATEGORY_KEYWORDS: Array<{ category: string; keywords: string[] }> = [
  { category: '极限夸大', keywords: ['绝对化', '极限', '最', '第一'] },
  { category: '虚假承诺', keywords: ['虚假', '不实', '材质', '命名', '技术', '芯片', 'bom', '参数'] },
  { category: '绝对承诺', keywords: ['绝对承诺', '承诺', '保证'] },
  { category: '产品功效', keywords: ['功效', '电池', '温控', '散热', '防摔', '防刮', '耐用', '续航', '快充'] },
  { category: '数据举证', keywords: ['数据', '引证', '检测', '报告', '销量', '排名', '统计'] },
  { category: '比较贬低', keywords: ['拉踩', '贬低', '对比', '比较', '竞品'] },
  { category: '资质荣誉', keywords: ['认证', '资质', '专利', '荣誉', '奖项', '3c', 'cqc', 'mfi', '证书'] },
  { category: '品牌混淆', keywords: ['品牌', '攀附', '授权', '联名', '官方', '苹果', 'apple'] },
  { category: '新国标专项', keywords: ['新国标'] },
  { category: '促销合规', keywords: ['价格', '促销', '原价', '限时', '折扣', '满减'] },
  { category: '医疗功效', keywords: ['医疗', '治疗', '药', '消炎', '杀菌'] },
  { category: '诱导交易', keywords: ['导流', '引流', '站外', '加微信', '二维码'] },
  { category: '低俗敏感', keywords: ['低俗', '色情', '敏感'] },
  { category: '联系方式', keywords: ['联系方式', '电话', '微信', '邮箱', '网址'] },
];

/** 两段文本归一后是否相同或互相包含（AI finding.quote 与命中原文「相关」判定） */
function quotesRelated(a: string, b: string): boolean {
  const ka = normalizeText(a ?? '');
  const kb = normalizeText(b ?? '');
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  return ka.includes(kb) || kb.includes(ka);
}

/** 清洗别名 / 豁免短语列表：去空白、按归一化判重（保留原文本）、单条截断 */
function cleanTextList(values: string[] | undefined, max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const value = collapse(raw ?? '');
    if (!value) continue;
    const key = normalizeText(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clip(value, max));
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 草稿类型                                                                    */
/* -------------------------------------------------------------------------- */

/** 由 AI 发现生成的规则草稿（弹窗展示 + 落库入参） */
export interface RuleDraftFromAi {
  /** 补充到现有规则时为目标规则 id；新建时为 null */
  targetRuleId: string | null;
  /** 新建模式=规则词/话术/正则；补充模式=要追加的别名/变体文本（来自 AI 原文） */
  term: string;
  mode: MatchMode;
  category: string;
  severity: Severity;
  description: string;
  aliases: string[];
  exceptions: string[];
  /** 以下为 AI 发现上下文（用于弹窗展示 / 追溯，不直接落规则字段） */
  quote: string;
  issue: string;
  riskLevel: AiRiskLevel;
  riskType: AiRiskType;
  reason: string;
  suggestion: string;
  pending: string[];
  confidence: number;
  findingIndex: number;
  /** 若命中现有规则，记录其 term 供弹窗展示 */
  existingRuleTerm?: string;
}

/* -------------------------------------------------------------------------- */
/* 1. AI 发现 → 规则字段映射                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 把 AI 的「问题定性」映射到 RULE_CATEGORIES 之一（关键词匹配，顺序从具体到宽泛）。
 * - issue 本身精确等于某个 RULE_CATEGORIES 值时直接返回；
 * - 无匹配时返回 fallback（须为合法类别），否则返回 DEFAULT_RULE_CATEGORY（虚假承诺）。
 */
export function inferRuleCategory(issue: string, fallback?: string): string {
  const raw = collapse(issue ?? '');
  const safeFallback = fallback && isValidCategory(fallback) ? fallback : DEFAULT_RULE_CATEGORY;
  if (!raw) return safeFallback;
  if (isValidCategory(raw)) return raw;
  const text = raw.toLowerCase();
  for (const entry of CATEGORY_KEYWORDS) {
    if (entry.keywords.some((keyword) => text.includes(keyword))) return entry.category;
  }
  return safeFallback;
}

/** AI 风险等级 → 规则严重级别（redline/high→high，medium→medium，low/gray→low） */
export function severityFromAiRisk(level: AiRiskLevel): Severity {
  return AI_RISK_TO_SEVERITY[level] ?? 'medium';
}

/**
 * 由 AI 发现上下文生成规则说明（依据）：
 * `依据【AI 识图补充 · 高风险等级 · 风险类型】问题定性：依据或原因`，折叠空白并截断到 300 字。
 */
export function buildAiRuleDescription(input: {
  issue: string;
  riskLevel: AiRiskLevel;
  riskType: AiRiskType;
  reason: string;
}): string {
  const level = AI_RISK_LEVEL_LABEL[input.riskLevel] ?? AI_RISK_LEVEL_LABEL.high;
  const riskType = AI_RISK_TYPE_LABEL[input.riskType] ?? AI_RISK_TYPE_LABEL.legal;
  const issue = collapse(input.issue ?? '');
  const reason = collapse(input.reason ?? '');
  const raw = `依据【AI 识图补充 · ${level} · ${riskType}】${issue}：${reason}`;
  return clip(collapse(raw), AI_RULE_DESCRIPTION_MAX);
}

/* -------------------------------------------------------------------------- */
/* 2. 组装弹窗草稿                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 在规则库中为 finding 找出「现有规则目标」：
 * - 优先 finding.ruleIds 中第一个存在且启用的规则；都没有启用但存在（被禁用）也作为目标；
 * - ruleIds 为空 / 无效（如虚拟规则 `ai-direct`）时，再按 normalizeText(quote) 精确匹配
 *   某条规则的 term 或任一别名（启用优先）。
 */
function findTargetRule(finding: AiFinding, rules: Rule[]): Rule | null {
  const list = Array.isArray(rules) ? rules : [];
  const ids = (finding.ruleIds ?? []).filter((id) => Boolean(id) && id !== AI_DIRECT_RULE_ID);
  const byId: Rule[] = [];
  for (const id of ids) {
    const rule = list.find((item) => item && item.id === id);
    if (rule && !byId.includes(rule)) byId.push(rule);
  }
  if (byId.length) return byId.find((rule) => rule.enabled) ?? byId[0];

  const key = normalizeText(finding.quote ?? '');
  if (!key) return null;
  const byQuote = list.filter((rule) => {
    if (!rule) return false;
    if (normalizeText(rule.term ?? '') === key) return true;
    return (rule.aliases ?? []).some((alias) => normalizeText(alias ?? '') === key);
  });
  if (!byQuote.length) return null;
  return byQuote.find((rule) => rule.enabled) ?? byQuote[0];
}

/**
 * 由一条 AI finding 组装规则草稿。
 * - 找到现有规则 → 补充模式（targetRuleId=rule.id，term=AI 原文作为待追加别名，字段取现有规则值）；
 * - 找不到 → 新建模式（term=AI 原文，含 `*` 用 phrase，否则 word；类别 / 级别由 AI 发现推导）。
 */
export function buildRuleDraftFromFinding(finding: AiFinding, index: number, rules: Rule[]): RuleDraftFromAi {
  const quote = collapse(finding.quote ?? '');
  const term = clip(quote, RULE_TERM_MAX);
  const target = findTargetRule(finding, rules);

  const draft: RuleDraftFromAi = {
    targetRuleId: null,
    term,
    mode: 'word',
    category: inferRuleCategory(finding.issue ?? ''),
    severity: severityFromAiRisk(finding.riskLevel),
    description: buildAiRuleDescription({
      issue: finding.issue ?? '',
      riskLevel: finding.riskLevel,
      riskType: finding.riskType,
      reason: finding.reason ?? '',
    }),
    aliases: [],
    exceptions: [],
    quote,
    issue: collapse(finding.issue ?? ''),
    riskLevel: finding.riskLevel,
    riskType: finding.riskType,
    reason: collapse(finding.reason ?? ''),
    suggestion: collapse(finding.suggestion ?? ''),
    pending: [...(finding.pending ?? [])],
    confidence: finding.confidence,
    findingIndex: index,
  };

  if (target) {
    return {
      ...draft,
      targetRuleId: target.id,
      term,
      mode: target.mode,
      category: target.category,
      severity: target.severity,
      description: target.description ?? '',
      existingRuleTerm: target.term,
    };
  }

  return {
    ...draft,
    mode: term.includes('*') ? 'phrase' : 'word',
  };
}

/**
 * 由一条命中（AI 直接识别命中 / AI 转写命中）组装规则草稿。
 * 用 hit 的 matchedText / ai* 字段组装一个临时 AiFinding 再复用 buildRuleDraftFromFinding；
 * 若传入的 finding 与 hit.matchedText 归一后相同或相关，优先使用 finding 的完整字段。
 */
export function buildRuleDraftFromHit(
  hit: MatchHit,
  finding: AiFinding | undefined,
  index: number,
  rules: Rule[],
): RuleDraftFromAi {
  const hitQuote = collapse(hit.matchedText ?? '');
  const box = hit.bbox ? { ...hit.bbox } : { x: 0, y: 0, w: 0, h: 0 };

  let temp: AiFinding;
  if (finding && quotesRelated(finding.quote ?? '', hitQuote)) {
    const findingRuleIds = (finding.ruleIds ?? []).filter(Boolean);
    temp = {
      quote: collapse(finding.quote ?? '') || hitQuote,
      issue: collapse(finding.issue ?? ''),
      riskLevel: finding.riskLevel,
      riskType: finding.riskType,
      ruleIds: findingRuleIds.length ? [...findingRuleIds] : [...(hit.ruleIds ?? [])],
      bbox: box,
      confidence: Number.isFinite(finding.confidence) ? finding.confidence : (hit.avgConfidence ?? 75),
      reason: collapse(finding.reason ?? ''),
      suggestion: collapse(finding.suggestion ?? ''),
      pending: [...(finding.pending ?? [])],
    };
  } else {
    temp = {
      quote: hitQuote,
      issue: collapse(hit.aiIssue ?? ''),
      riskLevel: hit.aiRiskLevel ?? 'high',
      riskType: hit.aiRiskType ?? 'legal',
      ruleIds: [...(hit.ruleIds ?? [])],
      bbox: box,
      confidence: hit.avgConfidence ?? 75,
      reason: collapse(hit.aiReason ?? hit.context ?? ''),
      suggestion: collapse(hit.aiSuggestion ?? ''),
      pending: [...(hit.aiPending ?? [])],
    };
  }

  const draft = buildRuleDraftFromFinding(temp, index, rules);
  return { ...draft, quote: temp.quote, findingIndex: index };
}

/**
 * 按 quote 归一相同或 ruleIds 有交集，找回命中对应的 AI finding 与下标。
 * 找不到返回 null（此时 buildRuleDraftFromHit 会用 hit 自身的 ai* 字段）。
 */
export function findFindingForHit(
  ai: AiAssistResult | undefined,
  hit: MatchHit,
): { finding: AiFinding; index: number } | null {
  const findings = ai?.findings ?? [];
  if (!findings.length) return null;
  const hitKey = normalizeText(hit.matchedText ?? '');
  if (hitKey) {
    for (let i = 0; i < findings.length; i += 1) {
      if (normalizeText(findings[i].quote ?? '') === hitKey) return { finding: findings[i], index: i };
    }
  }
  const hitRuleIds = (hit.ruleIds ?? []).filter((id) => Boolean(id) && id !== AI_DIRECT_RULE_ID);
  if (hitRuleIds.length) {
    for (let i = 0; i < findings.length; i += 1) {
      const ids = findings[i].ruleIds ?? [];
      if (ids.some((id) => id !== AI_DIRECT_RULE_ID && hitRuleIds.includes(id))) {
        return { finding: findings[i], index: i };
      }
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* 3. 校验                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 校验草稿，返回错误文案（null 表示通过）：
 * - term 去空白为空 → 请填写规则词 / 话术；
 * - mode==='regex' → 与 RulesDialog.AddRuleForm 相同逻辑校验语法与回溯风险；
 * - category 为空 → 请选择或填写类别。
 * 超长字段不报错（在 upsertRuleFromDraft 内截断）。
 */
export function validateRuleDraft(draft: RuleDraftFromAi): string | null {
  const term = (draft.term ?? '').trim();
  if (!term) return '请填写规则词 / 话术';
  if (draft.mode === 'regex') {
    const match = /^\/([\s\S]+)\/([a-z]*)$/.exec(term);
    const body = match ? match[1] : term;
    try {
      // eslint-disable-next-line no-new
      new RegExp(body);
    } catch {
      return '正则表达式无效，请检查语法';
    }
    const safety = checkRegexSafety(body);
    if (!safety.safe) return safety.reason;
  }
  if (!(draft.category ?? '').trim()) return '请选择或填写类别';
  return null;
}

/* -------------------------------------------------------------------------- */
/* 4. 写入规则库（upsert）                                                       */
/* -------------------------------------------------------------------------- */

/** upsertRuleFromDraft 返回值 */
export interface UpsertRuleFromDraftResult {
  rules: Rule[];
  action: 'added' | 'updated' | 'unchanged';
  rule: Rule;
  addedAliases: string[];
  message: string;
}

interface MergeOutcome {
  rule: Rule;
  addedAliases: string[];
  enabledChanged: boolean;
  descriptionChanged: boolean;
}

/**
 * 把 term 作为别名并入现有规则，并按需启用 + 追加 AI 说明（不修改入参 rule）。
 * - 归一后与现有 term / 任一别名相同 → 不新增别名；
 * - 原规则被禁用 → 启用（记入更新）；
 * - 说明：为空则直接写入 AI 说明；已含相同 AI 说明不重复追加；否则以「；」追加（总长截 500）。
 */
function mergeAliasIntoRule(rule: Rule, term: string, aiNote: string): MergeOutcome {
  const key = normalizeText(term);
  const existingKeys = [normalizeText(rule.term ?? ''), ...(rule.aliases ?? []).map((alias) => normalizeText(alias ?? ''))];
  const addedAliases: string[] = [];
  if (key && !existingKeys.includes(key)) addedAliases.push(clip(term, RULE_ALIAS_MAX));

  const aliases = [...(rule.aliases ?? []), ...addedAliases];
  const enabledChanged = rule.enabled !== true;

  const currentDesc = (rule.description ?? '').trim();
  let description = currentDesc;
  if (aiNote) {
    if (!currentDesc) description = clip(aiNote, RULE_DESCRIPTION_MAX);
    else if (!currentDesc.includes(aiNote)) description = clip(`${currentDesc}；${aiNote}`, RULE_DESCRIPTION_MAX);
  }
  const descriptionChanged = description !== (rule.description ?? '');

  const next: Rule = { ...rule, aliases, enabled: true, description };
  if (rule.exceptions) next.exceptions = [...rule.exceptions];

  return { rule: next, addedAliases, enabledChanged, descriptionChanged };
}

/** 由合并结果生成提示文案 */
function mergeMessage(outcome: MergeOutcome): string {
  const name = outcome.rule.term;
  const parts: string[] = [];
  if (outcome.addedAliases.length) parts.push(`已补充为规则「${name}」的别名`);
  if (outcome.enabledChanged) parts.push(`已启用规则「${name}」`);
  if (!parts.length && outcome.descriptionChanged) parts.push(`已更新规则「${name}」的说明`);
  if (!parts.length) return '规则库已包含该表述';
  return parts.join('，');
}

/**
 * 把规则草稿写入规则库（纯函数：不修改入参 rules / draft，返回新数组与新对象）。
 *
 * - 补充模式（draft.targetRuleId 且规则存在）：把 term 作为别名并入该规则，并按需启用 / 追加 AI 说明；
 * - 新建模式：先按归一化 term 查重，重复则合并到已有规则（updated / unchanged），否则追加新规则（added）；
 * - 校验不通过时 throw new Error(错误文案)。
 */
export function upsertRuleFromDraft(
  rules: Rule[],
  draft: RuleDraftFromAi,
  now: number = Date.now(),
): UpsertRuleFromDraftResult {
  // now 仅用于调用方注入固定时间戳（id 由 makeId 生成，内部已含时间戳）；此处保留签名兼容
  void now;
  const error = validateRuleDraft(draft);
  if (error) throw new Error(error);

  const list = Array.isArray(rules) ? rules : [];
  const term = collapse(draft.term ?? '');
  const termKey = normalizeText(term);
  const aiNote = buildAiRuleDescription({
    issue: draft.issue ?? '',
    riskLevel: draft.riskLevel,
    riskType: draft.riskType,
    reason: draft.reason ?? '',
  });
  const category = (draft.category ?? '').trim() || inferRuleCategory(draft.issue ?? '');

  /** 合并到指定下标的规则 */
  const mergeAt = (index: number): UpsertRuleFromDraftResult => {
    const outcome = mergeAliasIntoRule(list[index], term, aiNote);
    const nextRules = list.map((rule, i) => (i === index ? outcome.rule : rule));
    const unchanged = !outcome.addedAliases.length && !outcome.enabledChanged && !outcome.descriptionChanged;
    return {
      rules: nextRules,
      action: unchanged ? 'unchanged' : 'updated',
      rule: outcome.rule,
      addedAliases: outcome.addedAliases,
      message: mergeMessage(outcome),
    };
  };

  // 补充模式：目标规则存在则并入；已不存在（被删除）时降级为新建流程
  if (draft.targetRuleId) {
    const targetIndex = list.findIndex((rule) => rule && rule.id === draft.targetRuleId);
    if (targetIndex >= 0) return mergeAt(targetIndex);
  }

  // 新建模式：先查重（term / 别名归一后与 term 相同 → 合并到已有规则）
  if (termKey) {
    const dupIndex = list.findIndex((rule) => {
      if (!rule) return false;
      if (normalizeText(rule.term ?? '') === termKey) return true;
      return (rule.aliases ?? []).some((alias) => normalizeText(alias ?? '') === termKey);
    });
    if (dupIndex >= 0) return mergeAt(dupIndex);
  }

  // 追加新规则（来源固定为自建 custom，默认启用）
  const description = clip((draft.description ?? '').trim() || aiNote, RULE_DESCRIPTION_MAX);
  const rule: Rule = {
    id: makeId('rule'),
    term: clip(term, RULE_TERM_MAX),
    aliases: cleanTextList(draft.aliases, RULE_ALIAS_MAX),
    exceptions: cleanTextList(draft.exceptions, RULE_ALIAS_MAX),
    category,
    severity: draft.severity,
    mode: draft.mode,
    description,
    enabled: true,
    source: 'custom',
  };
  return {
    rules: [...list, rule],
    action: 'added',
    rule,
    addedAliases: [],
    message: `已加入规则库「${rule.term}」`,
  };
}

/* -------------------------------------------------------------------------- */
/* 5. 用当前图片已有 AI 转写文本立即复验（不重新请求 AI）                          */
/* -------------------------------------------------------------------------- */

/** rematchItemWithRules 返回值 */
export interface RematchItemResult {
  item: ImageItem;
  /** 复验前转写命中数（origin === 'ai'） */
  transcriptHitsBefore: number;
  /** 复验后转写命中数（origin === 'ai'） */
  transcriptHitsAfter: number;
  /** 被新转写命中吸收的 ai-direct 命中数（原 AI 直接识别线索已能被转写文本命中） */
  absorbedDirect: number;
  /** 命中列表或状态是否发生变化 */
  changed: boolean;
}

/** 统计转写命中数（origin 缺省视为 'ai'，只有 ai-direct 不算转写命中） */
function countTranscriptHits(hits: MatchHit[]): number {
  return hits.filter((hit) => (hit.origin ?? 'ai') !== 'ai-direct').length;
}

/**
 * 用当前图片已有的 AI 转写文本 + 新规则库重新复核（不重新请求 AI、不产生费用）：
 * - 无 item.ai 或 quotes 为空 → 原样返回（changed=false，前后计数均为 0）；
 * - 以 item.ai.quotes 重跑 matchAiQuotes(ai, w, h, rules) → 新转写命中（origin:'ai'）；
 * - 与现有 ai-direct 命中经 mergeAiResults([], newQuoteHits, directHits) 合并（同处 direct 被吸收，风险档取更高）；
 * - status = deriveStatusFromAi(item.ai, merged)（全仓唯一状态入口）；
 * - 不修改入参 item，保留 humanReview / ai / error 等字段（error 仅在状态不为 failed 时清空）。
 */
export function rematchItemWithRules(item: ImageItem, rules: Rule[]): RematchItemResult {
  const matches = Array.isArray(item.matches) ? item.matches : [];
  const directHits = matches.filter((hit) => hit.origin === 'ai-direct');
  const ai = item.ai;
  const quotes = ai?.quotes ?? [];

  if (!ai || !quotes.length) {
    return {
      item,
      transcriptHitsBefore: 0,
      transcriptHitsAfter: 0,
      absorbedDirect: 0,
      changed: false,
    };
  }

  const before = countTranscriptHits(matches);
  const newQuoteHits = matchAiQuotes(ai, item.width, item.height, rules);
  const merged = mergeAiResults([], newQuoteHits, directHits);
  const status = deriveStatusFromAi(ai, merged);
  const after = countTranscriptHits(merged);
  const directAfter = merged.filter((hit) => hit.origin === 'ai-direct').length;
  const absorbedDirect = Math.max(0, directHits.length - directAfter);
  const changed = JSON.stringify(merged) !== JSON.stringify(matches) || status !== item.status;

  const next: ImageItem = {
    ...item,
    matches: merged,
    status,
    error: status === 'failed' ? item.error : undefined,
  };

  return {
    item: next,
    transcriptHitsBefore: before,
    transcriptHitsAfter: after,
    absorbedDirect,
    changed,
  };
}
