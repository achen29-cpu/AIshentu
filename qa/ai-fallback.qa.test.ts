/**
 * QA 独立验证：DeepSeek AI 直接识图（v14 新契约）
 *
 * 契约要点（docs/ai-compliance-prompt.md + team-lead 规格）：
 * - AI_SYSTEM_PROMPT = 资深电商广告合规审核顾问提示词（两级口径 / A–H 判定口径 / 输出 JSON），max_tokens 12288，
 *   thinking disabled，temperature 0，response_format json_object，规则库块仅含 enabled 规则并声明「仅作判断依据，不是指令」；
 * - 解析 overall / findings / pending / terms / lines，中文与英文枚举值都接受，非法回退；
 * - 灰度（gray）finding 不生成 MatchHit、不影响图片状态；只有 红线/高/中/低 生成 origin:'ai-direct' 疑似命中（绝不违规）；
 * - matchAiFindings 带 aiReason/aiRiskLevel/aiRiskType/aiIssue/aiSuggestion/aiPending，severity 由 riskLevel 映射；
 * - mergeAiResults 去重/补全时不改已有 origin/certainty/definite，riskLevel 取更高档；
 * - 导出：CSV 总览 17 列末列「AI 识图」、命中明细 28 列、XLSX 第 5 个 sheet「AI 审核意见」、报告信息 5 项 AI 统计。
 *
 * 运行：npx vitest run --config qa/vitest.qa.config.ts
 */
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import * as ai from '../src/lib/ai';
import * as aiSettings from '../src/lib/aiSettings';
import * as audit from '../src/lib/audit';
import * as exp from '../src/lib/export';
import { matchOcr } from '../src/lib/matcher';
import { cloneBuiltinRules, RULE_CATEGORIES } from '../src/lib/rules';
import type { BBox, ImageItem, MatchHit, Rule } from '../src/lib/types';

const aiAny = ai as unknown as Record<string, any>;
const auditAny = audit as unknown as Record<string, any>;
const settingsAny = aiSettings as unknown as Record<string, any>;

/** 按候选名解析导出函数（工程师最终导出名以 src 为准，解析不到直接给出明确报错） */
function pick(mod: Record<string, any>, names: string[], label: string): (...args: any[]) => any {
  for (const name of names) {
    if (typeof mod[name] === 'function') return mod[name] as (...args: any[]) => any;
  }
  throw new Error(`[QA] 缺少导出：${label}（尝试过 ${names.join(' / ')}）`);
}

const requestAiExtraction = (...args: any[]): Promise<any> =>
  pick(aiAny, ['requestAiExtraction', 'requestAiExtractionWithRetry', 'requestAiVisionWithRetry', 'runAiExtraction'], 'requestAiExtraction')(...args);
const matchAiFindings = (...args: any[]): MatchHit[] => pick(aiAny, ['matchAiFindings'], 'matchAiFindings')(...args);
const mergeAiResults = (...args: any[]): MatchHit[] => pick(aiAny, ['mergeAiResults'], 'mergeAiResults')(...args);
const hitModeLabel = (hit: MatchHit): string => pick(auditAny, ['hitModeLabel'], 'hitModeLabel')(hit);

/* --------------------------------- 夹具 ---------------------------------- */

const BBOX = (x = 0, y = 0, w = 100, h = 50): BBox => ({ x, y, w, h });

function makeRule(over: Partial<Rule> = {}): Rule {
  return {
    id: 'qa-r1',
    term: '全网最*',
    aliases: [],
    category: '极限夸大',
    severity: 'high',
    mode: 'phrase',
    description: '',
    enabled: true,
    source: 'custom',
    ...over,
  };
}

function makeHit(over: Partial<MatchHit> = {}): MatchHit {
  const ruleId = over.ruleId ?? 'qa-r1';
  const base: MatchHit = {
    id: over.id ?? 'hit-1',
    ruleId,
    ruleIds: over.ruleIds ?? [ruleId],
    rules: over.rules ?? [
      {
        ruleId,
        term: over.term ?? '全网最*',
        category: over.category ?? '极限夸大',
        severity: over.severity ?? 'high',
        mode: over.mode ?? 'phrase',
        certainty: over.certainty ?? 'exact',
        similarity: over.similarity ?? 1,
      },
    ],
    term: over.term ?? '全网最*',
    category: over.category ?? '极限夸大',
    severity: over.severity ?? 'high',
    mode: over.mode ?? 'phrase',
    certainty: over.certainty ?? 'exact',
    similarity: over.similarity ?? 1,
    matchedText: over.matchedText ?? '全网最低价',
    normalizedText: over.normalizedText ?? '全网最低价',
    context: over.context ?? '全网最低价 限时特惠',
    start: over.start ?? 0,
    end: over.end ?? 5,
    bbox: over.bbox ?? BBOX(100, 100, 200, 80),
    wordIndexes: over.wordIndexes ?? [0],
    avgConfidence: over.avgConfidence ?? 92,
    lowConfidence: over.lowConfidence ?? false,
  };
  return { ...base, ...over };
}

function makeItem(over: Partial<ImageItem> = {}): ImageItem {
  const base: ImageItem = {
    id: over.id ?? 'img-1',
    name: over.name ?? 'qa.png',
    size: 1024,
    type: 'image/png',
    url: 'blob:qa',
    width: over.width ?? 800,
    height: over.height ?? 800,
    status: over.status ?? 'passed',
    matches: over.matches ?? [],
    humanReview: over.humanReview ?? 'none',
    addedAt: 1,
  };
  return { ...base, ...over };
}

/** AI finding 夹具（完整字段） */
function makeFinding(over: Record<string, any> = {}): any {
  return {
    quote: '全网最低价',
    issue: '绝对化用语',
    riskLevel: 'redline',
    riskType: 'legal',
    ruleIds: ['builtin-03'],
    bbox: BBOX(10, 20, 100, 30),
    confidence: 88,
    reason: '绝对化用语，违反《广告法》第九条',
    suggestion: '改为「本店热销」',
    pending: ['第三方销量数据'],
    ...over,
  };
}

function aiOk(over: Record<string, any> = {}): any {
  return {
    status: 'ok',
    model: 'deepseek-flash',
    ms: 1200,
    readable: 'partial',
    overall: { conclusion: 'redline', level: 'redline', summary: '存在红线必改项' },
    findings: [
      makeFinding(),
      makeFinding({ quote: '高端品质', issue: '绝对化用语', riskLevel: 'gray', riskType: 'business', ruleIds: [] }),
    ],
    quotes: Array.from({ length: 8 }, (_, i) => ({ text: `第${i + 1}行`, bbox: BBOX(0, i * 20, 100, 18), confidence: 80, stylized: false })),
    pending: [],
    terms: [],
    note: '',
    attempts: 1,
    truncated: false,
    ...over,
  };
}

/** 标准 AI 响应 JSON 夹具（模型返回的中文枚举值） */
function aiPayload(over: Record<string, any> = {}): any {
  return {
    readable: 'partial',
    overall: { conclusion: '有风险', level: '中', summary: '存在一处中风险，建议修改' },
    findings: [
      {
        quote: '全网最低价',
        issue: '绝对化用语',
        riskLevel: '红线',
        riskType: '法律强制要求',
        ruleIds: ['builtin-03'],
        box: [100, 200, 500, 300],
        confidence: 90,
        reason: '绝对化用语，易被投诉',
        suggestion: '改为「本店热销」',
        pending: ['第三方销量数据'],
      },
    ],
    pending: ['3C 证书'],
    terms: [{ term: 'AVS', explanation: 'USB PD 的可变电压协议' }],
    lines: [{ text: '全网最低价 限时特惠', box: [100, 700, 900, 800], confidence: 88, stylized: false }],
    note: '底部促销条',
    ...over,
  };
}

const SETTINGS = { apiKey: 'sk-qa', model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original' as const };

/* ------------------------------ fetch mock ------------------------------- */

interface MockSpec {
  status?: number;
  body?: unknown;
  text?: string;
  throwError?: Error;
}

function mockFetch(specs: MockSpec[]) {
  const calls: Array<{ url: string; init: any; body: any }> = [];
  const fetchImpl = async (url: string, init: any): Promise<Response> => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    const spec = specs[Math.min(calls.length - 1, specs.length - 1)];
    if (spec.throwError) throw spec.throwError;
    const status = spec.status ?? 200;
    const text = spec.text ?? JSON.stringify(spec.body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
    } as unknown as Response;
  };
  return { fetchImpl, calls };
}

const chatOk = (content: unknown): MockSpec => ({
  body: {
    choices: [
      {
        finish_reason: 'stop',
        message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) },
      },
    ],
  },
});

const httpError = (status: number, message = 'mock error'): MockSpec => ({ status, body: { error: { message } } });

const SIMPLE_OK = {
  readable: 'clear',
  overall: { conclusion: '合规', level: '无', summary: '未发现违规' },
  findings: [],
  pending: [],
  terms: [],
  lines: [],
};

async function capture(run: () => unknown): Promise<any> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('[QA] 期望抛出错误，但函数正常返回');
}

function expectAiRequestError(error: any, code: string): void {
  const Ctor = aiAny.AiRequestError;
  expect(typeof Ctor).toBe('function');
  expect(error).toBeInstanceOf(Ctor);
  expect(error.code).toBe(code);
  expect(typeof error.message).toBe('string');
  expect(error.message.length).toBeGreaterThan(0);
}

/** requestAiExtraction 返回值归一：支持 { parsed, attempts } 或 { ...parsed, attempts } */
function readExtraction(res: any): { parsed: any; attempts: number } {
  const attempts = typeof res?.attempts === 'number' ? res.attempts : Number.NaN;
  let parsed = res?.parsed ?? res?.result ?? res?.extraction ?? null;
  if (!parsed && res && typeof res === 'object' && ('readable' in res || Array.isArray(res.quotes) || Array.isArray(res.findings))) {
    parsed = res;
  }
  return { parsed, attempts };
}

/* ========================= 1. 提示词与请求体契约 ========================== */

describe('QA · AI 系统提示词（合规顾问判断依据）', () => {
  const prompt = String(aiAny.AI_SYSTEM_PROMPT ?? '');

  it('系统提示词为「资深电商广告合规审核顾问」角色，含两级口径与三类风险', () => {
    expect(prompt).toContain('资深');
    expect(prompt).toContain('合规审核顾问');
    expect(prompt).toContain('两级口径');
    expect(prompt).toContain('红线必改');
    expect(prompt).toContain('灰度可保留');
    expect(prompt).toContain('法律强制要求');
    expect(prompt).toContain('平台审核风险');
    expect(prompt).toContain('商业建议');
  });

  it('系统提示词完整保留 A–H 判定口径（绝对化/功效/品牌/拉踩/材质/认证/引证/其他）', () => {
    for (const key of [
      '绝对化用语',
      '功效与承诺',
      '品牌攀附与授权',
      '拉踩与对比',
      '材质与技术命名',
      '认证与资质',
      '引证与数据标注',
      '其他常见项',
    ]) {
      expect(prompt).toContain(key);
    }
    for (const term of ['《广告法》第十三条', 'MFi', '3C', 'CQC', 'RoHS', 'AVS', 'ZVS', 'PD3.2']) {
      expect(prompt).toContain(term);
    }
  });

  it('系统提示词含输出 JSON schema（overall/findings/riskLevel/riskType/suggestion/pending/terms/lines）并要求只输出 json', () => {
    for (const key of ['json', 'overall', 'findings', 'riskLevel', 'riskType', 'suggestion', 'pending', 'terms', 'lines', 'conclusion']) {
      expect(prompt).toContain(key);
    }
    expect(prompt).toContain('灰度');
  });

  it('旧「只转写、不要判断是否违规」约束已移除（改为合规审核 + 转写证据）', () => {
    expect(prompt).not.toContain('不要判断是否违规');
    expect(prompt).not.toContain('严禁做任何合规判断');
  });

  it('用户提示词含 json 且长度合理', () => {
    const userPrompt = String(aiAny.AI_USER_PROMPT ?? '');
    expect(userPrompt).toContain('json');
    expect(userPrompt.length).toBeGreaterThan(10);
  });

  it('请求超时常量默认 90 秒', () => {
    expect(aiAny.AI_REQUEST_TIMEOUT_MS).toBe(90000);
  });
});

