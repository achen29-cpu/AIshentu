import { describe, expect, it } from 'vitest';
import {
  AI_RULE_DESCRIPTION_MAX,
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
} from '../ruleSuggestion';
import type { RuleDraftFromAi } from '../ruleSuggestion';
import type {
  AiAssistResult,
  AiFinding,
  ImageItem,
  MatchHit,
  OcrResult,
  OcrWord,
  Rule,
} from '../types';

/* ------------------------------- 夹具 ------------------------------------ */

function makeRule(partial: Partial<Rule> & { id: string; term: string }): Rule {
  return {
    aliases: [],
    category: '极限夸大',
    severity: 'medium',
    mode: 'word',
    description: '',
    enabled: true,
    source: 'builtin',
    ...partial,
  };
}

const RULES: Rule[] = [
  makeRule({ id: 'r-limit', term: '最*便宜', mode: 'phrase', severity: 'high', category: '极限夸大', description: '绝对化用语' }),
  makeRule({
    id: 'r-official',
    term: '官方',
    aliases: ['官方推荐'],
    severity: 'medium',
    category: '品牌混淆',
    description: '暗示官方授权',
    enabled: false,
  }),
  makeRule({
    id: 'r-fraud',
    term: '虚假宣传',
    aliases: ['虚假广告'],
    severity: 'high',
    category: '虚假承诺',
    description: '虚假承诺类表述',
  }),
];

function makeFinding(partial: Partial<AiFinding> = {}): AiFinding {
  return {
    quote: '航天级钛合金',
    issue: '绝对化用语',
    riskLevel: 'redline',
    riskType: 'legal',
    ruleIds: [],
    bbox: { x: 0, y: 0, w: 800, h: 800 },
    confidence: 92,
    reason: '广告法禁止绝对化表述',
    suggestion: '改为：高强度合金',
    pending: ['检测报告'],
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
    category: '绝对化用语',
    severity: 'high',
    mode: 'word',
    certainty: 'fuzzy',
    similarity: 0.6,
    matchedText: '航天级钛合金',
    normalizedText: '航天级钛合金',
    context: 'AI 直接识别：广告法禁止绝对化表述',
    start: -1,
    end: -1,
    bbox: { x: 0, y: 0, w: 800, h: 800 },
    wordIndexes: [],
    avgConfidence: 92,
    lowConfidence: false,
    origin: 'ai-direct',
    aiReason: '广告法禁止绝对化表述',
    aiRiskLevel: 'redline',
    aiRiskType: 'legal',
    aiIssue: '绝对化用语',
    aiSuggestion: '改为：高强度合金',
    aiPending: ['检测报告'],
    ...partial,
  };
}

function makeOcr(text: string, confidence = 92): OcrResult {
  const words: OcrWord[] = [{ text, bbox: { x: 10, y: 10, w: 400, h: 60 }, confidence }];
  return {
    text,
    words,
    lines: [{ text, bbox: { x: 10, y: 10, w: 400, h: 60 }, wordIndexes: [0], confidence }],
    width: 800,
    height: 800,
    confidence,
  };
}

function makeItem(partial: Partial<ImageItem> = {}): ImageItem {
  return {
    id: 'img-1',
    name: 'demo.png',
    size: 1024,
    type: 'image/png',
    url: 'blob:x',
    width: 800,
    height: 800,
    status: 'passed',
    matches: [],
    humanReview: 'none',
    addedAt: 1,
    ...partial,
  };
}

function makeDraft(partial: Partial<RuleDraftFromAi> = {}): RuleDraftFromAi {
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
    reason: '广告法禁止绝对化表述',
    suggestion: '改为：高强度合金',
    pending: [],
    confidence: 92,
    findingIndex: 0,
    ...partial,
  };
}

/* ------------------------------ inferRuleCategory ------------------------- */

