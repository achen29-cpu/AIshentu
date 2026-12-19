import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import type { AiFinding, ImageItem, MatchHit, Rule } from '../types';
import { BUILTIN_LIBRARY_LABEL, BUILTIN_RULES, cloneBuiltinRules } from '../rules';
import {
  AI_OPINION_HEADERS,
  HIT_HEADERS,
  OVERVIEW_HEADERS,
  OVERVIEW_TRANSCRIPT_MAX_CHARS,
  buildAiOpinionRows,
  buildHitRows,
  buildOverviewRows,
  buildReportJson,
  buildRuleRows,
  createExportMeta,
  exportXlsx,
} from '../export';

describe('规则库导出', () => {
  it('XLSX 规则库表 10 列：豁免短语位于「别名/变体」之后，多条用 ` | ` 连接', () => {
    const rows = buildRuleRows(cloneBuiltinRules());
    expect(rows[0]).toEqual([
      '规则ID',
      '违禁词/话术',
      '类别',
      '严重级别',
      '匹配方式',
      '别名/变体',
      '豁免短语',
      '说明',
      '启用',
      '来源',
    ]);
    expect(rows).toHaveLength(142); // 表头 + 141 条内置
    for (const row of rows) {
      expect(row).toHaveLength(10);
    }
    const official = rows.find((row) => row[0] === 'builtin-120');
    expect(official?.[6]).toBe('官方正品 | 官方店铺 | 官方旗舰店 | 官方立减 | 官方PD认证');
    // 无豁免短语的规则输出空字符串
    const plain = rows.find((row) => row[0] === 'builtin-01');
    expect(plain?.[6]).toBe('');
    // 有别名无豁免的规则：别名保留、豁免为空
    const top = rows.find((row) => row[0] === 'builtin-06');
    expect(top?.[5]).toBe('顶尖');
    expect(top?.[6]).toBe('');
  });

  it('XLSX 规则库表：带豁免规则的豁免列（官方 / 首选 / 新国标）', () => {
    const rows = buildRuleRows(cloneBuiltinRules());
    const byId = (id: string): unknown[] | undefined => rows.find((row) => row[0] === id);
    expect(byId('builtin-120')?.[6]).toBe('官方正品 | 官方店铺 | 官方旗舰店 | 官方立减 | 官方PD认证');
    expect(byId('builtin-54')?.[6]).toBe('图拉斯*首选');
    expect(byId('builtin-130')?.[6]).toBe('满足新国标测试要求 | 满足新国标测试要求电芯');
    // 第 7 列为豁免短语、第 8 列为说明（列序：… 别名/变体, 豁免短语, 说明, 启用, 来源）
    const officialRule = BUILTIN_RULES.find((rule) => rule.id === 'builtin-120');
    expect(byId('builtin-120')?.[7]).toBe(officialRule?.description);
    expect(byId('builtin-120')?.[8]).toBe('是');
    expect(byId('builtin-120')?.[9]).toBe('内置');
    // 无豁免的规则该列为空字符串
    for (const id of ['builtin-01', 'builtin-06', 'builtin-141']) {
      expect(byId(id)?.[6]).toBe('');
    }
  });

  it('JSON 报告：ruleLibrary 带内置词库标签，rules[] 恒带 exceptions 数组', () => {
    const rules = cloneBuiltinRules();
    const meta = createExportMeta(rules);
    const report = buildReportJson([], rules, meta);
    const library = report.ruleLibrary as {
      library: string;
      total: number;
      rules: Array<{ id: string; exceptions: string[] }>;
    };
    expect(library.library).toBe(BUILTIN_LIBRARY_LABEL);
    expect(library.total).toBe(141);
    expect(library.rules).toHaveLength(141);
    expect(library.rules.every((rule) => Array.isArray(rule.exceptions))).toBe(true);
    expect(library.rules.find((rule) => rule.id === 'builtin-54')?.exceptions).toEqual(['图拉斯*首选']);
    expect(library.rules.find((rule) => rule.id === 'builtin-01')?.exceptions).toEqual([]);
    const custom: Rule = {
      id: 'rule-x',
      term: '自定义',
      aliases: [],
      exceptions: ['自定义豁免'],
      category: '自定义',
      severity: 'low',
      mode: 'word',
      description: '',
      enabled: true,
      source: 'custom',
    };
    const report2 = buildReportJson([], [custom], createExportMeta([custom]));
    const lib2 = report2.ruleLibrary as { rules: Array<{ exceptions: string[] }> };
    expect(lib2.rules[0].exceptions).toEqual(['自定义豁免']);
  });
});