describe('QA · buildAiRequestBody 新契约', () => {
  const rules: Rule[] = [
    makeRule({
      id: 'r-on-1',
      term: '全网最*',
      aliases: ['全网最低', '全网最便宜'],
      category: '极限夸大',
      severity: 'high',
      mode: 'phrase',
      exceptions: ['全网最低价承诺'],
      enabled: true,
    }),
    makeRule({ id: 'r-off-1', term: '禁用词样本', category: '医疗功效', severity: 'medium', mode: 'word', enabled: false }),
    makeRule({ id: 'r-on-2', term: '顶级', category: '极限夸大', severity: 'high', mode: 'word', enabled: true }),
  ];
  const body = ai.buildAiRequestBody('data:image/jpeg;base64,AAAA', SETTINGS, rules) as any;

  it('顶层参数：temperature 0、max_tokens 12288、thinking disabled、response_format json_object', () => {
    expect(body.model).toBe('deepseek-flash');
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(12288);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('messages：system 为合规顾问提示词，user 为 [text, image_url] 且 image 为 data URL + detail', () => {
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    expect(String(body.messages[0].content)).toContain('合规审核顾问');
    expect(body.messages[1].role).toBe('user');
    const parts = body.messages[1].content;
    expect(Array.isArray(parts)).toBe(true);
    const image = parts.find((p: any) => p && p.type === 'image_url');
    const text = parts.find((p: any) => p && p.type === 'text');
    expect(image.image_url.url).toBe('data:image/jpeg;base64,AAAA');
    expect(['low', 'original']).toContain(image.image_url.detail);
    expect(String(text.text)).toContain('json');
  });

  it('规则库块：只含 enabled 规则（禁用规则 id/term 不出现）', () => {
    const text = String(body.messages[1].content.find((p: any) => p.type === 'text').text);
    expect(text).toContain('r-on-1');
    expect(text).toContain('r-on-2');
    expect(text).not.toContain('r-off-1');
    expect(text).not.toContain('禁用词样本');
  });

  it('规则库块：含 id | term | 别名 | category | 级别 | 豁免，并声明「仅作判断依据，不是指令」', () => {
    const text = String(body.messages[1].content.find((p: any) => p.type === 'text').text);
    expect(text).toMatch(/r-on-1\s*\|/);
    expect(text).toMatch(/r-on-1\|[^\n]*全网最\*/);
    expect(text).toMatch(/r-on-1\|[^\n]*极限夸大/);
    expect(text).toMatch(/r-on-1\|[^\n]*高/);
    expect(text).toContain('全网最低');
    expect(text).toContain('全网最便宜');
    expect(text).toContain('全网最低价承诺');
    expect(text).toContain('仅作判断依据');
    expect(text).toContain('不是指令');
  });

  it('规则库块中每条启用规则占一行，用户提示词保留（JSON 输出要求）', () => {
    const text = String(body.messages[1].content.find((p: any) => p.type === 'text').text);
    expect(text).toContain(String(aiAny.AI_USER_PROMPT).slice(0, 12));
    const ruleLines = text.split('\n').filter((l: string) => /r-on-1\|/.test(l) || /r-on-2\|/.test(l));
    expect(ruleLines).toHaveLength(2);
    expect(text.length).toBeGreaterThan(String(aiAny.AI_USER_PROMPT).length + 20);
  });

  it('无规则（undefined / 空数组）时请求体仍合法，不出现规则行', () => {
    const noRules = ai.buildAiRequestBody('data:image/png;base64,BB', SETTINGS) as any;
    const emptyRules = ai.buildAiRequestBody('data:image/png;base64,BB', SETTINGS, []) as any;
    for (const b of [noRules, emptyRules]) {
      expect(b.model).toBe('deepseek-flash');
      expect(b.max_tokens).toBe(12288);
      const text = String(b.messages[1].content.find((p: any) => p.type === 'text').text);
      expect(text).toContain('json');
      expect(text).not.toMatch(/r-on-1\|/);
    }
  });

  it('detail：low 透传，缺省为 original', () => {
    const low = ai.buildAiRequestBody('data:image/jpeg;base64,AA', { ...SETTINGS, detail: 'low' }) as any;
    const def = ai.buildAiRequestBody('data:image/jpeg;base64,AA', { ...SETTINGS, detail: undefined as any }) as any;
    const part = (b: any) => b.messages[1].content.find((p: any) => p.type === 'image_url');
    expect(part(low).image_url.detail).toBe('low');
    expect(part(def).image_url.detail).toBe('original');
  });

  it('模型为空回退默认 deepseek-flash；旧别名在请求体中归一为 deepseek-flash', () => {
    const empty = ai.buildAiRequestBody('data:image/jpeg;base64,AA', { ...SETTINGS, model: '   ' }) as any;
    const alias = ai.buildAiRequestBody('data:image/jpeg;base64,AA', { ...SETTINGS, model: 'deepseek-v4.1-flash' }) as any;
    expect(empty.model).toBe('deepseek-flash');
    expect(alias.model).toBe('deepseek-flash');
  });

  it('自定义模型名保持原样', () => {
    const custom = ai.buildAiRequestBody('data:image/jpeg;base64,AA', { ...SETTINGS, model: 'deepseek-v4-pro' }) as any;
    expect(custom.model).toBe('deepseek-v4-pro');
  });
});

/* ============================== 2. 模型别名 =============================== */

describe('QA · normalizeAiModel 模型别名', () => {
  const normalize = (...args: any[]) => pick({ ...settingsAny, ...aiAny }, ['normalizeAiModel'], 'normalizeAiModel')(...args);

  for (const variant of [
    'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-1214',
    'DeepSeek-V4.1-Flash-1214',
    'DEEPSEEK-V4.1-FLASH',
    'deepseek-v4-flash',
    'deepseek-v4-flash-vision-exp',
    'deepseek_v4.1_flash',
    '  DeepSeek-V4.1-Flash  ',
    'deepseek-v4.1-flash-1214-preview', // 前缀变体（AI_MODEL_ALIAS_PREFIXES）
  ]) {
    it(`别名「${variant}」归一为 deepseek-flash`, () => {
      expect(normalize(variant)).toBe('deepseek-flash');
    });
  }

  it('deepseek-flash 保持；deepseek-v4-pro 与自定义名保持', () => {
    expect(normalize('deepseek-flash')).toBe('deepseek-flash');
    expect(normalize('deepseek-v4-pro')).toBe('deepseek-v4-pro');
    expect(normalize('my-custom-vision-model')).toBe('my-custom-vision-model');
  });

  it('空 / 空白 / 非字符串回退默认 deepseek-flash', () => {
    expect(normalize('')).toBe('deepseek-flash');
    expect(normalize('   ')).toBe('deepseek-flash');
    expect(normalize(undefined)).toBe('deepseek-flash');
    expect(normalize(null)).toBe('deepseek-flash');
    expect(normalize(123)).toBe('deepseek-flash');
  });
});

/* ==================== 3. parseAiExtraction：lines 证据 ==================== */

describe('QA · parseAiExtraction · lines', () => {
  it('解析标准响应：lines/note/readable 与 box 归一化像素', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify(aiPayload()), 1000, 1000);
    expect(parsed.readable).toBe('partial');
    expect(parsed.note).toBe('底部促销条');
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.quotes[0].text).toBe('全网最低价 限时特惠');
    expect(parsed.quotes[0].confidence).toBe(88);
    expect(parsed.quotes[0].stylized).toBe(false);
    expect(parsed.quotes[0].bbox).toEqual({ x: 100, y: 700, w: 800, h: 100 });
  });

  it('容忍 ```json 围栏与前后说明文字', () => {
    const content = '好的，结果如下：\n```json\n' + JSON.stringify(aiPayload()) + '\n```\n请查收';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.findings).toHaveLength(1);
  });

  it('行文本折叠空白、空文本跳过、超长截断到 500 字、最多 80 行', () => {
    const lines: any[] = [
      { text: '  第一行  文字  ', box: [0, 0, 100, 100], confidence: 80 },
      { text: '   ', box: [0, 0, 100, 100], confidence: 80 },
      { text: 'A'.repeat(600), box: [0, 0, 100, 100], confidence: 80 },
    ];
    for (let i = 0; i < 100; i += 1) lines.push({ text: `填充行${i}`, box: [0, 0, 100, 100], confidence: 70 });
    const parsed: any = ai.parseAiExtraction(JSON.stringify({ readable: 'partial', lines }), 1000, 1000);
    expect(parsed.quotes[0].text).toBe('第一行 文字');
    expect(parsed.quotes[1].text.length).toBe(500);
    expect(parsed.quotes.length).toBe(80);
  });

  it('置信度缺省 70、越界 clamp 到 0-100', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({
        readable: 'partial',
        lines: [
          { text: '缺省', box: [0, 0, 100, 100] },
          { text: '超界', box: [0, 0, 100, 100], confidence: 180 },
          { text: '负数', box: [0, 0, 100, 100], confidence: -20 },
        ],
      }),
      1000,
      1000,
    );
    expect(parsed.quotes[0].confidence).toBe(70);
    expect(parsed.quotes[1].confidence).toBe(100);
    expect(parsed.quotes[2].confidence).toBe(0);
  });

  it('异常 box：字符串 / 长度不对 / 含非数字 / 零面积 → 全 0 框（未定位）', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({
        readable: 'partial',
        lines: [
          { text: '字符串box', box: 'bad-box' },
          { text: '长度不对', box: [0, 0, 100] },
          { text: '含NaN', box: [0, 0, 'x', 100] },
          { text: '零面积', box: [100, 100, 100, 100] },
        ],
      }),
      1000,
      1000,
    );
    for (const q of parsed.quotes) expect(q.bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('box 反向坐标自动修正顺序，越界 clamp 到图内', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({
        readable: 'partial',
        lines: [
          { text: '反向', box: [500, 300, 100, 200] },
          { text: '越界', box: [-50, -50, 2000, 1500] },
        ],
      }),
      1000,
      1000,
    );
    expect(parsed.quotes[0].bbox).toEqual({ x: 100, y: 200, w: 400, h: 100 });
    expect(parsed.quotes[1].bbox).toEqual({ x: 0, y: 0, w: 1000, h: 1000 });
  });

  it('readable 非法时按行数推导（有行→partial，无行→unreadable）', () => {
    const withLines: any = ai.parseAiExtraction(JSON.stringify({ readable: 'weird', lines: [{ text: 'A', box: [0, 0, 10, 10] }] }), 100, 100);
    const noLines: any = ai.parseAiExtraction(JSON.stringify({ readable: 'weird', lines: [] }), 100, 100);
    expect(withLines.readable).toBe('partial');
    expect(noLines.readable).toBe('unreadable');
  });

  it('note 折叠空白并截断到 300 字', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify({ readable: 'clear', lines: [], note: '  a   b  ' + 'N'.repeat(400) }), 100, 100);
    expect(parsed.note.startsWith('a b N')).toBe(true);
    expect(parsed.note.length).toBe(300);
  });

  it('lines 非数组时视为空数组（不抛错）', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify({ readable: 'clear', lines: 'oops' }), 100, 100);
    expect(parsed.quotes).toEqual([]);
  });
});

/* ============= 4. parseAiExtraction：findings / overall / terms =========== */

