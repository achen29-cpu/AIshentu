/**
 * QA 独立单测：AI 发现 → 一键沉淀为规则（v15 自优化闭环）
 *
 * 被测实现（工程师 2026-12-18 版本，QA 只读复核，不改 src/）：
 *   src/lib/ruleSuggestion.ts
 *     - inferRuleCategory / severityFromAiRisk / buildAiRuleDescription
 *     - buildRuleDraftFromFinding / buildRuleDraftFromHit / findFindingForHit
 *     - validateRuleDraft
 *     - upsertRuleFromDraft
 *     - rematchItemWithRules
 *
 * 与工程单测（src/lib/__tests__/ruleSuggestion.test.ts）刻意使用不同夹具，重点做对抗 / 边界：
 *   - 关键词优先级与误映射边界（承诺 vs 功效、微信 vs 加微信、最/第一 子串误伤）
 *   - 补充模式目标选择的优先级（启用 > 禁用、不存在 id、ai-direct 虚拟 id、按 quote/别名归一）
 *   - 别名归一查重（大小写 / 全半角 / 空格 / 形近字）、与 term 同归一、子串不合并
 *   - unchanged 分支、说明不重复追加、500 字截断、入参不可变
 *   - rematch：吸收 ai-direct、AI 转写去重、未定位（零框）direct 不吸收、禁用规则不命中、
 *     容错命中只到「疑似」、humanReview 保留、旧 OCR 命中在规则被移除/禁用后被清空
 *
 * 运行：npx vitest run --config qa/vitest.qa.config.ts
 */
import { describe, expect, it } from 'vitest';
import {
  AI_RULE_DESCRIPTION_MAX,
  DEFAULT_RULE_CATEGORY,
  RULE_ALIAS_MAX,
  RULE_DESCRIPTION_MAX,
  RULE_TERM_MAX,
  buildAiRuleDescription,
  buildRuleDraftFromFinding,
  buildRuleDraftFromHit,
  findFindingForHit,
  inferRuleCategory,
  rematchItemWithRules,
  severityFromAiRisk,
  upsertRuleFromDraft,
  validateRuleDraft,
} from '../src/lib/ruleSuggestion';
import type { RuleDraftFromAi } from '../src/lib/ruleSuggestion';
import { AI_DIRECT_RULE_ID, AI_DIRECT_RULE_TERM, matchAiFindings, mergeAiResults } from '../src/lib/ai';
import { RULE_CATEGORIES } from '../src/lib/rules';
import type {
  AiAssistResult,
  AiFinding,
  BBox,
  ImageItem,
  MatchHit,
  OcrResult,
  OcrWord,
  Rule,
} from '../src/lib/types';

/* -------------------------------------------------------------------------- */
/* 夹具                                                                        */
/* -------------------------------------------------------------------------- */

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function mkRule(partial: Partial<Rule> & { id: string; term: string }): Rule {
  return {
    aliases: [],
    exceptions: [],
    category: '极限夸大',
    severity: 'high',
    mode: 'word',
    description: '',
    enabled: true,
    source: 'builtin',
    ...partial,
  };
}

/** 基线规则库（QA 自造，与工程单测夹具不同） */
const RULES: Rule[] = [
  mkRule({ id: 'r-a', term: '最*便宜', mode: 'phrase', category: '极限夸大', severity: 'high', description: '绝对化用语' }),
  mkRule({
    id: 'r-b',
    term: '官方',
    aliases: ['官方推荐', '官方旗舰'],
    category: '品牌混淆',
    severity: 'medium',
    description: '暗示官方授权',
    enabled: false,
  }),
  mkRule({
    id: 'r-c',
    term: '虚假宣传',
    aliases: ['虚假广告'],
    category: '虚假承诺',
    severity: 'high',
    description: '虚假承诺类表述',
  }),
  mkRule({
    id: 'r-d',
    term: '疯抢',
    aliases: ['抢购'],
    category: '极限夸大',
    severity: 'high',
    description: '制造抢购氛围',
    enabled: false,
  }),
  mkRule({ id: 'r-e', term: '航天级', aliases: ['太空级'], category: '虚假承诺', severity: 'medium', description: '' }),
];

const BOX: BBox = { x: 10, y: 10, w: 600, h: 80 };

function mkFinding(partial: Partial<AiFinding> = {}): AiFinding {
  return {
    quote: '航天级钛合金',
    issue: '绝对化用语',
    riskLevel: 'redline',
    riskType: 'legal',
    ruleIds: [],
    bbox: { ...BOX },
    confidence: 92,
    reason: '《广告法》第九条禁止使用绝对化用语',
    suggestion: '改为：高强度合金',
    pending: [],
    ...partial,
  };
}

function mkDraft(partial: Partial<RuleDraftFromAi> = {}): RuleDraftFromAi {
  return {
    targetRuleId: null,
    term: '航天级钛合金',
    mode: 'word',
    category: '极限夸大',
    severity: 'high',
    description: '',
    aliases: [],
    exceptions: [],
    quote: '航天级钛合金',
    issue: '绝对化用语',
    riskLevel: 'redline',
    riskType: 'legal',
    reason: '《广告法》第九条禁止使用绝对化用语',
    suggestion: '改为：高强度合金',
    pending: [],
    confidence: 92,
    findingIndex: 0,
    ...partial,
  };
}

function mkHit(partial: Partial<MatchHit> = {}): MatchHit {
  const matchedText = partial.matchedText ?? '航天级钛合金';
  return {
    id: 'hit-1',
    ruleId: AI_DIRECT_RULE_ID,
    ruleIds: [AI_DIRECT_RULE_ID],
    rules: [
      {
        ruleId: AI_DIRECT_RULE_ID,
        term: AI_DIRECT_RULE_TERM,
        category: '极限夸大',
        severity: 'high',
        mode: 'word',
        certainty: 'fuzzy',
        similarity: 0.8,
      },
    ],
    term: AI_DIRECT_RULE_TERM,
    category: '极限夸大',
    severity: 'high',
    mode: 'word',
    certainty: 'fuzzy',
    similarity: 0.8,
    matchedText,
    normalizedText: '航天级钛合金',
    context: 'AI 直接识别',
    start: -1,
    end: -1,
    bbox: { ...BOX },
    wordIndexes: [],
    avgConfidence: 92,
    lowConfidence: false,
    origin: 'ai-direct',
    aiReason: '《广告法》第九条禁止使用绝对化用语',
    aiRiskLevel: 'redline',
    aiRiskType: 'legal',
    aiIssue: '绝对化用语',
    aiSuggestion: '改为：高强度合金',
    aiPending: [],
    ...partial,
  };
}

function mkOcr(
  words: Array<{ text: string; confidence?: number; bbox?: BBox }>,
): OcrResult {
  const ws: OcrWord[] = words.map((word, index) => ({
    text: word.text,
    confidence: word.confidence ?? 92,
    bbox: word.bbox ?? { x: 10, y: 10 + index * 100, w: 600, h: 80 },
  }));
  return {
    text: ws.map((word) => word.text).join('\n'),
    words: ws,
    lines: ws.map((word, index) => ({
      text: word.text,
      bbox: word.bbox,
      wordIndexes: [index],
      confidence: word.confidence,
    })),
    width: 800,
    height: 800,
    confidence: 92,
  };
}

function mkItem(partial: Partial<ImageItem> = {}): ImageItem {
  return {
    id: 'img-1',
    name: 'qa-sink.png',
    size: 2048,
    type: 'image/png',
    url: 'blob:qa',
    width: 800,
    height: 800,
    status: 'passed',
    matches: [],
    humanReview: 'none',
    addedAt: 1,
    ...partial,
  };
}

/** 新建一条规则（模拟沉淀后规则库中的新规则） */
function newRule(term: string, partial: Partial<Rule> = {}): Rule {
  return mkRule({
    id: `rule-new-${term}`,
    term,
    category: '极限夸大',
    severity: 'high',
    mode: 'word',
    description: 'AI 沉淀',
    enabled: true,
    source: 'custom',
    ...partial,
  });
}

const NOTE_C = buildAiRuleDescription({
  issue: '虚假承诺',
  riskLevel: 'high',
  riskType: 'legal',
  reason: '无依据',
});

/* -------------------------------------------------------------------------- */
/* 1. inferRuleCategory                                                        */
/* -------------------------------------------------------------------------- */