describe('inferRuleCategory（AI 问题定性 → 规则类别）', () => {
  it('issue 精确等于某个 RULE_CATEGORIES 值时直接返回', () => {
    expect(inferRuleCategory('极限夸大')).toBe('极限夸大');
    expect(inferRuleCategory('促销合规')).toBe('促销合规');
    expect(inferRuleCategory(' 新国标专项 ')).toBe('新国标专项');
  });

  it('绝对化用语 / 极限 / 最 / 第一 → 极限夸大（先于绝对承诺）', () => {
    expect(inferRuleCategory('绝对化用语')).toBe('极限夸大');
    expect(inferRuleCategory('极限用语')).toBe('极限夸大');
    expect(inferRuleCategory('排名第一无依据')).toBe('极限夸大');
  });

  it('虚假 / 不实 / 材质 / 参数 → 虚假承诺（先于绝对承诺，不被「承诺」抢走）', () => {
    expect(inferRuleCategory('虚假宣传')).toBe('虚假承诺');
    expect(inferRuleCategory('材质标注不实')).toBe('虚假承诺');
    expect(inferRuleCategory('参数夸大')).toBe('虚假承诺');
    expect(inferRuleCategory('芯片型号不符')).toBe('虚假承诺');
  });

  it('绝对承诺 / 承诺 / 保证 → 绝对承诺', () => {
    expect(inferRuleCategory('绝对承诺')).toBe('绝对承诺');
    expect(inferRuleCategory('效果保证')).toBe('绝对承诺');
    expect(inferRuleCategory('终身承诺')).toBe('绝对承诺');
  });

  it('功效 / 电池 / 续航 / 快充 → 产品功效', () => {
    expect(inferRuleCategory('续航虚标')).toBe('产品功效');
    expect(inferRuleCategory('快充性能')).toBe('产品功效');
    expect(inferRuleCategory('散热宣称')).toBe('产品功效');
  });

  it('数据 / 检测 / 销量 / 排名 → 数据举证', () => {
    expect(inferRuleCategory('数据无依据')).toBe('数据举证');
    expect(inferRuleCategory('检测报告缺失')).toBe('数据举证');
    expect(inferRuleCategory('销量统计口径不明')).toBe('数据举证');
  });

  it('拉踩 / 贬低 / 竞品 → 比较贬低', () => {
    expect(inferRuleCategory('拉踩竞品')).toBe('比较贬低');
    expect(inferRuleCategory('贬低同行')).toBe('比较贬低');
  });

  it('认证 / 资质 / 专利 / 3C / MFi → 资质荣誉', () => {
    expect(inferRuleCategory('伪造认证')).toBe('资质荣誉');
    expect(inferRuleCategory('专利无授权')).toBe('资质荣誉');
    expect(inferRuleCategory('3C 证书缺失')).toBe('资质荣誉');
    expect(inferRuleCategory('MFi 未授权')).toBe('资质荣誉');
  });

  it('品牌 / 攀附 / 官方 / 苹果 → 品牌混淆', () => {
    expect(inferRuleCategory('品牌攀附')).toBe('品牌混淆');
    expect(inferRuleCategory('苹果同款')).toBe('品牌混淆');
    expect(inferRuleCategory('官方授权不明')).toBe('品牌混淆');
  });

  it('新国标 → 新国标专项', () => {
    expect(inferRuleCategory('新国标不符')).toBe('新国标专项');
  });

  it('价格 / 限时 / 折扣 → 促销合规', () => {
    expect(inferRuleCategory('限时折扣无依据')).toBe('促销合规');
    expect(inferRuleCategory('原价虚标')).toBe('促销合规');
  });

  it('医疗 / 治疗 / 消炎 / 杀菌 → 医疗功效', () => {
    expect(inferRuleCategory('杀菌率99%')).toBe('医疗功效');
    expect(inferRuleCategory('治疗用途')).toBe('医疗功效');
  });

  it('导流 / 站外 / 加微信 → 诱导交易（先于联系方式，不被「微信」抢走）', () => {
    expect(inferRuleCategory('站外导流')).toBe('诱导交易');
    expect(inferRuleCategory('加微信引导')).toBe('诱导交易');
  });

  it('低俗 / 色情 / 敏感 → 低俗敏感', () => {
    expect(inferRuleCategory('低俗暗示')).toBe('低俗敏感');
  });

  it('电话 / 邮箱 / 网址 → 联系方式', () => {
    expect(inferRuleCategory('留电话')).toBe('联系方式');
    expect(inferRuleCategory('图片带网址')).toBe('联系方式');
  });

  it('无匹配：默认虚假承诺；合法 fallback 优先；非法 fallback 被忽略', () => {
    expect(inferRuleCategory('其它问题')).toBe('虚假承诺');
    expect(inferRuleCategory('其它问题', '产品功效')).toBe('产品功效');
    expect(inferRuleCategory('其它问题', '不存在的类别')).toBe('虚假承诺');
    expect(inferRuleCategory('', '医疗功效')).toBe('医疗功效');
  });
});

/* ------------------------------ severityFromAiRisk ------------------------ */

describe('severityFromAiRisk（AI 风险等级 → 规则严重级别）', () => {
  it('redline / high → high', () => {
    expect(severityFromAiRisk('redline')).toBe('high');
    expect(severityFromAiRisk('high')).toBe('high');
  });

  it('medium → medium；low / gray → low', () => {
    expect(severityFromAiRisk('medium')).toBe('medium');
    expect(severityFromAiRisk('low')).toBe('low');
    expect(severityFromAiRisk('gray')).toBe('low');
  });
});