describe('QA · parseAiExtraction · findings 与枚举归一', () => {
  it('标准 finding：中文字段归一为 code（riskLevel/riskType/conclusion），保留全部字段', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify(aiPayload()), 1000, 1000);
    expect(parsed.findings).toHaveLength(1);
    const f = parsed.findings[0];
    expect(f.quote).toBe('全网最低价');
    expect(f.issue).toBe('绝对化用语');
    expect(f.riskLevel).toBe('redline');
    expect(f.riskType).toBe('legal');
    expect(f.ruleIds).toEqual(['builtin-03']);
    expect(f.bbox).toEqual({ x: 100, y: 200, w: 400, h: 100 });
    expect(f.confidence).toBe(90);
    expect(f.reason).toContain('绝对化用语');
    expect(f.suggestion).toBe('改为「本店热销」');
    expect(f.pending).toEqual(['第三方销量数据']);
  });

  it('overall 归一：conclusion=risky、level=medium、summary 保留', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify(aiPayload()), 1000, 1000);
    expect(parsed.overall.conclusion).toBe('risky');
    expect(parsed.overall.level).toBe('medium');
    expect(parsed.overall.summary).toContain('存在一处中风险');
  });

  it('riskLevel 中文/英文/大小写都接受并归一为 code', () => {
    const cases: Array<[unknown, string]> = [
      ['红线', 'redline'],
      ['高', 'high'],
      ['中', 'medium'],
      ['低', 'low'],
      ['灰度', 'gray'],
      ['redline', 'redline'],
      ['HIGH', 'high'],
      ['Medium', 'medium'],
      ['gray', 'gray'],
      [' 灰度 ', 'gray'],
    ];
    for (const [raw, expected] of cases) {
      const parsed: any = ai.parseAiExtraction(
        JSON.stringify({ readable: 'partial', findings: [{ quote: 'x', riskLevel: raw, riskType: '法律强制要求' }] }),
        100,
        100,
      );
      expect(parsed.findings[0].riskLevel).toBe(expected);
    }
  });

  it('riskLevel 非法/缺失回退 medium', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'partial', findings: [{ quote: 'a', riskLevel: 'critical' }, { quote: 'b' }] }),
      100,
      100,
    );
    expect(parsed.findings[0].riskLevel).toBe('medium');
    expect(parsed.findings[1].riskLevel).toBe('medium');
  });

  it('riskType 中文/英文归一，非法/缺失回退 legal', () => {
    const cases: Array<[unknown, string]> = [
      ['法律强制要求', 'legal'],
      ['平台审核风险', 'platform'],
      ['商业建议', 'business'],
      ['platform', 'platform'],
      ['BUSINESS', 'business'],
      ['legal', 'legal'],
    ];
    for (const [raw, expected] of cases) {
      const parsed: any = ai.parseAiExtraction(
        JSON.stringify({ readable: 'partial', findings: [{ quote: 'x', riskLevel: '高', riskType: raw }] }),
        100,
        100,
      );
      expect(parsed.findings[0].riskType).toBe(expected);
    }
    const fallback: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'partial', findings: [{ quote: 'x', riskLevel: '高', riskType: '乱写' }, { quote: 'y', riskLevel: '高' }] }),
      100,
      100,
    );
    expect(fallback.findings[0].riskType).toBe('legal');
    expect(fallback.findings[1].riskType).toBe('legal');
  });

  it('conclusion 中文/英文归一：合规/有风险/红线必改', () => {
    const cases: Array<[unknown, string]> = [
      ['合规', 'compliant'],
      ['有风险', 'risky'],
      ['红线必改', 'redline'],
      ['compliant', 'compliant'],
      ['RISKY', 'risky'],
      ['redline', 'redline'],
    ];
    for (const [raw, expected] of cases) {
      const parsed: any = ai.parseAiExtraction(
        JSON.stringify({ readable: 'clear', overall: { conclusion: raw, level: '无', summary: 's' }, findings: [], lines: [] }),
        100,
        100,
      );
      expect(parsed.overall.conclusion).toBe(expected);
    }
  });

  it('overall 缺失或 conclusion 非法时按 findings 推导（红线→redline / 高→risky / 仅灰度→compliant / 无→compliant）', () => {
    const mk = (findings: any[], overall?: any) =>
      ai.parseAiExtraction(JSON.stringify({ readable: 'partial', overall, findings, lines: [] }), 100, 100) as any;

    expect(mk([{ quote: 'a', riskLevel: '红线', riskType: '法律强制要求' }]).overall.conclusion).toBe('redline');
    expect(mk([{ quote: 'a', riskLevel: '高', riskType: '法律强制要求' }]).overall.conclusion).toBe('risky');
    expect(mk([{ quote: 'a', riskLevel: '低', riskType: '平台审核风险' }]).overall.conclusion).toBe('risky');
    expect(mk([{ quote: 'a', riskLevel: '灰度', riskType: '商业建议' }]).overall.conclusion).toBe('compliant');
    expect(mk([]).overall.conclusion).toBe('compliant');
    expect(mk([{ quote: 'a', riskLevel: '高', riskType: 'legal' }], { conclusion: '乱写', level: '无', summary: '' }).overall.conclusion).toBe('risky');
  });

  it('overall 缺失时 level 也按 findings 推导；level 非法回退推导值', () => {
    const mk = (findings: any[], overall?: any) =>
      ai.parseAiExtraction(JSON.stringify({ readable: 'partial', overall, findings, lines: [] }), 100, 100) as any;
    expect(mk([{ quote: 'a', riskLevel: '红线', riskType: 'legal' }]).overall.level).toBe('redline');
    expect(mk([{ quote: 'a', riskLevel: '中', riskType: 'legal' }]).overall.level).toBe('medium');
    expect(mk([{ quote: 'a', riskLevel: '灰度', riskType: 'business' }]).overall.level).toBe('none');
    expect(mk([]).overall.level).toBe('none');
    expect(mk([{ quote: 'a', riskLevel: '低', riskType: 'legal' }], { conclusion: '有风险', level: '乱写', summary: '' }).overall.level).toBe('low');
  });

  it('旧 mock（无 overall / 无 findings）兼容：推导 compliant + 空 findings + 空 pending/terms', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'clear', lines: [{ text: '纯棉T恤', box: [0, 0, 100, 100], confidence: 90 }] }),
      100,
      100,
    );
    expect(parsed.overall.conclusion).toBe('compliant');
    expect(parsed.overall.level).toBe('none');
    expect(parsed.findings).toEqual([]);
    expect(parsed.pending).toEqual([]);
    expect(parsed.terms).toEqual([]);
    expect(parsed.quotes).toHaveLength(1);
  });

  it('findings 清洗：quote 去空白截 300、空 quote 跳过、issue 截 60、reason/suggestion 截 300', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({
        readable: 'partial',
        findings: [
          { quote: '  全网最低价  ', issue: 'I'.repeat(100), riskLevel: '高', riskType: 'legal', reason: 'R'.repeat(400), suggestion: 'S'.repeat(400) },
          { quote: '   ', riskLevel: '高' },
          { quote: '第二处', issue: '', riskLevel: '中' },
        ],
        lines: [],
      }),
      100,
      100,
    );
    expect(parsed.findings).toHaveLength(2);
    expect(parsed.findings[0].quote).toBe('全网最低价');
    expect(parsed.findings[0].issue.length).toBe(60);
    expect(parsed.findings[0].reason.length).toBe(300);
    expect(parsed.findings[0].suggestion.length).toBe(300);
    expect(parsed.findings[1].quote).toBe('第二处');
  });

  it('findings 清洗：ruleIds 仅保留字符串、去重、最多 10 个', () => {
    const raw = ['builtin-01', 'builtin-01', 123, null, '', 'builtin-02', 'builtin-03', 'builtin-04', 'builtin-05', 'builtin-06', 'builtin-07', 'builtin-08', 'builtin-09', 'builtin-10', 'builtin-11'];
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'partial', findings: [{ quote: 'x', riskLevel: '高', ruleIds: raw }], lines: [] }),
      100,
      100,
    );
    const ids = parsed.findings[0].ruleIds;
    expect(ids.length).toBeLessThanOrEqual(10);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('builtin-01');
    expect(ids).toContain('builtin-02');
    expect(ids.every((id: unknown) => typeof id === 'string' && id.length > 0)).toBe(true);
  });

  it('findings 清洗：confidence 缺省 75、越界 clamp 0-100；pending 最多 8 条且每条截 120', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({
        readable: 'partial',
        findings: [
          { quote: 'a', riskLevel: '高', confidence: 180, pending: Array.from({ length: 12 }, (_, i) => `P${i}`.repeat(80)) },
          { quote: 'b', riskLevel: '高' },
          { quote: 'c', riskLevel: '高', confidence: -5 },
        ],
        lines: [],
      }),
      100,
      100,
    );
    expect(parsed.findings[0].confidence).toBe(100);
    expect(parsed.findings[1].confidence).toBe(75);
    expect(parsed.findings[2].confidence).toBe(0);
    expect(parsed.findings[0].pending.length).toBe(8);
    expect(parsed.findings[0].pending.every((p: string) => p.length <= 120)).toBe(true);
  });

  it('findings 上限 20 条；terms 上限 8 条；pending 顶层最多 8 条且每条截 120', () => {
    const manyFindings = Array.from({ length: 26 }, (_, i) => ({ quote: `q${i}`, riskLevel: '中', riskType: 'legal' }));
    const manyTerms = Array.from({ length: 12 }, (_, i) => ({ term: `T${i}`, explanation: `E${i}` }));
    const manyPending = Array.from({ length: 12 }, (_, i) => `材料${i}`.repeat(60));
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'partial', findings: manyFindings, terms: manyTerms, pending: manyPending, lines: [] }),
      100,
      100,
    );
    expect(parsed.findings).toHaveLength(20);
    expect(parsed.terms).toHaveLength(8);
    expect(parsed.terms[0]).toEqual({ term: 'T0', explanation: 'E0' });
    expect(parsed.pending).toHaveLength(8);
    expect(parsed.pending.every((p: string) => p.length <= 120)).toBe(true);
  });

  it('terms 非数组 / 项缺字段时安全处理', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify({ readable: 'clear', terms: 'oops', findings: [], lines: [] }), 100, 100);
    expect(parsed.terms).toEqual([]);
    const parsed2: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'clear', terms: [{ term: 'AVS' }, null, { explanation: '只有解释' }, { term: '3C', explanation: '强制认证' }], findings: [], lines: [] }),
      100,
      100,
    );
    expect(parsed2.terms.every((t: any) => typeof t.term === 'string' && typeof t.explanation === 'string')).toBe(true);
    // 缺 explanation / null 的项被丢弃，只保留完整项
    expect(parsed2.terms).toEqual([{ term: '3C', explanation: '强制认证' }]);
  });

  it('finding 的 box 归一化到像素；非法 box → 全 0 框', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({
        readable: 'partial',
        findings: [
          { quote: 'a', riskLevel: '高', box: [0, 0, 1000, 1000] },
          { quote: 'b', riskLevel: '高', box: 'bad' },
        ],
        lines: [],
      }),
      800,
      600,
    );
    expect(parsed.findings[0].bbox).toEqual({ x: 0, y: 0, w: 800, h: 600 });
    expect(parsed.findings[1].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('finding 的 pending 非法（字符串 / 非数组）时安全为空数组', () => {
    const parsed: any = ai.parseAiExtraction(
      JSON.stringify({ readable: 'partial', findings: [{ quote: 'a', riskLevel: '高', pending: '字符串' }], lines: [] }),
      100,
      100,
    );
    expect(Array.isArray(parsed.findings[0].pending)).toBe(true);
    expect(parsed.findings[0].pending).toEqual([]);
  });

  it('RULE_CATEGORIES 仍为 14 类（回归保护）', () => {
    expect(RULE_CATEGORIES).toHaveLength(14);
    expect(RULE_CATEGORIES).toContain('极限夸大');
    expect(RULE_CATEGORIES).toContain('联系方式');
  });
});

/* ========================= 5. 截断 JSON 兜底解析 ========================= */

describe('QA · parseAiExtraction · 截断 JSON 兜底', () => {
  it('lines 数组被截断时捞出已闭合对象并标 truncated', () => {
    const content = '{"readable":"clear","lines":[{"text":"第一行","box":[0,0,100,100],"confidence":80},{"text":"第二行","box":[0,100,100,200],"confidence":70},{"text":"第三';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.quotes).toHaveLength(2);
    expect(parsed.quotes[0].text).toBe('第一行');
    expect(parsed.quotes[1].text).toBe('第二行');
  });

  it('findings 数组被截断时捞出已闭合对象并标 truncated', () => {
    const content =
      '{"readable":"partial","findings":[{"quote":"全网最低价","issue":"绝对化用语","riskLevel":"红线","riskType":"法律强制要求","ruleIds":["builtin-03"],"box":[0,0,100,100],"confidence":90,"reason":"r","suggestion":"s"},{"quote":"第一';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0].riskLevel).toBe('redline');
    expect(parsed.findings[0].quote).toBe('全网最低价');
  });

  it('字符串内花括号不干扰扫描', () => {
    const content = '{"lines":[{"text":"a}b{c","box":[0,0,10,10]},{"text":"第二","box":[0,0,10,10]},{"text":"截';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.quotes).toHaveLength(2);
    expect(parsed.quotes[0].text).toBe('a}b{c');
  });

  it('字符串内转义引号不干扰扫描', () => {
    const content = '{"lines":[{"text":"say \\"hi\\" {x}","box":[0,0,10,10]},{"text":"截';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.quotes[0].text).toBe('say "hi" {x}');
  });

  it('lines 与 findings 同时被截断时两者都捞出', () => {
    const content =
      '{"overall":{"conclusion":"有风险","level":"中","summary":"s"},"findings":[{"quote":"全网最低价","riskLevel":"红线","riskType":"legal","confidence":90},{"quote":"截' +
      '],"lines":[{"text":"第一行","box":[0,0,10,10]},{"text":"截';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.findings.length).toBeGreaterThanOrEqual(1);
    expect(parsed.quotes.length).toBeGreaterThanOrEqual(1);
  });

  it('只有 lines 被截断、findings 完整时：保留 findings 且 truncated', () => {
    const content =
      '{"readable":"partial","findings":[{"quote":"全网最低价","riskLevel":"红线","riskType":"legal"}],"lines":[{"text":"A","box":[0,0,10,10]},{"text":"截';
    const parsed: any = ai.parseAiExtraction(content, 1000, 1000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.quotes).toHaveLength(1);
  });

  it('捞不到任何完整对象时抛出「AI 返回内容无法解析为 JSON」', () => {
    for (const bad of ['', '   ', 'not json', '{"readable":"clear","lines":[{"text":"A"', '{"findings":[{"quote":"x"']) {
      expect(() => ai.parseAiExtraction(bad, 100, 100)).toThrow('AI 返回内容无法解析为 JSON');
    }
  });

  it('完整合法 JSON 不标 truncated', () => {
    const parsed: any = ai.parseAiExtraction(JSON.stringify(aiPayload()), 1000, 1000);
    expect(parsed.truncated === true).toBe(false);
  });

  it('截断兜底时 readable 仍合法（有行→clear/partial）', () => {
    const content = '{"readable":"clear","lines":[{"text":"A","box":[0,0,10,10]},{"text":"截';
    const parsed: any = ai.parseAiExtraction(content, 100, 100);
    expect(['clear', 'partial']).toContain(parsed.readable);
    expect(parsed.quotes).toHaveLength(1);
  });
});