describe('inferRuleCategory（AI 问题定性 → 规则类别）', () => {
  it('精确等于类别名时直接返回该类别（即使关键词表会落到 fallback）', () => {
    // 「诱导交易」的关键词（导流 / 引流 / 站外 / 加微信 / 二维码）都不在其自身字面里，
    // 若不先做精确匹配会错误回退到 fallback。
    expect(inferRuleCategory('诱导交易', '医疗功效')).toBe('诱导交易');
    expect(inferRuleCategory(' 诱导交易 ', '医疗功效')).toBe('诱导交易');
    expect(inferRuleCategory('产品功效', '医疗功效')).toBe('产品功效');
  });

  it('所有 RULE_CATEGORIES 都能被自身精确命中（往返一致）', () => {
    for (const category of RULE_CATEGORIES) {
      expect(inferRuleCategory(category)).toBe(category);
    }
  });

  it('绝对化用语 → 极限夸大（先于「承诺 / 虚假」判断）', () => {
    expect(inferRuleCategory('绝对化用语')).toBe('极限夸大');
    expect(inferRuleCategory('极限夸大宣传')).toBe('极限夸大');
  });

  it('虚假宣传 / 材质 / 参数 / BOM（大小写不敏感）→ 虚假承诺', () => {
    expect(inferRuleCategory('虚假宣传')).toBe('虚假承诺');
    expect(inferRuleCategory('材质命名不规范')).toBe('虚假承诺');
    expect(inferRuleCategory('BOM 参数不实')).toBe('虚假承诺');
    expect(inferRuleCategory('芯片参数标注')).toBe('虚假承诺');
  });

  it('「承诺」优先于「功效」：功效承诺 → 绝对承诺', () => {
    expect(inferRuleCategory('功效承诺')).toBe('绝对承诺');
    expect(inferRuleCategory('保证效果')).toBe('绝对承诺');
  });

  it('电池 / 续航 / 散热 / 快充 → 产品功效', () => {
    expect(inferRuleCategory('电池续航虚标')).toBe('产品功效');
    expect(inferRuleCategory('散热性能')).toBe('产品功效');
    expect(inferRuleCategory('快充功率')).toBe('产品功效');
  });

  it('检测报告 / 销量 / 排名 → 数据举证', () => {
    expect(inferRuleCategory('检测报告无出处')).toBe('数据举证');
    expect(inferRuleCategory('销量排名第一')).toBe('极限夸大');
    expect(inferRuleCategory('引用数据无来源')).toBe('数据举证');
  });

  it('贬低 / 拉踩 / 竞品 → 比较贬低', () => {
    expect(inferRuleCategory('贬低竞品')).toBe('比较贬低');
    expect(inferRuleCategory('拉踩同行')).toBe('比较贬低');
  });

  it('3C / MFi / 专利 / 奖项（大小写不敏感）→ 资质荣誉', () => {
    expect(inferRuleCategory('3C 认证')).toBe('资质荣誉');
    expect(inferRuleCategory('MFi 认证')).toBe('资质荣誉');
    expect(inferRuleCategory('专利号缺失')).toBe('资质荣誉');
  });

  it('Apple / 官方授权 / 联名 → 品牌混淆', () => {
    expect(inferRuleCategory('Apple 官方授权')).toBe('品牌混淆');
    expect(inferRuleCategory('联名款')).toBe('品牌混淆');
    expect(inferRuleCategory('攀附名牌')).toBe('品牌混淆');
  });

  it('新国标 / 原价限时 / 杀菌 / 低俗 → 各自类别', () => {
    expect(inferRuleCategory('新国标 要求')).toBe('新国标专项');
    expect(inferRuleCategory('原价 999 限时')).toBe('促销合规');
    expect(inferRuleCategory('杀菌消炎')).toBe('医疗功效');
    expect(inferRuleCategory('低俗色情')).toBe('低俗敏感');
  });

  it('「加微信」→ 诱导交易，但普通「微信」→ 联系方式（顺序防误映射）', () => {
    expect(inferRuleCategory('加微信')).toBe('诱导交易');
    expect(inferRuleCategory('添加微信领券')).toBe('诱导交易');
    expect(inferRuleCategory('站外引流')).toBe('诱导交易');
    expect(inferRuleCategory('微信号见图片')).toBe('联系方式');
    expect(inferRuleCategory('邮箱联系')).toBe('联系方式');
  });

  it('无关键词命中 → 默认 fallback（虚假承诺），合法 fallback 生效', () => {
    expect(inferRuleCategory('纯视觉问题')).toBe(DEFAULT_RULE_CATEGORY);
    expect(inferRuleCategory('纯视觉问题')).toBe('虚假承诺');
    expect(inferRuleCategory('纯视觉问题', '医疗功效')).toBe('医疗功效');
    expect(inferRuleCategory('纯视觉问题', '促销合规')).toBe('促销合规');
  });

  it('非法 fallback（不是 RULE_CATEGORIES 之一）被忽略，回退默认类别', () => {
    expect(inferRuleCategory('纯视觉问题', '不存在的类别')).toBe(DEFAULT_RULE_CATEGORY);
    expect(inferRuleCategory('纯视觉问题', '')).toBe(DEFAULT_RULE_CATEGORY);
    expect(inferRuleCategory('纯视觉问题', '  ')).toBe(DEFAULT_RULE_CATEGORY);
  });

  it('空 / 空白 / undefined 定性 → fallback', () => {
    expect(inferRuleCategory('')).toBe(DEFAULT_RULE_CATEGORY);
    expect(inferRuleCategory('   ')).toBe(DEFAULT_RULE_CATEGORY);
    expect(inferRuleCategory('', '品牌混淆')).toBe('品牌混淆');
    expect(inferRuleCategory(undefined as unknown as string, '品牌混淆')).toBe('品牌混淆');
  });

  it('【已知边界·子串误伤】单字关键词「最」「第一」会命中无关定性（记录实际行为）', () => {
    // 关键词表里「最」「第一」是极限夸大的高频线索，但按子串匹配会误伤日常表述。
    // 这里锁定当前行为，作为 P3 观察项记录在报告中（弹窗允许用户改类别）。
    expect(inferRuleCategory('最近上新')).toBe('极限夸大');
    expect(inferRuleCategory('第一类医疗器械')).toBe('极限夸大');
    // 用户可在弹窗里手动改回「医疗功效」
  });
});

/* -------------------------------------------------------------------------- */
/* 2. severityFromAiRisk / buildAiRuleDescription                              */
/* -------------------------------------------------------------------------- */

describe('severityFromAiRisk（AI 风险等级 → 规则严重级别）', () => {
  it('红线 / 高 → high；中 → medium；低 / 灰度 → low', () => {
    expect(severityFromAiRisk('redline')).toBe('high');
    expect(severityFromAiRisk('high')).toBe('high');
    expect(severityFromAiRisk('medium')).toBe('medium');
    expect(severityFromAiRisk('low')).toBe('low');
    expect(severityFromAiRisk('gray')).toBe('low');
  });

  it('未知 / 空等级回退 medium（不抛错）', () => {
    expect(severityFromAiRisk('critical' as never)).toBe('medium');
    expect(severityFromAiRisk(undefined as never)).toBe('medium');
    expect(severityFromAiRisk('' as never)).toBe('medium');
  });
});