/* ---------------------------- buildAiRuleDescription ---------------------- */

describe('buildAiRuleDescription（AI 依据说明）', () => {
  it('格式为「依据【AI 识图补充 · 等级 · 类型】定性：原因」', () => {
    const text = buildAiRuleDescription({
      issue: '绝对化用语',
      riskLevel: 'redline',
      riskType: 'legal',
      reason: '广告法禁止绝对化表述',
    });
    expect(text).toBe('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：广告法禁止绝对化表述');
  });

  it('折叠空白（换行 / 多空格）并去首尾空白', () => {
    const text = buildAiRuleDescription({
      issue: ' 绝对化\n用语 ',
      riskLevel: 'medium',
      riskType: 'platform',
      reason: '原因  里\t有   空白',
    });
    expect(text).toBe('依据【AI 识图补充 · 中 · 平台审核风险】绝对化 用语：原因 里 有 空白');
  });

  it('超长截断到 300 字以内', () => {
    const text = buildAiRuleDescription({
      issue: '绝对化用语',
      riskLevel: 'high',
      riskType: 'business',
      reason: '长'.repeat(600),
    });
    expect(text.length).toBeLessThanOrEqual(AI_RULE_DESCRIPTION_MAX);
    expect(text.endsWith('…')).toBe(true);
    expect(text.startsWith('依据【AI 识图补充 · 高 · 商业建议】')).toBe(true);
  });
});

/* --------------------------- buildRuleDraftFromFinding -------------------- */