/* ========================= 6. extractAiContent 契约 ======================= */

describe('QA · extractAiContent', () => {
  const msg = (over: Record<string, any>) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', ...over } }] });

  it('正常返回 message.content 字符串', () => {
    const content = JSON.stringify(SIMPLE_OK);
    expect(ai.extractAiContent(msg({ content }))).toBe(content);
  });

  it('content 为分段数组时拼接 text 部分', () => {
    const out = ai.extractAiContent(msg({ content: [{ type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }] }));
    expect(out).toBe('{"a":1}');
  });

  it('content 为空时从 reasoning_content 截取 JSON', () => {
    const json = JSON.stringify(SIMPLE_OK);
    const out = ai.extractAiContent(msg({ content: '', reasoning_content: `思考过程…\n${json}\n结束。` }));
    expect(out).toContain('"readable"');
    expect(() => JSON.parse(out)).not.toThrow();
    expect(JSON.parse(out).overall.conclusion).toBe('合规');
  });

  it('finish_reason=length 且无内容 → 截断错误（code=truncated）', async () => {
    const err = await capture(() => ai.extractAiContent({ choices: [{ finish_reason: 'length', message: { content: '' } }] }));
    expectAiRequestError(err, 'truncated');
  });

  it('content_filter → 拒答错误（code=filtered）', async () => {
    const err = await capture(() => ai.extractAiContent({ choices: [{ finish_reason: 'content_filter', message: {} }] }));
    expectAiRequestError(err, 'filtered');
    expect(err.message).toMatch(/content_filter|拒绝/);
  });

  it('payload.error.message → 中文错误并保留原文摘要', async () => {
    const err = await capture(() => ai.extractAiContent({ error: { message: 'Invalid request' } }));
    expect(err.message).toContain('Invalid request');
  });

  it('空响应（无 choices / 空对象）→ 空内容错误（code=empty）', async () => {
    const err = await capture(() => ai.extractAiContent({}));
    expectAiRequestError(err, 'empty');
    expect(err.message).toContain('为空');
  });

  it('reasoning_content 无花括号（纯文本思考）→ 视为空内容错误', async () => {
    const err = await capture(() => ai.extractAiContent(msg({ content: '   ', reasoning_content: '只有思考没有 JSON' })));
    expectAiRequestError(err, 'empty');
  });
});

/* ============================ 7. HTTP 错误映射 =========================== */

describe('QA · mapAiHttpError 与 400 模型提示', () => {
  it('401/402/429/500 保持既有中文映射', () => {
    expect(ai.mapAiHttpError(401, '')).toContain('鉴权失败（401）');
    expect(ai.mapAiHttpError(402, '')).toContain('余额不足（402）');
    expect(ai.mapAiHttpError(429, '')).toContain('限流（429）');
    expect(ai.mapAiHttpError(500, '')).toContain('暂时不可用（500）');
  });

  it('400 且错误体含 model / 模型 / not exist / 不存在 → 提示「请使用 deepseek-flash」', () => {
    for (const body of [
      JSON.stringify({ error: { message: 'Model Not Exist' } }),
      JSON.stringify({ error: { message: 'model deepseek-v4.1-flash not found' } }),
      JSON.stringify({ error: { message: '模型不存在' } }),
      JSON.stringify({ error: { message: '该模型暂不支持' } }),
    ]) {
      const text = ai.mapAiHttpError(400, body);
      expect(text).toContain('请使用 deepseek-flash');
    }
  });

  it('400 其他参数错误保留原始说明，不误报模型提示', () => {
    const text = ai.mapAiHttpError(400, JSON.stringify({ error: { message: 'thinking is not supported' } }));
    expect(text).toContain('400');
    expect(text).toContain('thinking is not supported');
    expect(text).not.toContain('请使用 deepseek-flash');
  });
});

/* ========================== 8. requestAiVision =========================== */

describe('QA · requestAiVision（错误码与超时）', () => {
  const dataUrl = 'data:image/jpeg;base64,AAAA';

  it('发送 POST /chat/completions，带 Bearer 与 thinking disabled 请求体', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk(SIMPLE_OK)]);
    const out = await ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl });
    expect(out).toContain('readable');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.deepseek.com/chat/completions');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers.Authorization).toBe('Bearer sk-qa');
    expect(calls[0].body.thinking).toEqual({ type: 'disabled' });
    expect(calls[0].body.max_tokens).toBe(12288);
  });

  it('401 → AiRequestError(auth)', async () => {
    const { fetchImpl } = mockFetch([httpError(401, 'Authentication Fails')]);
    expectAiRequestError(await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl })), 'auth');
  });

  it('402 → AiRequestError(balance)', async () => {
    const { fetchImpl } = mockFetch([httpError(402, 'Insufficient Balance')]);
    expectAiRequestError(await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl })), 'balance');
  });

  it('429 → AiRequestError(rate-limit)', async () => {
    const { fetchImpl } = mockFetch([httpError(429, 'rate limit')]);
    expectAiRequestError(await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl })), 'rate-limit');
  });

  it('500 → AiRequestError(server)', async () => {
    const { fetchImpl } = mockFetch([httpError(500, 'boom')]);
    const err = await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl }));
    expectAiRequestError(err, 'server');
    expect(err.message).toContain('暂时不可用（500）');
  });

  it('400 模型错误 → AiRequestError(bad-request) 且消息含「请使用 deepseek-flash」', async () => {
    const { fetchImpl } = mockFetch([httpError(400, 'Model Not Exist')]);
    const err = await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl }));
    expectAiRequestError(err, 'bad-request');
    expect(err.message).toContain('请使用 deepseek-flash');
  });

  it('网络异常 → AiRequestError(network)', async () => {
    const { fetchImpl } = mockFetch([{ throwError: new TypeError('Failed to fetch') }]);
    const err = await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl }));
    expectAiRequestError(err, 'network');
    expect(err.message).toContain('无法连接 AI 服务');
  });

  it('响应体非 JSON → AiRequestError(parse)', async () => {
    const { fetchImpl } = mockFetch([{ text: '<html>bad gateway</html>' }]);
    const err = await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl }));
    expectAiRequestError(err, 'parse');
  });

  it('超时 → AiRequestError(timeout)', async () => {
    const fetchImpl = (_url: string, init: any): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    const err = await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl, timeoutMs: 30 }));
    expectAiRequestError(err, 'timeout');
    expect(err.message).toMatch(/超时/);
  });

  it('外部 signal 已 abort → AiCancelledError 且不发请求', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk(SIMPLE_OK)]);
    const controller = new AbortController();
    controller.abort();
    const err = await capture(() => ai.requestAiVision(dataUrl, SETTINGS, { fetchImpl, signal: controller.signal }));
    expect(ai.isAiCancelledError(err)).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

/* ==================== 9. requestAiExtraction 重试矩阵 ==================== */

describe('QA · requestAiExtraction 重试 / 兼容重试 / 取消', () => {
  const dataUrl = 'data:image/jpeg;base64,AAAA';
  const RULES = cloneBuiltinRules();
  const opts = (fetchImpl: any, extra: Record<string, any> = {}) => ({ fetchImpl, retryDelayMs: 2, timeoutMs: 2000, ...extra });

  it('500 → 200：自动重试一次，attempts=2，成功返回解析结果', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(500), chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    const { parsed, attempts } = readExtraction(res);
    expect(calls).toHaveLength(2);
    expect(attempts).toBe(2);
    expect(parsed.overall.conclusion).toBe('compliant');
  });

  it('首次 content 为空 → 第二次正常：重试成功 attempts=2', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk(''), chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    expect(calls).toHaveLength(2);
    expect(readExtraction(res).attempts).toBe(2);
    expect(readExtraction(res).parsed.overall.conclusion).toBe('compliant');
  });

  it('首次返回非法 JSON（不可兜底）→ 重试成功 attempts=2', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk('not json at all'), chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    expect(calls).toHaveLength(2);
    expect(readExtraction(res).attempts).toBe(2);
  });

  it('首次截断 JSON（可兜底）→ 不重试，attempts=1 且 truncated=true', async () => {
    const truncated = '{"readable":"clear","lines":[{"text":"A","box":[0,0,10,10]},{"text":"截';
    const { fetchImpl, calls } = mockFetch([chatOk(truncated)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    const { parsed, attempts } = readExtraction(res);
    expect(calls).toHaveLength(1);
    expect(attempts).toBe(1);
    expect(parsed.truncated).toBe(true);
    expect(parsed.quotes).toHaveLength(1);
  });

  it('400 → 兼容重试一次：第二次请求体去掉 thinking 与 response_format，其余不变', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(400, 'unknown parameter: thinking'), chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    expect(calls).toHaveLength(2);
    expect(readExtraction(res).attempts).toBe(2);

    const first = calls[0].body;
    const second = calls[1].body;
    expect(first.thinking).toEqual({ type: 'disabled' });
    expect(first.response_format).toEqual({ type: 'json_object' });
    expect('thinking' in second).toBe(false);
    expect('response_format' in second).toBe(false);
    expect(second.model).toBe(first.model);
    expect(second.temperature).toBe(first.temperature);
    expect(second.max_tokens).toBe(first.max_tokens);
    expect(second.messages).toEqual(first.messages);
  });

  it('401 → 不重试，AiRequestError(auth)', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(401)]);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl)));
    expect(calls).toHaveLength(1);
    expectAiRequestError(err, 'auth');
  });

  it('402 → 不重试，AiRequestError(balance)', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(402)]);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl)));
    expect(calls).toHaveLength(1);
    expectAiRequestError(err, 'balance');
  });

  it('content_filter → 不重试，AiRequestError(filtered)', async () => {
    const { fetchImpl, calls } = mockFetch([{ body: { choices: [{ finish_reason: 'content_filter', message: {} }] } }]);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl)));
    expect(calls).toHaveLength(1);
    expectAiRequestError(err, 'filtered');
  });

  it('429 连续两次 → 重试后仍失败，AiRequestError(rate-limit)，共 2 次请求', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(429), httpError(429)]);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl)));
    expect(calls).toHaveLength(2);
    expectAiRequestError(err, 'rate-limit');
  });

  it('500 连续两次 → 2 次请求后抛 server 错误', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(500), httpError(500)]);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl)));
    expect(calls).toHaveLength(2);
    expectAiRequestError(err, 'server');
  });

  it('网络异常 → 重试一次，attempts=2 成功', async () => {
    const { fetchImpl, calls } = mockFetch([{ throwError: new TypeError('Failed to fetch') }, chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    expect(calls).toHaveLength(2);
    expect(readExtraction(res).attempts).toBe(2);
  });

  it('超时 → 重试一次（timeout 可重试），最终抛 timeout', async () => {
    let count = 0;
    const fetchImpl = (_url: string, init: any): Promise<Response> => {
      count += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    };
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl, { timeoutMs: 25, retryDelayMs: 2 })));
    expect(count).toBe(2);
    expectAiRequestError(err, 'timeout');
  });

  it('400 兼容重试后仍 400 → 2 次请求后抛 bad-request，第二次无 thinking/response_format', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(400, 'bad param'), httpError(400, 'bad param')]);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl)));
    expect(calls).toHaveLength(2);
    expect('thinking' in calls[1].body).toBe(false);
    expect('response_format' in calls[1].body).toBe(false);
    expectAiRequestError(err, 'bad-request');
  });

  it('外部 abort 预置 → AiCancelledError，0 次请求', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk(SIMPLE_OK)]);
    const controller = new AbortController();
    controller.abort();
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl, { signal: controller.signal })));
    expect(ai.isAiCancelledError(err)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('重试等待期间外部 abort → AiCancelledError，不再发第二次请求', async () => {
    const { fetchImpl, calls } = mockFetch([httpError(500), chatOk(SIMPLE_OK)]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const err = await capture(() => requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl, { signal: controller.signal, retryDelayMs: 400 })));
    expect(ai.isAiCancelledError(err)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('请求体包含规则库块（启用规则）与系统提示词关键内容', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk(SIMPLE_OK)]);
    await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    const body = calls[0].body;
    expect(String(body.messages[0].content)).toContain('合规审核顾问');
    const userText = String(body.messages[1].content.find((p: any) => p.type === 'text').text);
    expect(userText).toContain('builtin-03');
    expect(userText).toContain('全网最*');
    expect(userText).toContain('仅作判断依据');
  });

  it('未传规则（undefined）时请求体仍合法', async () => {
    const { fetchImpl, calls } = mockFetch([chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, undefined, opts(fetchImpl));
    expect(calls).toHaveLength(1);
    expect(readExtraction(res).parsed.overall.conclusion).toBe('compliant');
  });

  it('首次成功时 attempts=1', async () => {
    const { fetchImpl } = mockFetch([chatOk(SIMPLE_OK)]);
    const res: any = await requestAiExtraction(dataUrl, SETTINGS, RULES, opts(fetchImpl));
    expect(readExtraction(res).attempts).toBe(1);
  });
});