describe('buildAiRuleDescription（规则说明 / 依据）', () => {
  it('标准格式：依据【AI 识图补充 · 等级 · 风险类型】定性：原因', () => {
    expect(
      buildAiRuleDescription({
        issue: '绝对化用语',
        riskLevel: 'redline',
        riskType: 'legal',
        reason: '《广告法》第九条禁止使用绝对化用语',
      }),
    ).toBe('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语');
  });

  it('等级 / 类型标签映射完整（高·平台 / 中·商业 / 低·法律 / 灰度·商业）', () => {
    expect(
      buildAiRuleDescription({ issue: '极限夸大', riskLevel: 'high', riskType: 'platform', reason: '抢购氛围' }),
    ).toBe('依据【AI 识图补充 · 高 · 平台审核风险】极限夸大：抢购氛围');
    expect(
      buildAiRuleDescription({ issue: '功效', riskLevel: 'medium', riskType: 'business', reason: '建议补充' }),
    ).toBe('依据【AI 识图补充 · 中 · 商业建议】功效：建议补充');
    expect(
      buildAiRuleDescription({ issue: '促销', riskLevel: 'low', riskType: 'legal', reason: '需标注' }),
    ).toBe('依据【AI 识图补充 · 低 · 法律强制要求】促销：需标注');
    expect(
      buildAiRuleDescription({ issue: '主观词', riskLevel: 'gray', riskType: 'business', reason: '可保留' }),
    ).toBe('依据【AI 识图补充 · 灰度 · 商业建议】主观词：可保留');
  });

  it('折叠空白（换行 / 多空格 / 首尾空白）', () => {
    expect(
      buildAiRuleDescription({
        issue: '  绝对化\n用语  ',
        riskLevel: 'redline',
        riskType: 'legal',
        reason: '  依据   一\n二  ',
      }),
    ).toBe('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化 用语：依据 一 二');
  });

  it('定性 / 原因缺失时仍返回合法格式（空段保留）', () => {
    expect(
      buildAiRuleDescription({ issue: '', riskLevel: 'high', riskType: 'legal', reason: '' }),
    ).toBe('依据【AI 识图补充 · 高 · 法律强制要求】：');
  });

  it('未知等级 / 类型回退「高」「法律强制要求」', () => {
    expect(
      buildAiRuleDescription({
        issue: 'X',
        riskLevel: 'unknown' as never,
        riskType: 'unknown' as never,
        reason: 'Y',
      }),
    ).toBe('依据【AI 识图补充 · 高 · 法律强制要求】X：Y');
  });

  it(`超长截断到 ${AI_RULE_DESCRIPTION_MAX} 字以内并以 … 结尾`, () => {
    const out = buildAiRuleDescription({
      issue: '绝对化用语',
      riskLevel: 'redline',
      riskType: 'legal',
      reason: '因'.repeat(400),
    });
    expect(out.length).toBe(AI_RULE_DESCRIPTION_MAX);
    expect(out.endsWith('…')).toBe(true);
    expect(out.startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：')).toBe(true);
  });

  it('未超长时不截断、不加 …', () => {
    const out = buildAiRuleDescription({ issue: 'A', riskLevel: 'high', riskType: 'legal', reason: 'B' });
    expect(out.endsWith('…')).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. buildRuleDraftFromFinding                                                */
/* -------------------------------------------------------------------------- */

describe('buildRuleDraftFromFinding（AI 问题清单 → 草稿）', () => {
  it('虚拟 finding（ruleIds=[]）→ 新建模式：字段由 AI 发现推导', () => {
    const finding = mkFinding({ pending: ['补充检测报告'] });
    const draft = buildRuleDraftFromFinding(finding, 2, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('航天级钛合金');
    expect(draft.mode).toBe('word');
    expect(draft.category).toBe('极限夸大');
    expect(draft.severity).toBe('high');
    expect(draft.description).toBe(
      '依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语',
    );
    expect(draft.aliases).toEqual([]);
    expect(draft.exceptions).toEqual([]);
    expect(draft.quote).toBe('航天级钛合金');
    expect(draft.issue).toBe('绝对化用语');
    expect(draft.riskLevel).toBe('redline');
    expect(draft.riskType).toBe('legal');
    expect(draft.reason).toBe('《广告法》第九条禁止使用绝对化用语');
    expect(draft.suggestion).toBe('改为：高强度合金');
    expect(draft.pending).toEqual(['补充检测报告']);
    expect(draft.confidence).toBe(92);
    expect(draft.findingIndex).toBe(2);
    expect(draft.existingRuleTerm).toBeUndefined();
  });

  it('草稿中的 pending 是副本，不与 finding 共享引用；入参 finding / rules 不被修改', () => {
    const finding = mkFinding({ pending: ['A'] });
    const rulesSnapshot = clone(RULES);
    const findingSnapshot = clone(finding);
    const draft = buildRuleDraftFromFinding(finding, 0, RULES);
    draft.pending.push('B');
    expect(finding.pending).toEqual(['A']);
    expect(finding).toEqual(findingSnapshot);
    expect(RULES).toEqual(rulesSnapshot);
  });

  it('quote 含 * → phrase（话术通配）', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '全网最*便宜' }), 0, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('全网最*便宜');
    expect(draft.mode).toBe('phrase');
  });

  it('quote 折叠空白 / 换行', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '  航天级\n  钛合金  ' }), 0, RULES);
    expect(draft.term).toBe('航天级 钛合金');
    expect(draft.quote).toBe('航天级 钛合金');
  });

  it(`quote 超长截断为 ${RULE_TERM_MAX} 字（以 … 结尾），quote 字段保留折叠后的原文`, () => {
    const longQuote = '甲'.repeat(200);
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: longQuote }), 0, RULES);
    expect(draft.term.length).toBe(RULE_TERM_MAX);
    expect(draft.term.endsWith('…')).toBe(true);
    expect(draft.quote).toBe(longQuote);
  });

  it('ruleIds 命中现有启用规则 → 补充模式（targetRuleId / 字段取现有规则，term 仍为 AI 原文）', () => {
    const draft = buildRuleDraftFromFinding(
      mkFinding({ quote: '假一赔十', issue: '虚假宣传', riskLevel: 'high', ruleIds: ['r-c'] }),
      0,
      RULES,
    );
    expect(draft.targetRuleId).toBe('r-c');
    expect(draft.term).toBe('假一赔十');
    expect(draft.mode).toBe('word');
    expect(draft.category).toBe('虚假承诺');
    expect(draft.severity).toBe('high');
    expect(draft.description).toBe('虚假承诺类表述');
    expect(draft.existingRuleTerm).toBe('虚假宣传');
    // AI 上下文仍保留（弹窗展示用）
    expect(draft.quote).toBe('假一赔十');
    expect(draft.issue).toBe('虚假宣传');
  });

  it('补充模式：phrase 规则保留 phrase 方式；类别 / 级别以现有规则为准（不取 AI 推导）', () => {
    const draft = buildRuleDraftFromFinding(
      mkFinding({ quote: '全网最低价', issue: '极限夸大', riskLevel: 'low', ruleIds: ['r-a'] }),
      0,
      RULES,
    );
    expect(draft.targetRuleId).toBe('r-a');
    expect(draft.mode).toBe('phrase');
    expect(draft.category).toBe('极限夸大');
    expect(draft.severity).toBe('high');
    expect(draft.description).toBe('绝对化用语');
    expect(draft.existingRuleTerm).toBe('最*便宜');
  });

  it('ruleIds 只命中禁用规则 → 仍为补充模式（保存时由 upsert 启用）', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '官方推荐', ruleIds: ['r-b'] }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-b');
    expect(draft.existingRuleTerm).toBe('官方');
    expect(draft.category).toBe('品牌混淆');
    expect(draft.severity).toBe('medium');
  });

  it('ruleIds 混合（不存在 + 禁用 + 启用）→ 优先启用规则', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ ruleIds: ['ghost', 'r-b', 'r-e'] }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-e');
    expect(draft.existingRuleTerm).toBe('航天级');
    const draft2 = buildRuleDraftFromFinding(mkFinding({ ruleIds: ['r-b', 'r-e'] }), 0, RULES);
    expect(draft2.targetRuleId).toBe('r-e');
  });

  it('ruleIds 全部为禁用规则 → 取第一个存在的', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ ruleIds: ['r-b', 'r-d'] }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-b');
  });

  it('ruleIds 重复 / 只含不存在 id → 去重后无目标；仅不存在 id 时回退到 quote 匹配', () => {
    const dup = buildRuleDraftFromFinding(mkFinding({ ruleIds: ['r-c', 'r-c'] }), 0, RULES);
    expect(dup.targetRuleId).toBe('r-c');
    const ghost = buildRuleDraftFromFinding(mkFinding({ quote: '全新表述', ruleIds: ['ghost'] }), 0, RULES);
    expect(ghost.targetRuleId).toBeNull();
  });

  it('ruleIds 只有虚拟规则 ai-direct → 视为无目标（新建模式）', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '全新表述', ruleIds: [AI_DIRECT_RULE_ID] }), 0, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.existingRuleTerm).toBeUndefined();
  });

  it('ruleIds 为空时按 quote 归一匹配现有规则 term（含 phrase 通配词归一后的形式）', () => {
    // r-a 的 term 是「最*便宜」，归一化后为「最便宜」
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: ' 最 便宜 ', ruleIds: [] }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-a');
    expect(draft.existingRuleTerm).toBe('最*便宜');
    expect(draft.term).toBe('最 便宜');
  });

  it('quote 归一等于现有规则的别名 → 补充到该规则（禁用规则亦可）', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '官方旗舰', ruleIds: [] }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-b');
    expect(draft.term).toBe('官方旗舰');
    expect(draft.existingRuleTerm).toBe('官方');
  });

  it('quote 归一同时命中禁用与启用规则 → 优先启用规则', () => {
    const rules: Rule[] = [
      mkRule({ id: 'x-off', term: 'AAA', enabled: false }),
      mkRule({ id: 'x-on', term: 'aaa', enabled: true }),
    ];
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: 'ＡＡＡ', ruleIds: [] }), 0, rules);
    expect(draft.targetRuleId).toBe('x-on');
  });

  it('quote 与任何规则都不相关（子串 / 部分包含）→ 新建模式', () => {
    // 「航天级钛合金」包含 r-e 的 term「航天级」，但归一后不相等 → 不视为同一规则
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '航天级钛合金', ruleIds: [] }), 0, RULES);
    expect(draft.targetRuleId).toBeNull();
  });

  it('quote 为空 → term 为空串（交由 validateRuleDraft 拦截）', () => {
    const draft = buildRuleDraftFromFinding(mkFinding({ quote: '   ' }), 0, RULES);
    expect(draft.term).toBe('');
    expect(validateRuleDraft(draft)).toBe('请填写规则词 / 话术');
  });

  it('finding.ruleIds 缺失（旧数据）→ 不抛错，按 quote 匹配', () => {
    const finding = mkFinding({ ruleIds: undefined as never, quote: '虚假广告' });
    const draft = buildRuleDraftFromFinding(finding, 0, RULES);
    expect(draft.targetRuleId).toBe('r-c');
  });

  it('rules 为空数组 / 非数组 → 一律新建模式', () => {
    expect(buildRuleDraftFromFinding(mkFinding(), 0, []).targetRuleId).toBeNull();
    expect(buildRuleDraftFromFinding(mkFinding(), 0, undefined as never).targetRuleId).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* 4. buildRuleDraftFromHit / findFindingForHit                                 */
/* -------------------------------------------------------------------------- */

describe('findFindingForHit（按 quote / ruleIds 找回 finding）', () => {
  const ai: AiAssistResult = {
    status: 'ok',
    findings: [
      mkFinding({ quote: '航天级钛合金', issue: '绝对化用语', ruleIds: [] }),
      mkFinding({ quote: '虚假宣传', issue: '虚假承诺', ruleIds: ['r-c'] }),
    ],
  };

  it('quote 归一相同 → 命中并返回下标', () => {
    const found = findFindingForHit(ai, mkHit({ matchedText: ' 航天级 钛合金 ' }));
    expect(found?.index).toBe(0);
    expect(found?.finding.issue).toBe('绝对化用语');
  });

  it('quote 不同但 ruleIds 有交集（排除 ai-direct）→ 命中', () => {
    const found = findFindingForHit(ai, mkHit({ ruleId: 'r-c', ruleIds: ['r-c'], matchedText: '假一赔十' }));
    expect(found?.index).toBe(1);
  });

  it('命中只有虚拟规则 ai-direct → ruleIds 不参与匹配；quote 不同则 null', () => {
    expect(findFindingForHit(ai, mkHit({ matchedText: '不相关文本' }))).toBeNull();
  });

  it('finding 仅含 ai-direct、命中含 ai-direct + 真实规则 → 不匹配（虚拟 id 被忽略）', () => {
    const onlyVirtual: AiAssistResult = {
      status: 'ok',
      findings: [mkFinding({ quote: '另一段', ruleIds: [AI_DIRECT_RULE_ID] })],
    };
    const found = findFindingForHit(
      onlyVirtual,
      mkHit({ ruleId: 'r-c', ruleIds: [AI_DIRECT_RULE_ID, 'r-c'], matchedText: '第三段' }),
    );
    expect(found).toBeNull();
  });

  it('ai 缺失 / findings 为空 → null', () => {
    expect(findFindingForHit(undefined, mkHit())).toBeNull();
    expect(findFindingForHit({ status: 'ok', findings: [] }, mkHit())).toBeNull();
    expect(findFindingForHit({ status: 'error' }, mkHit())).toBeNull();
  });

  it('多条 finding 时取第一条 quote 相同者；不检查 ai.status', () => {
    const dup: AiAssistResult = {
      status: 'error',
      findings: [mkFinding({ quote: '重复', issue: '第一条' }), mkFinding({ quote: '重复', issue: '第二条' })],
    };
    const found = findFindingForHit(dup, mkHit({ matchedText: '重复' }));
    expect(found?.index).toBe(0);
    expect(found?.finding.issue).toBe('第一条');
  });
});

describe('buildRuleDraftFromHit（命中卡片 → 草稿）', () => {
  it('虚拟 ai-direct 命中、无 finding → 用 hit 的 ai* 字段新建', () => {
    const draft = buildRuleDraftFromHit(mkHit({ aiPending: ['补检测报告'] }), undefined, 3, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('航天级钛合金');
    expect(draft.mode).toBe('word');
    expect(draft.category).toBe('极限夸大');
    expect(draft.severity).toBe('high');
    expect(draft.description).toBe(
      '依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语',
    );
    expect(draft.quote).toBe('航天级钛合金');
    expect(draft.issue).toBe('绝对化用语');
    expect(draft.reason).toBe('《广告法》第九条禁止使用绝对化用语');
    expect(draft.suggestion).toBe('改为：高强度合金');
    expect(draft.pending).toEqual(['补检测报告']);
    expect(draft.confidence).toBe(92);
    expect(draft.findingIndex).toBe(3);
  });

  it('真实规则命中、无 finding → 补充模式（目标为该规则）', () => {
    const hit = mkHit({
      ruleId: 'r-c',
      ruleIds: ['r-c'],
      term: '虚假宣传',
      category: '虚假承诺',
      severity: 'high',
      matchedText: '虚假宣传',
      normalizedText: '虚假宣传',
      origin: 'ai-direct',
    });
    const draft = buildRuleDraftFromHit(hit, undefined, 0, RULES);
    expect(draft.targetRuleId).toBe('r-c');
    expect(draft.term).toBe('虚假宣传');
    expect(draft.existingRuleTerm).toBe('虚假宣传');
    expect(draft.category).toBe('虚假承诺');
    expect(draft.description).toBe('虚假承诺类表述');
  });

  it('命中卡片无 ai* 字段（旧数据）→ 默认值：高风险 / 法律 / 置信度 75 / 原因取 context', () => {
    const hit = mkHit({
      aiIssue: undefined,
      aiRiskLevel: undefined,
      aiRiskType: undefined,
      aiReason: undefined,
      aiSuggestion: undefined,
      aiPending: undefined,
      avgConfidence: null,
      context: '上下文兜底',
      matchedText: '全新表述',
    });
    const draft = buildRuleDraftFromHit(hit, undefined, 0, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('全新表述');
    expect(draft.riskLevel).toBe('high');
    expect(draft.riskType).toBe('legal');
    expect(draft.confidence).toBe(75);
    expect(draft.reason).toBe('上下文兜底');
    expect(draft.pending).toEqual([]);
    expect(draft.description.startsWith('依据【AI 识图补充 · 高 · 法律强制要求】')).toBe(true);
  });

  it('相关 finding（quote 相同）优先使用 finding 的完整字段；finding.ruleIds 为空时回退 hit.ruleIds', () => {
    const finding = mkFinding({
      quote: '航天级钛合金',
      issue: '虚假承诺',
      riskLevel: 'medium',
      riskType: 'business',
      ruleIds: [],
      confidence: 66,
      reason: 'finding 的原因',
      suggestion: 'finding 的建议',
      pending: ['P1'],
    });
    const hit = mkHit({ matchedText: '航天级钛合金', ruleIds: [AI_DIRECT_RULE_ID] });
    const draft = buildRuleDraftFromHit(hit, finding, 1, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('航天级钛合金');
    expect(draft.issue).toBe('虚假承诺');
    expect(draft.riskLevel).toBe('medium');
    expect(draft.severity).toBe('medium');
    expect(draft.reason).toBe('finding 的原因');
    expect(draft.suggestion).toBe('finding 的建议');
    expect(draft.pending).toEqual(['P1']);
    expect(draft.confidence).toBe(66);
    expect(draft.findingIndex).toBe(1);
  });

  it('相关 finding 含 ruleIds → 以 finding.ruleIds 为准（可补充到现有规则）', () => {
    const finding = mkFinding({ quote: '航天级钛合金', ruleIds: ['r-b'] });
    const draft = buildRuleDraftFromHit(mkHit({ matchedText: '航天级钛合金' }), finding, 0, RULES);
    expect(draft.targetRuleId).toBe('r-b');
    expect(draft.existingRuleTerm).toBe('官方');
  });

  it('相关 finding（finding.quote 包含 hit.matchedText）→ 采用 finding 的完整原文', () => {
    const finding = mkFinding({ quote: '整行文案 航天级钛合金 终身换新', ruleIds: [] });
    const draft = buildRuleDraftFromHit(mkHit({ matchedText: '航天级钛合金' }), finding, 0, RULES);
    expect(draft.term).toBe('整行文案 航天级钛合金 终身换新');
    expect(draft.quote).toBe('整行文案 航天级钛合金 终身换新');
  });

  it('不相关 finding（quote 无交集）→ 忽略 finding，使用 hit 自身 ai* 字段', () => {
    const finding = mkFinding({ quote: '完全无关的另一段', issue: '医疗功效', riskLevel: 'low', reason: '无关原因' });
    const hit = mkHit({ matchedText: '航天级钛合金', aiIssue: '绝对化用语', aiRiskLevel: 'redline' });
    const draft = buildRuleDraftFromHit(hit, finding, 0, RULES);
    expect(draft.issue).toBe('绝对化用语');
    expect(draft.riskLevel).toBe('redline');
    expect(draft.reason).toBe('《广告法》第九条禁止使用绝对化用语');
    expect(draft.category).toBe('极限夸大');
  });

  it('finding.confidence 非法（NaN）→ 回退 hit.avgConfidence；hit 也无则 75', () => {
    const finding = mkFinding({ confidence: Number.NaN });
    const withAvg = buildRuleDraftFromHit(mkHit({ avgConfidence: 81 }), finding, 0, RULES);
    expect(withAvg.confidence).toBe(81);
    const withoutAvg = buildRuleDraftFromHit(mkHit({ avgConfidence: null }), finding, 0, RULES);
    expect(withoutAvg.confidence).toBe(75);
  });

  it('命中含 * 的原文 → phrase；命中为空原文 → term 为空', () => {
    const phrase = buildRuleDraftFromHit(mkHit({ matchedText: '最*低价' }), undefined, 0, RULES);
    expect(phrase.mode).toBe('phrase');
    expect(phrase.term).toBe('最*低价');
    const empty = buildRuleDraftFromHit(mkHit({ matchedText: '   ' }), undefined, 0, RULES);
    expect(empty.term).toBe('');
  });

  it('入参 hit / finding / rules 不被修改', () => {
    const finding = mkFinding({ pending: ['X'] });
    const hit = mkHit({ aiPending: ['Y'] });
    const hitSnapshot = clone(hit);
    const findingSnapshot = clone(finding);
    const rulesSnapshot = clone(RULES);
    const draft = buildRuleDraftFromHit(hit, finding, 0, RULES);
    draft.pending.push('Z');
    expect(hit).toEqual(hitSnapshot);
    expect(finding).toEqual(findingSnapshot);
    expect(RULES).toEqual(rulesSnapshot);
  });
});

/* -------------------------------------------------------------------------- */
/* 5. validateRuleDraft                                                        */
/* -------------------------------------------------------------------------- */

describe('validateRuleDraft（弹窗校验）', () => {
  it('合法草稿 → null', () => {
    expect(validateRuleDraft(mkDraft())).toBeNull();
  });

  it('空 / 纯空白 term → 「请填写规则词 / 话术」', () => {
    expect(validateRuleDraft(mkDraft({ term: '' }))).toBe('请填写规则词 / 话术');
    expect(validateRuleDraft(mkDraft({ term: '   ' }))).toBe('请填写规则词 / 话术');
    expect(validateRuleDraft(mkDraft({ term: '\n\t ' }))).toBe('请填写规则词 / 话术');
    expect(validateRuleDraft(mkDraft({ term: undefined as never }))).toBe('请填写规则词 / 话术');
  });

  it('空 / 纯空白 category → 「请选择或填写类别」', () => {
    expect(validateRuleDraft(mkDraft({ category: '' }))).toBe('请选择或填写类别');
    expect(validateRuleDraft(mkDraft({ category: '   ' }))).toBe('请选择或填写类别');
  });

  it('term 与 category 同时为空时优先报 term', () => {
    expect(validateRuleDraft(mkDraft({ term: '', category: '' }))).toBe('请填写规则词 / 话术');
  });

  it('类别允许自由文本（不要求是 RULE_CATEGORIES 之一）', () => {
    expect(validateRuleDraft(mkDraft({ category: '自定义类别' }))).toBeNull();
  });

  it('非 regex 模式不校验正则语法（term 含 [ 也通过）', () => {
    expect(validateRuleDraft(mkDraft({ term: '[', mode: 'word' }))).toBeNull();
    expect(validateRuleDraft(mkDraft({ term: '最*便宜', mode: 'phrase' }))).toBeNull();
  });

  it('regex 模式：/pattern/flags 与裸 pattern 均合法', () => {
    expect(validateRuleDraft(mkDraft({ term: '/1[3-9]\\d{9}/', mode: 'regex' }))).toBeNull();
    expect(validateRuleDraft(mkDraft({ term: '1[3-9]\\d{9}', mode: 'regex' }))).toBeNull();
    expect(validateRuleDraft(mkDraft({ term: '/abc/i', mode: 'regex' }))).toBeNull();
  });

  it('regex 模式：非法正则 → 「正则表达式无效，请检查语法」（带 / 与裸写都拦）', () => {
    expect(validateRuleDraft(mkDraft({ term: '/[/', mode: 'regex' }))).toBe('正则表达式无效，请检查语法');
    expect(validateRuleDraft(mkDraft({ term: '[', mode: 'regex' }))).toBe('正则表达式无效，请检查语法');
    expect(validateRuleDraft(mkDraft({ term: '/a(b/', mode: 'regex' }))).toBe('正则表达式无效，请检查语法');
  });

  it('regex 模式：灾难性回溯（嵌套量词）被拦，原因含「回溯风险」', () => {
    const nested = validateRuleDraft(mkDraft({ term: '(a+)+', mode: 'regex' }));
    expect(nested).toContain('回溯风险');
    expect(nested).toContain('嵌套量词');
    expect(validateRuleDraft(mkDraft({ term: '/^(a+)+$/', mode: 'regex' }))).toContain('回溯风险');
    expect(validateRuleDraft(mkDraft({ term: '(.*)+', mode: 'regex' }))).toContain('回溯风险');
  });

  it('regex 模式：超过 300 字上限被拦，原因含「超过上限」', () => {
    const long = validateRuleDraft(mkDraft({ term: 'a'.repeat(301), mode: 'regex' }));
    expect(long).toContain('回溯风险');
    expect(long).toContain('超过上限 300');
    expect(validateRuleDraft(mkDraft({ term: 'a'.repeat(300), mode: 'regex' }))).toBeNull();
  });

  it('超长 term / 说明不报错（由 upsert 截断）', () => {
    expect(validateRuleDraft(mkDraft({ term: '甲'.repeat(500), description: '乙'.repeat(2000) }))).toBeNull();
  });

  it('regex 模式下 term 为空仍先报 term（不进入正则解析）', () => {
    expect(validateRuleDraft(mkDraft({ term: '', mode: 'regex' }))).toBe('请填写规则词 / 话术');
  });
});

/* -------------------------------------------------------------------------- */
/* 6. upsertRuleFromDraft                                                      */
/* -------------------------------------------------------------------------- */

describe('upsertRuleFromDraft · 新建', () => {
  it('新建规则：字段完整（id rule- 前缀 / source custom / enabled true / aliases [] / exceptions []）', () => {
    const snapshot = clone(RULES);
    const draftSnapshot = clone(mkDraft());
    const result = upsertRuleFromDraft(RULES, mkDraft());
    expect(result.action).toBe('added');
    expect(result.rules.length).toBe(RULES.length + 1);
    expect(result.rules !== RULES).toBe(true);
    expect(result.rules[result.rules.length - 1]).toBe(result.rule);
    expect(result.rule.id.startsWith('rule-')).toBe(true);
    expect(result.rule.term).toBe('航天级钛合金');
    expect(result.rule.source).toBe('custom');
    expect(result.rule.enabled).toBe(true);
    expect(result.rule.aliases).toEqual([]);
    expect(result.rule.exceptions).toEqual([]);
    expect(result.rule.category).toBe('极限夸大');
    expect(result.rule.severity).toBe('high');
    expect(result.rule.mode).toBe('word');
    expect(result.rule.description).toBe(
      '依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语',
    );
    expect(result.addedAliases).toEqual([]);
    expect(result.message).toBe('已加入规则库「航天级钛合金」');
    // 入参不可变
    expect(RULES).toEqual(snapshot);
    expect(mkDraft()).toEqual(draftSnapshot);
    // 既有规则对象引用不变
    expect(result.rules[0]).toBe(RULES[0]);
  });

  it('新建：显式说明优先于 AI 依据；首尾空白被裁剪', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ description: '  人工说明  ' }));
    expect(result.rule.description).toBe('人工说明');
  });

  it('新建：说明为空白时回退 AI 依据', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ description: '   ' }));
    expect(result.rule.description.startsWith('依据【AI 识图补充 · 红线 · 法律强制要求】')).toBe(true);
  });

  it('新建：term 折叠空白并截断到 120 字', () => {
    const collapsed = upsertRuleFromDraft(RULES, mkDraft({ term: '  航天级\n  钛合金  ' }));
    expect(collapsed.rule.term).toBe('航天级 钛合金');
    const clipped = upsertRuleFromDraft(RULES, mkDraft({ term: '甲'.repeat(200) }));
    expect(clipped.rule.term.length).toBe(RULE_TERM_MAX);
    expect(clipped.rule.term.endsWith('…')).toBe(true);
  });

  it('新建：说明截断到 500 字；别名 / 豁免单条截断到 120 字', () => {
    const result = upsertRuleFromDraft(
      RULES,
      mkDraft({
        description: '说'.repeat(600),
        aliases: ['乙'.repeat(200)],
        exceptions: ['丙'.repeat(200)],
      }),
    );
    expect(result.rule.description.length).toBe(RULE_DESCRIPTION_MAX);
    expect(result.rule.description.endsWith('…')).toBe(true);
    expect(result.rule.aliases[0].length).toBe(RULE_ALIAS_MAX);
    expect(result.rule.aliases[0].endsWith('…')).toBe(true);
    expect(result.rule.exceptions[0].length).toBe(RULE_ALIAS_MAX);
  });

  it('新建：别名按归一化去重（空格 / 大小写 / 全半角），保留首次出现的原文', () => {
    const result = upsertRuleFromDraft(
      RULES,
      mkDraft({ aliases: [' 甲 ', '甲', '乙', '', '   ', 'A', 'a', 'Ａ', 'ＡＢ', 'AB'] }),
    );
    expect(result.rule.aliases).toEqual(['甲', '乙', 'A', 'ＡＢ']);
  });

  it('新建：豁免短语同样清洗去重', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ exceptions: [' 官方 ', '官方', '正品', ''] }));
    expect(result.rule.exceptions).toEqual(['官方', '正品']);
  });

  it('新建：mode / severity / category 原样保留（phrase / regex / low）', () => {
    const phrase = upsertRuleFromDraft(RULES, mkDraft({ term: '最*低价', mode: 'phrase' }));
    expect(phrase.rule.mode).toBe('phrase');
    expect(phrase.rule.term).toBe('最*低价');
    const regex = upsertRuleFromDraft(RULES, mkDraft({ term: '/1[3-9]\\d{9}/', mode: 'regex', severity: 'low' }));
    expect(regex.rule.mode).toBe('regex');
    expect(regex.rule.severity).toBe('low');
    const trimmedCat = upsertRuleFromDraft(RULES, mkDraft({ category: '  医疗功效  ' }));
    expect(trimmedCat.rule.category).toBe('医疗功效');
  });

  it('新建：term 只是现有规则词的前缀 / 子串时不合并（精确归一才合并）', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ term: '航天级钛合金' }));
    expect(result.action).toBe('added');
    expect(result.rules.length).toBe(RULES.length + 1);
    expect(result.rules.some((rule) => rule.id === 'r-e')).toBe(true);
    expect(result.rule.term).toBe('航天级钛合金');
  });

  it('【已知边界】新建时 aliases 未与 term 互相查重（同值别名会保留，锁定实际行为）', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ term: 'X词', aliases: ['X词', 'Y词'] }));
    expect(result.rule.term).toBe('X词');
    expect(result.rule.aliases).toEqual(['X词', 'Y词']);
  });

  it('新建：连续两次相同草稿 → 第二次 unchanged，规则不重复', () => {
    const first = upsertRuleFromDraft(RULES, mkDraft());
    const second = upsertRuleFromDraft(first.rules, mkDraft());
    expect(first.action).toBe('added');
    expect(second.action).toBe('unchanged');
    expect(second.rules.length).toBe(RULES.length + 1);
    expect(second.rules.filter((rule) => rule.term === '航天级钛合金').length).toBe(1);
    expect(second.message).toBe('规则库已包含该表述');
  });
});