describe('buildRuleDraftFromFinding（finding → 规则草稿）', () => {
  it('虚拟 finding（ruleIds=[]）→ 新建草稿：term=quote、类别/级别由 AI 推导、说明含 AI 依据', () => {
    const draft = buildRuleDraftFromFinding(makeFinding(), 0, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('航天级钛合金');
    expect(draft.mode).toBe('word');
    expect(draft.category).toBe('极限夸大');
    expect(draft.severity).toBe('high');
    expect(draft.description).toBe('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：广告法禁止绝对化表述');
    expect(draft.aliases).toEqual([]);
    expect(draft.exceptions).toEqual([]);
    expect(draft.existingRuleTerm).toBeUndefined();
  });

  it('上下文完整复制（quote / issue / riskLevel / riskType / reason / suggestion / pending / confidence / findingIndex）', () => {
    const draft = buildRuleDraftFromFinding(makeFinding({ pending: ['检测报告', '授权书'] }), 3, RULES);
    expect(draft.quote).toBe('航天级钛合金');
    expect(draft.issue).toBe('绝对化用语');
    expect(draft.riskLevel).toBe('redline');
    expect(draft.riskType).toBe('legal');
    expect(draft.reason).toBe('广告法禁止绝对化表述');
    expect(draft.suggestion).toBe('改为：高强度合金');
    expect(draft.pending).toEqual(['检测报告', '授权书']);
    expect(draft.confidence).toBe(92);
    expect(draft.findingIndex).toBe(3);
  });

  it('term 含 * → 匹配方式 phrase；超长 term 截断到 120', () => {
    const star = buildRuleDraftFromFinding(makeFinding({ quote: '航天*钛合金' }), 0, RULES);
    expect(star.mode).toBe('phrase');
    const long = buildRuleDraftFromFinding(makeFinding({ quote: '钛'.repeat(200) }), 0, RULES);
    expect(long.term.length).toBeLessThanOrEqual(RULE_TERM_MAX);
  });

  it('ruleIds 命中现有启用规则 → 补充模式（字段取现有规则值）', () => {
    const draft = buildRuleDraftFromFinding(makeFinding({ ruleIds: ['r-fraud'], quote: '虚假广告2' }), 1, RULES);
    expect(draft.targetRuleId).toBe('r-fraud');
    expect(draft.term).toBe('虚假广告2');
    expect(draft.mode).toBe('word');
    expect(draft.category).toBe('虚假承诺');
    expect(draft.severity).toBe('high');
    expect(draft.description).toBe('虚假承诺类表述');
    expect(draft.existingRuleTerm).toBe('虚假宣传');
    expect(draft.aliases).toEqual([]);
    expect(draft.exceptions).toEqual([]);
  });

  it('ruleIds 指向被禁用规则 → 仍作为现有规则目标', () => {
    const draft = buildRuleDraftFromFinding(makeFinding({ ruleIds: ['r-official'], quote: '官方推荐官' }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-official');
    expect(draft.existingRuleTerm).toBe('官方');
    expect(draft.category).toBe('品牌混淆');
  });

  it('ruleIds 同时含禁用与启用规则 → 优先启用的那条', () => {
    const draft = buildRuleDraftFromFinding(makeFinding({ ruleIds: ['r-official', 'r-fraud'], quote: 'xx' }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-fraud');
  });

  it('ruleIds 为空但 quote 归一后等于现有别名 → 补充模式', () => {
    const draft = buildRuleDraftFromFinding(makeFinding({ quote: '官方 推荐！' }), 0, RULES);
    expect(draft.targetRuleId).toBe('r-official');
    expect(draft.existingRuleTerm).toBe('官方');
    expect(draft.term).toBe('官方 推荐！');
  });

  it('虚拟规则 ai-direct 不被当作现有规则（找不到 → 新建）', () => {
    const draft = buildRuleDraftFromFinding(makeFinding({ ruleIds: ['ai-direct'] }), 0, RULES);
    expect(draft.targetRuleId).toBeNull();
  });

  it('不修改入参 rules', () => {
    const snapshot = JSON.stringify(RULES);
    buildRuleDraftFromFinding(makeFinding({ ruleIds: ['r-fraud'] }), 0, RULES);
    expect(JSON.stringify(RULES)).toBe(snapshot);
  });
});

/* ----------------------------- buildRuleDraftFromHit ---------------------- */

describe('buildRuleDraftFromHit（命中 → 规则草稿）', () => {
  it('虚拟 ai-direct 命中（无 finding）→ 新建草稿，字段来自 hit 的 ai* 字段', () => {
    const draft = buildRuleDraftFromHit(makeHit(), undefined, -1, RULES);
    expect(draft.targetRuleId).toBeNull();
    expect(draft.term).toBe('航天级钛合金');
    expect(draft.issue).toBe('绝对化用语');
    expect(draft.riskLevel).toBe('redline');
    expect(draft.riskType).toBe('legal');
    expect(draft.reason).toBe('广告法禁止绝对化表述');
    expect(draft.suggestion).toBe('改为：高强度合金');
    expect(draft.pending).toEqual(['检测报告']);
    expect(draft.confidence).toBe(92);
    expect(draft.findingIndex).toBe(-1);
    expect(draft.category).toBe('极限夸大');
    expect(draft.severity).toBe('high');
  });

  it('传入 quote 相同的 finding → 优先使用 finding 的完整字段与下标', () => {
    const finding = makeFinding({ issue: '虚假宣传', riskLevel: 'medium', riskType: 'platform', reason: 'finding 的原因', confidence: 70 });
    const draft = buildRuleDraftFromHit(makeHit(), finding, 2, RULES);
    expect(draft.issue).toBe('虚假宣传');
    expect(draft.riskLevel).toBe('medium');
    expect(draft.riskType).toBe('platform');
    expect(draft.reason).toBe('finding 的原因');
    expect(draft.confidence).toBe(70);
    expect(draft.findingIndex).toBe(2);
    expect(draft.category).toBe('虚假承诺');
    expect(draft.severity).toBe('medium');
  });

  it('传入 quote 不相关的 finding → 回退到 hit 自身字段', () => {
    const finding = makeFinding({ quote: '完全不同的文案' });
    const draft = buildRuleDraftFromHit(makeHit(), finding, 5, RULES);
    expect(draft.issue).toBe('绝对化用语');
    expect(draft.reason).toBe('广告法禁止绝对化表述');
    expect(draft.findingIndex).toBe(5);
  });

  it('真实规则命中（hit.ruleIds 指向现有规则）→ 补充模式', () => {
    const hit = makeHit({
      ruleId: 'r-fraud',
      ruleIds: ['r-fraud'],
      matchedText: '虚假广告',
      normalizedText: '虚假广告',
      origin: 'ai-direct',
    });
    const draft = buildRuleDraftFromHit(hit, undefined, -1, RULES);
    expect(draft.targetRuleId).toBe('r-fraud');
    expect(draft.existingRuleTerm).toBe('虚假宣传');
    expect(draft.term).toBe('虚假广告');
  });

  it('hit 缺少 ai 字段时使用默认值（riskLevel=high / riskType=legal / confidence=75）', () => {
    const hit = makeHit({
      aiRiskLevel: undefined,
      aiRiskType: undefined,
      aiReason: undefined,
      aiSuggestion: undefined,
      aiPending: undefined,
      aiIssue: undefined,
      avgConfidence: null,
      context: '上下文兜底',
    });
    const draft = buildRuleDraftFromHit(hit, undefined, -1, RULES);
    expect(draft.riskLevel).toBe('high');
    expect(draft.riskType).toBe('legal');
    expect(draft.confidence).toBe(75);
    expect(draft.reason).toBe('上下文兜底');
    expect(draft.suggestion).toBe('');
    expect(draft.pending).toEqual([]);
    expect(draft.issue).toBe('');
  });
});

/* ------------------------------- validateRuleDraft ------------------------ */

describe('validateRuleDraft（草稿校验）', () => {
  it('term 为空 / 纯空白 → 请填写规则词 / 话术', () => {
    expect(validateRuleDraft(makeDraft({ term: '' }))).toBe('请填写规则词 / 话术');
    expect(validateRuleDraft(makeDraft({ term: '   ' }))).toBe('请填写规则词 / 话术');
  });

  it('regex 模式非法语法 → 正则表达式无效，请检查语法', () => {
    expect(validateRuleDraft(makeDraft({ term: '(abc', mode: 'regex' }))).toBe('正则表达式无效，请检查语法');
    expect(validateRuleDraft(makeDraft({ term: '/(abc/[', mode: 'regex' }))).toBe('正则表达式无效，请检查语法');
  });

  it('regex 模式存在回溯风险 → 返回 safety.reason', () => {
    const error = validateRuleDraft(makeDraft({ term: '(a+)+', mode: 'regex' }));
    expect(error).toBe('正则存在回溯风险（嵌套量词，如 (a+)+ / (.*)+），已跳过');
  });

  it('regex 模式合法（含 /pattern/flags 写法）→ 通过', () => {
    expect(validateRuleDraft(makeDraft({ term: '1[3-9]\\d{9}', mode: 'regex' }))).toBeNull();
    expect(validateRuleDraft(makeDraft({ term: '/全网最(低|便宜)/i', mode: 'regex' }))).toBeNull();
  });

  it('category 为空 → 请选择或填写类别', () => {
    expect(validateRuleDraft(makeDraft({ category: '' }))).toBe('请选择或填写类别');
    expect(validateRuleDraft(makeDraft({ category: '  ' }))).toBe('请选择或填写类别');
  });

  it('正常草稿 → null（不因超长报错）', () => {
    expect(validateRuleDraft(makeDraft())).toBeNull();
    expect(validateRuleDraft(makeDraft({ term: '钛'.repeat(300), description: '说'.repeat(900) }))).toBeNull();
  });
});

/* ------------------------------ upsertRuleFromDraft ----------------------- */

describe('upsertRuleFromDraft（写入规则库）', () => {
  it('新建：action=added、source=custom、enabled=true、id 以 rule- 开头、追加到末尾', () => {
    const before = RULES.length;
    const snapshot = JSON.stringify(RULES);
    const result = upsertRuleFromDraft(RULES, makeDraft({ aliases: ['航天级', ' 航天级 ', ''], exceptions: ['航天级*'] }));
    expect(result.action).toBe('added');
    expect(result.rules.length).toBe(before + 1);
    expect(result.rules[before].id).toBe(result.rule.id);
    expect(result.rule.id.startsWith('rule-')).toBe(true);
    expect(result.rule.source).toBe('custom');
    expect(result.rule.enabled).toBe(true);
    expect(result.rule.term).toBe('航天级钛合金');
    expect(result.rule.category).toBe('极限夸大');
    expect(result.rule.severity).toBe('high');
    expect(result.rule.mode).toBe('word');
    // aliases 去空 + 按归一化去重
    expect(result.rule.aliases).toEqual(['航天级']);
    expect(result.rule.exceptions).toEqual(['航天级*']);
    expect(result.message).toBe('已加入规则库「航天级钛合金」');
    expect(result.addedAliases).toEqual([]);
    // 原数组顺序与内容保持不变（纯函数）
    expect(result.rules.slice(0, before)).toEqual(RULES);
    expect(JSON.stringify(RULES)).toBe(snapshot);
  });

  it('新建：description 为空时用 AI 依据说明；超长截断到 500', () => {
    const empty = upsertRuleFromDraft(RULES, makeDraft({ description: '' }));
    expect(empty.rule.description).toBe('依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：广告法禁止绝对化表述');

    const long = upsertRuleFromDraft(RULES, makeDraft({ description: '说'.repeat(900) }));
    expect(long.rule.description.length).toBeLessThanOrEqual(RULE_DESCRIPTION_MAX);
  });

  it('新建：term 超长截断到 120', () => {
    const result = upsertRuleFromDraft(RULES, makeDraft({ term: '钛'.repeat(200) }));
    expect(result.rule.term.length).toBeLessThanOrEqual(RULE_TERM_MAX);
  });

  it('补充现有规则（targetRuleId）：加别名 + 追加 AI 说明 + 启用被禁用规则', () => {
    const draft = makeDraft({ targetRuleId: 'r-official', term: '官方推荐官', category: '品牌混淆', severity: 'medium' });
    const result = upsertRuleFromDraft(RULES, draft);
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(RULES.length);
    expect(result.addedAliases).toEqual(['官方推荐官']);
    expect(result.rule.id).toBe('r-official');
    expect(result.rule.term).toBe('官方');
    expect(result.rule.aliases).toEqual(['官方推荐', '官方推荐官']);
    expect(result.rule.enabled).toBe(true);
    expect(result.rule.category).toBe('品牌混淆');
    expect(result.rule.severity).toBe('medium');
    expect(result.rule.description.startsWith('暗示官方授权；依据【AI 识图补充 · 红线 · 法律强制要求】')).toBe(true);
    expect(result.message).toBe('已补充为规则「官方」的别名，已启用规则「官方」');
    // 原规则对象未被修改
    expect(RULES[1].enabled).toBe(false);
    expect(RULES[1].aliases).toEqual(['官方推荐']);
    expect(RULES[1].description).toBe('暗示官方授权');
  });

  it('补充现有规则：归一后与现有 term / 别名相同 → 不新增别名；重复沉淀 → unchanged', () => {
    const first = upsertRuleFromDraft(RULES, makeDraft({ targetRuleId: 'r-fraud', term: '虚假广告' }));
    expect(first.action).toBe('updated');
    expect(first.addedAliases).toEqual([]);
    expect(first.message).toBe('已更新规则「虚假宣传」的说明');
    expect(first.rule.aliases).toEqual(['虚假广告']);
    expect(first.rule.description.startsWith('虚假承诺类表述；依据【AI 识图补充')).toBe(true);

    const second = upsertRuleFromDraft(first.rules, makeDraft({ targetRuleId: 'r-fraud', term: '虚假广告' }));
    expect(second.action).toBe('unchanged');
    expect(second.message).toBe('规则库已包含该表述');
    expect(second.addedAliases).toEqual([]);
    expect(second.rules.length).toBe(first.rules.length);
  });

  it('补充现有规则：与现有 term 归一相同且说明已含 AI 依据 → unchanged', () => {
    const first = upsertRuleFromDraft(RULES, makeDraft({ targetRuleId: 'r-fraud', term: '虚假宣传' }));
    expect(first.action).toBe('updated');
    expect(first.addedAliases).toEqual([]);
    const second = upsertRuleFromDraft(first.rules, makeDraft({ targetRuleId: 'r-fraud', term: '虚假宣传' }));
    expect(second.action).toBe('unchanged');
    expect(second.message).toBe('规则库已包含该表述');
  });

  it('新建但归一 term 与现有规则 term 相同 → 合并到该规则（总数不变、action=updated）', () => {
    const before = RULES.length;
    const result = upsertRuleFromDraft(RULES, makeDraft({ term: '虚假宣传', category: '虚假承诺' }));
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(before);
    expect(result.rule.id).toBe('r-fraud');
    expect(result.addedAliases).toEqual([]);
    expect(result.rule.description.startsWith('虚假承诺类表述；依据【AI 识图补充')).toBe(true);
  });

  it('新建但归一 term 与现有别名相同 → 合并到该规则（总数不变）', () => {
    const before = RULES.length;
    const result = upsertRuleFromDraft(RULES, makeDraft({ term: '虚假 广告！' }));
    expect(result.action).toBe('updated');
    expect(result.rules.length).toBe(before);
    expect(result.rule.id).toBe('r-fraud');
  });

  it('补充模式目标规则已不存在 → 降级为新建（added）', () => {
    const result = upsertRuleFromDraft(RULES, makeDraft({ targetRuleId: 'r-missing', term: '全新表述' }));
    expect(result.action).toBe('added');
    expect(result.rule.term).toBe('全新表述');
    expect(result.rule.source).toBe('custom');
    expect(result.rules.length).toBe(RULES.length + 1);
  });

  it('校验失败（空 term / 空类别）→ throw Error(错误文案)', () => {
    expect(() => upsertRuleFromDraft(RULES, makeDraft({ term: '  ' }))).toThrow('请填写规则词 / 话术');
    expect(() => upsertRuleFromDraft(RULES, makeDraft({ category: '' }))).toThrow('请选择或填写类别');
    expect(() => upsertRuleFromDraft(RULES, makeDraft({ term: '(a+)+', mode: 'regex' }))).toThrow('回溯风险');
  });

  it('不修改入参 draft 与 rules（纯函数）', () => {
    const draft = makeDraft({ aliases: ['A', 'B'] });
    const draftSnapshot = JSON.stringify(draft);
    const rulesSnapshot = JSON.stringify(RULES);
    upsertRuleFromDraft(RULES, draft);
    expect(JSON.stringify(draft)).toBe(draftSnapshot);
    expect(JSON.stringify(RULES)).toBe(rulesSnapshot);
  });
});

/* ------------------------------ rematchItemWithRules ---------------------- */

describe('rematchItemWithRules（用当前图片 OCR 文本 + 新规则立即复验）', () => {
  const NEW_RULE = makeRule({ id: 'rule-new', term: '航天级钛合金', severity: 'high', category: '极限夸大', source: 'custom' });

  it('OCR 文本含新规则词：新 OCR 命中吸收 ai-direct → violation / origin=ocr / definite / 保留 AI 理由与建议', () => {
    const item = makeItem({
      status: 'suspected',
      ocr: makeOcr('航天级钛合金 终身换新'),
      matches: [makeHit({ id: 'hit-1' })],
      humanReview: 'confirmed',
      ai: { status: 'ok', findings: [makeFinding()] },
      ocrMs: 1234,
    });
    const result = rematchItemWithRules(item, [...RULES, NEW_RULE]);
    expect(result.changed).toBe(true);
    expect(result.ocrHitsBefore).toBe(0);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.absorbedDirect).toBe(1);
    expect(result.item.status).toBe('violation');
    expect(result.item.matches.length).toBe(1);
    const hit = result.item.matches[0];
    expect(hit.id).toBe('hit-1');
    expect(hit.origin).toBeUndefined();
    expect(hit.certainty).toBe('exact');
    expect(hit.lowConfidence).toBe(false);
    expect(hit.term).toBe('航天级钛合金');
    expect(hit.aiReason).toBe('广告法禁止绝对化表述');
    expect(hit.aiSuggestion).toBe('改为：高强度合金');
    expect(hit.aiRiskLevel).toBe('redline');
    // 其他字段保留
    expect(result.item.humanReview).toBe('confirmed');
    expect(result.item.ai?.status).toBe('ok');
    expect(result.item.ocr?.text).toBe('航天级钛合金 终身换新');
    expect(result.item.ocrMs).toBe(1234);
    expect(result.item.id).toBe('img-1');
    // 原 item 未被修改
    expect(item.matches.length).toBe(1);
    expect(item.status).toBe('suspected');
  });

  it('OCR 文本不含新规则词：ai-direct 保留、状态仍为 suspected、changed=false', () => {
    const item = makeItem({
      status: 'suspected',
      ocr: makeOcr('纯棉T恤 舒适透气'),
      matches: [makeHit({ id: 'hit-1' })],
    });
    const result = rematchItemWithRules(item, [...RULES, NEW_RULE]);
    expect(result.changed).toBe(false);
    expect(result.ocrHitsBefore).toBe(0);
    expect(result.ocrHitsAfter).toBe(0);
    expect(result.absorbedDirect).toBe(0);
    expect(result.item.status).toBe('suspected');
    expect(result.item.matches.length).toBe(1);
    expect(result.item.matches[0].origin).toBe('ai-direct');
  });

  it('无 OCR 文本：原样返回（changed=false，item 引用不变）', () => {
    const item = makeItem({ status: 'failed', error: 'OCR 识别失败：超时', matches: [], ocr: undefined });
    const result = rematchItemWithRules(item, [...RULES, NEW_RULE]);
    expect(result.changed).toBe(false);
    expect(result.item).toBe(item);
    expect(result.ocrHitsBefore).toBe(0);
    expect(result.ocrHitsAfter).toBe(0);
    expect(result.absorbedDirect).toBe(0);
    expect(result.item.error).toBe('OCR 识别失败：超时');
  });

  it('原本 passed 且无 AI 命中 + 新规则命中 → violation（origin 缺省即 OCR 命中）', () => {
    const item = makeItem({ status: 'passed', ocr: makeOcr('航天级钛合金 终身换新'), matches: [] });
    const result = rematchItemWithRules(item, [...RULES, NEW_RULE]);
    expect(result.changed).toBe(true);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.item.status).toBe('violation');
    expect(result.item.matches[0].origin).toBeUndefined();
  });

  it('被禁用的新规则不参与匹配（不命中、状态保持 passed）', () => {
    const disabled = { ...NEW_RULE, enabled: false };
    const item = makeItem({ status: 'passed', ocr: makeOcr('航天级钛合金 终身换新'), matches: [] });
    const result = rematchItemWithRules(item, [...RULES, disabled]);
    expect(result.ocrHitsAfter).toBe(0);
    expect(result.changed).toBe(false);
    expect(result.item.status).toBe('passed');
    expect(result.item.matches).toEqual([]);
  });

  it('保留 AI 转写命中（origin=ai）并重编 hit id', () => {
    const aiQuoteHit = makeHit({
      id: 'hit-9',
      ruleId: 'r-fraud',
      ruleIds: ['r-fraud'],
      origin: 'ai',
      matchedText: '虚假宣传',
      normalizedText: '虚假宣传',
      bbox: { x: 500, y: 500, w: 10, h: 10 },
      aiReason: undefined,
      aiRiskLevel: undefined,
      aiRiskType: undefined,
      aiIssue: undefined,
      aiSuggestion: undefined,
      aiPending: undefined,
    });
    const item = makeItem({
      status: 'suspected',
      ocr: makeOcr('航天级钛合金 终身换新'),
      matches: [aiQuoteHit],
    });
    const result = rematchItemWithRules(item, [...RULES, NEW_RULE]);
    expect(result.item.matches.length).toBe(2);
    expect(result.item.matches.map((h) => h.id)).toEqual(['hit-1', 'hit-2']);
    expect(result.item.matches[0].origin).toBeUndefined();
    expect(result.item.matches[1].origin).toBe('ai');
    // OCR 确定命中 → violation
    expect(result.item.status).toBe('violation');
  });

  it('多条 ai-direct 命中：仅同处的那条被吸收，其余保留', () => {
    const near = makeHit({ id: 'hit-1', matchedText: '航天级钛合金', normalizedText: '航天级钛合金' });
    const far = makeHit({
      id: 'hit-2',
      matchedText: '终身换新',
      normalizedText: '终身换新',
      bbox: { x: 600, y: 600, w: 20, h: 20 },
    });
    const item = makeItem({ status: 'suspected', ocr: makeOcr('航天级钛合金 终身换新'), matches: [near, far] });
    const result = rematchItemWithRules(item, [...RULES, NEW_RULE]);
    expect(result.ocrHitsAfter).toBe(1);
    expect(result.absorbedDirect).toBe(1);
    expect(result.item.matches.filter((h) => h.origin === 'ai-direct').length).toBe(1);
    expect(result.item.status).toBe('violation');
  });

  it('新规则为禁用状态以外的启用规则时不影响既有 OCR 命中数（ocrHitsBefore 计入）', () => {
    const item = makeItem({
      status: 'violation',
      ocr: makeOcr('虚假宣传 航天级钛合金'),
      matches: [],
    });
    // 先跑一次「旧规则库」：命中 虚假宣传（1 处）
    const before = rematchItemWithRules(item, RULES);
    expect(before.ocrHitsAfter).toBe(1);
    // 再加入新规则：命中 2 处
    const after = rematchItemWithRules(before.item, [...RULES, NEW_RULE]);
    expect(after.ocrHitsBefore).toBe(1);
    expect(after.ocrHitsAfter).toBe(2);
    expect(after.changed).toBe(true);
    expect(after.item.status).toBe('violation');
  });
});

/* ------------------------------- findFindingForHit ------------------------ */

describe('findFindingForHit（命中 → AI finding）', () => {
  const ai: AiAssistResult = {
    status: 'ok',
    findings: [
      makeFinding({ quote: '好评返现', ruleIds: [] }),
      makeFinding({ quote: '航天级钛合金', ruleIds: ['r-fraud'] }),
    ],
  };

  it('按 quote 归一相同找回 finding 与下标', () => {
    const found = findFindingForHit(ai, makeHit({ matchedText: '好评 返现！', ruleIds: ['ai-direct'] }));
    expect(found).not.toBeNull();
    expect(found?.index).toBe(0);
    expect(found?.finding.quote).toBe('好评返现');
  });

  it('quote 不同但 ruleIds 有交集 → 找回', () => {
    const found = findFindingForHit(
      ai,
      makeHit({ matchedText: '别的文案', ruleIds: ['r-fraud'], ruleId: 'r-fraud', origin: 'ai' }),
    );
    expect(found?.index).toBe(1);
  });

  it('无 AI 结果 / 无 findings / 虚拟规则无交集 → null', () => {
    expect(findFindingForHit(undefined, makeHit())).toBeNull();
    expect(findFindingForHit({ status: 'ok', findings: [] }, makeHit())).toBeNull();
    const virtualOnly: AiAssistResult = { status: 'ok', findings: [makeFinding({ quote: '无关文案', ruleIds: ['ai-direct'] })] };
    expect(findFindingForHit(virtualOnly, makeHit({ matchedText: '另一段', ruleIds: ['ai-direct'] }))).toBeNull();
  });
});