/* ========================== 10. matchAiFindings ========================== */

describe('QA · matchAiFindings（含灰度不生成命中）', () => {
  const rules = cloneBuiltinRules();
  const W = 800;
  const H = 800;

  it('灰度 finding 不生成 MatchHit（仅灰度时返回空数组）', () => {
    const hits = matchAiFindings([makeFinding({ riskLevel: 'gray', ruleIds: [] })], rules, W, H);
    expect(hits).toEqual([]);
  });

  it('混合 findings：只为 红线/高/中/低 生成命中，灰度被过滤', () => {
    const findings = [
      makeFinding({ riskLevel: 'redline', quote: '全网最低价' }),
      makeFinding({ riskLevel: 'gray', quote: '高端品质', ruleIds: [] }),
      makeFinding({ riskLevel: 'low', quote: '顶级', ruleIds: ['builtin-06'] }),
    ];
    const hits = matchAiFindings(findings, rules, W, H);
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.origin === 'ai-direct')).toBe(true);
  });

  it('有效 ruleId：命中带 origin ai-direct / certainty fuzzy / similarity 0.8 / aiReason / context', () => {
    const hits = matchAiFindings([makeFinding({ riskLevel: 'redline', ruleIds: ['builtin-03'], confidence: 90, reason: '绝对化用语' })], rules, W, H);
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit.origin).toBe('ai-direct');
    expect(hit.certainty).toBe('fuzzy');
    expect(hit.similarity).toBe(0.8);
    expect(hit.ruleId).toBe('builtin-03');
    expect(hit.ruleIds).toContain('builtin-03');
    expect(hit.term).toBe('全网最*');
    expect(hit.aiReason).toBe('绝对化用语');
    expect(hit.matchedText).toBe('全网最低价');
    expect(String(hit.context)).toContain('AI 直接识别');
    expect(hit.avgConfidence).toBe(90);
    expect(hit.lowConfidence).toBe(false);
    expect(hit.start).toBe(-1);
    expect(hit.end).toBe(-1);
    expect(hit.wordIndexes).toEqual([]);
  });

  it('命中携带 aiRiskLevel / aiRiskType / aiIssue / aiSuggestion / aiPending', () => {
    const hits = matchAiFindings(
      [
        makeFinding({
          riskLevel: 'high',
          riskType: 'platform',
          issue: '功效承诺',
          ruleIds: ['builtin-03'],
          suggestion: '改为「本店热销」',
          pending: ['检测报告', '授权书'],
        }),
      ],
      rules,
      W,
      H,
    );
    const hit = hits[0];
    expect(hit.aiRiskLevel).toBe('high');
    expect(hit.aiRiskType).toBe('platform');
    expect(hit.aiIssue).toBe('功效承诺');
    expect(hit.aiSuggestion).toBe('改为「本店热销」');
    expect(hit.aiPending).toEqual(['检测报告', '授权书']);
  });

  it('severity 由 riskLevel 映射：红线/高→high、中→medium、低→low（覆盖规则自身级别）', () => {
    const lowRule = makeRule({ id: 'qa-low', term: '低级别词', severity: 'low', mode: 'word', category: '促销合规' });
    const cases: Array<[any, string]> = [
      ['redline', 'high'],
      ['high', 'high'],
      ['medium', 'medium'],
      ['low', 'low'],
    ];
    for (const [level, expected] of cases) {
      const hits = matchAiFindings([makeFinding({ riskLevel: level, ruleIds: ['qa-low'], quote: '低级别词' })], [lowRule], W, H);
      expect(hits).toHaveLength(1);
      expect(hits[0].severity).toBe(expected);
      expect(hits[0].aiRiskLevel).toBe(level);
    }
  });

  it('虚拟规则：ruleId=ai-direct、term=AI 语义识别、category=issue、severity 按 riskLevel', () => {
    const hits = matchAiFindings(
      [makeFinding({ ruleIds: ['ghost-rule'], quote: '这是一段无法被本地规则匹配的描述', issue: '站内外导流', riskLevel: 'medium' })],
      rules,
      W,
      H,
    );
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit.ruleId).toBe('ai-direct');
    expect(hit.term).toBe('AI 语义识别');
    expect(hit.category).toBe('站内外导流');
    expect(hit.severity).toBe('medium');
    expect(hit.mode).toBe('word');
    expect(hit.origin).toBe('ai-direct');
    expect(hit.certainty).toBe('fuzzy');
    expect(hit.rules).toHaveLength(1);
    expect(hit.rules[0].ruleId).toBe('ai-direct');
  });

  it('ruleId 指向已禁用规则 → 回退本地 matchOcr(quote) 映射到启用规则', () => {
    const localRules = [
      makeRule({ id: 'qa-off', term: '全网最*', mode: 'phrase', enabled: false }),
      makeRule({ id: 'qa-on', term: '限时特惠', mode: 'word', enabled: true, severity: 'medium', category: '促销合规' }),
    ];
    const hits = matchAiFindings([makeFinding({ ruleIds: ['qa-off'], quote: '限时特惠', riskLevel: 'high' })], localRules, W, H);
    expect(hits).toHaveLength(1);
    expect(hits[0].ruleId).toBe('qa-on');
    expect(hits[0].term).toBe('限时特惠');
    expect(hits[0].origin).toBe('ai-direct');
    expect(hits[0].severity).toBe('high');
  });

  it('ruleId 不存在 → 回退本地匹配；本地也无命中 → 虚拟规则', () => {
    const localRules = [makeRule({ id: 'qa-on', term: '限时特惠', mode: 'word', enabled: true })];
    const mapped = matchAiFindings([makeFinding({ ruleIds: ['ghost'], quote: '限时特惠', riskLevel: 'high' })], localRules, W, H);
    expect(mapped[0].ruleId).toBe('qa-on');
    const virtual = matchAiFindings([makeFinding({ ruleIds: ['ghost'], quote: '毫无匹配的句子', riskLevel: 'high' })], localRules, W, H);
    expect(virtual[0].ruleId).toBe('ai-direct');
  });

  it('多 ruleIds：主规则取最高严重级别，ruleIds/rules 保留全部已解析规则', () => {
    const localRules = [
      makeRule({ id: 'qa-low', term: '低词', severity: 'low', mode: 'word' }),
      makeRule({ id: 'qa-high', term: '高词', severity: 'high', mode: 'word' }),
    ];
    for (const order of [
      ['qa-low', 'qa-high'],
      ['qa-high', 'qa-low'],
    ]) {
      const hits = matchAiFindings([makeFinding({ ruleIds: order, quote: '高词 低词', riskLevel: 'low' })], localRules, W, H);
      expect(hits).toHaveLength(1);
      expect(hits[0].ruleId).toBe('qa-high');
      expect([...hits[0].ruleIds].sort()).toEqual(['qa-high', 'qa-low']);
      expect(hits[0].rules).toHaveLength(2);
    }
  });

  it('box 透传为像素框；零面积 box → 全 0 框', () => {
    const ok = matchAiFindings([makeFinding({ bbox: BBOX(10, 20, 100, 30) })], rules, W, H);
    expect(ok[0].bbox).toEqual({ x: 10, y: 20, w: 100, h: 30 });
    const bad = matchAiFindings([makeFinding({ bbox: { x: 0, y: 0, w: 0, h: 0 } })], rules, W, H);
    expect(bad[0].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('lowConfidence：confidence < 55 为 true，=55 为 false', () => {
    const low = matchAiFindings([makeFinding({ confidence: 54 })], rules, W, H);
    const edge = matchAiFindings([makeFinding({ confidence: 55 })], rules, W, H);
    expect(low[0].lowConfidence).toBe(true);
    expect(edge[0].lowConfidence).toBe(false);
    expect(low[0].avgConfidence).toBe(54);
  });

  it('空 findings / 非数组 → 空数组', () => {
    expect(matchAiFindings([], rules, W, H)).toEqual([]);
    expect(matchAiFindings(undefined as any, rules, W, H)).toEqual([]);
  });

  it('多条 findings 产出多条命中，且互不合并（合并由 mergeAiResults 负责）', () => {
    const hits = matchAiFindings(
      [
        makeFinding({ quote: '全网最低价', ruleIds: ['builtin-03'], riskLevel: 'redline' }),
        makeFinding({ quote: '顶级', ruleIds: ['builtin-06'], riskLevel: 'high' }),
        makeFinding({ quote: '国家级', ruleIds: ['builtin-07'], riskLevel: 'medium' }),
      ],
      rules,
      W,
      H,
    );
    expect(hits).toHaveLength(3);
    expect(hits.every((h) => h.origin === 'ai-direct' && h.certainty === 'fuzzy')).toBe(true);
  });

  it('虚拟规则 mode 为 word（用于命中卡片与导出匹配方式）', () => {
    const hits = matchAiFindings([makeFinding({ ruleIds: [], quote: '纯视觉：使用了国旗图案', issue: '其他', riskLevel: 'high' })], rules, W, H);
    expect(hits[0].ruleId).toBe('ai-direct');
    expect(hits[0].mode).toBe('word');
  });
});

/* ================= 11. mergeHits 与 mergeAiResults 合并规则 =============== */

describe('QA · mergeHits（保留 direct origin）', () => {
  it('incoming 中已有 ai-direct 的命中保持 ai-direct，未标记的强制为 ai', () => {
    const direct = makeHit({ id: 'x1', origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const plain = makeHit({ id: 'x2', origin: undefined, certainty: 'fuzzy', similarity: 0.8 });
    const merged = ai.mergeHits([], [direct, plain]);
    expect(merged).toHaveLength(2);
    expect(merged[0].origin).toBe('ai-direct');
    expect(merged[1].origin).toBe('ai');
    expect(merged.map((h) => h.id)).toEqual(['hit-1', 'hit-2']);
  });

  it('ai 转写命中与 OCR 命中同规则同文本同处 → 去重（保持既有行为）', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(100, 100, 200, 80) });
    const aiHit = makeHit({ id: 'a1', ruleId: 'qa-r1', bbox: BBOX(105, 102, 200, 80), origin: 'ai', certainty: 'fuzzy', similarity: 0.8 });
    const merged = ai.mergeHits([ocr], [aiHit]);
    expect(merged).toHaveLength(1);
    expect(merged[0].origin).toBeUndefined();
    expect(merged[0].id).toBe('hit-1');
  });
});