/* ---------------------- AI 识图 / 合规审核意见 导出夹具 ---------------------- */

/* ------------------------- 命中夹具（v17 只有两种来源） --------------------- */

const aiQuoteHit: MatchHit = {
  id: 'hit-1',
  ruleId: 'builtin-01',
  ruleIds: ['builtin-01'],
  rules: [],
  origin: 'ai',
  term: '全网最*',
  category: '极限夸大',
  severity: 'high',
  mode: 'phrase',
  certainty: 'exact',
  similarity: 1,
  matchedText: '全网最低价',
  normalizedText: '全网最低价',
  context: '全网最低价',
  start: 0,
  end: 5,
  bbox: { x: 10, y: 20, w: 100, h: 30 },
  wordIndexes: [0],
  avgConfidence: 90,
  lowConfidence: false,
};

/** 第二条转写命中：容错（fuzzy）→ 展示为「疑似（AI 转写）」 */
const aiQuoteFuzzyHit: MatchHit = {
  ...aiQuoteHit,
  id: 'hit-2',
  certainty: 'fuzzy',
  similarity: 0.75,
  matchedText: '限时特惠',
  normalizedText: '限时特惠',
  bbox: { x: 100, y: 700, w: 640, h: 80 },
};

const aiDirectHit: MatchHit = {
  ...aiQuoteHit,
  id: 'hit-3',
  origin: 'ai-direct',
  ruleId: 'ai-direct',
  ruleIds: ['ai-direct'],
  rules: [
    {
      ruleId: 'ai-direct',
      term: 'AI 语义识别',
      category: '站内外导流',
      severity: 'medium',
      mode: 'word',
      certainty: 'fuzzy',
      similarity: 0.8,
    },
  ],
  term: 'AI 语义识别',
  category: '站内外导流',
  severity: 'medium',
  mode: 'word',
  certainty: 'fuzzy',
  similarity: 0.8,
  matchedText: '加微信领券',
  normalizedText: '加微信领券',
  context: 'AI 直接识别：站外导流',
  start: -1,
  end: -1,
  bbox: { x: 600, y: 600, w: 120, h: 40 },
  wordIndexes: [],
  avgConfidence: 80,
  lowConfidence: false,
  aiReason: '引导添加微信，属站外导流',
  aiRiskLevel: 'medium',
  aiRiskType: 'platform',
  aiIssue: '站内外导流',
  aiSuggestion: '删除微信引导，改为站内客服咨询',
  aiPending: ['授权说明'],
};

const grayFinding: AiFinding = {
  quote: '高端品质',
  issue: '绝对化用语',
  riskLevel: 'gray',
  riskType: 'business',
  ruleIds: [],
  bbox: { x: 0, y: 0, w: 80, h: 40 },
  confidence: 60,
  reason: '主观感受词，无具体可验证事实',
  suggestion: '可保留（建议补备注说明主观感受）',
  pending: [],
};

const highFinding: AiFinding = {
  quote: '全网最低价',
  issue: '绝对化用语',
  riskLevel: 'high',
  riskType: 'legal',
  ruleIds: ['builtin-01'],
  bbox: { x: 10, y: 20, w: 100, h: 30 },
  confidence: 92,
  reason: '《广告法》第九条禁止绝对化用语',
  suggestion: '改为：本店热销',
  pending: ['第三方销量数据', '比价口径说明'],
};