describe('upsertRuleFromDraft · 补充现有规则（加别名）', () => {
  it('补充到启用规则：追加别名 + 追加 AI 依据（以「；」连接），总数不变', () => {
    const snapshot = clone(RULES);
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-c', term: '假一赔十' }));
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(RULES.length);
    expect(result.rule.id).toBe('r-c');
    expect(result.rule.term).toBe('虚假宣传');
    expect(result.rule.aliases).toEqual(['虚假广告', '假一赔十']);
    expect(result.rule.enabled).toBe(true);
    expect(result.rule.description).toBe(
      '虚假承诺类表述；依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语',
    );
    expect(result.addedAliases).toEqual(['假一赔十']);
    expect(result.message).toBe('已补充为规则「虚假宣传」的别名');
    // 其他规则对象引用不变；入参不变
    expect(result.rules[0]).toBe(RULES[0]);
    expect(RULES).toEqual(snapshot);
  });

  it('补充到禁用规则（新别名）→ 同时启用；文案含「已补充为…的别名，已启用规则」', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-d', term: '抢疯了' }));
    expect(result.action).toBe('updated');
    expect(result.rule.term).toBe('疯抢');
    expect(result.rule.aliases).toEqual(['抢购', '抢疯了']);
    expect(result.rule.enabled).toBe(true);
    expect(result.addedAliases).toEqual(['抢疯了']);
    expect(result.message).toBe('已补充为规则「疯抢」的别名，已启用规则「疯抢」');
  });

  it('补充到禁用规则但别名已存在（仅启用）→ 文案「已启用规则「…」」', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-b', term: '官方推荐' }));
    expect(result.action).toBe('updated');
    expect(result.addedAliases).toEqual([]);
    expect(result.rule.aliases).toEqual(['官方推荐', '官方旗舰']);
    expect(result.rule.enabled).toBe(true);
    expect(result.message).toBe('已启用规则「官方」');
    expect(result.rule.description.startsWith('暗示官方授权；依据【AI 识图补充')).toBe(true);
  });

  it('别名与现有 term 归一相同（含空格 / 大小写差异）→ 不新增别名', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-c', term: ' 虚 假 宣 传 ' }));
    expect(result.addedAliases).toEqual([]);
    expect(result.rule.aliases).toEqual(['虚假广告']);
  });

  it('别名与现有别名归一相同（大小写 / 全半角）→ 不新增别名', () => {
    const rules: Rule[] = [mkRule({ id: 'x', term: 'ABC', aliases: ['Abc'], description: '说明' })];
    const result = upsertRuleFromDraft(rules, mkDraft({ targetRuleId: 'x', term: 'ａｂｃ' }));
    expect(result.addedAliases).toEqual([]);
    expect(result.rule.aliases).toEqual(['Abc']);
  });

  it('别名已存在 + 已启用 + 说明已含相同 AI 依据 → unchanged，文案「规则库已包含该表述」', () => {
    const rules: Rule[] = [
      mkRule({
        id: 'r-c2',
        term: '虚假宣传',
        aliases: ['虚假广告'],
        category: '虚假承诺',
        description: `历史说明；${NOTE_C}`,
      }),
    ];
    const draft = mkDraft({
      targetRuleId: 'r-c2',
      term: '虚假广告',
      issue: '虚假承诺',
      riskLevel: 'high',
      riskType: 'legal',
      reason: '无依据',
    });
    const result = upsertRuleFromDraft(rules, draft);
    expect(result.action).toBe('unchanged');
    expect(result.addedAliases).toEqual([]);
    expect(result.rule.description).toBe(`历史说明；${NOTE_C}`);
    expect(result.message).toBe('规则库已包含该表述');
    expect(result.rules.length).toBe(1);
  });

  it('别名已存在 + 已启用 + 说明缺 AI 依据 → updated，仅追加说明，文案「已更新规则「…」的说明」', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-c', term: '虚假广告' }));
    expect(result.action).toBe('updated');
    expect(result.addedAliases).toEqual([]);
    expect(result.rule.aliases).toEqual(['虚假广告']);
    expect(result.message).toBe('已更新规则「虚假宣传」的说明');
    expect(result.rule.description.endsWith(
      '依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语',
    )).toBe(true);
  });

  it('说明已含相同 AI 依据时不重复追加（「依据【」只出现一次）', () => {
    const rules: Rule[] = [mkRule({ id: 'r-x', term: '甲词', description: `旧说明；${NOTE_C}` })];
    const draft = mkDraft({
      targetRuleId: 'r-x',
      term: '新别名',
      issue: '虚假承诺',
      riskLevel: 'high',
      riskType: 'legal',
      reason: '无依据',
    });
    const result = upsertRuleFromDraft(rules, draft);
    expect(result.rule.aliases).toEqual(['新别名']);
    expect(result.rule.description).toBe(`旧说明；${NOTE_C}`);
    expect(result.rule.description.split('依据【').length - 1).toBe(1);
    expect(result.message).toBe('已补充为规则「甲词」的别名');
  });

  it('补充：说明追加后总长截断到 500 字', () => {
    const rules: Rule[] = [mkRule({ id: 'r-long', term: '长说明', description: '长'.repeat(480) })];
    const result = upsertRuleFromDraft(rules, mkDraft({ targetRuleId: 'r-long', term: '别名A' }));
    expect(result.rule.description.length).toBe(RULE_DESCRIPTION_MAX);
    expect(result.rule.description.endsWith('…')).toBe(true);
    expect(result.rule.description.startsWith('长'.repeat(480))).toBe(true);
  });

  it('补充：原说明为空白 → 直接写入 AI 依据（视为已变更）', () => {
    const rules: Rule[] = [mkRule({ id: 'r-blank', term: '空说明', description: '   ' })];
    const result = upsertRuleFromDraft(rules, mkDraft({ targetRuleId: 'r-blank', term: '空说明' }));
    expect(result.action).toBe('updated');
    expect(result.rule.description).toBe(
      '依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：《广告法》第九条禁止使用绝对化用语',
    );
    expect(result.message).toBe('已更新规则「空说明」的说明');
  });

  it('补充：保留并复制 exceptions（新数组，不与入参共享引用）', () => {
    const source = mkRule({ id: 'r-ex', term: '带豁免', exceptions: ['官方正品'] });
    const rules: Rule[] = [source];
    const result = upsertRuleFromDraft(rules, mkDraft({ targetRuleId: 'r-ex', term: '新别名' }));
    expect(result.rule.exceptions).toEqual(['官方正品']);
    expect(result.rule.exceptions).not.toBe(source.exceptions);
    expect(source.aliases).toEqual([]);
  });

  it('补充：别名超长截断到 120 字', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-c', term: '新'.repeat(200) }));
    expect(result.rule.aliases[1].length).toBe(RULE_ALIAS_MAX);
    expect(result.rule.aliases[1].endsWith('…')).toBe(true);
  });

  it('补充：同一目标连续沉淀两条不同别名 → 两条都进 aliases，AI 依据不重复', () => {
    const first = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'r-c', term: '别名一' }));
    const second = upsertRuleFromDraft(first.rules, mkDraft({ targetRuleId: 'r-c', term: '别名二' }));
    expect(second.rule.aliases).toEqual(['虚假广告', '别名一', '别名二']);
    expect(second.rule.description.split('依据【').length - 1).toBe(1);
    expect(second.action).toBe('updated');
    expect(second.message).toBe('已补充为规则「虚假宣传」的别名');
    // 第三次重复「别名二」→ unchanged
    const third = upsertRuleFromDraft(second.rules, mkDraft({ targetRuleId: 'r-c', term: '别名二' }));
    expect(third.action).toBe('unchanged');
    expect(third.rules.length).toBe(RULES.length);
  });

  it('补充：目标规则已不存在 → 降级为新建（action added）', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'ghost', term: '全新表述' }));
    expect(result.action).toBe('added');
    expect(result.rules.length).toBe(RULES.length + 1);
    expect(result.rule.term).toBe('全新表述');
    expect(result.message).toBe('已加入规则库「全新表述」');
  });

  it('补充：目标规则已不存在但 term 与现有规则同归一 → 合并到现有规则（不新建）', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ targetRuleId: 'ghost', term: '虚假宣传' }));
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(RULES.length);
    expect(result.rule.id).toBe('r-c');
    expect(result.addedAliases).toEqual([]);
    expect(result.message).toBe('已更新规则「虚假宣传」的说明');
  });
});