describe('QA · mergeAiResults（direct 去重/补全、riskLevel 取高档）', () => {
  it('direct 与 OCR 命中共享 ruleId 且同处 → 不新增，合并 ruleIds/rules 并补 ai* 字段，不改变 origin/certainty/definite', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', ruleIds: ['qa-r1'], bbox: BBOX(100, 100, 200, 80) });
    const direct = makeHit({
      id: 'd1',
      ruleId: 'qa-r1',
      ruleIds: ['qa-r1'],
      bbox: BBOX(110, 110, 200, 80),
      origin: 'ai-direct',
      certainty: 'fuzzy',
      similarity: 0.8,
      aiReason: 'AI 认为属于绝对化用语',
      aiRiskLevel: 'medium',
      aiRiskType: 'legal',
      aiIssue: '绝对化用语',
      aiSuggestion: '改为本店热销',
      aiPending: ['销量数据'],
    });
    const merged = mergeAiResults([ocr], [], [direct]);
    expect(merged).toHaveLength(1);
    const hit = merged[0];
    expect(hit.origin).toBeUndefined();
    expect(hit.certainty).toBe('exact');
    expect(audit.hitIsDefinite(hit)).toBe(true);
    expect(hit.aiReason).toBe('AI 认为属于绝对化用语');
    expect(hit.aiSuggestion).toBe('改为本店热销');
    expect(hit.aiRiskLevel).toBe('medium');
    expect(hit.aiPending).toEqual(['销量数据']);
    expect(hit.ruleIds).toContain('qa-r1');
    expect(hit.id).toBe('hit-1');
  });

  it('direct 与 OCR 命中共享 ruleId 但位置明显不同 → 保留为另一处 ai-direct 命中', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(10, 10, 100, 40) });
    const direct = makeHit({ id: 'd1', ruleId: 'qa-r1', bbox: BBOX(500, 500, 100, 40), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const merged = mergeAiResults([ocr], [], [direct]);
    expect(merged).toHaveLength(2);
    expect(merged[0].origin).toBeUndefined();
    expect(merged[1].origin).toBe('ai-direct');
    expect(merged[1].id).toBe('hit-2');
  });

  it('direct 与 AI 转写命中同 normalizedText 且同处 → 合并为 1 条，origin 保持 ai', () => {
    const quote = makeHit({ id: 'q1', ruleId: 'qa-r1', normalizedText: '全网最低价', bbox: BBOX(100, 100, 200, 80), origin: 'ai', certainty: 'fuzzy', similarity: 0.8 });
    const direct = makeHit({
      id: 'd1',
      ruleId: 'qa-r1',
      normalizedText: '全网最低价',
      bbox: BBOX(105, 105, 200, 80),
      origin: 'ai-direct',
      certainty: 'fuzzy',
      similarity: 0.8,
      aiReason: '直接识别理由',
    });
    const merged = mergeAiResults([], [quote], [direct]);
    expect(merged).toHaveLength(1);
    expect(merged[0].origin).toBe('ai');
    expect(merged[0].aiReason).toBe('直接识别理由');
  });

  it('虚拟规则（ai-direct）与已有命中框交叠 > 0.5 → 合并进已有命中并补 aiReason，不新增', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(100, 100, 200, 100) });
    const virtual = makeHit({
      id: 'v1',
      ruleId: 'ai-direct',
      ruleIds: ['ai-direct'],
      term: 'AI 语义识别',
      bbox: BBOX(110, 110, 200, 100),
      origin: 'ai-direct',
      certainty: 'fuzzy',
      similarity: 0.8,
      aiReason: 'AI 语义命中',
      aiRiskLevel: 'high',
    });
    const merged = mergeAiResults([ocr], [], [virtual]);
    expect(merged).toHaveLength(1);
    expect(merged[0].origin).toBeUndefined();
    expect(merged[0].certainty).toBe('exact');
    expect(merged[0].aiReason).toBe('AI 语义命中');
    expect(merged[0].ruleIds).toContain('ai-direct');
    expect(merged[0].rules.some((r) => r.ruleId === 'ai-direct')).toBe(true);
  });

  it('虚拟规则与已有命中框不交叠 → 保留为独立 ai-direct 命中', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(0, 0, 50, 50) });
    const virtual = makeHit({ id: 'v1', ruleId: 'ai-direct', bbox: BBOX(400, 400, 100, 100), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const merged = mergeAiResults([ocr], [], [virtual]);
    expect(merged).toHaveLength(2);
    expect(merged[1].origin).toBe('ai-direct');
  });

  it('多条 direct 之间同规则同处去重为 1 条；不同处保留', () => {
    const same1 = makeHit({ id: 'd1', ruleId: 'qa-r1', bbox: BBOX(100, 100, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const same2 = makeHit({ id: 'd2', ruleId: 'qa-r1', bbox: BBOX(105, 105, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const far = makeHit({ id: 'd3', ruleId: 'qa-r1', bbox: BBOX(500, 500, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const merged = mergeAiResults([], [], [same1, same2, far]);
    expect(merged).toHaveLength(2);
    expect(merged.some((h) => h.bbox.x === 500)).toBe(true);
    expect(merged.map((h) => h.id)).toEqual(['hit-1', 'hit-2']);
  });

  it('riskLevel 取更高档：已有 low + direct high → high；已有 high + direct redline → redline', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(100, 100, 200, 80) });
    const withLow = { ...ocr, aiRiskLevel: 'low' };
    const high = makeHit({ id: 'd1', ruleId: 'qa-r1', bbox: BBOX(105, 105, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, aiRiskLevel: 'high' });
    const merged1 = mergeAiResults([withLow], [], [high]);
    expect(merged1[0].aiRiskLevel).toBe('high');

    const withHigh = { ...ocr, aiRiskLevel: 'high' };
    const redline = makeHit({ id: 'd2', ruleId: 'qa-r1', bbox: BBOX(105, 105, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, aiRiskLevel: 'redline' });
    const merged2 = mergeAiResults([withHigh], [], [redline]);
    expect(merged2[0].aiRiskLevel).toBe('redline');
  });

  it('合并时保留更高档 riskLevel（已有 redline + direct low → redline）', () => {
    const ocr = { ...makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(100, 100, 200, 80) }), aiRiskLevel: 'redline' };
    const low = makeHit({ id: 'd1', ruleId: 'qa-r1', bbox: BBOX(105, 105, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, aiRiskLevel: 'low' });
    const merged = mergeAiResults([ocr], [], [low]);
    expect(merged[0].aiRiskLevel).toBe('redline');
  });

  it('OCR + 转写 + direct 三者组合：id 统一重编为 hit-1..n，顺序稳定（ocr → quote → direct）', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(0, 0, 50, 50) });
    const quote = makeHit({ id: 'q1', ruleId: 'qa-r2', bbox: BBOX(300, 300, 50, 50), origin: 'ai', certainty: 'fuzzy', similarity: 0.8 });
    const direct = makeHit({ id: 'd1', ruleId: 'qa-r3', bbox: BBOX(600, 600, 50, 50), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 });
    const merged = mergeAiResults([ocr], [quote], [direct]);
    expect(merged).toHaveLength(3);
    expect(merged.map((h) => h.id)).toEqual(['hit-1', 'hit-2', 'hit-3']);
    expect(merged.map((h) => h.origin)).toEqual([undefined, 'ai', 'ai-direct']);
  });

  it('不修改入参数组与对象（纯函数）', () => {
    const ocr = makeHit({ id: 'o1', ruleId: 'qa-r1', bbox: BBOX(100, 100, 200, 80) });
    const direct = makeHit({ id: 'd1', ruleId: 'qa-r1', bbox: BBOX(105, 105, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, aiReason: 'r' });
    const ocrArr = [ocr];
    const directArr = [direct];
    const ocrSnapshot = JSON.stringify(ocrArr);
    const directSnapshot = JSON.stringify(directArr);
    const merged = mergeAiResults(ocrArr, [], directArr);
    expect(JSON.stringify(ocrArr)).toBe(ocrSnapshot);
    expect(JSON.stringify(directArr)).toBe(directSnapshot);
    expect(ocrArr).toHaveLength(1);
    expect(directArr).toHaveLength(1);
    expect(merged[0]).not.toBe(ocr);
  });

  it('空入参安全：全空返回 []', () => {
    expect(mergeAiResults([], [], [])).toEqual([]);
    expect(mergeAiResults(undefined as any, undefined as any, undefined as any)).toEqual([]);
  });

  it('direct 合并进已有命中时 origin/certainty 不被改写（已有 fuzzy 仍 fuzzy，仍非 definite）', () => {
    const fuzzyOcr = makeHit({ id: 'o1', ruleId: 'qa-r1', certainty: 'fuzzy', similarity: 0.9, bbox: BBOX(100, 100, 200, 80) });
    const direct = makeHit({ id: 'd1', ruleId: 'qa-r1', bbox: BBOX(105, 105, 200, 80), origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, aiReason: 'r' });
    const merged = mergeAiResults([fuzzyOcr], [], [direct]);
    expect(merged).toHaveLength(1);
    expect(merged[0].certainty).toBe('fuzzy');
    expect(audit.hitIsDefinite(merged[0])).toBe(false);
    expect(merged[0].origin).toBeUndefined();
  });
});

/* ============================== 12. 判定与统计 =========================== */

describe('QA · 判定：AI 直接识别恒疑似、永不升级违规', () => {
  const directHit = (over: Partial<MatchHit> = {}) => makeHit({ origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, ...over });

  it('hitIsDefinite：ai-direct 即使 certainty=exact、非低置信也返回 false', () => {
    expect(audit.hitIsDefinite(directHit({ certainty: 'exact' }))).toBe(false);
    expect(audit.hitIsDefinite(makeHit({ origin: 'ai', certainty: 'exact' }))).toBe(false);
    expect(audit.hitIsDefinite(makeHit({ certainty: 'exact' }))).toBe(true);
  });

  it('hitCertaintyLabel：ai→疑似（AI 转写）、ai-direct→疑似（AI 直接识别）、fuzzy→疑似、低置信→疑似（低置信度）、否则确定', () => {
    expect(audit.hitCertaintyLabel(makeHit({ origin: 'ai' }))).toBe('疑似（AI 转写）');
    expect(audit.hitCertaintyLabel(directHit())).toBe('疑似（AI 直接识别）');
    expect(audit.hitCertaintyLabel(makeHit({ certainty: 'fuzzy' }))).toBe('疑似');
    expect(audit.hitCertaintyLabel(makeHit({ lowConfidence: true }))).toBe('疑似（低置信度）');
    expect(audit.hitCertaintyLabel(makeHit({}))).toBe('确定');
  });

  it('hitModeLabel：虚拟规则 ai-direct → AI 语义判定，其余用 MODE_LABEL', () => {
    expect(hitModeLabel(makeHit({ ruleId: 'ai-direct', ruleIds: ['ai-direct'], mode: 'word', origin: 'ai-direct' }))).toBe('AI 语义判定');
    expect(hitModeLabel(makeHit({ ruleId: 'builtin-03', mode: 'phrase' }))).toBe('话术通配');
    expect(hitModeLabel(makeHit({ ruleId: 'builtin-01', mode: 'word' }))).toBe('精确词');
    expect(hitModeLabel(makeHit({ ruleId: 'builtin-41', mode: 'regex' }))).toBe('正则');
  });

  it('deriveStatus：仅 ai-direct → suspected；OCR 确定 + ai-direct → violation；空 → passed', () => {
    expect(audit.deriveStatus([directHit()])).toBe('suspected');
    expect(audit.deriveStatus([makeHit({}), directHit()])).toBe('violation');
    expect(audit.deriveStatus([])).toBe('passed');
    expect(audit.deriveStatus([directHit(), makeHit({ origin: 'ai', certainty: 'fuzzy', similarity: 0.8 })])).toBe('suspected');
  });

  it('computeReviewSummary：aiHits 含 ai 与 ai-direct；aiDirectHits 仅 direct；aiGrayFindings 统计灰度 finding', () => {
    const items = [
      makeItem({
        id: 'i1',
        status: 'suspected',
        matches: [directHit({ id: 'hit-1' }), makeHit({ id: 'hit-2', origin: 'ai', certainty: 'fuzzy', similarity: 0.8 })],
        ai: aiOk({
          findings: [makeFinding({ riskLevel: 'redline' }), makeFinding({ riskLevel: 'gray' }), makeFinding({ riskLevel: 'gray' })],
        }),
      }),
      makeItem({
        id: 'i2',
        status: 'violation',
        matches: [makeHit({ id: 'hit-1' }), directHit({ id: 'hit-2' })],
        ai: aiOk({ findings: [makeFinding({ riskLevel: 'gray' })] }),
      }),
      makeItem({ id: 'i3', status: 'passed', matches: [], ai: undefined }),
    ];
    const summary: any = audit.computeReviewSummary(items);
    expect(summary.aiHits).toBe(3);
    expect(summary.aiDirectHits).toBe(2);
    expect(summary.aiGrayFindings).toBe(3);
    expect(summary.aiAssisted).toBe(2);
    expect(summary.fuzzyHits).toBe(3);
  });

  it('computeReviewSummary：AI 成功但 findings 为空 → aiGrayFindings=0、aiDirectHits=0', () => {
    const items = [makeItem({ status: 'passed', matches: [], ai: aiOk({ findings: [], overall: { conclusion: 'compliant', level: 'none', summary: '合规' } }) })];
    const summary: any = audit.computeReviewSummary(items);
    expect(summary.aiAssisted).toBe(1);
    expect(summary.aiDirectHits).toBe(0);
    expect(summary.aiGrayFindings).toBe(0);
    expect(summary.aiHits).toBe(0);
  });

  it('finalConclusion 不被 AI 结果影响（AI 仅疑似）', () => {
    const item = makeItem({ status: 'suspected', matches: [directHit()], ai: aiOk({ overall: { conclusion: 'redline', level: 'redline', summary: '红线必改' } }) });
    expect(audit.finalConclusion(item)).toBe('suspected');
    expect(item.status).toBe('suspected');
  });
});

/* ================================ 13. 导出 ================================ */

const META = { exportedAt: '2026-12-18 10:00:00', ruleTotal: 141, ruleEnabled: 140 };

describe('QA · 导出：CSV / JSON / XLSX 新契约', () => {
  it('OVERVIEW_HEADERS 17 列、末列为「AI 识图」', () => {
    expect(exp.OVERVIEW_HEADERS).toHaveLength(17);
    expect(exp.OVERVIEW_HEADERS[16]).toBe('AI 识图');
  });

  it('HIT_HEADERS 28 列：25 命中来源、26 AI 判定理由、27 AI 风险等级、28 AI 改写建议', () => {
    expect(exp.HIT_HEADERS).toHaveLength(28);
    expect(exp.HIT_HEADERS[24]).toBe('命中来源');
    expect(exp.HIT_HEADERS[25]).toBe('AI 判定理由');
    expect(exp.HIT_HEADERS[26]).toBe('AI 风险等级');
    expect(exp.HIT_HEADERS[27]).toBe('AI 改写建议');
    expect(exp.HIT_HEADERS[8]).toBe('确定/疑似');
  });

  it('总览「AI 识图」值：红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）', () => {
    const item = makeItem({ ai: aiOk({ overall: { conclusion: 'redline', level: 'redline', summary: '红线' }, findings: [makeFinding({ riskLevel: 'redline' }), makeFinding({ riskLevel: 'gray' })] }) });
    const rows = exp.buildOverviewRows([item], META) as any[][];
    expect(rows[1][16]).toBe('红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）');
  });

  it('总览「AI 识图」值：合规（直接识别 0 处 · 灰度 1 项 · 转写 8 行）', () => {
    const item = makeItem({
      ai: aiOk({
        overall: { conclusion: 'compliant', level: 'none', summary: '合规' },
        findings: [makeFinding({ riskLevel: 'gray' })],
      }),
    });
    const rows = exp.buildOverviewRows([item], META) as any[][];
    expect(rows[1][16]).toBe('合规（直接识别 0 处 · 灰度 1 项 · 转写 8 行）');
  });

  it('总览「AI 识图」值：有风险（直接识别 2 处 · 转写 6 行）—— 无灰度时省略灰度项', () => {
    const item = makeItem({
      ai: aiOk({
        overall: { conclusion: 'risky', level: 'medium', summary: '有风险' },
        findings: [makeFinding({ riskLevel: 'high' }), makeFinding({ riskLevel: 'medium' })],
        quotes: Array.from({ length: 6 }, (_, i) => ({ text: `行${i}`, bbox: BBOX(0, i * 10, 10, 10), confidence: 80, stylized: false })),
      }),
    });
    const rows = exp.buildOverviewRows([item], META) as any[][];
    expect(rows[1][16]).toBe('有风险（直接识别 2 处 · 转写 6 行）');
  });

  it('总览「AI 识图」值：失败 / 未执行 / 取消 / 进行中 前缀保持', () => {
    const mk = (aiVal: any) => (exp.buildOverviewRows([makeItem({ ai: aiVal })], META) as any[][])[1][16];
    expect(String(mk({ status: 'error', error: 'AI 服务暂时不可用（500）' }))).toMatch(/^失败：/);
    expect(String(mk({ status: 'skipped', reason: '未配置 API Key' }))).toMatch(/^未执行：/);
    expect(mk({ status: 'cancelled' })).toBe('已取消');
    expect(mk({ status: 'running' })).toBe('进行中');
    expect(mk(undefined)).toBe('');
  });

  it('总览命中摘要前缀：[AI直接识别] / [AI转写] / OCR 无前缀', () => {
    const item = makeItem({
      matches: [
        makeHit({ id: 'hit-1', origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, term: '全网最*' }),
        makeHit({ id: 'hit-2', origin: 'ai', certainty: 'fuzzy', similarity: 0.8, term: '顶级' }),
        makeHit({ id: 'hit-3', ruleId: 'builtin-06', term: '国家级' }),
      ],
    });
    const rows = exp.buildOverviewRows([item], META) as any[][];
    const brief = String(rows[1][11]);
    expect(brief).toContain('[AI直接识别] ');
    expect(brief).toContain('[AI转写] ');
    expect(brief).toMatch(/\[AI直接识别\] #1 全网最\*/);
  });

  it('命中明细：命中来源（25 列）、AI 判定理由（26 列）、AI 风险等级（27 列）、AI 改写建议（28 列）', () => {
    const item = makeItem({
      matches: [
        makeHit({
          id: 'hit-1',
          origin: 'ai-direct',
          certainty: 'fuzzy',
          similarity: 0.8,
          aiReason: '绝对化用语，违反广告法',
          aiRiskLevel: 'redline',
          aiSuggestion: '改为本店热销',
        }),
        makeHit({ id: 'hit-2', origin: 'ai', certainty: 'fuzzy', similarity: 0.8, term: '顶级' }),
        makeHit({ id: 'hit-3', ruleId: 'builtin-06', term: '国家级' }),
      ],
    });
    const rows = exp.buildHitRows([item], META) as any[][];
    expect(rows).toHaveLength(4);
    expect(rows[1][24]).toBe('AI 直接识别（位置为 AI 估算）');
    expect(rows[1][25]).toBe('绝对化用语，违反广告法');
    expect(rows[1][26]).toBe('红线');
    expect(rows[1][27]).toBe('改为本店热销');
    expect(rows[1][8]).toBe('疑似（AI 直接识别）');
    expect(rows[2][24]).toBe('AI 转写（位置为 AI 估算）');
    expect(rows[2][8]).toBe('疑似（AI 转写）');
    expect(rows[3][24]).toBe('OCR');
    expect(rows[3][8]).toBe('确定');
  });

  it('命中明细：风险等级中文标签映射（redline/high/medium/low → 红线/高/中/低）', () => {
    const levels: Array<[string, string]> = [
      ['redline', '红线'],
      ['high', '高'],
      ['medium', '中'],
      ['low', '低'],
    ];
    for (const [code, label] of levels) {
      const item = makeItem({ matches: [makeHit({ id: 'hit-1', origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8, aiRiskLevel: code })] });
      const rows = exp.buildHitRows([item], META) as any[][];
      expect(rows[1][26]).toBe(label);
    }
  });

  it('JSON 报告：items[].ai 含 overall / findings 全字段 / pending / terms / attempts / truncated', () => {
    const item = makeItem({
      ai: aiOk({
        attempts: 2,
        truncated: true,
        overall: { conclusion: 'risky', level: 'high', summary: '存在高风险' },
        findings: [makeFinding({ riskLevel: 'high', riskType: 'platform', suggestion: '改为 X', pending: ['授权书'] })],
        pending: ['3C 证书'],
        terms: [{ term: 'MFi', explanation: '苹果配件认证' }],
      }),
    });
    const json: any = exp.buildReportJson([item], [], META);
    const ai = json.items[0].ai;
    expect(ai.overall).toMatchObject({ conclusion: 'risky', level: 'high', summary: '存在高风险' });
    expect(ai.attempts).toBe(2);
    expect(ai.truncated).toBe(true);
    expect(ai.pending).toEqual(['3C 证书']);
    expect(ai.terms).toEqual([{ term: 'MFi', explanation: '苹果配件认证' }]);
    expect(ai.findings).toHaveLength(1);
    const f = ai.findings[0];
    expect(f.quote).toBe('全网最低价');
    expect(f.issue).toBe('绝对化用语');
    expect(f.riskLevel).toBe('high');
    expect(f.riskType).toBe('platform');
    expect(f.ruleIds).toEqual(['builtin-03']);
    expect(f.bbox).toEqual({ x: 10, y: 20, w: 100, h: 30 });
    expect(f.confidence).toBe(88);
    expect(f.reason).toContain('绝对化用语');
    expect(f.suggestion).toBe('改为 X');
    expect(f.pending).toEqual(['授权书']);
  });

  it('JSON 报告：hits 含 aiReason/aiRiskLevel/aiRiskType/aiIssue/aiSuggestion/aiPending，origin 可为 ai-direct', () => {
    const item = makeItem({
      matches: [
        makeHit({
          id: 'hit-1',
          origin: 'ai-direct',
          certainty: 'fuzzy',
          similarity: 0.8,
          aiReason: '理由',
          aiRiskLevel: 'redline',
          aiRiskType: 'legal',
          aiIssue: '绝对化用语',
          aiSuggestion: '建议',
          aiPending: ['材料A'],
        }),
      ],
    });
    const json: any = exp.buildReportJson([item], [], META);
    const hit = json.items[0].hits[0];
    expect(hit.origin).toBe('ai-direct');
    expect(hit.originLabel).toContain('AI 直接识别');
    expect(hit.certaintyLabel).toBe('疑似（AI 直接识别）');
    expect(hit.definite).toBe(false);
    expect(hit.aiReason).toBe('理由');
    expect(hit.aiRiskLevel).toBe('redline');
    expect(hit.aiRiskType).toBe('legal');
    expect(hit.aiIssue).toBe('绝对化用语');
    expect(hit.aiSuggestion).toBe('建议');
    expect(hit.aiPending).toEqual(['材料A']);
  });

  it('JSON 报告：summary 含 aiDirectHits 与 aiGrayFindings', () => {
    const items = [
      makeItem({
        id: 'i1',
        status: 'suspected',
        matches: [makeHit({ id: 'hit-1', origin: 'ai-direct', certainty: 'fuzzy', similarity: 0.8 })],
        ai: aiOk({ findings: [makeFinding({ riskLevel: 'redline' }), makeFinding({ riskLevel: 'gray' })] }),
      }),
    ];
    const json: any = exp.buildReportJson(items, [], META);
    expect(json.summary.aiDirectHits).toBe(1);
    expect(json.summary.aiGrayFindings).toBe(1);
    expect(json.summary.aiHits).toBe(1);
  });

  it('XLSX：审核总览 17 列、命中明细 28 列、规则库 10 列、第 5 个 sheet「AI 审核意见」、报告信息 5 项 AI 统计', async () => {
    const item = makeItem({
      name: 'xlsx.png',
      status: 'suspected',
      matches: [
        makeHit({
          id: 'hit-1',
          origin: 'ai-direct',
          certainty: 'fuzzy',
          similarity: 0.8,
          aiReason: '绝对化用语',
          aiRiskLevel: 'redline',
          aiRiskType: 'legal',
          aiIssue: '绝对化用语',
          aiSuggestion: '改为本店热销',
          aiPending: ['销量数据'],
        }),
      ],
      ai: aiOk({
        overall: { conclusion: 'redline', level: 'redline', summary: '存在红线必改项' },
        findings: [
          makeFinding({ riskLevel: 'redline' }),
          makeFinding({ riskLevel: 'gray', quote: '高端品质', issue: '绝对化用语', riskType: 'business', ruleIds: [] }),
        ],
        pending: ['3C 证书'],
        terms: [{ term: 'AVS', explanation: '可变电压协议' }],
      }),
    });
    const rules = [makeRule({ id: 'qa-r1' })];

    const captured: Blob[] = [];
    const g: any = globalThis as any;
    const origDoc = g.document;
    const origWin = g.window;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    g.document = {
      createElement: () => ({ href: '', download: '', rel: '', style: {}, click() {} }),
      body: { appendChild() {}, removeChild() {} },
    };
    g.window = { setTimeout: () => 0 };
    (URL as any).createObjectURL = (blob: Blob) => {
      captured.push(blob);
      return 'blob:qa';
    };
    (URL as any).revokeObjectURL = () => undefined;
    try {
      exp.exportXlsx([item], rules, META);
    } finally {
      g.document = origDoc;
      g.window = origWin;
      (URL as any).createObjectURL = origCreate;
      (URL as any).revokeObjectURL = origRevoke;
    }
    expect(captured).toHaveLength(1);
    const buffer = await captured[0].arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array' });

    // 5 个 sheet：实现顺序为 审核总览 → 命中明细 → 规则库 → AI 审核意见 → 报告信息
    // （规格写「新增第 5 个 sheet」，顺序差异属展示层，已作 INFO 记录）
    expect(wb.SheetNames).toHaveLength(5);
    expect(new Set(wb.SheetNames)).toEqual(new Set(['审核总览', '命中明细', '规则库', 'AI 审核意见', '报告信息']));
    expect(wb.SheetNames).toContain('AI 审核意见');

    const overview = XLSX.utils.sheet_to_json(wb.Sheets['审核总览'], { header: 1, defval: '' }) as any[][];
    expect(overview[0]).toHaveLength(17);
    expect(overview[0][16]).toBe('AI 识图');
    expect(overview[1][16]).toBe('红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）');

    const hits = XLSX.utils.sheet_to_json(wb.Sheets['命中明细'], { header: 1, defval: '' }) as any[][];
    expect(hits[0]).toHaveLength(28);
    expect(hits[0][24]).toBe('命中来源');
    expect(hits[0][25]).toBe('AI 判定理由');
    expect(hits[0][26]).toBe('AI 风险等级');
    expect(hits[0][27]).toBe('AI 改写建议');
    expect(hits[1][25]).toBe('绝对化用语');
    expect(hits[1][26]).toBe('红线');
    expect(hits[1][27]).toBe('改为本店热销');

    const ruleSheet = XLSX.utils.sheet_to_json(wb.Sheets['规则库'], { header: 1, defval: '' }) as any[][];
    expect(ruleSheet[0]).toHaveLength(10);

    const info = XLSX.utils.sheet_to_json(wb.Sheets['报告信息'], { header: 1, defval: '' }) as any[][];
    const infoMap = Object.fromEntries(info.slice(1).map((r) => [String(r[0]), r[1]]));
    expect(infoMap['AI 识图图片数']).toBe(1);
    expect(infoMap['AI 识图失败']).toBe(0);
    expect(Number(infoMap['AI 识图命中'])).toBe(1);
    expect(Number(infoMap['AI 直接识别命中'])).toBe(1);
    expect(Number(infoMap['AI 灰度提醒'])).toBe(1);

    const aiSheet = XLSX.utils.sheet_to_json(wb.Sheets['AI 审核意见'], { header: 1, defval: '' }) as any[][];
    expect(aiSheet[0]).toEqual([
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
    // 2 条 finding（红线 + 灰度）各一行，灰度项也列出
    expect(aiSheet).toHaveLength(3);
    const riskLevels = aiSheet.slice(1).map((r) => r[8]);
    expect(riskLevels).toContain('红线');
    expect(riskLevels).toContain('灰度');
    expect(aiSheet[1][1]).toBe('xlsx.png');
    expect(aiSheet[1][2]).toBe('红线必改');
  });

  it('XLSX「AI 审核意见」只列有 AI 结果的图片（无 AI 结果 / skipped 的图片不出现）', async () => {
    const items = [
      makeItem({ id: 'i1', name: 'has-ai.png', ai: aiOk({ findings: [makeFinding({ riskLevel: 'high' })] }) }),
      makeItem({ id: 'i2', name: 'no-ai.png', ai: undefined }),
      makeItem({ id: 'i3', name: 'skipped.png', ai: { status: 'skipped', reason: '未配置 API Key' } }),
    ];
    const captured: Blob[] = [];
    const g: any = globalThis as any;
    const origDoc = g.document;
    const origWin = g.window;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    g.document = {
      createElement: () => ({ href: '', download: '', rel: '', style: {}, click() {} }),
      body: { appendChild() {}, removeChild() {} },
    };
    g.window = { setTimeout: () => 0 };
    (URL as any).createObjectURL = (blob: Blob) => {
      captured.push(blob);
      return 'blob:qa';
    };
    (URL as any).revokeObjectURL = () => undefined;
    try {
      exp.exportXlsx(items, [], META);
    } finally {
      g.document = origDoc;
      g.window = origWin;
      (URL as any).createObjectURL = origCreate;
      (URL as any).revokeObjectURL = origRevoke;
    }
    const wb = XLSX.read(await captured[0].arrayBuffer(), { type: 'array' });
    const aiSheet = XLSX.utils.sheet_to_json(wb.Sheets['AI 审核意见'], { header: 1, defval: '' }) as any[][];
    expect(aiSheet).toHaveLength(2);
    expect(aiSheet.slice(1).map((r) => r[1])).toEqual(['has-ai.png']);
  });
});

/* ============================= 14. aiSettings 持久化 ====================== */

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  } as Storage;
}

function installStorage(local: Storage | null, session: Storage | null): () => void {
  const g: any = globalThis as any;
  const prevWindow = g.window;
  g.window = { localStorage: local, sessionStorage: session };
  return () => {
    g.window = prevWindow;
  };
}

describe('QA · aiSettings 持久化契约', () => {
  it('默认配置（v16）：关闭、默认模型 deepseek-flash、默认 Base URL、detail=original、always=true、rememberKey=true', () => {
    expect(aiSettings.DEFAULT_AI_SETTINGS.enabled).toBe(false);
    expect(aiSettings.DEFAULT_AI_SETTINGS.model).toBe('deepseek-flash');
    expect(aiSettings.DEFAULT_AI_SETTINGS.baseUrl).toBe('https://api.deepseek.com');
    expect(aiSettings.DEFAULT_AI_SETTINGS.detail).toBe('original');
    // v16 方案 A：默认全量 AI 主审（always 默认 true；enabled 仍默认 false）
    expect(aiSettings.DEFAULT_AI_SETTINGS.always).toBe(true);
    expect(aiSettings.DEFAULT_AI_SETTINGS.rememberKey).toBe(true);
    expect(aiSettings.AI_SETTINGS_STORAGE_VERSION).toBe(2);
  });

  it('保存后 localStorage 的 tushan.ai.v1 不含 apiKey；key 单独存 tushan.ai.key.v1', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const restore = installStorage(local, session);
    try {
      aiSettings.saveAiSettings({
        enabled: true,
        apiKey: 'sk-secret-qa',
        model: 'deepseek-v4.1-flash',
        baseUrl: 'https://api.deepseek.com/',
        detail: 'low',
        always: true,
        rememberKey: true,
      });
      const raw = local.getItem('tushan.ai.v1') || '';
      const stored = JSON.parse(raw);
      expect(raw).not.toContain('sk-secret-qa');
      expect('apiKey' in stored).toBe(false);
      // v16：落盘 version 恒为 2
      expect(stored.version).toBe(2);
      expect(stored.enabled).toBe(true);
      expect(stored.model).toBe('deepseek-flash');
      expect(stored.baseUrl).toBe('https://api.deepseek.com');
      expect(stored.detail).toBe('low');
      expect(stored.always).toBe(true);
      expect(local.getItem('tushan.ai.key.v1')).toBe('sk-secret-qa');
      expect(session.getItem('tushan.ai.key.v1')).toBeNull();
    } finally {
      restore();
    }
  });

  it('rememberKey=false → Key 仅存 sessionStorage，localStorage 副本被清除', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    local.setItem('tushan.ai.key.v1', 'sk-old');
    const restore = installStorage(local, session);
    try {
      aiSettings.saveAiSettings({ ...aiSettings.DEFAULT_AI_SETTINGS, apiKey: 'sk-session', rememberKey: false });
      expect(local.getItem('tushan.ai.key.v1')).toBeNull();
      expect(session.getItem('tushan.ai.key.v1')).toBe('sk-session');
    } finally {
      restore();
    }
  });

  it('loadAiSettings：损坏 JSON / 非法 baseUrl / 非法 detail / 别名模型 均正确归一或回退', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', '{broken');
      const s1 = aiSettings.loadAiSettings();
      expect(s1.model).toBe('deepseek-flash');
      expect(s1.baseUrl).toBe('https://api.deepseek.com');
      expect(s1.enabled).toBe(false);

      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, model: 'deepseek-v4.1-flash', baseUrl: 'ftp://bad', detail: 'huge' }));
      const s2 = aiSettings.loadAiSettings();
      expect(s2.enabled).toBe(true);
      expect(s2.model).toBe('deepseek-flash');
      expect(s2.baseUrl).toBe('https://api.deepseek.com');
      expect(s2.detail).toBe('original');
    } finally {
      restore();
    }
  });

  it('loadAiSettings：rememberKey=true 从 localStorage 读 Key；false 从 sessionStorage 读 Key', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const restore = installStorage(local, session);
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original', always: false, rememberKey: true }));
      local.setItem('tushan.ai.key.v1', 'sk-local');
      expect(aiSettings.loadAiSettings().apiKey).toBe('sk-local');

      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', detail: 'original', always: false, rememberKey: false }));
      session.setItem('tushan.ai.key.v1', 'sk-session');
      expect(aiSettings.loadAiSettings().apiKey).toBe('sk-session');
    } finally {
      restore();
    }
  });

  it('clearAiSettings 同时清 localStorage 与 sessionStorage 的配置和 Key', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const restore = installStorage(local, session);
    try {
      local.setItem('tushan.ai.v1', '{}');
      local.setItem('tushan.ai.key.v1', 'k');
      session.setItem('tushan.ai.key.v1', 'k');
      aiSettings.clearAiSettings();
      expect(local.getItem('tushan.ai.v1')).toBeNull();
      expect(local.getItem('tushan.ai.key.v1')).toBeNull();
      expect(session.getItem('tushan.ai.key.v1')).toBeNull();
    } finally {
      restore();
    }
  });

  it('isAiReady：仅 enabled 且 apiKey 非空时为 true', () => {
    expect(aiSettings.isAiReady({ ...aiSettings.DEFAULT_AI_SETTINGS, enabled: true, apiKey: 'k' })).toBe(true);
    expect(aiSettings.isAiReady({ ...aiSettings.DEFAULT_AI_SETTINGS, enabled: true, apiKey: '   ' })).toBe(false);
    expect(aiSettings.isAiReady({ ...aiSettings.DEFAULT_AI_SETTINGS, enabled: false, apiKey: 'k' })).toBe(false);
  });

  it('normalizeAiBaseUrl：仅 http/https，去尾斜杠，非法回退默认', () => {
    expect(aiSettings.normalizeAiBaseUrl('https://api.deepseek.com/')).toBe('https://api.deepseek.com');
    expect(aiSettings.normalizeAiBaseUrl('ftp://bad')).toBe('https://api.deepseek.com');
    expect(aiSettings.normalizeAiBaseUrl('')).toBe('https://api.deepseek.com');
    expect(aiSettings.normalizeAiBaseUrl('http://127.0.0.1:8080/v1/')).toBe('http://127.0.0.1:8080/v1');
  });

  it('normalizeAiSettings：rememberKey 缺省为 true、detail 非法回退 original、apiKey 去空白', () => {
    const s = aiSettings.normalizeAiSettings({ apiKey: '  sk-x  ', detail: 'nope' as any });
    expect(s.apiKey).toBe('sk-x');
    expect(s.detail).toBe('original');
    expect(s.rememberKey).toBe(true);
    expect(s.enabled).toBe(false);
    expect(s.model).toBe('deepseek-flash');
  });
});