function makeExportItems(): ImageItem[] {
  const base = {
    size: 2048,
    type: 'image/png',
    url: 'blob:x',
    width: 800,
    height: 800,
    humanReview: 'none' as const,
    addedAt: 0,
  };
  return [
    {
      ...base,
      id: 'img-1',
      name: 'ai-ok.png',
      status: 'suspected',
      matches: [aiQuoteHit, aiQuoteFuzzyHit, aiDirectHit],
      ai: {
        status: 'ok',
        model: 'deepseek-flash',
        ms: 1200,
        readable: 'partial',
        note: '底部促销条',
        quotes: [{ text: '限时特惠', bbox: { x: 100, y: 700, w: 640, h: 80 }, confidence: 88, stylized: false }],
        overall: { conclusion: 'risky', level: 'high', summary: '存在绝对化用语风险，建议改写' },
        findings: [highFinding, grayFinding],
        pending: ['营业执照', '检测报告'],
        terms: [{ term: 'AVS', explanation: '新一代快充协议' }],
        attempts: 2,
        usage: { promptTokens: 1234, completionTokens: 234, totalTokens: 1468 },
        truncated: true,
      },
    },
    {
      ...base,
      id: 'img-2',
      name: 'ai-err.png',
      status: 'passed',
      matches: [],
      ai: {
        status: 'error',
        error: 'AI 服务限流（429）：请求过于频繁，请稍后重试',
        attempts: 2,
        usage: { promptTokens: 300, completionTokens: 110, totalTokens: 410 },
      },
    },
    {
      ...base,
      id: 'img-3',
      name: 'ai-skip.png',
      status: 'passed',
      matches: [],
      ai: { status: 'skipped', reason: '未配置 API Key' },
    },
    { ...base, id: 'img-4', name: 'no-ai.png', status: 'passed', matches: [] },
  ];
}