describe('upsertRuleFromDraft · 新建模式归一查重 / 校验 / 幂等', () => {
  it('term 归一等于现有规则 term（空格差异）→ 合并而非新增', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ term: ' 虚 假 宣 传 ' }));
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(RULES.length);
    expect(result.rule.id).toBe('r-c');
    expect(result.addedAliases).toEqual([]);
    expect(result.message).toBe('已更新规则「虚假宣传」的说明');
  });

  it('term 归一等于现有规则别名 → 合并到该规则', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ term: '虚假广告' }));
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(RULES.length);
    expect(result.rule.id).toBe('r-c');
    expect(result.addedAliases).toEqual([]);
  });

  it('term 大小写 / 全半角差异归一相同 → 合并', () => {
    const rules: Rule[] = [mkRule({ id: 'r-en', term: 'ABC', description: '' })];
    const result = upsertRuleFromDraft(rules, mkDraft({ term: 'ａｂｃ' }));
    expect(result.rules.length).toBe(1);
    expect(result.rule.id).toBe('r-en');
  });

  it('多条规则都能归一命中时，合并到规则库中靠前的那条', () => {
    const rules: Rule[] = [
      mkRule({ id: 'first', term: '同词', description: '' }),
      mkRule({ id: 'second', term: '别的', aliases: ['同词'], description: '' }),
    ];
    const result = upsertRuleFromDraft(rules, mkDraft({ term: '同 词' }));
    expect(result.rule.id).toBe('first');
    expect(result.rules[1].aliases).toEqual(['同词']);
  });

  it('合并到禁用规则（term 同归一）→ 启用 + 文案含「已启用规则」', () => {
    const result = upsertRuleFromDraft(RULES, mkDraft({ term: '官方' }));
    expect(result.rule.id).toBe('r-b');
    expect(result.rule.enabled).toBe(true);
    expect(result.addedAliases).toEqual([]);
    expect(result.message).toBe('已启用规则「官方」');
  });

  it('校验不通过时 throw（空 term / 空 category / 非法正则）', () => {
    expect(() => upsertRuleFromDraft(RULES, mkDraft({ term: '' }))).toThrow('请填写规则词 / 话术');
    expect(() => upsertRuleFromDraft(RULES, mkDraft({ category: '  ' }))).toThrow('请选择或填写类别');
    expect(() => upsertRuleFromDraft(RULES, mkDraft({ mode: 'regex', term: '[' }))).toThrow('正则表达式无效，请检查语法');
    expect(() => upsertRuleFromDraft(RULES, mkDraft({ mode: 'regex', term: '(a+)+' }))).toThrow(/回溯风险/);
  });

  it('校验失败时入参不被修改、不产生新规则', () => {
    const snapshot = clone(RULES);
    expect(() => upsertRuleFromDraft(RULES, mkDraft({ term: '  ' }))).toThrow();
    expect(RULES).toEqual(snapshot);
  });

  it('幂等：同一草稿连续 upsert 3 次，规则总数只 +1，第 2 / 3 次均 unchanged', () => {
    let rules = RULES;
    const actions: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = upsertRuleFromDraft(rules, mkDraft());
      actions.push(result.action);
      rules = result.rules;
    }
    expect(actions).toEqual(['added', 'unchanged', 'unchanged']);
    expect(rules.length).toBe(RULES.length + 1);
  });

  it('now 参数不影响结果（仅保留签名兼容）', () => {
    const a = upsertRuleFromDraft(RULES, mkDraft(), 0);
    const b = upsertRuleFromDraft(RULES, mkDraft(), 123456789);
    expect(a.action).toBe('added');
    expect(b.action).toBe('added');
    expect(a.rule.id).not.toBe(b.rule.id);
    expect(a.rule.id.startsWith('rule-')).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 7. rematchItemWithRules                                                     */
/* -------------------------------------------------------------------------- */

describe('rematchItemWithRules · OCR 文本含新规则词', () => {
  it('原本疑似（仅 ai-direct）+ 新规则命中 → 吸收 ai-direct、violation、确定命中、保留 AI 字段', () => {
    const direct = mkHit({ id: 'hit-1', matchedText: '航天级钛合金', normalizedText: '航天级钛合金', bbox: { ...BOX } });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const ai: AiAssistResult = { status: 'ok', findings: [mkFinding()] };
    const item = mkItem({
      status: 'suspected',
      matches: [direct],
      ocr,
      ai,
      ocrMs: 321,
      humanReview: 'none',
    });
    const snapshot = clone(item);
    const rules = [newRule('航天级钛合金')];
    const result = rematchItemWithRules(item, rules);

    expect(result.changed).toBe(true);
    expect(result.ocrHitsBefore).toBe(0);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.absorbedDirect).toBe(1);

    const next = result.item;
    expect(next.status).toBe('violation');
    expect(next.matches.length).toBe(1);
    const hit = next.matches[0];
    expect(hit.id).toBe('hit-1');
    expect(hit.origin).toBeUndefined();
    expect(hit.certainty).toBe('exact');
    expect(hit.matchedText).toContain('航天级钛合金');
    expect(hit.lowConfidence).toBe(false);
    // 吸收后保留 AI 上下文
    expect(hit.aiReason).toBe('《广告法》第九条禁止使用绝对化用语');
    expect(hit.aiSuggestion).toBe('改为：高强度合金');
    expect(hit.aiRiskLevel).toBe('redline');
    expect(hit.aiIssue).toBe('绝对化用语');
    expect(hit.aiRiskType).toBe('legal');
    // ruleIds 合并：新规则 + 虚拟 ai-direct
    expect(hit.ruleIds).toContain(rules[0].id);
    expect(hit.ruleIds).toContain(AI_DIRECT_RULE_ID);
    // 其他字段原样保留
    expect(next.ai).toBe(ai);
    expect(next.ocr).toBe(ocr);
    expect(next.ocrMs).toBe(321);
    expect(next.humanReview).toBe('none');
    expect(next.name).toBe(item.name);
    expect(next.error).toBeUndefined();
    // 入参不可变
    expect(item).toEqual(snapshot);
  });

  it('原本通过（无 AI、无命中）+ 新规则命中 → violation', () => {
    const ocr = mkOcr([{ text: '新品 航天级钛合金 上市', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', matches: [], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.changed).toBe(true);
    expect(result.item.status).toBe('violation');
    expect(result.ocrHitsBefore).toBe(0);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.absorbedDirect).toBe(0);
    expect(result.item.matches[0].term).toBe('航天级钛合金');
  });

  it('OCR 文本含两次新词 → 2 处命中（delta = 2）', () => {
    const ocr = mkOcr([
      { text: '航天级钛合金', bbox: { x: 10, y: 10, w: 600, h: 80 } },
      { text: '航天级钛合金', bbox: { x: 10, y: 300, w: 600, h: 80 } },
    ]);
    const item = mkItem({ status: 'passed', ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.ocrHitsAfter).toBe(2);
    expect(result.item.matches.length).toBe(2);
    expect(result.item.matches.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
    expect(result.item.status).toBe('violation');
  });

  it('新规则为 phrase（* 通配）→ 命中', () => {
    const ocr = mkOcr([{ text: '航天级钛合金 机身', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr });
    const rules = [newRule('航天级*合金', { mode: 'phrase' })];
    const result = rematchItemWithRules(item, rules);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.status).toBe('violation');
    expect(result.item.matches[0].mode).toBe('phrase');
  });

  it('新规则为 regex → 命中（归一化流上可匹配）', () => {
    const ocr = mkOcr([{ text: '航天级3代', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr });
    const rules = [newRule('/航天级\\d+代/', { mode: 'regex' })];
    const result = rematchItemWithRules(item, rules);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.status).toBe('violation');
    expect(result.item.matches[0].mode).toBe('regex');
  });

  it('新规则为禁用 → 不命中，状态不变', () => {
    const direct = mkHit({ id: 'hit-1', matchedText: '航天级钛合金', bbox: { ...BOX } });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr });
    const rules = [newRule('航天级钛合金', { enabled: false })];
    const result = rematchItemWithRules(item, rules);
    expect(result.ocrHitsAfter).toBe(0);
    expect(result.absorbedDirect).toBe(0);
    expect(result.item.status).toBe('suspected');
    expect(result.changed).toBe(false);
    expect(result.item.matches.length).toBe(1);
    expect(result.item.matches[0].origin).toBe('ai-direct');
  });

  it('【边界】OCR 只差一个字（容错命中）→ 仍为疑似，不升级为违规', () => {
    // 新词「航天级钛合金」6 字，word 模式容错距离 2
    const ocr = mkOcr([{ text: '航天级钛合全', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.matches[0].certainty).toBe('fuzzy');
    expect(result.item.status).toBe('suspected');
  });

  it('【边界】OCR 词置信度偏低（<55）→ 命中但只判疑似', () => {
    const ocr = mkOcr([{ text: '航天级钛合金', confidence: 40, bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.matches[0].lowConfidence).toBe(true);
    expect(result.item.status).toBe('suspected');
  });
});

describe('rematchItemWithRules · OCR 文本不含新规则词', () => {
  it('未命中 → 仍 suspected、direct 保留、changed=false（id 已是 hit-N 时）', () => {
    const direct = mkHit({ id: 'hit-1', matchedText: '航天级钛合金', bbox: { ...BOX } });
    const ocr = mkOcr([{ text: '纯棉T恤 舒适透气', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.ocrHitsAfter).toBe(0);
    expect(result.absorbedDirect).toBe(0);
    expect(result.changed).toBe(false);
    expect(result.item.status).toBe('suspected');
    expect(result.item.matches.length).toBe(1);
    expect(result.item.matches[0].origin).toBe('ai-direct');
  });

  it('未命中且原本通过 → 仍通过', () => {
    const ocr = mkOcr([{ text: '纯棉T恤 舒适透气', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', matches: [], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.changed).toBe(false);
    expect(result.item.status).toBe('passed');
    expect(result.item.matches).toEqual([]);
  });

  it('【观察】direct 的 id 不是 hit-N 时，仅重编 id 也会 changed=true（状态不变）', () => {
    const direct = mkHit({ id: 'direct-1', matchedText: '航天级钛合金', bbox: { ...BOX } });
    const ocr = mkOcr([{ text: '纯棉T恤 舒适透气', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.changed).toBe(true);
    expect(result.item.status).toBe('suspected');
    expect(result.item.matches[0].id).toBe('hit-1');
    expect(result.item.matches[0].origin).toBe('ai-direct');
  });

  it('【边界】未定位（零框）的 ai-direct 不被吸收：OCR 命中 + AI 线索并存 2 张卡', () => {
    const direct = mkHit({
      id: 'hit-1',
      matchedText: '航天级钛合金',
      bbox: { x: 0, y: 0, w: 0, h: 0 },
      avgConfidence: 92,
    });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.absorbedDirect).toBe(0);
    expect(result.item.status).toBe('violation');
    expect(result.item.matches.length).toBe(2);
    expect(result.item.matches[0].origin).toBeUndefined();
    expect(result.item.matches[1].origin).toBe('ai-direct');
  });

  it('多条 direct：同处一条被吸收、另一处保留 → 2 张卡、absorbedDirect=1', () => {
    const near = mkHit({ id: 'hit-1', matchedText: '航天级钛合金', bbox: { ...BOX } });
    const far = mkHit({
      id: 'hit-2',
      matchedText: '航天级钛合金',
      bbox: { x: 10, y: 400, w: 600, h: 80 },
    });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [near, far], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.absorbedDirect).toBe(1);
    expect(result.item.matches.length).toBe(2);
    expect(result.item.matches.map((hit) => hit.origin)).toEqual([undefined, 'ai-direct']);
    expect(result.item.matches.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
  });

  it('吸收时把 direct 的 aiPending / aiRiskLevel / aiIssue / aiRiskType 并入 OCR 命中', () => {
    const direct = mkHit({
      id: 'hit-1',
      matchedText: '航天级钛合金',
      bbox: { ...BOX },
      aiPending: ['补充检测报告'],
      aiRiskLevel: 'high',
      aiIssue: '绝对化用语',
      aiRiskType: 'platform',
    });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.item.matches.length).toBe(1);
    const hit = result.item.matches[0];
    expect(hit.origin).toBeUndefined();
    expect(hit.aiPending).toEqual(['补充检测报告']);
    expect(hit.aiRiskLevel).toBe('high');
    expect(hit.aiIssue).toBe('绝对化用语');
    expect(hit.aiRiskType).toBe('platform');
    expect(hit.aiReason).toBe('《广告法》第九条禁止使用绝对化用语');
    expect(hit.aiSuggestion).toBe('改为：高强度合金');
  });
});

describe('rematchItemWithRules · 无 OCR / 特殊状态 / 保留人工复核', () => {
  it('无 ocr → 原样返回（同一引用、changed=false）', () => {
    const item = mkItem({ status: 'failed', error: 'OCR 引擎异常', matches: [], ocr: undefined });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.item).toBe(item);
    expect(result.changed).toBe(false);
    expect(result.absorbedDirect).toBe(0);
    expect(result.ocrHitsBefore).toBe(0);
    expect(result.ocrHitsAfter).toBe(0);
  });

  it('无 ocr 但 matches 里残留 OCR 命中 → 计数照实返回、item 原样', () => {
    const stale = mkHit({ id: 'hit-1', origin: undefined, certainty: 'exact', bbox: { ...BOX } });
    const item = mkItem({ status: 'violation', matches: [stale], ocr: undefined });
    const result = rematchItemWithRules(item, []);
    expect(result.item).toBe(item);
    expect(result.changed).toBe(false);
    expect(result.ocrHitsBefore).toBe(1);
    expect(result.ocrHitsAfter).toBe(1);
  });

  it('humanReview=confirmed 保留（机器状态由疑似升为违规，人工复核不被改写）', () => {
    const direct = mkHit({ id: 'hit-1', matchedText: '航天级钛合金', bbox: { ...BOX } });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr, humanReview: 'confirmed' });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.item.status).toBe('violation');
    expect(result.item.humanReview).toBe('confirmed');
  });

  it('humanReview=false_positive 保留（状态变为违规，人工复核仍为误报）', () => {
    const direct = mkHit({ id: 'hit-1', matchedText: '航天级钛合金', bbox: { ...BOX } });
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [direct], ocr, humanReview: 'false_positive' });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.item.status).toBe('violation');
    expect(result.item.humanReview).toBe('false_positive');
  });

  it('旧 error 字段在新状态非 failed 时被清空', () => {
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr, error: '历史错误' });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.item.error).toBeUndefined();
  });

  it('幂等：已按当前规则复验过的图片再复验一次 → changed=false', () => {
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const rules = [newRule('航天级钛合金'), ...RULES];
    const first = rematchItemWithRules(mkItem({ status: 'passed', ocr }), rules);
    expect(first.changed).toBe(true);
    const second = rematchItemWithRules(first.item, rules);
    expect(second.changed).toBe(false);
    expect(second.item.status).toBe('violation');
    expect(second.item.matches).toEqual(first.item.matches);
  });

  it('保留 AI 转写命中（origin=ai）并与新 OCR 命中同处去重', () => {
    const aiQuoteHit = mkHit({
      id: 'hit-1',
      origin: 'ai',
      ruleId: 'r-c',
      ruleIds: ['r-c'],
      term: '虚假宣传',
      category: '虚假承诺',
      severity: 'high',
      matchedText: '虚假宣传',
      normalizedText: '虚假宣传',
      certainty: 'exact',
      similarity: 1,
      bbox: { ...BOX },
      rules: [
        {
          ruleId: 'r-c',
          term: '虚假宣传',
          category: '虚假承诺',
          severity: 'high',
          mode: 'word',
          certainty: 'exact',
          similarity: 1,
        },
      ],
    });
    const ocr = mkOcr([{ text: '虚假宣传', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [aiQuoteHit], ocr });
    const result = rematchItemWithRules(item, RULES);
    // OCR 命中（r-c 精确）与 AI 转写命中同规则同处同文本 → AI 命中被丢弃
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.matches.length).toBe(1);
    expect(result.item.matches[0].origin).toBeUndefined();
    expect(result.item.matches[0].ruleId).toBe('r-c');
    expect(result.item.status).toBe('violation');
  });

  it('保留位置明显不同的 AI 转写命中（并重编 id）', () => {
    const aiQuoteHit = mkHit({
      id: 'hit-1',
      origin: 'ai',
      ruleId: 'r-c',
      ruleIds: ['r-c'],
      term: '虚假宣传',
      matchedText: '虚假宣传',
      normalizedText: '虚假宣传',
      bbox: { x: 20, y: 500, w: 300, h: 60 },
      rules: [
        {
          ruleId: 'r-c',
          term: '虚假宣传',
          category: '虚假承诺',
          severity: 'high',
          mode: 'word',
          certainty: 'exact',
          similarity: 1,
        },
      ],
    });
    const ocr = mkOcr([{ text: '虚假宣传', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'suspected', matches: [aiQuoteHit], ocr });
    const result = rematchItemWithRules(item, RULES);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.matches.length).toBe(2);
    expect(result.item.matches[0].origin).toBeUndefined();
    expect(result.item.matches[1].origin).toBe('ai');
    expect(result.item.matches.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
  });

  it('【关键边界】规则被移除 / 禁用后复验：旧 OCR 命中被清空，状态回落为通过（无保护）', () => {
    // 审计时命中 r-c（违规）；之后用户在规则库禁用 / 删除了 r-c，再沉淀另一条发现触发 rematch：
    // 当前实现直接用「当前规则库」重算 OCR 命中，没有保留旧命中的保护。
    const ocr = mkOcr([{ text: '虚假宣传 正品保证', bbox: { ...BOX } }]);
    const audited = mkItem({ status: 'passed', ocr });
    const first = rematchItemWithRules(audited, RULES);
    expect(first.item.status).toBe('violation');
    expect(first.ocrHitsBefore).toBe(0);
    expect(first.ocrHitsAfter).toBe(1);

    // 规则 r-c 被禁用后再复验（规则库其余不变）
    const disabled = RULES.map((rule) => (rule.id === 'r-c' ? { ...rule, enabled: false } : rule));
    const second = rematchItemWithRules(first.item, disabled);
    expect(second.ocrHitsBefore).toBe(1);
    expect(second.ocrHitsAfter).toBe(0);
    expect(second.item.status).toBe('passed');
    expect(second.item.matches).toEqual([]);
    expect(second.changed).toBe(true);

    // 空规则库同样会清空
    const empty = rematchItemWithRules(first.item, []);
    expect(empty.item.status).toBe('passed');
    expect(empty.ocrHitsAfter).toBe(0);
  });

  it('rules 含 null → 跳过不抛错；rules 为 undefined 会抛 TypeError（App 始终传数组，仅健壮性观察）', () => {
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr });
    const withNull = rematchItemWithRules(item, [null as never, newRule('航天级钛合金')]);
    expect(withNull.item.status).toBe('violation');
    expect(withNull.ocrHitsAfter).toBe(1);
    // matchOcr → matchRules → compileRules 直接 for..of rules；rematchItemWithRules 未做 Array.isArray 兜底
    expect(() => rematchItemWithRules(item, undefined as never)).toThrow(TypeError);
  });

  it('matches 非数组（异常数据）→ 不抛错', () => {
    const ocr = mkOcr([{ text: '航天级钛合金', bbox: { ...BOX } }]);
    const item = mkItem({ status: 'passed', ocr, matches: undefined as never });
    const result = rematchItemWithRules(item, [newRule('航天级钛合金')]);
    expect(result.item.status).toBe('violation');
    expect(result.item.matches.length).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* 8. 纯函数链路：AI 发现 → 命中 → 沉淀 → 复验                                   */
/* -------------------------------------------------------------------------- */

describe('链路（AI finding → ai-direct 命中 → 草稿 → upsert → rematch）', () => {
  it('红线 finding（未定位到规则）→ 沉淀新建 → 当前图吸收 ai-direct 并升级违规 → 再审 0 AI 命中', () => {
    const ocr = mkOcr([{ text: '终身换新', bbox: { ...BOX } }, { text: '安心无忧', bbox: { x: 10, y: 300, w: 600, h: 80 } }]);
    const finding = mkFinding({ quote: '终身换新', ruleIds: [], bbox: { ...BOX } });

    // 1) AI 直接识别命中（虚拟规则）
    const direct = matchAiFindings([finding], RULES, 800, 800);
    expect(direct.length).toBe(1);
    expect(direct[0].origin).toBe('ai-direct');
    expect(direct[0].ruleId).toBe(AI_DIRECT_RULE_ID);

    const merged = mergeAiResults([], [], direct);
    const item = mkItem({
      status: 'suspected',
      matches: merged,
      ocr,
      ai: { status: 'ok', findings: [finding], trigger: 'manual' },
    });

    // 2) 命中卡片 → 草稿 → 校验通过
    const found = findFindingForHit(item.ai, merged[0]);
    expect(found?.index).toBe(0);
    const draft = buildRuleDraftFromHit(merged[0], found?.finding, found?.index ?? -1, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('终身换新');
    expect(draft.category).toBe('极限夸大');
    expect(draft.severity).toBe('high');
    expect(validateRuleDraft(draft)).toBeNull();

    // 3) 写入规则库
    const upserted = upsertRuleFromDraft(RULES, draft);
    expect(upserted.action).toBe('added');
    expect(upserted.rules.length).toBe(RULES.length + 1);

    // 4) 立即用当前 OCR 文本复验
    const rematched = rematchItemWithRules(item, upserted.rules);
    expect(rematched.changed).toBe(true);
    expect(rematched.absorbedDirect).toBe(1);
    expect(rematched.item.status).toBe('violation');
    expect(rematched.item.matches.length).toBe(1);
    expect(rematched.item.matches[0].aiReason).toBe('《广告法》第九条禁止使用绝对化用语');

    // 5) 同一 finding 再沉淀一次 → unchanged，不重复建规则
    const again = upsertRuleFromDraft(upserted.rules, buildRuleDraftFromHit(rematched.item.matches[0], finding, 0, upserted.rules));
    expect(again.action).toBe('unchanged');
    expect(again.rules.length).toBe(upserted.rules.length);

    // 6) 关掉 AI（新图、纯 OCR）→ 直接命中违规，无需 AI
    const fresh = mkItem({ id: 'img-2', name: 'fresh.png', status: 'passed', ocr });
    const freshResult = rematchItemWithRules(fresh, again.rules);
    expect(freshResult.item.status).toBe('violation');
    expect(freshResult.ocrHitsAfter).toBe(1);
    expect(freshResult.item.matches[0].certainty).toBe('exact');
    expect(freshResult.item.matches[0].aiReason).toBeUndefined();
  });

  it('finding 指向现有内置规则 → 补充别名 → 当前图命中别名（确定）→ 违规', () => {
    const ocr = mkOcr([{ text: '抢疯了', bbox: { ...BOX } }]);
    const finding = mkFinding({
      quote: '抢疯了',
      issue: '极限夸大',
      riskLevel: 'high',
      riskType: 'platform',
      ruleIds: ['r-d'],
      bbox: { ...BOX },
      reason: '制造虚假抢购氛围',
      suggestion: '改为：热销中',
    });
    const direct = matchAiFindings([finding], RULES, 800, 800);
    const merged = mergeAiResults([], [], direct);
    // r-d 被禁用 → matchAiFindings 解析不到启用规则，回退本地匹配（r-d 禁用不参与）→ 虚拟规则
    expect(merged[0].ruleId).toBe(AI_DIRECT_RULE_ID);

    const draft = buildRuleDraftFromFinding(finding, 0, RULES);
    expect(draft.targetRuleId).toBe('r-d');
    expect(draft.term).toBe('抢疯了');

    const upserted = upsertRuleFromDraft(RULES, draft);
    expect(upserted.action).toBe('updated');
    expect(upserted.rule.id).toBe('r-d');
    expect(upserted.rule.enabled).toBe(true);
    expect(upserted.rule.aliases).toEqual(['抢购', '抢疯了']);
    expect(upserted.rules.length).toBe(RULES.length);

    const item = mkItem({ status: 'suspected', matches: merged, ocr });
    const rematched = rematchItemWithRules(item, upserted.rules);
    expect(rematched.item.status).toBe('violation');
    expect(rematched.item.matches.length).toBe(1);
    expect(rematched.item.matches[0].term).toBe('抢疯了');
    expect(rematched.item.matches[0].ruleId).toBe('r-d');
    expect(rematched.item.matches[0].certainty).toBe('exact');
  });
});