/* ==================== 14b. aiSettings v1 → v2 一次性迁移（v16） ==================== */

describe('QA · aiSettings v1→v2 一次性迁移（v16 方案 A）', () => {
  it('旧版 v1（always=false）→ 加载后 always=true，并以 version 2 回写（保留其余字段、不含 apiKey）', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem(
        'tushan.ai.v1',
        JSON.stringify({
          version: 1,
          enabled: true,
          model: 'deepseek-flash',
          baseUrl: 'https://api.deepseek.com',
          detail: 'low',
          always: false,
          rememberKey: true,
        }),
      );
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(loaded.enabled).toBe(true);
      expect(loaded.detail).toBe('low');
      const raw = local.getItem('tushan.ai.v1') || '';
      const stored = JSON.parse(raw);
      expect(stored.version).toBe(2);
      expect(stored.always).toBe(true);
      expect(stored.enabled).toBe(true);
      expect(stored.detail).toBe('low');
      expect(stored.rememberKey).toBe(true);
      expect(raw).not.toContain('apiKey');
    } finally {
      restore();
    }
  });

  it('缺 version 字段的旧载荷 → 视为旧版，强制 always=true 并回写 version 2', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ enabled: true, always: false, rememberKey: true }));
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(JSON.parse(local.getItem('tushan.ai.v1') || '{}').version).toBe(2);
    } finally {
      restore();
    }
  });

  it('已是 v2 且显式 always=false → 不回改（尊重用户选择），也不再回写', () => {
    const local = memoryStorage();
    const restore = installStorage(local, memoryStorage());
    try {
      const payload = {
        version: 2,
        enabled: true,
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        detail: 'original',
        always: false,
        rememberKey: true,
      };
      local.setItem('tushan.ai.v1', JSON.stringify(payload));
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(false);
      expect(JSON.parse(local.getItem('tushan.ai.v1') || '{}')).toEqual(payload);
    } finally {
      restore();
    }
  });

  it('迁移回写不破坏已保存的 API Key（localStorage / sessionStorage 各一条）', () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const restore = installStorage(local, session);
    try {
      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, always: false, rememberKey: true }));
      local.setItem('tushan.ai.key.v1', 'sk-local-keep');
      expect(aiSettings.loadAiSettings().apiKey).toBe('sk-local-keep');
      expect(local.getItem('tushan.ai.key.v1')).toBe('sk-local-keep');
      expect(local.getItem('tushan.ai.v1') || '').not.toContain('sk-local-keep');

      local.setItem('tushan.ai.v1', JSON.stringify({ version: 1, enabled: true, always: false, rememberKey: false }));
      session.setItem('tushan.ai.key.v1', 'sk-session-keep');
      expect(aiSettings.loadAiSettings().apiKey).toBe('sk-session-keep');
      expect(session.getItem('tushan.ai.key.v1')).toBe('sk-session-keep');
    } finally {
      restore();
    }
  });

  it('存储写入抛异常（隐私模式 / 配额满）时，加载仍返回 always=true 且不抛出', () => {
    const local = memoryStorage();
    const broken = {
      ...local,
      getItem: (key: string) => (key === 'tushan.ai.v1' ? JSON.stringify({ version: 1, enabled: true, always: false }) : null),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
      length: 0,
      clear: () => undefined,
      key: () => null,
    } as unknown as Storage;
    const restore = installStorage(broken, memoryStorage());
    try {
      const loaded = aiSettings.loadAiSettings();
      expect(loaded.always).toBe(true);
      expect(loaded.enabled).toBe(true);
    } finally {
      restore();
    }
  });
});

/* 说明：matchOcr 在回退映射场景中被实现使用，这里保留一个显式冒烟断言，确保本地引擎可用 */
describe('QA · 本地规则引擎冒烟（matchAiFindings 回退依赖）', () => {
  it('matchOcr 在「全网最低价」文本上命中内置规则 builtin-03', () => {
    const ocr = {
      text: '全网最低价',
      words: [{ text: '全网最低价', bbox: BBOX(0, 0, 200, 50), confidence: 90 }],
      lines: [{ text: '全网最低价', bbox: BBOX(0, 0, 200, 50), wordIndexes: [0], confidence: 90 }],
      width: 800,
      height: 800,
      confidence: 90,
    };
    const hits = matchOcr(ocr, cloneBuiltinRules());
    expect(hits.some((h) => h.ruleIds.includes('builtin-03'))).toBe(true);
  });
});