describe('CSV / JSON 导出：AI 识图（合规审核意见）字段', () => {
  it('总览 17 列（含「审核耗时(ms)」「AI 转写文本」「AI 审核」）、命中明细 28 列（含「转写上下文」）', () => {
    expect(OVERVIEW_HEADERS).toHaveLength(17);
    expect(OVERVIEW_HEADERS[10]).toBe('审核耗时(ms)');
    expect(OVERVIEW_HEADERS[12]).toBe('AI 转写文本');
    expect(OVERVIEW_HEADERS[16]).toBe('AI 审核');
    expect(HIT_HEADERS).toHaveLength(28);
    expect(HIT_HEADERS[12]).toBe('转写上下文');
    expect(HIT_HEADERS.slice(24)).toEqual(['命中来源', 'AI 判定理由', 'AI 风险等级', 'AI 改写建议']);
  });

  it('总览「AI 审核」列：`结论（直接识别 N 处 · 灰度 G 项 · 转写 M 行）`；失败 / 未执行 / 无 AI 沿用原文案', () => {
    const items = makeExportItems();
    const meta = createExportMeta(cloneBuiltinRules());
    const overview = buildOverviewRows(items, meta);
    expect(overview).toHaveLength(5);
    for (const row of overview) expect(row).toHaveLength(17);
    expect(overview[1][10]).toBe(1200);
    expect(overview[1][12]).toBe('限时特惠');
    expect(overview[1][16]).toBe('有风险（直接识别 1 处 · 灰度 1 项 · 转写 1 行）');
    expect(overview[2][16]).toBe('失败：AI 服务限流（429）：请求过于频繁，请稍后重试');
    expect(overview[3][16]).toBe('未执行：未配置 API Key');
    expect(overview[4][16]).toBe('');
    // 总览命中明细：AI 转写 / AI 直接识别分别带前缀
    const brief = String(overview[1][11]);
    expect(brief).toContain('[AI转写] #1 全网最*');
    expect(brief).toContain('[AI转写] #2 全网最*');
    expect(brief).toContain('[AI直接识别] #3 AI 语义识别');
  });

  it('总览「AI 识图」列：无灰度 / 合规时的文案', () => {
    const base = {
      size: 100,
      type: 'image/png',
      url: 'blob:x',
      width: 800,
      height: 800,
      humanReview: 'none' as const,
      addedAt: 0,
    };
    const meta = createExportMeta([]);
    const items: ImageItem[] = [
      {
        ...base,
        id: 'a',
        name: 'a.png',
        status: 'passed',
        matches: [],
        ai: {
          status: 'ok',
          overall: { conclusion: 'compliant', level: 'none', summary: '未发现违规风险，页面表述可保留' },
          findings: [],
          quotes: [{ text: 'a', bbox: { x: 0, y: 0, w: 0, h: 0 }, confidence: 90, stylized: false }],
        },
      },
      {
        ...base,
        id: 'b',
        name: 'b.png',
        status: 'passed',
        matches: [],
        ai: {
          status: 'ok',
          overall: { conclusion: 'redline', level: 'redline', summary: 's' },
          findings: [{ ...highFinding, riskLevel: 'redline', riskType: 'legal' }],
          quotes: [],
        },
      },
    ];
    const overview = buildOverviewRows(items, meta);
    expect(overview[1][16]).toBe('合规（直接识别 0 处 · 转写 1 行）');
    expect(overview[2][16]).toBe('红线必改（直接识别 1 处 · 转写 0 行）');
  });

  it('总览「AI 转写文本」列：多行 quotes 以 ` / ` 连接，超长按 OVERVIEW_TRANSCRIPT_MAX_CHARS 截断', () => {
    const base = {
      size: 100,
      type: 'image/png',
      url: 'blob:x',
      width: 800,
      height: 800,
      humanReview: 'none' as const,
      addedAt: 0,
    };
    const longText = '夸'.repeat(OVERVIEW_TRANSCRIPT_MAX_CHARS + 50);
    const items: ImageItem[] = [
      {
        ...base,
        id: 't',
        name: 't.png',
        status: 'passed',
        matches: [],
        ai: {
          status: 'ok',
          quotes: [
            { text: '第一行', bbox: { x: 0, y: 0, w: 10, h: 10 }, confidence: 90, stylized: false },
            { text: longText, bbox: { x: 0, y: 20, w: 10, h: 10 }, confidence: 90, stylized: false },
          ],
        },
      },
    ];
    const rows = buildOverviewRows(items, createExportMeta([]));
    const cell = String(rows[1][12]);
    expect(OVERVIEW_TRANSCRIPT_MAX_CHARS).toBe(2000);
    expect(cell.startsWith('第一行 / 夸')).toBe(true);
    expect(cell.length).toBe(OVERVIEW_TRANSCRIPT_MAX_CHARS);
    expect(cell.endsWith('…')).toBe(true);
  });

  it('命中明细：AI 转写命中展示「确定（AI 转写）/ 疑似（AI 转写）」，AI 直接识别展示「AI 语义判定 / AI 判定（中）」与 3 列 AI 字段', () => {
    const items = makeExportItems();
    const meta = createExportMeta(cloneBuiltinRules());
    const hits = buildHitRows(items, meta);
    expect(hits).toHaveLength(4); // 表头 + 3 条命中
    for (const row of hits) expect(row).toHaveLength(28);

    // AI 转写命中（精确、高置信度）
    expect(hits[1][7]).toBe('话术通配');
    expect(hits[1][8]).toBe('确定（AI 转写）');
    expect(hits[1][24]).toBe('AI 转写（位置为 AI 估算）');
    expect(hits[1][25]).toBe('');
    expect(hits[1][26]).toBe('');
    expect(hits[1][27]).toBe('');

    // AI 转写命中（容错）
    expect(hits[2][8]).toBe('疑似（AI 转写）');
    expect(hits[2][24]).toBe('AI 转写（位置为 AI 估算）');

    // AI 直接识别命中（虚拟规则）
    expect(hits[3][4]).toBe('AI 语义识别');
    expect(hits[3][7]).toBe('AI 语义判定');
    expect(hits[3][8]).toBe('AI 判定（中）');
    expect(hits[3][24]).toBe('AI 直接识别（位置为 AI 估算）');
    expect(hits[3][25]).toBe('引导添加微信，属站外导流');
    expect(hits[3][26]).toBe('中');
    expect(hits[3][27]).toBe('删除微信引导，改为站内客服咨询');
  });

  it('JSON：items[].ai 带 overall / findings（全字段 + 标签）/ pending / terms / attempts / truncated；hits[] 带 ai* 字段', () => {
    const items = makeExportItems();
    const rules = cloneBuiltinRules();
    const meta = createExportMeta(rules);
    const report = buildReportJson(items, rules, meta);
    // v17：schemaVersion=2，且不再输出任何 OCR 字段与 ai.trigger
    expect(report.schemaVersion).toBe(2);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('ocrMs');
    expect(serialized).not.toContain('ocrConfidence');
    expect(serialized).not.toContain('ocrText');
    expect(serialized).not.toContain('ocrWords');
    expect(serialized).not.toContain('"trigger"');
    const summary = report.summary as {
      aiAssisted: number;
      aiFailed: number;
      aiHits: number;
      aiDirectHits: number;
      aiGrayFindings: number;
    };
    expect(summary.aiAssisted).toBe(1);
    expect(summary.aiFailed).toBe(1);
    expect(summary.aiHits).toBe(3);
    expect(summary.aiDirectHits).toBe(1);
    expect(summary.aiGrayFindings).toBe(1);

    const jsonItems = report.items as Array<{
      name: string;
      ai: Record<string, unknown> | null;
      hits: Array<Record<string, unknown>>;
    }>;
    const ai = jsonItems[0].ai as {
      status: string;
      overall: { conclusion: string; conclusionLabel: string; level: string; levelLabel: string; summary: string };
      findings: Array<{
        quote: string;
        riskLevel: string;
        riskLevelLabel: string;
        riskType: string;
        riskTypeLabel: string;
        ruleIds: string[];
        reason: string;
        suggestion: string;
        pending: string[];
        confidence: number;
        bbox: { x: number; y: number; w: number; h: number };
      }>;
      pending: string[];
      terms: Array<{ term: string; explanation: string }>;
      attempts: number;
      truncated: boolean;
      usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
      quotes: unknown[];
    };
    expect(ai.status).toBe('ok');
    expect(ai.overall).toEqual({
      conclusion: 'risky',
      conclusionLabel: '有风险',
      level: 'high',
      levelLabel: '高',
      summary: '存在绝对化用语风险，建议改写',
    });
    expect(ai.findings).toHaveLength(2);
    expect(ai.findings[0]).toEqual({
      quote: '全网最低价',
      issue: '绝对化用语',
      riskLevel: 'high',
      riskLevelLabel: '高',
      riskType: 'legal',
      riskTypeLabel: '法律强制要求',
      ruleIds: ['builtin-01'],
      bbox: { x: 10, y: 20, w: 100, h: 30 },
      confidence: 92,
      reason: '《广告法》第九条禁止绝对化用语',
      suggestion: '改为：本店热销',
      pending: ['第三方销量数据', '比价口径说明'],
    });
    expect(ai.findings[1]).toMatchObject({
      quote: '高端品质',
      riskLevel: 'gray',
      riskLevelLabel: '灰度',
      riskType: 'business',
      riskTypeLabel: '商业建议',
    });
    expect(ai.pending).toEqual(['营业执照', '检测报告']);
    expect(ai.terms).toEqual([{ term: 'AVS', explanation: '新一代快充协议' }]);
    expect(ai.attempts).toBe(2);
    expect(ai.truncated).toBe(true);
    expect(ai.quotes).toHaveLength(1);
    // v16：usage 原样透传（无 usage 时为 null）
    expect(ai.usage).toEqual({ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 });

    expect(jsonItems[1].ai?.status).toBe('error');
    expect(jsonItems[1].ai?.usage).toEqual({ promptTokens: 300, completionTokens: 110, totalTokens: 410 });
    expect(jsonItems[2].ai?.usage).toBeNull();
    expect(jsonItems[3].ai).toBeNull();

    // hits：全部来自 AI（转写 / 直接识别）
    expect(jsonItems[0].hits[0].origin).toBe('ai');
    expect(jsonItems[0].hits[0].originLabel).toBe('AI 转写（位置为 AI 估算）');
    expect(jsonItems[0].hits[0].modeLabel).toBe('话术通配');
    expect(jsonItems[0].hits[0].certaintyLabel).toBe('确定（AI 转写）');
    expect(jsonItems[0].hits[0].definite).toBe(true);
    expect(jsonItems[0].hits[0].aiReason).toBeNull();
    expect(jsonItems[0].hits[1].origin).toBe('ai');
    expect(jsonItems[0].hits[1].originLabel).toBe('AI 转写（位置为 AI 估算）');
    expect(jsonItems[0].hits[1].certaintyLabel).toBe('疑似（AI 转写）');
    expect(jsonItems[0].hits[1].definite).toBe(false);
    expect(jsonItems[0].hits[2].origin).toBe('ai-direct');
    expect(jsonItems[0].hits[2].originLabel).toBe('AI 直接识别（位置为 AI 估算）');
    expect(jsonItems[0].hits[2].modeLabel).toBe('AI 语义判定');
    expect(jsonItems[0].hits[2].certaintyLabel).toBe('AI 判定（中）');
    expect(jsonItems[0].hits[2].definite).toBe(false);
    expect(jsonItems[0].hits[2].aiReason).toBe('引导添加微信，属站外导流');
    expect(jsonItems[0].hits[2].aiRiskLevel).toBe('medium');
    expect(jsonItems[0].hits[2].aiRiskLevelLabel).toBe('中');
    expect(jsonItems[0].hits[2].aiRiskType).toBe('platform');
    expect(jsonItems[0].hits[2].aiRiskTypeLabel).toBe('平台审核风险');
    expect(jsonItems[0].hits[2].aiIssue).toBe('站内外导流');
    expect(jsonItems[0].hits[2].aiSuggestion).toBe('删除微信引导，改为站内客服咨询');
    expect(jsonItems[0].hits[2].aiPending).toEqual(['授权说明']);
  });
});

describe('「AI 审核意见」sheet（18 列）', () => {
  it('表头 18 列；仅列 AI 成功的图片，每条 finding 一行（含灰度项），overall 字段逐行重复', () => {
    expect(AI_OPINION_HEADERS).toHaveLength(18);
    expect(AI_OPINION_HEADERS).toEqual([
      '图片序号',
      '文件名',
      'AI 结论',
      '结论等级',
      '结论说明',
      '页面表述',
      '问题定性',
      '风险类型',
      '风险等级',
      '依据或原因',
      '改写建议',
      '待核事项',
      '规则ID',
      '置信度',
      'x',
      'y',
      '宽',
      '高',
    ]);
    const rows = buildAiOpinionRows(makeExportItems());
    expect(rows).toHaveLength(3); // 表头 + 2 条 findings（失败 / 未执行 / 无 AI 的图片不列）
    for (const row of rows) expect(row).toHaveLength(18);
    expect(rows[1]).toEqual([
      1,
      'ai-ok.png',
      '有风险',
      '高',
      '存在绝对化用语风险，建议改写',
      '全网最低价',
      '绝对化用语',
      '法律强制要求',
      '高',
      '《广告法》第九条禁止绝对化用语',
      '改为：本店热销',
      '第三方销量数据 | 比价口径说明',
      'builtin-01',
      92,
      10,
      20,
      100,
      30,
    ]);
    // 灰度项也列出
    expect(rows[2]).toEqual([
      1,
      'ai-ok.png',
      '有风险',
      '高',
      '存在绝对化用语风险，建议改写',
      '高端品质',
      '绝对化用语',
      '商业建议',
      '灰度',
      '主观感受词，无具体可验证事实',
      '可保留（建议补备注说明主观感受）',
      '',
      '',
      60,
      0,
      0,
      80,
      40,
    ]);
  });

  it('AI 成功但没有 findings（如「合规」）：输出一行 overall，finding 列留空', () => {
    const base = {
      size: 100,
      type: 'image/png',
      url: 'blob:x',
      width: 800,
      height: 800,
      humanReview: 'none' as const,
      addedAt: 0,
    };
    const items: ImageItem[] = [
      {
        ...base,
        id: 'ok',
        name: 'ok.png',
        status: 'passed',
        matches: [],
        ai: {
          status: 'ok',
          overall: { conclusion: 'compliant', level: 'none', summary: '未发现违规风险，页面表述可保留' },
          findings: [],
          quotes: [],
        },
      },
    ];
    const rows = buildAiOpinionRows(items);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual([
      1,
      'ok.png',
      '合规',
      '无',
      '未发现违规风险，页面表述可保留',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
  });

  it('没有任何 AI 成功结果时只有表头', () => {
    const rows = buildAiOpinionRows([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(AI_OPINION_HEADERS);
  });
});

describe('exportXlsx（注入下载桩，回读工作表）', () => {
  it('生成 5 个工作表（含「AI 审核意见」）；命中明细 28 列；报告信息含 5 项 AI 统计与说明', async () => {
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob): string => {
        blobs.push(blob);
        return 'blob:mock';
      },
      revokeObjectURL: (): void => {},
    });
    vi.stubGlobal('document', {
      createElement: () => ({ style: {} as Record<string, string>, click: (): void => {} }),
      body: { appendChild: (): void => {}, removeChild: (): void => {} },
    });
    vi.stubGlobal('window', { setTimeout: (): number => 0 });
    try {
      const items = makeExportItems();
      const rules = cloneBuiltinRules();
      const meta = createExportMeta(rules);
      exportXlsx(items, rules, meta);
      expect(blobs).toHaveLength(1);

      const buffer = await blobs[0].arrayBuffer();
      const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
      expect(workbook.SheetNames).toEqual(['审核总览', '命中明细', '规则库', 'AI 审核意见', '报告信息']);

      const opinion = XLSX.utils.sheet_to_json(workbook.Sheets['AI 审核意见'], {
        header: 1,
        defval: '',
      }) as unknown[][];
      expect(opinion[0]).toEqual(AI_OPINION_HEADERS);
      expect(opinion).toHaveLength(3);
      expect(opinion[2][8]).toBe('灰度');

      const hitSheet = XLSX.utils.sheet_to_json(workbook.Sheets['命中明细'], {
        header: 1,
        defval: '',
      }) as unknown[][];
      expect(hitSheet[0]).toHaveLength(28);
      expect(hitSheet[3][24]).toBe('AI 直接识别（位置为 AI 估算）');

      const overviewSheet = XLSX.utils.sheet_to_json(workbook.Sheets['审核总览'], {
        header: 1,
        defval: '',
      }) as unknown[][];
      expect(overviewSheet[0]).toHaveLength(17);
      expect(overviewSheet[1][16]).toBe('有风险（直接识别 1 处 · 灰度 1 项 · 转写 1 行）');

      const info = XLSX.utils.sheet_to_json(workbook.Sheets['报告信息'], {
        header: 1,
        defval: '',
      }) as unknown[][];
      const infoMap = new Map<string, unknown>(info.map((row) => [String(row[0]), row[1]]));
      expect(infoMap.get('AI 审核图片数')).toBe(1);
      expect(infoMap.get('AI 审核失败')).toBe(1);
      expect(infoMap.get('AI 审核命中')).toBe(3);
      expect(infoMap.get('AI 直接识别命中')).toBe(1);
      expect(infoMap.get('AI 灰度提醒')).toBe(1);
      // v16：报告信息追加 3 行 tokens 统计（img-1 1234/234/1468 + img-2 300/110/410，失败尝试也计入）
      expect(infoMap.get('AI 输入 tokens')).toBe(1534);
      expect(infoMap.get('AI 输出 tokens')).toBe(344);
      expect(infoMap.get('AI 累计 tokens')).toBe(1878);
      expect(String(infoMap.get('说明'))).toContain('AI 为唯一审核引擎');
      expect(String(infoMap.get('说明'))).toContain('AI 结论可能存在误判与漏判');
      // 报告信息行名：failed 状态标签统一为「审核失败」（本夹具无 failed 图片）
      expect(infoMap.has('审核失败')).toBe(true);
      expect(infoMap.get('审核失败')).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
