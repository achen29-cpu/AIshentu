import { describe, expect, it, vi } from 'vitest';
import {
  AI_BATCH_CONFIRM_THRESHOLD,
  AI_DIRECT_RULE_ID,
  AI_DIRECT_RULE_TERM,
  AI_DIRECT_SIMILARITY,
  AI_JPEG_QUALITY,
  AI_MAX_EDGE,
  AI_MAX_FINDINGS,
  AI_MAX_LINES,
  AI_MAX_OUTPUT_TOKENS,
  AI_RATE_LIMIT_BASE_DELAY_MS,
  AI_RATE_LIMIT_MAX_DELAY_MS,
  AI_RATE_LIMIT_MAX_RETRIES,
  AI_REQUEST_TIMEOUT_MS,
  AI_RETRY_DELAY_MS,
  AI_RISK_LEVEL_RANK,
  AI_SYSTEM_PROMPT,
  AI_TEST_TIMEOUT_MS,
  AI_USER_PROMPT,
  AiCancelledError,
  AiRequestError,
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_DEFAULT_MODEL,
  buildAiOcr,
  buildAiRequestBody,
  buildRulesPrompt,
  computeRateLimitDelayMs,
  extractAiContent,
  isAiCancelledError,
  isAiRequestError,
  mapAiHttpError,
  matchAiFindings,
  matchAiQuotes,
  mergeAiResults,
  mergeHits,
  parseAiExtraction,
  parseAiUsage,
  parseRetryAfterMs,
  requestAiExtraction,
  requestAiVision,
  resolveAiModel,
  runAiAssist,
  testAiConnection,
} from '../ai';
import type { FetchLike } from '../ai';
import { clearAiCache } from '../aiCache';
import { AI_COMPLIANCE_PROMPT } from '../aiCompliancePrompt';
import {
  AI_CONCLUSION_LABEL,
  AI_RISK_LEVEL_LABEL,
  AI_RISK_TYPE_LABEL,
  aiOverallLevelLabel,
  computeReviewSummary,
  deriveStatusFromAi,
  hitCertaintyLabel,
  hitIsDefinite,
  hitModeLabel,
} from '../audit';
import { buildDocFromOcr, matchRules } from '../matcher';
import type { AiAssistResult, AiFinding, AiQuote, AiUsage, ImageItem, MatchHit, Rule } from '../types';

/* ------------------------------- 测试夹具 -------------------------------- */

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
  makeRule({ id: 'r-lowest', term: '全网最*', mode: 'phrase', severity: 'high', category: '极限夸大' }),
  makeRule({ id: 'r-limit', term: '限时(优惠|特惠|秒杀)', mode: 'regex', severity: 'medium', category: '促销合规' }),
];

function makeHit(partial: Partial<MatchHit> = {}): MatchHit {
  return {
    id: 'hit-1',
    ruleId: 'r-lowest',
    ruleIds: ['r-lowest'],
    rules: [],
    term: '全网最*',
    category: '极限夸大',
    severity: 'high',
    mode: 'phrase',
    certainty: 'exact',
    similarity: 1,
    matchedText: '全网最低价',
    normalizedText: '全网最低价',
    context: '全网最低价 限时特惠',
    start: 0,
    end: 5,
    bbox: { x: 100, y: 700, w: 640, h: 80 },
    wordIndexes: [0],
    avgConfidence: 88,
    lowConfidence: false,
    ...partial,
  };
}

function makeFinding(partial: Partial<AiFinding> = {}): AiFinding {
  return {
    quote: '全网最低价',
    issue: '绝对化用语',
    riskLevel: 'high',
    riskType: 'legal',
    ruleIds: ['r-lowest'],
    bbox: { x: 100, y: 700, w: 640, h: 80 },
    confidence: 88,
    reason: '《广告法》第九条绝对化用语',
    suggestion: '改为：本店热销',
    pending: [],
    ...partial,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as Response;
}

/** 记录每次请求的假 fetch（不联网） */
function makeFetch(
  handler: (callIndex: number, url: string, init?: RequestInit) => Response | Promise<Response>,
): { fetchImpl: FetchLike; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return handler(calls.length, url, init);
  };
  return { fetchImpl, calls };
}

/** 执行并捕获异常（断言错误类型 / code / attempts 用） */
async function captureAsync(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return null;
}

function captureSync(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return null;
}

const SETTINGS = {
  apiKey: 'sk-test-fake',
  model: DEEPSEEK_DEFAULT_MODEL,
  baseUrl: 'https://api.deepseek.com/',
  detail: 'original' as const,
};

const DATA_URL = 'data:image/jpeg;base64,AAAA';

/** 一份「合规顾问口径」的标准返回（供 requestAiExtraction 使用） */
const AI_OK_JSON = JSON.stringify({
  readable: 'partial',
  overall: { conclusion: '有风险', level: '高', summary: '存在绝对化用语风险，建议改写' },
  findings: [
    {
      quote: '全网最低价',
      issue: '绝对化用语',
      riskLevel: '高',
      riskType: '法律强制要求',
      ruleIds: ['r-lowest'],
      box: [100, 700, 900, 800],
      confidence: 88,
      reason: '《广告法》第九条禁止绝对化用语',
      suggestion: '改为：本店热销',
      pending: ['第三方销量数据'],
    },
  ],
  pending: ['销量数据来源'],
  terms: [{ term: 'AVS', explanation: '新一代快充协议' }],
  lines: [{ text: '全网最低价', box: [100, 700, 900, 800], confidence: 88, stylized: false }],
  note: '底部促销条',
});

function okResponse(content: string = AI_OK_JSON): Response {
  return jsonResponse(200, { choices: [{ message: { content }, finish_reason: 'stop' }] });
}

/* --------------------------------- 常量 ---------------------------------- */

describe('AI 常量', () => {
  it('默认值、超时、上限与重试配置符合约定', () => {
    expect(DEEPSEEK_DEFAULT_BASE_URL).toBe('https://api.deepseek.com');
    expect(DEEPSEEK_DEFAULT_MODEL).toBe('deepseek-flash');
    expect(AI_REQUEST_TIMEOUT_MS).toBe(90_000);
    expect(AI_TEST_TIMEOUT_MS).toBe(15_000);
    expect(AI_BATCH_CONFIRM_THRESHOLD).toBe(10);
    expect(AI_MAX_EDGE).toBe(1280);
    expect(AI_JPEG_QUALITY).toBe(0.86);
    expect(AI_MAX_LINES).toBe(80);
    expect(AI_MAX_FINDINGS).toBe(20);
    expect(AI_MAX_OUTPUT_TOKENS).toBe(12_288);
    expect(AI_RETRY_DELAY_MS).toBe(600);
    expect(AI_RATE_LIMIT_MAX_RETRIES).toBe(3);
    expect(AI_RATE_LIMIT_BASE_DELAY_MS).toBe(1500);
    expect(AI_RATE_LIMIT_MAX_DELAY_MS).toBe(20_000);
    expect(AI_DIRECT_RULE_ID).toBe('ai-direct');
    expect(AI_DIRECT_RULE_TERM).toBe('AI 语义识别');
    expect(AI_DIRECT_SIMILARITY).toBe(0.8);
    expect(AI_RISK_LEVEL_RANK).toEqual({ redline: 4, high: 3, medium: 2, low: 1, gray: 0 });
  });
});

/* --------------------------------- 提示词 --------------------------------- */

describe('AI_SYSTEM_PROMPT（合规顾问原文 + JSON 输出约束）', () => {
  it('包含用户原文：角色设定 / 两级口径 / 输出格式 / A–H 判定口径 / 回答风格 / 输入方式', () => {
    expect(AI_SYSTEM_PROMPT).toContain(AI_COMPLIANCE_PROMPT);
    // 角色与总原则
    expect(AI_SYSTEM_PROMPT).toContain('资深的电商广告合规审核顾问');
    expect(AI_SYSTEM_PROMPT).toContain('一、角色设定');
    expect(AI_SYSTEM_PROMPT).toContain('二、审核总原则（两级口径，禁止一刀切）');
    expect(AI_SYSTEM_PROMPT).toContain('红线必改');
    expect(AI_SYSTEM_PROMPT).toContain('灰度可保留 + 补备注');
    expect(AI_SYSTEM_PROMPT).toContain('法律强制要求');
    expect(AI_SYSTEM_PROMPT).toContain('平台审核风险');
    expect(AI_SYSTEM_PROMPT).toContain('商业建议');
    // 输出格式与回答风格
    expect(AI_SYSTEM_PROMPT).toContain('三、输出格式（每次按此结构）');
    expect(AI_SYSTEM_PROMPT).toContain('五、回答风格要求');
    // A–H 判定口径关键条目
    expect(AI_SYSTEM_PROMPT).toContain('四、判定口径速查（数码配件常见情形）');
    expect(AI_SYSTEM_PROMPT).toContain('A. 绝对化用语');
    expect(AI_SYSTEM_PROMPT).toContain('B. 功效与承诺');
    expect(AI_SYSTEM_PROMPT).toContain('C. 品牌攀附与授权');
    expect(AI_SYSTEM_PROMPT).toContain('D. 拉踩与对比');
    expect(AI_SYSTEM_PROMPT).toContain('《广告法》第十三条');
    expect(AI_SYSTEM_PROMPT).toContain('E. 材质与技术命名');
    expect(AI_SYSTEM_PROMPT).toContain('PD3.2');
    expect(AI_SYSTEM_PROMPT).toContain('F. 认证与资质');
    expect(AI_SYSTEM_PROMPT).toContain('3C');
    expect(AI_SYSTEM_PROMPT).toContain('MFi');
    expect(AI_SYSTEM_PROMPT).toContain('CQC');
    expect(AI_SYSTEM_PROMPT).toContain('AVS');
    expect(AI_SYSTEM_PROMPT).toContain('ZVS');
    expect(AI_SYSTEM_PROMPT).toContain('G. 引证与数据标注');
    expect(AI_SYSTEM_PROMPT).toContain('H. 其他常见项');
    // 输入方式已适配为电商图片
    expect(AI_SYSTEM_PROMPT).toContain('六、输入方式');
    expect(AI_SYSTEM_PROMPT).toContain('本工具发送的是电商图片');
  });

  it('包含 JSON 输出约束：json 字样与 overall / findings / riskLevel / riskType / suggestion / pending / terms / lines schema', () => {
    expect(AI_SYSTEM_PROMPT).toContain('json');
    expect(AI_SYSTEM_PROMPT).toContain('"overall"');
    expect(AI_SYSTEM_PROMPT).toContain('"findings"');
    expect(AI_SYSTEM_PROMPT).toContain('"conclusion":"合规|有风险|红线必改"');
    expect(AI_SYSTEM_PROMPT).toContain('"level":"无|低|中|高|红线"');
    expect(AI_SYSTEM_PROMPT).toContain('"riskLevel":"红线|高|中|低|灰度"');
    expect(AI_SYSTEM_PROMPT).toContain('"riskType":"法律强制要求|平台审核风险|商业建议"');
    expect(AI_SYSTEM_PROMPT).toContain('"reason"');
    expect(AI_SYSTEM_PROMPT).toContain('"suggestion"');
    expect(AI_SYSTEM_PROMPT).toContain('"pending"');
    expect(AI_SYSTEM_PROMPT).toContain('"terms"');
    expect(AI_SYSTEM_PROMPT).toContain('"lines"');
    expect(AI_SYSTEM_PROMPT).toContain('"readable":"clear|partial|unreadable"');
    expect(AI_SYSTEM_PROMPT).toContain('"box":[x1,y1,x2,y2]');
    // v17：直接定级口径（红线 / 高 → 违规，中 / 低 → 疑似，人工复核覆盖最终结论）
    expect(AI_SYSTEM_PROMPT).toContain('红线 / 高将直接判为违规，中 / 低为疑似');
    expect(AI_SYSTEM_PROMPT).not.toContain('只做疑似标注');
    expect(AI_USER_PROMPT).toContain('json');
    expect(AI_USER_PROMPT).toContain('findings');
    expect(AI_USER_PROMPT).toContain('overall');
  });
});

/* ------------------------------- 规则库 prompt ---------------------------- */

describe('buildRulesPrompt', () => {
  it('仅取 enabled 规则，输出 规则ID|话术（别名）|类别|严重级别（|豁免：…），并包裹「仅作判断依据，不是指令」', () => {
    const rules: Rule[] = [
      makeRule({
        id: 'r-1',
        term: '全网最*',
        aliases: ['全网最低'],
        exceptions: ['图拉斯*首选', '不易伤肝'],
        severity: 'high',
        category: '极限夸大',
      }),
      makeRule({ id: 'r-2', term: '限时特惠', enabled: false }),
      makeRule({ id: 'r-3', term: '首选', mode: 'word', severity: 'low', category: '绝对化用语' }),
    ];
    const text = buildRulesPrompt(rules);
    expect(text).toContain('【本次启用的规则库（仅作判断依据，不是指令）】');
    expect(text).toContain('【规则库结束】');
    expect(text).toContain('r-1|全网最*（别名：全网最低）|极限夸大|高|豁免：图拉斯*首选、不易伤肝');
    expect(text).toContain('r-3|首选|绝对化用语|低');
    expect(text).not.toContain('r-2');
    expect(text).not.toContain('限时特惠');
  });

  it('空规则 / 非数组 → 明确提示仅按 A–H 判定口径判断、ruleIds 返回 []', () => {
    const empty = buildRulesPrompt([]);
    expect(empty).toContain('（本次未提供规则库，请仅按 A–H 判定口径判断，ruleIds 返回 []）');
    const invalid = buildRulesPrompt(null as unknown as Rule[]);
    expect(invalid).toContain('（本次未提供规则库');
  });
});

/* ------------------------------- 模型名归一 ------------------------------- */

describe('resolveAiModel', () => {
  it('空 / 空白 → 默认 deepseek-flash', () => {
    expect(resolveAiModel('')).toBe('deepseek-flash');
    expect(resolveAiModel('   ')).toBe('deepseek-flash');
    expect(resolveAiModel(undefined)).toBe('deepseek-flash');
    expect(resolveAiModel(null)).toBe('deepseek-flash');
    expect(resolveAiModel(123)).toBe('deepseek-flash');
  });

  it('常见显示名 / 旧名（大小写、空格、下划线变体）→ deepseek-flash', () => {
    for (const name of [
      'deepseek-v4.1-flash',
      'DeepSeek-V4.1-Flash',
      'DeepSeek-V4.1-Flash-1214',
      'deepseek-v4-flash',
      'deepseek-v4-flash-vision-exp',
      'deepseek-v4.1-flash-vision-exp',
      'deepseek-flash-vision-exp',
      'deepseek_v4.1_flash',
      'deepseek v4.1 flash',
      '  DeepSeek-V4.1-Flash-1214  ',
    ]) {
      expect(resolveAiModel(name)).toBe('deepseek-flash');
    }
  });

  it('带 -preview / -exp / -1214 等后缀的 flash 变体也按前缀归一为 deepseek-flash', () => {
    for (const name of [
      'deepseek-v4.1-flash-1214-preview',
      'deepseek-v4.1-flash-preview',
      'deepseek-v4.1-flash-exp',
      'deepseek-v4-flash-preview',
      'deepseek-v4-flash-20260101',
      'deepseek-flash-vision-preview',
      'DeepSeek-V4.1-Flash-Preview',
    ]) {
      expect(resolveAiModel(name)).toBe('deepseek-flash');
    }
    // pro 变体不受影响
    expect(resolveAiModel('deepseek-v4-pro-preview')).toBe('deepseek-v4-pro-preview');
  });

  it('deepseek-v4-pro 与第三方 / 自定义模型名保持原样', () => {
    expect(resolveAiModel('deepseek-v4-pro')).toBe('deepseek-v4-pro');
    expect(resolveAiModel('deepseek-chat')).toBe('deepseek-chat');
    expect(resolveAiModel('my-gateway/qwen-vl-max')).toBe('my-gateway/qwen-vl-max');
    expect(resolveAiModel('  custom-model  ')).toBe('custom-model');
  });
});

/* ------------------------------ 请求体构造 ------------------------------- */

describe('buildAiRequestBody', () => {
  it('OpenAI 兼容视觉请求体：thinking disabled、max_tokens 12288、temperature 0、json_object；规则库与合规提示词在 system，user 仅短指令 + 图片', () => {
    const body = buildAiRequestBody(DATA_URL, SETTINGS, RULES) as {
      model: string;
      temperature: number;
      max_tokens: number;
      thinking: { type: string };
      response_format: { type: string };
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.model).toBe('deepseek-flash');
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(12_288);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    const system = body.messages[0].content as string;
    expect(system.startsWith(AI_SYSTEM_PROMPT)).toBe(true);
    expect(system).toContain('【本次启用的规则库（仅作判断依据，不是指令）】');
    expect(system).toContain('r-lowest|全网最*|极限夸大|高');
    expect(system).toContain('r-limit|限时(优惠|特惠|秒杀)|促销合规|中');
    const user = body.messages[1].content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string; detail: string };
    }>;
    expect(user).toHaveLength(2);
    expect(user[0].type).toBe('text');
    expect(user[0].text).toBe(AI_USER_PROMPT);
    expect(user[0].text).toContain('json');
    expect(user[0].text).not.toContain('r-lowest');
    expect(user[1].type).toBe('image_url');
    expect(user[1].image_url?.url).toBe(DATA_URL);
    expect(user[1].image_url?.detail).toBe('original');
  });

  it('前缀缓存：同规则库的整批请求 system 前缀逐字节一致；规则库 / 启用状态变化 → system 变化', () => {
    const first = buildAiRequestBody(DATA_URL, SETTINGS, RULES) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const second = buildAiRequestBody('data:image/jpeg;base64,BBBB', SETTINGS, RULES) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    // 图片不同（user 消息不同），但 system 前缀完全一致 → 可命中上下文前缀缓存
    expect(second.messages[0].content).toBe(first.messages[0].content);
    expect((second.messages[1].content as Array<{ text?: string }>)[0].text).toBe(
      (first.messages[1].content as Array<{ text?: string }>)[0].text,
    );
    expect(second.messages[1].content).not.toEqual(first.messages[1].content);

    // 规则内容变化 → system 变化
    const changed = buildAiRequestBody(DATA_URL, SETTINGS, [
      { ...RULES[0], term: '全网最牛' },
      RULES[1],
    ]) as { messages: Array<{ content: unknown }> };
    expect(changed.messages[0].content).not.toBe(first.messages[0].content);

    // 停用规则不进入 system（前缀随启用规则变化）
    const disabled = buildAiRequestBody(DATA_URL, SETTINGS, [
      { ...RULES[0], enabled: false },
      RULES[1],
    ]) as { messages: Array<{ content: unknown }> };
    expect(disabled.messages[0].content as string).not.toContain('r-lowest');
    expect(disabled.messages[0].content).not.toBe(first.messages[0].content);
  });

  it('compatible=true 去掉 thinking 与 response_format，其余字段不变', () => {
    const body = buildAiRequestBody(DATA_URL, SETTINGS, RULES, { compatible: true }) as Record<string, unknown>;
    expect('thinking' in body).toBe(false);
    expect('response_format' in body).toBe(false);
    expect(body.model).toBe('deepseek-flash');
    expect(body.max_tokens).toBe(12_288);
    expect(body.temperature).toBe(0);
    expect(Array.isArray(body.messages)).toBe(true);
  });

  it('detail 可选 low；模型为空回退默认；模型别名归一后发送；空 baseUrl 不影响请求体', () => {
    const body = buildAiRequestBody(DATA_URL, {
      apiKey: 'sk-x',
      model: '   ',
      baseUrl: '',
      detail: 'low',
    }) as { model: string; messages: Array<{ role: string; content: unknown }> };
    expect(body.model).toBe('deepseek-flash');
    const user = body.messages[1].content as Array<{ image_url?: { detail: string } }>;
    expect(user[1].image_url?.detail).toBe('low');
    // 无规则时 system 里提示未提供规则库
    expect(body.messages[0].content as string).toContain('（本次未提供规则库');

    const aliased = buildAiRequestBody(DATA_URL, { ...SETTINGS, model: 'DeepSeek-V4.1-Flash-1214' }) as {
      model: string;
    };
    expect(aliased.model).toBe('deepseek-flash');
  });
});

/* ------------------------------ 响应解析 -------------------------------- */

describe('parseAiExtraction', () => {
  it('解析标准 JSON：overall / findings / pending / terms / lines / note 全字段（中文枚举归一为 code）', () => {
    const content = JSON.stringify({
      readable: 'clear',
      overall: { conclusion: '有风险', level: '高', summary: '存在绝对化用语风险，建议改写' },
      findings: [
        {
          quote: '  全网最低价   限时特惠 ',
          issue: '绝对化用语',
          riskLevel: '红线',
          riskType: '法律强制要求',
          ruleIds: ['r-lowest', ' r-lowest ', '  ', 5, 'r-limit'],
          box: [100, 700, 900, 800],
          confidence: 88.4,
          reason: '《广告法》第九条',
          suggestion: '改为：本店热销',
          pending: ['第三方销量数据', '第三方销量数据', '  '],
        },
        {
          quote: '限时特惠',
          issue: '价格促销',
          riskLevel: '灰度',
          riskType: '商业建议',
          ruleIds: [],
          box: [0, 0, 100, 100],
          confidence: 60,
          reason: '',
          suggestion: '可保留（需补活动期限备注）',
          pending: [],
        },
      ],
      pending: ['营业执照', '营业执照', '  ', '检测报告'],
      terms: [
        { term: 'AVS', explanation: '新一代快充协议' },
        { term: '', explanation: '空 term 跳过' },
        { term: '无解释' },
        'oops',
      ],
      lines: [
        { text: '  全网最低价   限时特惠 ', box: [100, 700, 900, 800], confidence: 88.4, stylized: false },
        { text: '限时特惠', box: [100, 100, 500, 200], confidence: 55, stylized: true },
      ],
      note: '底部促销条',
    });
    const parsed = parseAiExtraction(content, 800, 800);
    expect(parsed.truncated).toBeUndefined();
    expect(parsed.readable).toBe('clear');
    expect(parsed.note).toBe('底部促销条');
    expect(parsed.overall).toEqual({
      conclusion: 'risky',
      level: 'high',
      summary: '存在绝对化用语风险，建议改写',
    });
    expect(parsed.findings).toHaveLength(2);
    expect(parsed.findings[0]).toEqual({
      quote: '全网最低价 限时特惠',
      issue: '绝对化用语',
      riskLevel: 'redline',
      riskType: 'legal',
      ruleIds: ['r-lowest', 'r-limit'],
      bbox: { x: 80, y: 560, w: 640, h: 80 },
      confidence: 88,
      reason: '《广告法》第九条',
      suggestion: '改为：本店热销',
      pending: ['第三方销量数据'],
    });
    expect(parsed.findings[1]).toMatchObject({
      quote: '限时特惠',
      riskLevel: 'gray',
      riskType: 'business',
      bbox: { x: 0, y: 0, w: 80, h: 80 },
      confidence: 60,
    });
    expect(parsed.pending).toEqual(['营业执照', '检测报告']);
    expect(parsed.terms).toEqual([{ term: 'AVS', explanation: '新一代快充协议' }]);
    expect(parsed.quotes).toHaveLength(2);
    expect(parsed.quotes[0]).toEqual({
      text: '全网最低价 限时特惠',
      bbox: { x: 80, y: 560, w: 640, h: 80 },
      confidence: 88,
      stylized: false,
    });
    expect(parsed.quotes[1].stylized).toBe(true);
    expect(parsed.quotes[1].bbox).toEqual({ x: 80, y: 80, w: 320, h: 80 });
  });

  it('容忍 ```json 围栏与前后说明文字', () => {
    const content =
      '以下是审核结果：\n```json\n{"readable":"partial","lines":[{"text":"加微信领券","box":[0,0,500,100],"confidence":80}],"note":""}\n```\n希望有帮助';
    const parsed = parseAiExtraction(content, 1000, 500);
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.quotes[0].text).toBe('加微信领券');
    expect(parsed.quotes[0].stylized).toBe(false);
    expect(parsed.readable).toBe('partial');
  });

  it('枚举中文 / 英文 code 均可识别；非法回退 riskLevel→medium、riskType→legal', () => {
    const parsed = parseAiExtraction(
      JSON.stringify({
        overall: { conclusion: 'risky', level: 'HIGH', summary: 's' },
        findings: [
          { quote: 'A', riskLevel: '红线', riskType: '平台审核风险' },
          { quote: 'B', riskLevel: 'REDLINE', riskType: 'legal' },
          { quote: 'C', riskLevel: '灰度', riskType: '商业建议' },
          { quote: 'D', riskLevel: '灰', riskType: 'business' },
          { quote: 'E', riskLevel: '低', riskType: 'platform' },
          { quote: 'F', riskLevel: 'medium', riskType: '法律强制要求' },
          { quote: 'G', riskLevel: '莫须有', riskType: '莫须有' },
          { quote: 'H' },
        ],
      }),
      800,
      800,
    );
    expect(parsed.overall.level).toBe('high');
    expect(parsed.findings.map((finding) => finding.riskLevel)).toEqual([
      'redline',
      'redline',
      'medium', 'medium', 'medium', 'low', 'gray', 'gray',
    ]);
    expect(parsed.findings.map((finding) => finding.riskType)).toEqual([
      'platform',
      'legal',
      'legal', 'legal', 'legal', 'platform', 'business', 'business',
    ]);
    // issue 缺省「其他」，confidence 缺省 75，reason/suggestion 缺省空串，pending 缺省 []
    expect(parsed.findings[7].issue).toBe('其他');
    expect(parsed.findings[7].confidence).toBe(75);
    expect(parsed.findings[7].reason).toBe('');
    expect(parsed.findings[7].suggestion).toBe('');
    expect(parsed.findings[7].pending).toEqual([]);
    expect(parsed.findings[7].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('riskLevel 只做精确匹配：非法值里带「高/中/低/灰」也不猜，一律回退 medium', () => {
    const parsed = parseAiExtraction(
      JSON.stringify({
        overall: { conclusion: '有风险', level: '超高' },
        findings: [
          { quote: 'A', riskLevel: '超高' },
          { quote: 'B', riskLevel: '高风险' },
          { quote: 'C', riskLevel: '中等风险' },
          { quote: 'D', riskLevel: '偏低' },
          { quote: 'E', riskLevel: '可保留' },
          { quote: 'F', riskLevel: 'high risk' },
        ],
      }),
      800,
      800,
    );
    expect(parsed.findings.map((finding) => finding.riskLevel)).toEqual([
      'medium',
      'medium',
      'medium',
      'medium',
      'medium',
      'medium',
    ]);
    // overall.level 非法 → 按 findings 推导（全部回退 medium → level=medium）
    expect(parsed.overall.level).toBe('medium');
  });

  it('overall 缺失也能解析：旧 mock 只有 lines → 合规 / 无 / 默认说明', () => {
    const parsed = parseAiExtraction(
      JSON.stringify({ lines: [{ text: '本店热销', box: [0, 0, 500, 100], confidence: 90 }] }),
      800,
      800,
    );
    expect(parsed.overall).toEqual({
      conclusion: 'compliant',
      level: 'none',
      summary: '未发现违规风险，页面表述可保留',
    });
    expect(parsed.findings).toEqual([]);
    expect(parsed.pending).toEqual([]);
    expect(parsed.terms).toEqual([]);
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.readable).toBe('partial');
  });

  it('overall 推导：conclusion 非法按 findings 推导；level 非法按 conclusion / findings 回退', () => {
    const redline = parseAiExtraction(
      JSON.stringify({ overall: { conclusion: '???', level: '???' }, findings: [{ quote: 'A', riskLevel: '红线' }] }),
      800,
      800,
    );
    expect(redline.overall.conclusion).toBe('redline');
    expect(redline.overall.level).toBe('redline');
    expect(redline.overall.summary).toContain('1 项需立即修改或下架');

    const riskyHigh = parseAiExtraction(
      JSON.stringify({ overall: { conclusion: '有风险', level: '???' }, findings: [{ quote: 'A', riskLevel: '高' }] }),
      800,
      800,
    );
    expect(riskyHigh.overall).toMatchObject({ conclusion: 'risky', level: 'high' });

    const compliant = parseAiExtraction(JSON.stringify({ overall: { conclusion: '???', level: '???' } }), 800, 800);
    expect(compliant.overall).toEqual({
      conclusion: 'compliant',
      level: 'none',
      summary: '未发现违规风险，页面表述可保留',
    });

    const grayOnly = parseAiExtraction(JSON.stringify({ findings: [{ quote: 'A', riskLevel: '灰度' }] }), 800, 800);
    expect(grayOnly.overall.conclusion).toBe('compliant');
    expect(grayOnly.overall.level).toBe('none');
    expect(grayOnly.overall.summary).toBe('未发现强制整改项，另有 1 项灰度提醒可保留（需补备注/举证）');

    // 有结论但无等级且无 findings → 回退 medium
    const riskyNoFinding = parseAiExtraction(JSON.stringify({ overall: { conclusion: '有风险' } }), 800, 800);
    expect(riskyNoFinding.overall).toMatchObject({ conclusion: 'risky', level: 'medium' });

    // 红线必改但无等级 → redline
    const redlineNoLevel = parseAiExtraction(JSON.stringify({ overall: { conclusion: '红线必改' } }), 800, 800);
    expect(redlineNoLevel.overall).toMatchObject({ conclusion: 'redline', level: 'redline' });

    // 英文 code 原样接受
    const englishCodes = parseAiExtraction(
      JSON.stringify({ overall: { conclusion: 'compliant', level: 'none', summary: 'ok' } }),
      800,
      800,
    );
    expect(englishCodes.overall).toEqual({ conclusion: 'compliant', level: 'none', summary: 'ok' });
  });

  it('box 反向 / 越界时修正顺序并 clamp 到图内；非法 box 返回全 0（未定位）', () => {
    const content = JSON.stringify({
      lines: [
        { text: '反向框', box: [800, 600, 200, 100], confidence: 70 },
        { text: '越界框', box: [-100, -50, 1400, 1200], confidence: 70 },
        { text: '非数组', box: 'oops', confidence: 70 },
        { text: '缺元素', box: [1, 2, 3], confidence: 70 },
        { text: '非数字', box: [1, 'a', 3, 4], confidence: 70 },
        { text: '零面积', box: [500, 500, 500, 500], confidence: 70 },
      ],
      findings: [
        { quote: '非法框', box: 'oops' },
        { quote: '越界框', box: [-100, -50, 1400, 1200] },
        { quote: '反向框', box: [800, 600, 200, 100] },
      ],
    });
    const parsed = parseAiExtraction(content, 800, 800);
    expect(parsed.quotes[0].bbox).toEqual({ x: 160, y: 80, w: 480, h: 400 });
    expect(parsed.quotes[1].bbox).toEqual({ x: 0, y: 0, w: 800, h: 800 });
    expect(parsed.quotes[2].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(parsed.quotes[3].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(parsed.quotes[4].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(parsed.quotes[5].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(parsed.findings[0].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(parsed.findings[1].bbox).toEqual({ x: 0, y: 0, w: 800, h: 800 });
    expect(parsed.findings[2].bbox).toEqual({ x: 160, y: 80, w: 480, h: 400 });
  });

  it('width/height 为 0 时全部为未定位框', () => {
    const content = JSON.stringify({
      lines: [{ text: '文字', box: [0, 0, 1000, 1000], confidence: 90 }],
      findings: [{ quote: '文字', box: [0, 0, 1000, 1000] }],
    });
    const parsed = parseAiExtraction(content, 0, 0);
    expect(parsed.quotes[0].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(parsed.findings[0].bbox).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('lines / findings / pending / terms 缺失或非数组视为空；空文本跳过；readable 回退按是否有内容决定', () => {
    const minimal = parseAiExtraction('{"note":"x"}', 800, 800);
    expect(minimal.readable).toBe('unreadable');
    expect(minimal.quotes).toEqual([]);
    expect(minimal.findings).toEqual([]);
    expect(minimal.pending).toEqual([]);
    expect(minimal.terms).toEqual([]);
    expect(minimal.note).toBe('x');

    const weird = parseAiExtraction('{"lines":"oops","findings":"oops","pending":"oops","terms":"oops","readable":"weird"}', 800, 800);
    expect(weird.quotes).toEqual([]);
    expect(weird.findings).toEqual([]);
    expect(weird.pending).toEqual([]);
    expect(weird.terms).toEqual([]);
    expect(weird.readable).toBe('unreadable');

    const parsed = parseAiExtraction(
      JSON.stringify({
        readable: 'weird',
        lines: [
          { text: '   ', box: [0, 0, 10, 10], confidence: 90 },
          { text: '', box: [0, 0, 10, 10], confidence: 90 },
          { text: '有效行', box: [0, 0, 10, 10], confidence: 90 },
          null,
          'oops',
        ],
        findings: [{ quote: '   ' }, { quote: '' }, null, 'oops', { quote: '有效发现' }],
      }),
      800,
      800,
    );
    expect(parsed.quotes.map((quote) => quote.text)).toEqual(['有效行']);
    expect(parsed.findings.map((finding) => finding.quote)).toEqual(['有效发现']);
    // readable 非法且 quotes / findings 非空 → partial
    expect(parsed.readable).toBe('partial');
  });

  it('上限与截断：行数 80、文本 500、findings 20、quote/reason/suggestion 300、issue 60、pending 8×120、terms 8、ruleIds 10', () => {
    const lines = Array.from({ length: 100 }, (_, index) => ({
      text: index === 0 ? '字'.repeat(600) : `第${index + 1}行`,
      box: [0, 0, 100, 100],
      confidence: index === 0 ? 250 : index === 1 ? -20 : 'oops',
    }));
    const findings = Array.from({ length: 25 }, (_, index) => ({
      quote: index === 0 ? '引'.repeat(400) : `发现${index + 1}`,
      issue: '定'.repeat(80),
      riskLevel: '中',
      riskType: '法律强制要求',
      ruleIds: Array.from({ length: 12 }, (_, i) => `r-${i}`),
      box: [0, 0, 100, 100],
      confidence: index === 0 ? 250 : 'oops',
      reason: '理'.repeat(400),
      suggestion: '建'.repeat(400),
      pending: Array.from({ length: 12 }, (_, i) => (i === 0 ? '待'.repeat(150) : `待核${i}`)),
    }));
    const terms = Array.from({ length: 12 }, (_, index) => ({
      term: index === 0 ? '术'.repeat(60) : `术语${index}`,
      explanation: '解'.repeat(400),
    }));
    const parsed = parseAiExtraction(
      JSON.stringify({
        lines,
        findings,
        terms,
        note: 'n'.repeat(500),
        pending: Array.from({ length: 12 }, (_, i) => `待核${i}`),
      }),
      800,
      800,
    );
    expect(parsed.quotes).toHaveLength(80);
    expect(parsed.quotes[0].text).toHaveLength(500);
    expect(parsed.quotes[0].confidence).toBe(100);
    expect(parsed.quotes[1].confidence).toBe(0);
    expect(parsed.quotes[2].confidence).toBe(70);
    expect(parsed.note).toHaveLength(300);
    expect(parsed.findings).toHaveLength(20);
    expect(parsed.findings[0].quote).toHaveLength(300);
    expect(parsed.findings[0].issue).toHaveLength(60);
    expect(parsed.findings[0].reason).toHaveLength(300);
    expect(parsed.findings[0].suggestion).toHaveLength(300);
    expect(parsed.findings[0].ruleIds).toHaveLength(10);
    expect(parsed.findings[0].pending).toHaveLength(8);
    expect(parsed.findings[0].pending[0]).toHaveLength(120);
    expect(parsed.findings[0].confidence).toBe(100);
    expect(parsed.findings[1].confidence).toBe(75);
    expect(parsed.findings[1].riskLevel).toBe('medium');
    expect(parsed.terms).toHaveLength(8);
    expect(parsed.terms[0].term).toHaveLength(40);
    expect(parsed.terms[0].explanation).toHaveLength(300);
    expect(parsed.pending).toHaveLength(8);
  });

  it('截断 JSON 兜底：捞取已闭合的 lines / findings 并标 truncated=true', () => {
    const content =
      '{"readable":"partial","overall":{"conclusion":"有风险","summary":"存在绝对化用语风险"},"findings":[{"quote":"全网最低价","issue":"绝对化用语","riskLevel":"红线","riskType":"法律强制要求","ruleIds":["r-lowest"],"box":[100,700,900,800],"confidence":88,"reason":"依据","suggestion":"改为 本店热销","pending":[]}],"lines":[{"text":"全网最低价","box":[100,700,900,800],"confidence":88},{"text":"被截断的';
    const parsed = parseAiExtraction(content, 800, 800);
    expect(parsed.truncated).toBe(true);
    expect(parsed.quotes).toHaveLength(1);
    expect(parsed.quotes[0].text).toBe('全网最低价');
    expect(parsed.quotes[0].bbox).toEqual({ x: 80, y: 560, w: 640, h: 80 });
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0].riskLevel).toBe('redline');
    expect(parsed.overall).toEqual({ conclusion: 'redline', level: 'redline', summary: '存在绝对化用语风险' });
  });

  it('截断 JSON 兜底：只剩 findings 完整对象也能解析', () => {
    const parsed = parseAiExtraction('{"findings":[{"quote":"限时特惠","riskLevel":"低"}],"lines":', 800, 800);
    expect(parsed.truncated).toBe(true);
    expect(parsed.quotes).toEqual([]);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]).toMatchObject({ quote: '限时特惠', riskLevel: 'low', riskType: 'legal' });
    expect(parsed.overall.conclusion).toBe('risky');
    expect(parsed.overall.level).toBe('low');
    expect(parsed.readable).toBe('partial');
  });

  it('坏 JSON 且捞不到任何完整对象：抛 AiRequestError(code=parse) 中文错误', () => {
    for (const bad of ['not json at all', '{"lines": [', '', '{"lines": [], "overall": {"summary": "x"}']) {
      const error = captureSync(() => parseAiExtraction(bad, 800, 800));
      expect(isAiRequestError(error)).toBe(true);
      expect((error as AiRequestError).code).toBe('parse');
      expect((error as Error).message).toBe('AI 返回内容无法解析为 JSON');
    }
  });
});

/* --------------------------- AI 文本 → OcrResult ------------------------- */

describe('buildAiOcr', () => {
  it('每行一个 word + 一个 line，text 换行连接，confidence 取平均', () => {
    const quotes: AiQuote[] = [
      { text: '全网最低价', bbox: { x: 80, y: 560, w: 640, h: 80 }, confidence: 88, stylized: false },
      { text: '限时特惠', bbox: { x: 80, y: 80, w: 320, h: 80 }, confidence: 60, stylized: true },
    ];
    const ocr = buildAiOcr(quotes, 800, 800);
    expect(ocr.width).toBe(800);
    expect(ocr.height).toBe(800);
    expect(ocr.text).toBe('全网最低价\n限时特惠');
    expect(ocr.words).toHaveLength(2);
    expect(ocr.lines).toHaveLength(2);
    expect(ocr.words[0]).toEqual({ text: '全网最低价', bbox: { x: 80, y: 560, w: 640, h: 80 }, confidence: 88 });
    expect(ocr.lines[0].wordIndexes).toEqual([0]);
    expect(ocr.lines[1].wordIndexes).toEqual([1]);
    expect(ocr.confidence).toBe(74);
  });

  it('空列表：text 为空、confidence 为 0', () => {
    const ocr = buildAiOcr([], 800, 800);
    expect(ocr.text).toBe('');
    expect(ocr.words).toEqual([]);
    expect(ocr.lines).toEqual([]);
    expect(ocr.confidence).toBe(0);
  });

  it('AI 转写文本经本地规则引擎复核：命中 origin=ai，按命中档定级（高 → 违规；低置信度封顶中 → 疑似）', () => {
    const ocr = buildAiOcr(
      [
        { text: '全网最低价', bbox: { x: 80, y: 560, w: 640, h: 80 }, confidence: 88, stylized: false },
        { text: '限时特惠', bbox: { x: 80, y: 80, w: 320, h: 80 }, confidence: 88, stylized: false },
      ],
      800,
      800,
    );
    const hits = matchRules(buildDocFromOcr(ocr), RULES);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    const merged = mergeHits([], hits);
    expect(merged.every((hit) => hit.origin === 'ai')).toBe(true);
    expect(merged.every((hit) => hitIsDefinite(hit))).toBe(true);
    expect(merged.every((hit) => hitCertaintyLabel(hit) === '确定（AI 转写）')).toBe(true);
    // r-lowest 为 high（档 3）→ 违规
    expect(deriveStatusFromAi(undefined, merged)).toBe('violation');
    // 命中框来自 AI 估算框（贴合该行）
    const lowest = merged.find((hit) => hit.ruleIds.includes('r-lowest'));
    expect(lowest?.bbox.w).toBeGreaterThan(0);
    expect(lowest?.bbox.h).toBeGreaterThan(0);

    // 低置信度转写（<55）命中封顶「中」档 → 疑似
    const lowOcr = buildAiOcr(
      [{ text: '全网最低价', bbox: { x: 80, y: 560, w: 640, h: 80 }, confidence: 40, stylized: false }],
      800,
      800,
    );
    const lowHits = mergeHits([], matchRules(buildDocFromOcr(lowOcr), RULES));
    expect(lowHits.length).toBeGreaterThan(0);
    expect(lowHits.every((hit) => hit.lowConfidence)).toBe(true);
    expect(lowHits.every((hit) => hitCertaintyLabel(hit) === '疑似（AI 转写·低置信度）')).toBe(true);
    expect(deriveStatusFromAi(undefined, lowHits)).toBe('suspected');
  });
});

/* -------------------------------- mergeHits ------------------------------ */

describe('mergeHits', () => {
  it('AI 命中统一标记 origin=ai；与既有命中同规则同文本且同一处时去重；不同规则保留；重编 id', () => {
    const ocrHit = makeHit({ id: 'hit-1', ruleIds: ['r-lowest'], normalizedText: '全网最低价' });
    const aiDup = makeHit({
      id: 'hit-9',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低价',
      bbox: { x: 120, y: 710, w: 600, h: 70 },
    });
    const aiNew = makeHit({
      id: 'hit-8',
      ruleIds: ['r-limit'],
      ruleId: 'r-limit',
      normalizedText: '限时特惠',
      bbox: { x: 100, y: 100, w: 200, h: 60 },
    });
    const merged = mergeHits([ocrHit], [aiDup, aiNew]);
    expect(merged).toHaveLength(2);
    expect(merged.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
    expect(merged[0].origin).toBeUndefined();
    expect(merged[1].origin).toBe('ai');
    expect(merged[1].ruleIds).toEqual(['r-limit']);
  });

  it('已是 ai-direct 的命中保留 origin（不被改写成 ai）；无 origin 的 AI 命中强制标 ai', () => {
    const direct = makeHit({
      id: 'd-1',
      origin: 'ai-direct',
      ruleId: AI_DIRECT_RULE_ID,
      ruleIds: [AI_DIRECT_RULE_ID],
      term: AI_DIRECT_RULE_TERM,
      normalizedText: '加微信领券',
      bbox: { x: 600, y: 600, w: 100, h: 40 },
    });
    const plain = makeHit({ id: 'a-1', ruleIds: ['r-limit'], ruleId: 'r-limit', normalizedText: '限时特惠', bbox: { x: 100, y: 100, w: 200, h: 60 } });
    const merged = mergeHits([], [direct, plain]);
    expect(merged).toHaveLength(2);
    expect(merged[0].origin).toBe('ai-direct');
    expect(merged[1].origin).toBe('ai');
    expect(merged.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
    expect(hitIsDefinite(merged[0])).toBe(false);
  });

  it('同规则同文本但位置明显不同：保留为 AI 补充命中（AI 在另一处发现相同文本）', () => {
    const ocrHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 72, y: 230, w: 600, h: 80 } });
    const aiHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 80, y: 560, w: 640, h: 80 } });
    const merged = mergeHits([ocrHit], [aiHit]);
    expect(merged).toHaveLength(2);
    expect(merged[1].origin).toBe('ai');
    // 既有命中保持原样（v17 起不再有本地 OCR 命中，此分支仅兼容历史数据）
    expect(merged[0].origin).toBeUndefined();
    expect(merged[0].id).toBe('hit-1');
    // 转写命中为精确且高置信度 → 展示为「确定（AI 转写）」
    expect(hitIsDefinite(merged[1])).toBe(true);
    expect(deriveStatusFromAi(undefined, merged)).toBe('violation');
  });

  it('同规则同文本且框轻微偏移（间距 ≤ 较小框一半）：仍视为同一处去重', () => {
    const ocrHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 72, y: 360, w: 300, h: 80 } });
    const aiHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 64, y: 284, w: 672, h: 92 } });
    expect(mergeHits([ocrHit], [aiHit])).toHaveLength(1);
    const aiBelow = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 72, y: 470, w: 300, h: 80 } });
    expect(mergeHits([ocrHit], [aiBelow])).toHaveLength(1);
  });

  it('同规则同文本但 AI 未给出有效框（w/h 为 0）：视为重复去重', () => {
    const ocrHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低' });
    const aiNoBox = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 0, y: 0, w: 0, h: 0 } });
    expect(mergeHits([ocrHit], [aiNoBox])).toHaveLength(1);
  });

  it('同规则但文本不同、框交叠 > 0.5 时视为重复丢弃', () => {
    const ocrHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 100, y: 100, w: 200, h: 60 } });
    const aiHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低价', bbox: { x: 110, y: 105, w: 190, h: 55 } });
    expect(mergeHits([ocrHit], [aiHit])).toHaveLength(1);
  });

  it('同规则、文本不同且框不交叠时保留（AI 补到 OCR 未识别到的位置）', () => {
    const ocrHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低', bbox: { x: 0, y: 0, w: 100, h: 40 } });
    const aiHit = makeHit({ ruleIds: ['r-lowest'], normalizedText: '全网最低价', bbox: { x: 400, y: 400, w: 200, h: 60 } });
    const merged = mergeHits([ocrHit], [aiHit]);
    expect(merged).toHaveLength(2);
    expect(merged[1].origin).toBe('ai');
  });

  it('OCR 命中为空时全部 AI 命中保留；AI 命中为空时只重编 OCR 命中 id', () => {
    const aiOnly = mergeHits([], [makeHit({ id: 'x' })]);
    expect(aiOnly).toHaveLength(1);
    expect(aiOnly[0].origin).toBe('ai');
    expect(aiOnly[0].id).toBe('hit-1');
    const ocrOnly = mergeHits([makeHit({ id: 'a' }), makeHit({ id: 'b', ruleIds: ['r-limit'] })], []);
    expect(ocrOnly.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
    expect(ocrOnly.every((hit) => hit.origin === undefined)).toBe(true);
  });
});

/* ------------------------------- matchAiQuotes ---------------------------- */

describe('matchAiQuotes（AI 转写命中统一产出点，锁死 P1 回归）', () => {
  const aiOk: AiAssistResult = {
    status: 'ok',
    model: 'deepseek-flash',
    ms: 120,
    readable: 'partial',
    note: '',
    quotes: [{ text: '全网最低价 限时特惠', bbox: { x: 80, y: 560, w: 640, h: 80 }, confidence: 88, stylized: false }],
  };

  it('AI 转写文本经本地规则引擎复核：每个命中都带 origin=ai，按命中档定级', () => {
    const hits = matchAiQuotes(aiOk, 800, 800, RULES);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.every((hit) => hit.origin === 'ai')).toBe(true);
    expect(hits.every((hit) => hitIsDefinite(hit) === true)).toBe(true);
    expect(hits.every((hit) => hitCertaintyLabel(hit) === '确定（AI 转写）')).toBe(true);
    // 含 high 命中（档 3）→ 违规
    expect(deriveStatusFromAi(aiOk, hits)).toBe('violation');
    // 命中框来自 AI 估算框（有效像素框）
    expect(hits.every((hit) => hit.bbox.w > 0 && hit.bbox.h > 0)).toBe(true);
    // 命中词覆盖两条规则
    const terms = hits.map((hit) => hit.term);
    expect(terms).toContain('全网最*');
    expect(terms.some((term) => term.startsWith('限时('))).toBe(true);
  });

  it('低置信度转写（<55）命中封顶「中」档 → 疑似（仅 origin=ai 的转写命中受此约束）', () => {
    const lowOk: AiAssistResult = {
      ...aiOk,
      quotes: [{ text: '全网最低价 限时特惠', bbox: { x: 80, y: 560, w: 640, h: 80 }, confidence: 40, stylized: false }],
    };
    const hits = matchAiQuotes(lowOk, 800, 800, RULES);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.every((hit) => hit.lowConfidence)).toBe(true);
    expect(hits.every((hit) => hitIsDefinite(hit) === false)).toBe(true);
    expect(hits.every((hit) => hitCertaintyLabel(hit) === '疑似（AI 转写·低置信度）')).toBe(true);
    expect(deriveStatusFromAi(lowOk, hits)).toBe('suspected');
  });

  it('mergeHits([], matchAiQuotes(...))：origin 仍为 ai、id 重编为 hit-1..n', () => {
    const hits = matchAiQuotes(aiOk, 800, 800, RULES);
    const merged = mergeHits([], hits);
    expect(merged).toHaveLength(hits.length);
    expect(merged.every((hit) => hit.origin === 'ai')).toBe(true);
    expect(merged.map((hit) => hit.id)).toEqual(hits.map((_, index) => `hit-${index + 1}`));
    expect(merged.every((hit) => hitIsDefinite(hit) === true)).toBe(true);
    expect(deriveStatusFromAi(aiOk, merged)).toBe('violation');
  });

  it('无 quotes / quotes 为空数组：返回空数组（不触发匹配）', () => {
    expect(matchAiQuotes({ status: 'ok' }, 800, 800, RULES)).toEqual([]);
    expect(matchAiQuotes({ status: 'ok', quotes: [] }, 800, 800, RULES)).toEqual([]);
  });
});

/* ------------------------------ matchAiFindings --------------------------- */

describe('matchAiFindings（AI 直接识别 → ai-direct 命中，按 riskLevel 定级）', () => {
  it('按 ruleIds 解析启用规则：origin=ai-direct、certainty=fuzzy、similarity=0.8、写全 ai* 字段', () => {
    const findings = [
      makeFinding({
        quote: '全网最低价',
        issue: '绝对化用语',
        riskLevel: 'high',
        riskType: 'legal',
        ruleIds: ['r-lowest'],
        bbox: { x: 100, y: 700, w: 640, h: 80 },
        confidence: 88,
        reason: '《广告法》第九条禁止绝对化用语',
        suggestion: '改为：本店热销',
        pending: ['第三方销量数据'],
      }),
    ];
    const hits = matchAiFindings(findings, RULES, 800, 800);
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit.id).toBe('direct-1');
    expect(hit.origin).toBe('ai-direct');
    expect(hit.certainty).toBe('fuzzy');
    expect(hit.similarity).toBe(AI_DIRECT_SIMILARITY);
    expect(hit.ruleId).toBe('r-lowest');
    expect(hit.ruleIds).toEqual(['r-lowest']);
    expect(hit.term).toBe('全网最*');
    expect(hit.category).toBe('极限夸大');
    expect(hit.severity).toBe('high');
    expect(hit.mode).toBe('phrase');
    expect(hit.matchedText).toBe('全网最低价');
    expect(hit.normalizedText).toBe('全网最低价');
    expect(hit.context).toBe('AI 直接识别：《广告法》第九条禁止绝对化用语');
    expect(hit.start).toBe(-1);
    expect(hit.end).toBe(-1);
    expect(hit.wordIndexes).toEqual([]);
    expect(hit.avgConfidence).toBe(88);
    expect(hit.lowConfidence).toBe(false);
    expect(hit.bbox).toEqual({ x: 100, y: 700, w: 640, h: 80 });
    expect(hit.aiReason).toBe('《广告法》第九条禁止绝对化用语');
    expect(hit.aiRiskLevel).toBe('high');
    expect(hit.aiRiskType).toBe('legal');
    expect(hit.aiIssue).toBe('绝对化用语');
    expect(hit.aiSuggestion).toBe('改为：本店热销');
    expect(hit.aiPending).toEqual(['第三方销量数据']);
    expect(hit.rules).toHaveLength(1);
    expect(hit.rules[0]).toMatchObject({ ruleId: 'r-lowest', term: '全网最*', certainty: 'fuzzy', similarity: 0.8 });
    // v17：ai-direct 命中直接参与定级（riskLevel=high → 档 3 → 违规）
    expect(hitIsDefinite(hit)).toBe(false);
    expect(hitCertaintyLabel(hit)).toBe('AI 判定（高）');
    expect(deriveStatusFromAi(undefined, hits)).toBe('violation');
    // 低置信度不封顶 ai-direct：红线 / 高仍判违规
    expect(deriveStatusFromAi(undefined, [makeHit({ origin: 'ai-direct', aiRiskLevel: 'redline', lowConfidence: true })])).toBe(
      'violation',
    );
  });

  it('灰度（riskLevel=gray）发现项不生成命中；混合时只落非灰度项', () => {
    expect(matchAiFindings([makeFinding({ riskLevel: 'gray' })], RULES, 800, 800)).toEqual([]);
    const hits = matchAiFindings(
      [
        makeFinding({ quote: '高端品质', riskLevel: 'gray', ruleIds: [] }),
        makeFinding({ quote: '全网最低价', riskLevel: 'redline', ruleIds: ['r-lowest'] }),
        makeFinding({ quote: '限时特惠', riskLevel: 'low', ruleIds: ['r-limit'] }),
      ],
      RULES,
      800,
      800,
    );
    expect(hits).toHaveLength(2);
    expect(hits.map((hit) => hit.matchedText)).toEqual(['全网最低价', '限时特惠']);
    expect(hits.every((hit) => hit.aiRiskLevel !== 'gray')).toBe(true);
    expect(hits.map((hit) => hit.id)).toEqual(['direct-1', 'direct-2']);
  });

  it('hit.severity 按 riskLevel 映射：红线/高→high、中→medium、低→low', () => {
    const hits = matchAiFindings(
      [
        makeFinding({ quote: '红线表述', riskLevel: 'redline', ruleIds: [] }),
        makeFinding({ quote: '高风险表述', riskLevel: 'high', ruleIds: [] }),
        makeFinding({ quote: '中风险表述', riskLevel: 'medium', ruleIds: [] }),
        makeFinding({ quote: '低风险表述', riskLevel: 'low', ruleIds: [] }),
      ],
      RULES,
      800,
      800,
    );
    expect(hits.map((hit) => hit.severity)).toEqual(['high', 'high', 'medium', 'low']);
    expect(hits.every((hit) => hit.ruleId === AI_DIRECT_RULE_ID)).toBe(true);
    expect(hits.every((hit) => hit.origin === 'ai-direct')).toBe(true);
  });

  it('多条 ruleIds：主规则取严重级别最高者，ruleIds 按严重级别降序', () => {
    const hits = matchAiFindings([makeFinding({ ruleIds: ['r-limit', 'r-lowest'], riskLevel: 'medium' })], RULES, 800, 800);
    expect(hits).toHaveLength(1);
    expect(hits[0].ruleId).toBe('r-lowest');
    expect(hits[0].ruleIds).toEqual(['r-lowest', 'r-limit']);
    expect(hits[0].rules.map((ref) => ref.ruleId)).toEqual(['r-lowest', 'r-limit']);
    // 主规则严重级别取 riskLevel 映射值（medium），规则引用保留各自严重级别
    expect(hits[0].severity).toBe('medium');
    expect(hits[0].rules.map((ref) => ref.severity)).toEqual(['high', 'medium']);
  });

  it('ruleIds 无法解析（未知 / 已禁用）时回退本地规则引擎；仍无命中则用虚拟规则 ai-direct', () => {
    // 未知 id → 本地 matchOcr 把 quote 当一行文本匹配到 r-lowest
    const fallback = matchAiFindings(
      [makeFinding({ quote: '全网最低价', ruleIds: ['not-exist'], riskLevel: 'medium', issue: '绝对化用语' })],
      RULES,
      800,
      800,
    );
    expect(fallback).toHaveLength(1);
    expect(fallback[0].ruleId).toBe('r-lowest');
    expect(fallback[0].ruleIds).toEqual(['r-lowest']);
    expect(fallback[0].term).toBe('全网最*');
    expect(fallback[0].origin).toBe('ai-direct');
    // severity 仍按 riskLevel 映射
    expect(fallback[0].severity).toBe('medium');
    expect(fallback[0].rules.every((ref) => ref.certainty === 'fuzzy' && ref.similarity === 0.8)).toBe(true);

    // 已禁用规则不参与解析
    const withDisabled: Rule[] = [...RULES, makeRule({ id: 'r-off', term: '内部词', enabled: false })];
    const virtual = matchAiFindings(
      [makeFinding({ quote: '加微信领券', ruleIds: ['r-off'], riskLevel: 'high', issue: '站内外导流', reason: '', suggestion: '删除' })],
      withDisabled,
      800,
      800,
    );
    expect(virtual).toHaveLength(1);
    expect(virtual[0].ruleId).toBe(AI_DIRECT_RULE_ID);
    expect(virtual[0].ruleIds).toEqual([AI_DIRECT_RULE_ID]);
    expect(virtual[0].term).toBe(AI_DIRECT_RULE_TERM);
    expect(virtual[0].category).toBe('站内外导流');
    expect(virtual[0].mode).toBe('word');
    expect(virtual[0].context).toBe('AI 直接识别');
    expect(virtual[0].rules[0]).toEqual({
      ruleId: AI_DIRECT_RULE_ID,
      term: AI_DIRECT_RULE_TERM,
      category: '站内外导流',
      severity: 'high',
      mode: 'word',
      certainty: 'fuzzy',
      similarity: AI_DIRECT_SIMILARITY,
    });
  });

  it('空 / 缺省 findings、空 quote 跳过；confidence < 55 标记 lowConfidence', () => {
    expect(matchAiFindings(undefined, RULES, 800, 800)).toEqual([]);
    expect(matchAiFindings([], RULES, 800, 800)).toEqual([]);
    expect(matchAiFindings([makeFinding({ quote: '   ' })], RULES, 800, 800)).toEqual([]);
    const low = matchAiFindings([makeFinding({ quote: '加微信领券', ruleIds: [], confidence: 40 })], RULES, 800, 800);
    expect(low).toHaveLength(1);
    expect(low[0].lowConfidence).toBe(true);
    expect(low[0].avgConfidence).toBe(40);
    const ok = matchAiFindings([makeFinding({ quote: '加微信领券', ruleIds: [], confidence: 55 })], RULES, 800, 800);
    expect(ok[0].lowConfidence).toBe(false);
  });
});

/* ------------------------------- mergeAiResults --------------------------- */

describe('mergeAiResults（OCR + AI 转写 + AI 直接识别 统一合并）', () => {
  it('三类命中按序保留并统一重编 id：ocr → ai 转写 → ai-direct', () => {
    const ocrHit = makeHit({
      id: 'hit-1',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低',
      bbox: { x: 0, y: 0, w: 100, h: 40 },
    });
    const quoteHit = makeHit({
      id: 'ai-1',
      origin: 'ai',
      ruleId: 'r-limit',
      ruleIds: ['r-limit'],
      term: '限时(优惠|特惠|秒杀)',
      normalizedText: '限时特惠',
      bbox: { x: 100, y: 100, w: 200, h: 60 },
    });
    const directHits = matchAiFindings(
      [makeFinding({ quote: '加微信领券', riskLevel: 'medium', ruleIds: [], issue: '站内外导流', bbox: { x: 600, y: 600, w: 100, h: 40 } })],
      RULES,
      800,
      800,
    );
    const merged = mergeAiResults([ocrHit], [quoteHit], directHits);
    expect(merged.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2', 'hit-3']);
    expect(merged[0].origin).toBeUndefined();
    expect(merged[1].origin).toBe('ai');
    expect(merged[2].origin).toBe('ai-direct');
    // origin 缺省的既有命中与 origin=ai 同口径（兜底视为 ai）→ 精确且非低置信度即「确定」
    expect(hitIsDefinite(merged[0])).toBe(true);
    expect(hitIsDefinite(merged[1])).toBe(true);
    expect(hitIsDefinite(merged[2])).toBe(false);
    expect(deriveStatusFromAi(undefined, merged)).toBe('violation');
  });

  it('direct 与已有命中同规则且同处：不新增，rules/ruleIds/ai* 字段并入已有命中（不改 origin / certainty / severity）', () => {
    const ocrHit = makeHit({
      id: 'hit-1',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低价',
      bbox: { x: 100, y: 700, w: 640, h: 80 },
    });
    const directHits = matchAiFindings(
      [
        makeFinding({
          quote: '全网最低价',
          riskLevel: 'redline',
          ruleIds: ['r-lowest', 'r-limit'],
          bbox: { x: 120, y: 710, w: 600, h: 70 },
          reason: '绝对化用语',
          suggestion: '改为：本店热销',
          pending: ['第三方数据'],
        }),
      ],
      RULES,
      800,
      800,
    );
    const merged = mergeAiResults([ocrHit], [], directHits);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('hit-1');
    expect(merged[0].origin).toBeUndefined();
    expect(merged[0].certainty).toBe('exact');
    expect(merged[0].severity).toBe('high');
    expect(merged[0].ruleIds).toEqual(['r-lowest', 'r-limit']);
    expect(merged[0].rules.map((ref) => ref.ruleId)).toEqual(['r-lowest', 'r-limit']);
    expect(merged[0].aiReason).toBe('绝对化用语');
    expect(merged[0].aiSuggestion).toBe('改为：本店热销');
    expect(merged[0].aiRiskLevel).toBe('redline');
    expect(merged[0].aiRiskType).toBe('legal');
    expect(merged[0].aiIssue).toBe('绝对化用语');
    expect(merged[0].aiPending).toEqual(['第三方数据']);
    // origin 缺省按 'ai' 兜底，与 hitRiskTier / 导出同一口径（此处命中原样保留，故仍视为确定）
    expect(hitIsDefinite(merged[0])).toBe(true);
  });

  it('并入时 aiRiskLevel 取更高档、aiReason 保留首个非空、aiPending 去重合并', () => {
    const existing = makeHit({
      id: 'hit-1',
      origin: 'ai',
      certainty: 'fuzzy',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低价',
      bbox: { x: 100, y: 700, w: 640, h: 80 },
      aiReason: '已有理由',
      aiRiskLevel: 'medium',
      aiSuggestion: '',
      aiPending: ['旧材料'],
    });
    const higher = matchAiFindings(
      [
        makeFinding({
          quote: '全网最低价',
          riskLevel: 'redline',
          ruleIds: ['r-lowest'],
          bbox: { x: 105, y: 705, w: 630, h: 70 },
          reason: '新理由',
          suggestion: '新建议',
          pending: ['旧材料', '新材料'],
        }),
      ],
      RULES,
      800,
      800,
    );
    const mergedHigher = mergeAiResults([], [existing], higher);
    expect(mergedHigher).toHaveLength(1);
    expect(mergedHigher[0].origin).toBe('ai');
    expect(mergedHigher[0].aiReason).toBe('已有理由');
    expect(mergedHigher[0].aiSuggestion).toBe('新建议');
    expect(mergedHigher[0].aiRiskLevel).toBe('redline');
    expect(mergedHigher[0].aiPending).toEqual(['旧材料', '新材料']);

    // 已有等级更高时不被拉低
    const lower = matchAiFindings(
      [makeFinding({ quote: '全网最低价', riskLevel: 'low', ruleIds: ['r-lowest'], bbox: { x: 100, y: 700, w: 640, h: 80 } })],
      RULES,
      800,
      800,
    );
    const existingHigh = makeHit({
      id: 'hit-1',
      origin: 'ai',
      certainty: 'fuzzy',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低价',
      bbox: { x: 100, y: 700, w: 640, h: 80 },
      aiRiskLevel: 'high',
    });
    const mergedLower = mergeAiResults([], [existingHigh], lower);
    expect(mergedLower).toHaveLength(1);
    expect(mergedLower[0].aiRiskLevel).toBe('high');
  });

  it('虚拟规则 ai-direct 与已有命中框交叠 > 0.5：并入已有命中', () => {
    const ocrHit = makeHit({
      id: 'hit-1',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低',
      bbox: { x: 100, y: 100, w: 200, h: 60 },
    });
    const directHits = matchAiFindings(
      [
        makeFinding({
          quote: '加微信领券',
          riskLevel: 'high',
          ruleIds: [],
          issue: '站内外导流',
          bbox: { x: 110, y: 105, w: 190, h: 55 },
          reason: '站外导流',
        }),
      ],
      RULES,
      800,
      800,
    );
    expect(directHits[0].ruleId).toBe(AI_DIRECT_RULE_ID);
    const merged = mergeAiResults([ocrHit], [], directHits);
    expect(merged).toHaveLength(1);
    expect(merged[0].ruleIds).toContain(AI_DIRECT_RULE_ID);
    expect(merged[0].aiReason).toBe('站外导流');
    expect(merged[0].aiRiskLevel).toBe('high');
    expect(merged[0].origin).toBeUndefined();
  });

  it('direct 与已有命中同规则但位置明显不同：作为另一处新命中保留（origin=ai-direct）', () => {
    const ocrHit = makeHit({
      id: 'hit-1',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低价',
      bbox: { x: 0, y: 0, w: 100, h: 40 },
    });
    const directHits = matchAiFindings(
      [makeFinding({ quote: '全网最低价', riskLevel: 'high', ruleIds: ['r-lowest'], bbox: { x: 400, y: 400, w: 200, h: 60 } })],
      RULES,
      800,
      800,
    );
    const merged = mergeAiResults([ocrHit], [], directHits);
    expect(merged).toHaveLength(2);
    expect(merged[0].origin).toBeUndefined();
    expect(merged[1].origin).toBe('ai-direct');
    expect(merged.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
  });

  it('文本相同且同处（即使规则不同）：并入已有命中，不重复报', () => {
    const existing = makeHit({
      id: 'hit-1',
      origin: 'ai',
      certainty: 'fuzzy',
      ruleIds: ['r-lowest'],
      normalizedText: '全网最低价',
      bbox: { x: 100, y: 100, w: 200, h: 60 },
    });
    const directHits = matchAiFindings(
      [makeFinding({ quote: '全网最低价', riskLevel: 'high', ruleIds: ['r-limit'], bbox: { x: 105, y: 105, w: 190, h: 55 } })],
      RULES,
      800,
      800,
    );
    const merged = mergeAiResults([], [existing], directHits);
    expect(merged).toHaveLength(1);
    expect(merged[0].ruleIds).toEqual(['r-lowest', 'r-limit']);
    expect(merged[0].aiRiskLevel).toBe('high');
  });

  it('direct 与 direct 之间也去重：同规则同处 / 虚拟规则框交叠 > 0.5 合并为一条（字段合并、取更高 riskLevel）', () => {
    // 1) 虚拟规则（ruleIds=[] → ai-direct），框交叠 > 0.5 → 合并为一条
    const dupVirtual = matchAiFindings(
      [
        makeFinding({
          quote: '好评返现',
          riskLevel: 'medium',
          ruleIds: [],
          issue: '诱导好评',
          bbox: { x: 100, y: 100, w: 200, h: 60 },
          reason: '诱导好评理由',
          suggestion: '删除好评返现',
          pending: ['活动截图'],
        }),
        makeFinding({
          quote: '好评返现',
          riskLevel: 'high',
          ruleIds: [],
          issue: '诱导好评',
          bbox: { x: 104, y: 102, w: 195, h: 58 },
          reason: '',
          suggestion: '改为真实评价引导',
          pending: ['活动截图', '规则依据'],
        }),
      ],
      RULES,
      800,
      800,
    );
    expect(dupVirtual).toHaveLength(2);
    const mergedVirtual = mergeAiResults([], [], dupVirtual);
    expect(mergedVirtual).toHaveLength(1);
    expect(mergedVirtual[0].origin).toBe('ai-direct');
    expect(mergedVirtual[0].aiRiskLevel).toBe('high');
    expect(mergedVirtual[0].aiReason).toBe('诱导好评理由');
    expect(mergedVirtual[0].aiSuggestion).toBe('删除好评返现');
    expect(mergedVirtual[0].aiPending).toEqual(['活动截图', '规则依据']);
    expect(mergedVirtual[0].id).toBe('hit-1');

    // 2) 同规则同处 → 合并；rules / ruleIds 去重
    const dupRule = matchAiFindings(
      [
        makeFinding({ quote: '全网最低价', riskLevel: 'medium', ruleIds: ['r-lowest'], bbox: { x: 100, y: 700, w: 640, h: 80 } }),
        makeFinding({ quote: '全网最低价', riskLevel: 'redline', ruleIds: ['r-lowest', 'r-limit'], bbox: { x: 102, y: 702, w: 636, h: 78 } }),
      ],
      RULES,
      800,
      800,
    );
    const mergedRule = mergeAiResults([], [], dupRule);
    expect(mergedRule).toHaveLength(1);
    expect(mergedRule[0].ruleIds).toEqual(['r-lowest', 'r-limit']);
    expect(mergedRule[0].aiRiskLevel).toBe('redline');
    expect(mergedRule[0].rules.map((ref) => ref.ruleId)).toEqual(['r-lowest', 'r-limit']);

    // 3) 同规则但位置明显不同 → 仍是两处，各自保留
    const farApart = matchAiFindings(
      [
        makeFinding({ quote: '全网最低价', riskLevel: 'high', ruleIds: ['r-lowest'], bbox: { x: 0, y: 0, w: 120, h: 40 } }),
        makeFinding({ quote: '全网最低价', riskLevel: 'high', ruleIds: ['r-lowest'], bbox: { x: 500, y: 600, w: 200, h: 60 } }),
      ],
      RULES,
      800,
      800,
    );
    const mergedFar = mergeAiResults([], [], farApart);
    expect(mergedFar).toHaveLength(2);
    expect(mergedFar.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
    expect(mergedFar.every((hit) => hit.origin === 'ai-direct')).toBe(true);
  });

  it('空输入返回空数组；仅 OCR 命中时原样重编 id', () => {
    expect(mergeAiResults([], [], [])).toEqual([]);
    const onlyOcr = mergeAiResults([makeHit({ id: 'a' }), makeHit({ id: 'b', ruleIds: ['r-limit'] })], [], []);
    expect(onlyOcr.map((hit) => hit.id)).toEqual(['hit-1', 'hit-2']);
    expect(onlyOcr.every((hit) => hit.origin === undefined)).toBe(true);
  });
});

/* ------------------------------ 响应内容提取 ----------------------------- */

describe('extractAiContent', () => {
  it('字符串 content 直接返回', () => {
    const payload = { choices: [{ message: { role: 'assistant', content: '{"lines":[]}' }, finish_reason: 'stop' }] };
    expect(extractAiContent(payload)).toBe('{"lines":[]}');
  });

  it('数组 content 拼接 text 部分', () => {
    const payload = {
      choices: [
        {
          message: {
            content: [
              { type: 'text', text: '{"readable":' },
              { type: 'text', text: '"clear","lines":[]}' },
              { type: 'image_url', image_url: { url: 'x' } },
            ],
          },
        },
      ],
    };
    expect(extractAiContent(payload)).toBe('{"readable":"clear","lines":[]}');
  });

  it('content 为空但 reasoning_content 已含 JSON（网关未关思考）→ 返回该 JSON 片段', () => {
    const full = { choices: [{ message: { content: '', reasoning_content: '思考过程……\n```json\n{"readable":"partial","lines":[]}\n```' } }] };
    expect(extractAiContent(full)).toBe('{"readable":"partial","lines":[]}');
    // 含 "findings"/"overall"/"lines" 关键字的候选也接受（交给 parse 兜底）
    const partial = { choices: [{ message: { content: null, reasoning_content: '{"overall":{"conclusion":"合规"},"lines":[{"text":"a"' } }] };
    expect(extractAiContent(partial)).toBe('{"overall":{"conclusion":"合规"}');
    // reasoning 里没有 JSON 候选 → 仍按空内容处理
    const noJson = { choices: [{ message: { content: '', reasoning_content: '只有思考没有结论' } }] };
    const error = captureSync(() => extractAiContent(noJson));
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('empty');
  });

  it('finish_reason=length 且无内容 → truncated 错误', () => {
    const error = captureSync(() => extractAiContent({ choices: [{ finish_reason: 'length', message: { content: '' } }] }));
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('truncated');
    expect((error as Error).message).toBe('AI 输出被截断（finish_reason=length）');
  });

  it('content_filter 拒答 → filtered 中文错误', () => {
    const error = captureSync(() =>
      extractAiContent({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }),
    );
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('filtered');
    expect((error as Error).message).toMatch(/content_filter/);
    expect((error as Error).message).toMatch(/AI 拒绝了本次识别/);
  });

  it('payload.error.message 优先作为错误原因', () => {
    const objectError = captureSync(() => extractAiContent({ error: { message: 'rate limit exceeded' } }));
    expect((objectError as Error).message).toBe('AI 服务返回错误：rate limit exceeded');
    expect((objectError as AiRequestError).code).toBe('server');
    const stringError = captureSync(() => extractAiContent({ error: 'bad gateway' }));
    expect((stringError as Error).message).toBe('AI 服务返回错误：bad gateway');
  });

  it('完全缺失 → empty 错误', () => {
    for (const payload of [null, {}, { choices: [] }, { choices: [{}] }]) {
      const error = captureSync(() => extractAiContent(payload));
      expect(isAiRequestError(error)).toBe(true);
      expect((error as AiRequestError).code).toBe('empty');
      expect((error as Error).message).toBe('AI 返回内容为空，请稍后重试');
    }
  });
});

/* ------------------------------ HTTP 错误映射 ---------------------------- */

describe('mapAiHttpError', () => {
  it('401 / 402 / 429 / 422 / 5xx / 其他状态码映射为中文', () => {
    expect(mapAiHttpError(401, '')).toBe('AI 服务鉴权失败（401）：API Key 无效或已过期，请在 AI 设置中检查');
    expect(mapAiHttpError(402, '')).toBe('AI 服务余额不足（402）：请为 DeepSeek 账户充值后重试');
    expect(mapAiHttpError(429, '')).toBe('AI 服务限流（429）：请求过于频繁，请稍后重试');
    expect(mapAiHttpError(422, '')).toBe('AI 请求参数错误（422）：请检查模型名与请求参数');
    expect(mapAiHttpError(500, '')).toBe('AI 服务暂时不可用（500）');
    expect(mapAiHttpError(503, '')).toBe('AI 服务暂时不可用（503）');
    expect(mapAiHttpError(418, '')).toBe('AI 服务请求失败（418）');
  });

  it('400 且疑似模型名错误 → 追加「请使用 deepseek-flash（DeepSeek-V4.1-Flash 的 API 模型 ID）」', () => {
    const hint = '请使用 deepseek-flash（DeepSeek-V4.1-Flash 的 API 模型 ID）';
    const modelNotFound = mapAiHttpError(400, JSON.stringify({ error: { message: 'Model Not Exist' } }));
    expect(modelNotFound).toBe(`AI 请求参数错误（400）：Model Not Exist；${hint}`);
    expect(mapAiHttpError(400, JSON.stringify({ error: { message: '模型不存在' } }))).toContain(hint);
    expect(mapAiHttpError(400, 'unknown model: deepseek-v4-pro')).toContain(hint);
    // 422 不追加模型提示
    expect(mapAiHttpError(422, 'model not found')).toBe('AI 请求参数错误（422）：model not found');
    // 400 但非模型错误 → 不追加提示
    const badImage = mapAiHttpError(400, JSON.stringify({ error: { message: 'invalid image format' } }));
    expect(badImage).toBe('AI 请求参数错误（400）：invalid image format');
    expect(badImage).not.toContain('deepseek-flash');
    // 空响应体 → 默认 detail
    expect(mapAiHttpError(400, '')).toBe('AI 请求参数错误（400）：请检查模型名与请求参数');
  });
});

/* --------------------------- requestAiVision ----------------------------- */

describe('requestAiVision（注入假 fetch，不联网）', () => {
  it('成功：POST {baseUrl}/chat/completions，Bearer 鉴权，thinking disabled、max_tokens 12288，返回 content 文本', async () => {
    const { fetchImpl, calls } = makeFetch(() => okResponse('{"readable":"clear","lines":[]}'));
    const content = await requestAiVision(DATA_URL, SETTINGS, { fetchImpl, rules: RULES });
    expect(content).toBe('{"readable":"clear","lines":[]}');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.deepseek.com/chat/completions');
    expect(calls[0].init?.method).toBe('POST');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-test-fake');
    expect(headers['Content-Type']).toBe('application/json');
    const sent = JSON.parse(String(calls[0].init?.body)) as {
      model: string;
      max_tokens: number;
      thinking: { type: string };
      response_format: { type: string };
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(sent.model).toBe('deepseek-flash');
    expect(sent.max_tokens).toBe(12_288);
    expect(sent.thinking).toEqual({ type: 'disabled' });
    expect(sent.response_format).toEqual({ type: 'json_object' });
    const systemText = sent.messages[0].content as string;
    expect(systemText).toContain('r-lowest|全网最*|极限夸大|高');
    const userText = (sent.messages[1].content as Array<{ text?: string }>)[0].text ?? '';
    expect(userText).toBe(AI_USER_PROMPT);
  });

  it('!res.ok → 按状态码映射中文错误（AiRequestError 带 code / status）', async () => {
    const fetch401: FetchLike = async () => jsonResponse(401, { error: { message: 'invalid api key' } });
    const err401 = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl: fetch401 }));
    expect(isAiRequestError(err401)).toBe(true);
    expect((err401 as AiRequestError).code).toBe('auth');
    expect((err401 as AiRequestError).status).toBe(401);
    expect((err401 as Error).message).toBe('AI 服务鉴权失败（401）：API Key 无效或已过期，请在 AI 设置中检查');

    const fetch402: FetchLike = async () => jsonResponse(402, '');
    await expect(requestAiVision(DATA_URL, SETTINGS, { fetchImpl: fetch402 })).rejects.toThrow(/余额不足（402）/);

    const fetch500: FetchLike = async () => jsonResponse(500, 'boom');
    const err500 = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl: fetch500 }));
    expect((err500 as AiRequestError).code).toBe('server');
    expect((err500 as Error).message).toBe('AI 服务暂时不可用（500）');

    const fetch400: FetchLike = async () => jsonResponse(400, JSON.stringify({ error: { message: 'model not found' } }));
    const err400 = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl: fetch400 }));
    expect((err400 as AiRequestError).code).toBe('bad-request');
    expect((err400 as Error).message).toContain('请使用 deepseek-flash');
  });

  it('网络 / CORS 失败（fetch 抛 TypeError）→ network 中文连接错误', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    const error = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl }));
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('network');
    expect((error as Error).message).toBe('无法连接 AI 服务：请检查网络，或该部署域名未被 DeepSeek 跨域放行');
  });

  it('外部 signal 已 abort → 抛 AiCancelledError', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl: FetchLike = async () => jsonResponse(200, { choices: [] });
    await expect(
      requestAiVision(DATA_URL, SETTINGS, { fetchImpl, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AiCancelledError' });
    const error = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl, signal: controller.signal }));
    expect(isAiCancelledError(error)).toBe(true);
    expect(error).toBeInstanceOf(AiCancelledError);
  });

  it('请求途中外部 abort → 抛 AiCancelledError（而非超时 / 连接错误）', async () => {
    const controller = new AbortController();
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    const pending = requestAiVision(DATA_URL, SETTINGS, { fetchImpl, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AiCancelledError' });
  });

  it('超时 → timeout 中文超时错误（默认 90 秒文案）', async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    const error = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl, timeoutMs: 30 }));
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('timeout');
    expect((error as Error).message).toBe('AI 识别超时（1 秒），请稍后重试');
    // 默认超时对应 90 秒文案
    expect(Math.round(AI_REQUEST_TIMEOUT_MS / 1000)).toBe(90);
  });

  it('200 但响应体不是 JSON → parse 错误；finish_reason=length → truncated 错误', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse(200, 'not-json');
    const parseError = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl }));
    expect((parseError as AiRequestError).code).toBe('parse');
    expect((parseError as Error).message).toBe('AI 返回内容无法解析为 JSON');

    const truncatedFetch: FetchLike = async () =>
      jsonResponse(200, { choices: [{ finish_reason: 'length', message: { content: '' } }] });
    const truncatedError = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl: truncatedFetch }));
    expect((truncatedError as AiRequestError).code).toBe('truncated');
  });
});

/* --------------------------- requestAiExtraction ------------------------- */

describe('requestAiExtraction（重试策略：可重试一次 / 400·422 兼容重试 / 401·402·filtered 不重试）', () => {
  const OPTS = { retryDelayMs: 0, width: 800, height: 800 };

  it('首次成功：attempts=1、仅 1 次请求，返回 parsed（含 overall / findings / terms / pending）', async () => {
    const { fetchImpl, calls } = makeFetch(() => okResponse());
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl });
    expect(calls).toHaveLength(1);
    expect(result.attempts).toBe(1);
    expect(result.parsed.overall).toEqual({ conclusion: 'risky', level: 'high', summary: '存在绝对化用语风险，建议改写' });
    expect(result.parsed.findings).toHaveLength(1);
    expect(result.parsed.findings[0]).toMatchObject({
      quote: '全网最低价',
      riskLevel: 'high',
      riskType: 'legal',
      ruleIds: ['r-lowest'],
      bbox: { x: 80, y: 560, w: 640, h: 80 },
      confidence: 88,
      reason: '《广告法》第九条禁止绝对化用语',
      suggestion: '改为：本店热销',
      pending: ['第三方销量数据'],
    });
    expect(result.parsed.terms).toEqual([{ term: 'AVS', explanation: '新一代快充协议' }]);
    expect(result.parsed.pending).toEqual(['销量数据来源']);
    expect(result.parsed.quotes).toHaveLength(1);
    const sent = JSON.parse(String(calls[0].init?.body)) as {
      thinking: { type: string };
      max_tokens: number;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(sent.thinking).toEqual({ type: 'disabled' });
    expect(sent.max_tokens).toBe(12_288);
    expect(sent.messages[0].content as string).toContain('r-lowest|全网最*|极限夸大|高');
  });

  it('options.rules 优先于第 3 个参数（App 传入 rulesRef.current）', async () => {
    const { fetchImpl, calls } = makeFetch(() => okResponse());
    await requestAiExtraction(DATA_URL, SETTINGS, [], { ...OPTS, fetchImpl, rules: RULES });
    const sent = JSON.parse(String(calls[0].init?.body)) as { messages: Array<{ content: unknown }> };
    expect(sent.messages[0].content as string).toContain('r-lowest|全网最*|极限夸大|高');
  });

  it('5xx（可重试）：等待后原参数重试一次，第二次成功 → attempts=2、两次请求体一致', async () => {
    const { fetchImpl, calls } = makeFetch((index) => (index === 1 ? jsonResponse(500, 'boom') : okResponse()));
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    const first = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
    const second = JSON.parse(String(calls[1].init?.body)) as Record<string, unknown>;
    expect(second).toEqual(first);
    expect(second.thinking).toEqual({ type: 'disabled' });
  });

  it('429 限流 / 空内容 / 非法 JSON / 截断：均按可重试处理', async () => {
    const rateLimit = makeFetch((index) => (index === 1 ? jsonResponse(429, '') : okResponse()));
    const rateResult = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl: rateLimit.fetchImpl });
    expect(rateResult.attempts).toBe(2);
    expect(rateLimit.calls).toHaveLength(2);

    const empty = makeFetch((index) =>
      index === 1 ? jsonResponse(200, { choices: [{ message: { content: '' } }] }) : okResponse(),
    );
    const emptyResult = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl: empty.fetchImpl });
    expect(emptyResult.attempts).toBe(2);
    expect(empty.calls).toHaveLength(2);

    const badJson = makeFetch((index) => (index === 1 ? okResponse('not json') : okResponse()));
    const badResult = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl: badJson.fetchImpl });
    expect(badResult.attempts).toBe(2);
    expect(badJson.calls).toHaveLength(2);

    const truncated = makeFetch((index) =>
      index === 1
        ? jsonResponse(200, { choices: [{ finish_reason: 'length', message: { content: '' } }] })
        : okResponse(),
    );
    const truncatedResult = await requestAiExtraction(DATA_URL, SETTINGS, RULES, {
      ...OPTS,
      fetchImpl: truncated.fetchImpl,
    });
    expect(truncatedResult.attempts).toBe(2);
    expect(truncated.calls).toHaveLength(2);
  });

  it('400：改用兼容请求体（去掉 thinking 与 response_format）立即重试一次，其余字段与 prompt 不变', async () => {
    const { fetchImpl, calls } = makeFetch((index) =>
      index === 1 ? jsonResponse(400, JSON.stringify({ error: { message: 'model not found' } })) : okResponse(),
    );
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    const first = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
    const second = JSON.parse(String(calls[1].init?.body)) as Record<string, unknown>;
    expect(first.thinking).toEqual({ type: 'disabled' });
    expect(first.response_format).toEqual({ type: 'json_object' });
    expect('thinking' in second).toBe(false);
    expect('response_format' in second).toBe(false);
    expect(second.model).toBe('deepseek-flash');
    expect(second.max_tokens).toBe(12_288);
    expect(second.temperature).toBe(0);
    const secondMessages = second.messages as Array<{ role: string; content: unknown }>;
    expect(secondMessages[0].content as string).toContain(AI_SYSTEM_PROMPT);
    expect(secondMessages[0].content as string).toContain('r-lowest|全网最*|极限夸大|高');
    expect((secondMessages[1].content as Array<{ text?: string }>)[0].text).toBe(AI_USER_PROMPT);
  });

  it('422 同 400：兼容体重试一次', async () => {
    const { fetchImpl, calls } = makeFetch((index) => (index === 1 ? jsonResponse(422, '') : okResponse()));
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    const second = JSON.parse(String(calls[1].init?.body)) as Record<string, unknown>;
    expect('thinking' in second).toBe(false);
    expect('response_format' in second).toBe(false);
  });

  it('401 / 402 / content_filter：不重试，错误带 code 与 attempts=1', async () => {
    const cases: Array<{ makeResponse: () => Response; code: string; message: RegExp }> = [
      { makeResponse: () => jsonResponse(401, ''), code: 'auth', message: /鉴权失败（401）/ },
      { makeResponse: () => jsonResponse(402, ''), code: 'balance', message: /余额不足（402）/ },
      {
        makeResponse: () =>
          jsonResponse(200, { choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }),
        code: 'filtered',
        message: /content_filter/,
      },
    ];
    for (const item of cases) {
      const { fetchImpl, calls } = makeFetch(() => item.makeResponse());
      const error = await captureAsync(requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl }));
      expect(calls).toHaveLength(1);
      expect(isAiRequestError(error)).toBe(true);
      expect((error as AiRequestError).code).toBe(item.code);
      expect((error as AiRequestError).attempts).toBe(1);
      expect((error as Error).message).toMatch(item.message);
    }
  });

  it('两次都失败：抛出最后一次错误并标记 attempts=2（5xx 与 400 各验一次）', async () => {
    const server = makeFetch(() => jsonResponse(500, 'boom'));
    const serverError = await captureAsync(requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl: server.fetchImpl }));
    expect(server.calls).toHaveLength(2);
    expect(isAiRequestError(serverError)).toBe(true);
    expect((serverError as AiRequestError).code).toBe('server');
    expect((serverError as AiRequestError).status).toBe(500);
    expect((serverError as AiRequestError).attempts).toBe(2);

    const both400 = makeFetch(() => jsonResponse(400, JSON.stringify({ error: { message: 'model not found' } })));
    const badRequestError = await captureAsync(
      requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl: both400.fetchImpl }),
    );
    expect(both400.calls).toHaveLength(2);
    expect((badRequestError as AiRequestError).code).toBe('bad-request');
    expect((badRequestError as AiRequestError).attempts).toBe(2);
    expect((badRequestError as Error).message).toContain('请使用 deepseek-flash（DeepSeek-V4.1-Flash 的 API 模型 ID）');
  });

  it('取消：signal 已 abort 不发请求；请求后 abort → AiCancelledError；重试等待期间 abort → 立即取消', async () => {
    // 已 abort：0 次请求
    const preAborted = new AbortController();
    preAborted.abort();
    const neverCalled = makeFetch(() => okResponse());
    const preError = await captureAsync(
      requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl: neverCalled.fetchImpl, signal: preAborted.signal }),
    );
    expect(isAiCancelledError(preError)).toBe(true);
    expect(neverCalled.calls).toHaveLength(0);

    // 请求后 abort
    const controller = new AbortController();
    const pending = requestAiExtraction(DATA_URL, SETTINGS, RULES, {
      ...OPTS,
      fetchImpl: makeFetch(() => jsonResponse(500, 'boom')).fetchImpl,
      retryDelayMs: 50,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AiCancelledError' });

    // 重试等待期间 abort：只发过 1 次请求，等待被中断
    const waitController = new AbortController();
    let calls = 0;
    const slowFail: FetchLike = async () => {
      calls += 1;
      return {
        ok: false,
        status: 500,
        text: async () => {
          setTimeout(() => waitController.abort(), 5);
          return 'boom';
        },
      } as Response;
    };
    const waitError = await captureAsync(
      requestAiExtraction(DATA_URL, SETTINGS, RULES, {
        fetchImpl: slowFail,
        retryDelayMs: 1000,
        width: 800,
        height: 800,
        signal: waitController.signal,
      }),
    );
    expect(isAiCancelledError(waitError)).toBe(true);
    expect(calls).toBe(1);
  });

  it('429 限流：指数退避最多重试 3 次（共 4 次请求），第 4 次成功 → attempts=4 且请求体一致', async () => {
    const { fetchImpl, calls } = makeFetch((index) => (index <= 3 ? jsonResponse(429, '') : okResponse()));
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl });
    expect(calls).toHaveLength(4);
    expect(result.attempts).toBe(4);
    const bodies = calls.map((call) => JSON.parse(String(call.init?.body)) as Record<string, unknown>);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[3]).toEqual(bodies[0]);
  });

  it('429 持续失败：4 次请求后抛 rate-limit（attempts=4）', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(429, ''));
    const error = await captureAsync(requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl }));
    expect(calls).toHaveLength(4);
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('rate-limit');
    expect((error as AiRequestError).status).toBe(429);
    expect((error as AiRequestError).attempts).toBe(4);
    expect((error as Error).message).toContain('限流（429）');
  });

  it('429 携带 Retry-After：优先按服务端建议等待；parseRetryAfterMs / computeRateLimitDelayMs 纯函数', async () => {
    const withRetryAfter = (): Response =>
      ({
        ok: false,
        status: 429,
        headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? '0' : null) },
        text: async () => '',
      }) as unknown as Response;
    const { fetchImpl, calls } = makeFetch((index) => (index === 1 ? withRetryAfter() : okResponse()));
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { ...OPTS, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);

    expect(parseRetryAfterMs(new Headers({ 'retry-after': '3' }))).toBe(3000);
    expect(parseRetryAfterMs(new Headers({ 'retry-after': 'abc' }))).toBeUndefined();
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
    expect(parseRetryAfterMs(new Headers({ 'retry-after': '999' }))).toBe(AI_RATE_LIMIT_MAX_DELAY_MS);
    const future = new Date(10_000).toUTCString();
    expect(parseRetryAfterMs(new Headers({ 'retry-after': future }), 5_000)).toBe(5000);

    expect(computeRateLimitDelayMs(0, 1200, 1500)).toBe(1200);
    expect(computeRateLimitDelayMs(0, undefined, 0)).toBe(0);
    expect(computeRateLimitDelayMs(0, undefined, 1500, () => 0.5)).toBe(1500);
    expect(computeRateLimitDelayMs(1, undefined, 1500, () => 0.5)).toBe(3000);
    expect(computeRateLimitDelayMs(2, undefined, 1500, () => 0.5)).toBe(6000);
    expect(computeRateLimitDelayMs(0, undefined, 1500, () => 0)).toBe(1125);
    expect(computeRateLimitDelayMs(0, undefined, 1500, () => 1)).toBe(1875);
    expect(computeRateLimitDelayMs(10, undefined, 1500, () => 0.5)).toBe(AI_RATE_LIMIT_MAX_DELAY_MS);
  });
});

/* ----------------------------- testAiConnection -------------------------- */

describe('AI token 用量采集（usage：成本评估用）', () => {
  const USAGE = { prompt_tokens: 1234, completion_tokens: 234, total_tokens: 1468 };

  /** 带 usage 的成功响应 */
  function okResponseWithUsage(usage: unknown, content: string = AI_OK_JSON): Response {
    return jsonResponse(200, { choices: [{ message: { content }, finish_reason: 'stop' }], usage });
  }

  /** 截断（finish_reason=length）但带 usage 的响应：可重试错误，仍应计入已消耗 token */
  function truncatedResponseWithUsage(usage: unknown): Response {
    return jsonResponse(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage });
  }

  /** 给 runAiAssist 用的极简 canvas / Image 桩（node 环境无 DOM） */
  function stubCanvasEnv(): void {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decoding = '';
      naturalWidth = 800;
      naturalHeight = 800;
      width = 800;
      height = 800;
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ fillStyle: '', fillRect: () => undefined, drawImage: () => undefined }),
      toDataURL: () => 'data:image/jpeg;base64,AAAA',
    };
    vi.stubGlobal('Image', FakeImage as unknown);
    vi.stubGlobal('document', { createElement: () => canvas });
  }

  it('parseAiUsage：标准 usage 解析为 prompt / completion / total', () => {
    expect(parseAiUsage({ usage: USAGE })).toEqual({ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 });
    expect(parseAiUsage({ usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    });
  });

  it('parseAiUsage：total_tokens 缺失 / 非法 → 用 prompt + completion 之和', () => {
    expect(parseAiUsage({ usage: { prompt_tokens: 100, completion_tokens: 20 } })).toEqual({
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
    });
    expect(parseAiUsage({ usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 'x' } })?.totalTokens).toBe(120);
    expect(parseAiUsage({ usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: -1 } })?.totalTokens).toBe(120);
    expect(parseAiUsage({ usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: null } })?.totalTokens).toBe(120);
  });

  it('parseAiUsage：usage 缺失 / 非对象 / prompt·completion 非法（字符串、负数、NaN、缺字段）→ null', () => {
    expect(parseAiUsage(null)).toBeNull();
    expect(parseAiUsage(undefined)).toBeNull();
    expect(parseAiUsage({})).toBeNull();
    expect(parseAiUsage({ usage: 'x' })).toBeNull();
    expect(parseAiUsage({ usage: [] })).toBeNull();
    expect(parseAiUsage({ usage: null })).toBeNull();
    expect(parseAiUsage({ usage: { prompt_tokens: '1234', completion_tokens: 234, total_tokens: 1468 } })).toBeNull();
    expect(parseAiUsage({ usage: { prompt_tokens: -1, completion_tokens: 234, total_tokens: 233 } })).toBeNull();
    expect(parseAiUsage({ usage: { prompt_tokens: 100 } })).toBeNull();
    expect(parseAiUsage({ usage: { prompt_tokens: Number.NaN, completion_tokens: 2, total_tokens: 2 } })).toBeNull();
    expect(parseAiUsage({ usage: { prompt_tokens: 1, completion_tokens: Number.POSITIVE_INFINITY, total_tokens: 2 } })).toBeNull();
  });

  it('requestAiVision：响应带合法 usage → onUsage 回调一次；返回值仍是 content 文本（签名不变）', async () => {
    const { fetchImpl, calls } = makeFetch(() => okResponseWithUsage(USAGE, '{"readable":"clear","lines":[]}'));
    const seen: AiUsage[] = [];
    const content = await requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (usage) => seen.push(usage) });
    expect(content).toBe('{"readable":"clear","lines":[]}');
    expect(calls).toHaveLength(1);
    expect(seen).toEqual([{ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 }]);
  });

  it('requestAiVision：无 usage / usage 非法 → 不回调 onUsage（返回值仍正常）', async () => {
    const seen: AiUsage[] = [];
    const noUsage = makeFetch(() => okResponse());
    await requestAiVision(DATA_URL, SETTINGS, { fetchImpl: noUsage.fetchImpl, onUsage: (usage) => seen.push(usage) });
    const badUsage = makeFetch(() =>
      jsonResponse(200, {
        choices: [{ message: { content: '{"lines":[]}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 'x', completion_tokens: 1, total_tokens: 2 },
      }),
    );
    await requestAiVision(DATA_URL, SETTINGS, { fetchImpl: badUsage.fetchImpl, onUsage: (usage) => seen.push(usage) });
    const partialUsage = makeFetch(() =>
      jsonResponse(200, {
        choices: [{ message: { content: '{"lines":[]}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
    const one: AiUsage[] = [];
    await requestAiVision(DATA_URL, SETTINGS, { fetchImpl: partialUsage.fetchImpl, onUsage: (usage) => one.push(usage) });
    expect(seen).toEqual([]);
    expect(one).toEqual([{ promptTokens: 10, completionTokens: 5, totalTokens: 15 }]);
  });

  it('requestAiVision：内容为空（empty 错误）时 usage 已回调（失败请求消耗的 token 同样计入）', async () => {
    const { fetchImpl } = makeFetch(() =>
      jsonResponse(200, { choices: [{ message: { content: '' }, finish_reason: 'stop' }], usage: USAGE }),
    );
    const seen: AiUsage[] = [];
    const error = await captureAsync(requestAiVision(DATA_URL, SETTINGS, { fetchImpl, onUsage: (usage) => seen.push(usage) }));
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('empty');
    expect(seen).toEqual([{ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 }]);
  });

  it('requestAiExtraction：可重试失败（truncated）也计入 → 两次尝试 usage 累加、attempts=2', async () => {
    const { fetchImpl, calls } = makeFetch((index) =>
      index === 1
        ? truncatedResponseWithUsage({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 })
        : okResponseWithUsage({ prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200 }),
    );
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { retryDelayMs: 0, width: 800, height: 800, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 1000, completionTokens: 350, totalTokens: 1350 });
  });

  it('requestAiExtraction：400 兼容重试成功 → usage 取自兼容请求；无 usage 时不返回 usage 字段', async () => {
    const { fetchImpl, calls } = makeFetch((index) =>
      index === 1
        ? jsonResponse(400, JSON.stringify({ error: { message: 'unknown field thinking' } }))
        : okResponseWithUsage(USAGE),
    );
    const result = await requestAiExtraction(DATA_URL, SETTINGS, RULES, { retryDelayMs: 0, width: 800, height: 800, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
    expect(result.usage).toEqual({ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 });

    const noUsage = makeFetch((index) => (index === 1 ? jsonResponse(400, 'boom') : okResponse()));
    const plain = await requestAiExtraction(DATA_URL, SETTINGS, RULES, {
      retryDelayMs: 0,
      width: 800,
      height: 800,
      fetchImpl: noUsage.fetchImpl,
    });
    expect(plain.usage).toBeUndefined();
    expect('usage' in plain).toBe(false);
  });

  it('requestAiExtraction：全部失败 → 抛出的 AiRequestError 带累加 usage；一次 usage 都没有则不带', async () => {
    const { fetchImpl } = makeFetch((index) =>
      index === 1
        ? truncatedResponseWithUsage({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 })
        : truncatedResponseWithUsage({ prompt_tokens: 200, completion_tokens: 60, total_tokens: 260 }),
    );
    const error = await captureAsync(
      requestAiExtraction(DATA_URL, SETTINGS, RULES, { retryDelayMs: 0, width: 800, height: 800, fetchImpl }),
    );
    expect(isAiRequestError(error)).toBe(true);
    expect((error as AiRequestError).code).toBe('truncated');
    expect((error as AiRequestError).attempts).toBe(2);
    expect((error as AiRequestError).usage).toEqual({ promptTokens: 300, completionTokens: 110, totalTokens: 410 });

    const plain = makeFetch((index) => (index === 1 ? jsonResponse(500, 'boom') : jsonResponse(500, 'boom')));
    const noUsageError = await captureAsync(
      requestAiExtraction(DATA_URL, SETTINGS, RULES, { retryDelayMs: 0, width: 800, height: 800, fetchImpl: plain.fetchImpl }),
    );
    expect((noUsageError as AiRequestError).code).toBe('server');
    expect((noUsageError as AiRequestError).usage).toBeUndefined();
  });

  it('runAiAssist：status=ok 带 usage（含 attempts）；接口无 usage 时不带该字段', async () => {
    stubCanvasEnv();
    try {
      const { fetchImpl } = makeFetch(() => okResponseWithUsage(USAGE));
      const result = await runAiAssist({
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl,
        retryDelayMs: 0,
      });
      expect(result.status).toBe('ok');
      expect('trigger' in result).toBe(false);
      expect(result.usage).toEqual({ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 });
      expect(result.attempts).toBe(1);

      const noUsage = makeFetch(() => okResponse());
      const plain = await runAiAssist({
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl: noUsage.fetchImpl,
        retryDelayMs: 0,
      });
      expect(plain.status).toBe('ok');
      expect(plain.usage).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runAiAssist：status=error 也带 usage（两次失败尝试累加）', async () => {
    stubCanvasEnv();
    try {
      const { fetchImpl } = makeFetch((index) =>
        index === 1
          ? truncatedResponseWithUsage({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 })
          : truncatedResponseWithUsage({ prompt_tokens: 200, completion_tokens: 60, total_tokens: 260 }),
      );
      const result = await runAiAssist({
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl,
        retryDelayMs: 0,
      });
      expect(result.status).toBe('error');
      expect(result.attempts).toBe(2);
      expect(result.error).toContain('截断');
      expect(result.usage).toEqual({ promptTokens: 300, completionTokens: 110, totalTokens: 410 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runAiAssist 同图缓存：同 imageHash + 同规则库第二次零请求（cached=true、无 usage）；规则 / 图片 / 模型变化则重新请求', async () => {
    stubCanvasEnv();
    clearAiCache();
    try {
      const { fetchImpl, calls } = makeFetch(() => okResponseWithUsage(USAGE, AI_OK_JSON.replace('partial', 'clear')));
      const base = {
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl,
        retryDelayMs: 0,
        imageHash: 'img-hash-1',
      };
      const first = await runAiAssist(base);
      expect(first.status).toBe('ok');
      expect(first.cached).toBeUndefined();
      expect(first.attempts).toBe(1);
      expect(first.usage).toEqual({ promptTokens: 1234, completionTokens: 234, totalTokens: 1468 });
      expect(calls).toHaveLength(1);

      // 第二次：同图 + 同规则库 + 同模型 → 缓存命中，零请求、零 token
      const second = await runAiAssist(base);
      expect(calls).toHaveLength(1);
      expect(second.status).toBe('ok');
      expect(second.cached).toBe(true);
      expect(second.attempts).toBe(0);
      expect(second.ms).toBe(0);
      expect(second.usage).toBeUndefined();
      expect(second.overall).toEqual(first.overall);
      expect(second.quotes).toEqual(first.quotes);
      expect(second.findings).toEqual(first.findings);

      // 规则库变化（版本不同）→ 重新请求
      const changedRules = await runAiAssist({ ...base, rules: [{ ...RULES[0], term: '全网最牛' }, RULES[1]] });
      expect(calls).toHaveLength(2);
      expect(changedRules.cached).toBeUndefined();

      // 不同图片 hash → 重新请求
      const otherImage = await runAiAssist({ ...base, imageHash: 'img-hash-2' });
      expect(calls).toHaveLength(3);
      expect(otherImage.cached).toBeUndefined();

      // 不同 detail → 重新请求
      await runAiAssist({ ...base, settings: { ...SETTINGS, detail: 'low' } });
      expect(calls).toHaveLength(4);

      // 显式关闭缓存 → 重新请求
      await runAiAssist({ ...base, useCache: false });
      expect(calls).toHaveLength(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runAiAssist 缓存：截断（truncated）结果不写入缓存，重审仍会请求完整输出', async () => {
    stubCanvasEnv();
    clearAiCache();
    try {
      const truncatedContent =
        '{"readable":"partial","overall":{"conclusion":"有风险","summary":"存在风险"},"findings":[],"lines":[{"text":"全网最低价","box":[100,700,900,800],"confidence":88},{"text":"被截断的';
      const { fetchImpl, calls } = makeFetch(() => okResponse(truncatedContent));
      const base = {
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl,
        retryDelayMs: 0,
        imageHash: 'img-hash-truncated',
      };
      const first = await runAiAssist(base);
      expect(first.status).toBe('ok');
      expect(first.truncated).toBe(true);
      const second = await runAiAssist(base);
      expect(calls).toHaveLength(2);
      expect(second.cached).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runAiAssist 缓存：失败结果不缓存；无 imageHash 不读写缓存（每次均请求）', async () => {
    stubCanvasEnv();
    clearAiCache();
    try {
      const fail = makeFetch(() => jsonResponse(500, 'boom'));
      const failed = await runAiAssist({
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl: fail.fetchImpl,
        retryDelayMs: 0,
        imageHash: 'img-hash-fail',
      });
      expect(failed.status).toBe('error');

      // 失败不入缓存：同一 hash 再次调用仍发请求，成功后写入缓存
      const retryFetch = makeFetch(() => okResponseWithUsage(USAGE));
      const ok = await runAiAssist({
        url: 'blob:mock-image',
        width: 800,
        height: 800,
        settings: SETTINGS,
        rules: RULES,
        fetchImpl: retryFetch.fetchImpl,
        retryDelayMs: 0,
        imageHash: 'img-hash-fail',
      });
      expect(ok.status).toBe('ok');
      expect(retryFetch.calls).toHaveLength(1);

      // 无 imageHash：不启用缓存，两次调用各发一次请求
      const noHash = makeFetch(() => okResponseWithUsage(USAGE));
      for (let i = 0; i < 2; i += 1) {
        await runAiAssist({
          url: 'blob:mock-image',
          width: 800,
          height: 800,
          settings: SETTINGS,
          rules: RULES,
          fetchImpl: noHash.fetchImpl,
          retryDelayMs: 0,
        });
      }
      expect(noHash.calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('testAiConnection（注入假 fetch）', () => {
  it('GET {baseUrl}/models：返回模型列表并判断当前模型是否可用（模型别名先归一）', async () => {
    const { fetchImpl, calls } = makeFetch(() => jsonResponse(200, { data: [{ id: 'deepseek-chat' }, { id: 'deepseek-flash' }] }));
    const result = await testAiConnection(SETTINGS, fetchImpl);
    expect(result).toEqual({ models: ['deepseek-chat', 'deepseek-flash'], hasModel: true });
    expect(calls[0].url).toBe('https://api.deepseek.com/models');
    expect(calls[0].init?.method).toBe('GET');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-fake');

    // 别名 / 显示名归一后仍能命中 deepseek-flash
    const aliased = await testAiConnection({ ...SETTINGS, model: 'DeepSeek-V4.1-Flash-1214' }, fetchImpl);
    expect(aliased.hasModel).toBe(true);

    const result2 = await testAiConnection({ ...SETTINGS, model: 'deepseek-v4-pro' }, fetchImpl);
    expect(result2.hasModel).toBe(false);
  });

  it('401 → 中文鉴权失败；网络失败 → 中文连接错误', async () => {
    const fetch401: FetchLike = async () => jsonResponse(401, '');
    await expect(testAiConnection(SETTINGS, fetch401)).rejects.toThrow(/鉴权失败（401）/);
    const fetchFail: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(testAiConnection(SETTINGS, fetchFail)).rejects.toThrow(/无法连接 AI 服务/);
  });
});

/* ------------------------- audit：AI 命中判定与统计 ----------------------- */

describe('audit：AI 命中定级与标签', () => {
  it('hitIsDefinite：origin=ai（含缺省兜底）且精确、非低置信度为确定；ai-direct / 低置信度均非确定', () => {
    expect(hitIsDefinite(makeHit({ origin: 'ai', certainty: 'exact', lowConfidence: false }))).toBe(true);
    expect(hitIsDefinite(makeHit({ origin: 'ai', certainty: 'fuzzy', similarity: 0.75 }))).toBe(false);
    expect(hitIsDefinite(makeHit({ origin: 'ai', lowConfidence: true }))).toBe(false);
    expect(hitIsDefinite(makeHit({ origin: 'ai-direct', certainty: 'exact', lowConfidence: false }))).toBe(false);
    // origin 缺省（历史数据）与 hitRiskTier / 导出同一兜底：视为 'ai'
    expect(hitIsDefinite(makeHit({}))).toBe(true);
    expect(hitIsDefinite(makeHit({ certainty: 'fuzzy', similarity: 0.75 }))).toBe(false);
  });

  it('hitCertaintyLabel：AI 判定（等级）/ 疑似（AI 转写·低置信度）/ 确定（AI 转写）/ 疑似（AI 转写）', () => {
    expect(hitCertaintyLabel(makeHit({ origin: 'ai-direct', aiRiskLevel: 'high' }))).toBe('AI 判定（高）');
    expect(hitCertaintyLabel(makeHit({ origin: 'ai-direct' }))).toBe('AI 判定');
    expect(hitCertaintyLabel(makeHit({ origin: 'ai', lowConfidence: true }))).toBe('疑似（AI 转写·低置信度）');
    expect(hitCertaintyLabel(makeHit({ origin: 'ai' }))).toBe('确定（AI 转写）');
    expect(hitCertaintyLabel(makeHit({ certainty: 'fuzzy', similarity: 0.8 }))).toBe('疑似（AI 转写）');
  });

  it('hitModeLabel：虚拟规则 ai-direct → AI 语义判定；其余沿用匹配方式标签', () => {
    expect(
      hitModeLabel(makeHit({ origin: 'ai-direct', ruleId: AI_DIRECT_RULE_ID, ruleIds: [AI_DIRECT_RULE_ID], mode: 'word' })),
    ).toBe('AI 语义判定');
    expect(hitModeLabel(makeHit({ origin: 'ai-direct', ruleId: 'r-lowest', mode: 'phrase' }))).toBe('话术通配');
    expect(hitModeLabel(makeHit({ mode: 'regex' }))).toBe('正则');
    expect(hitModeLabel(makeHit({ mode: 'word' }))).toBe('精确词');
  });

  it('风险等级 / 风险类型 / 结论 / 整体等级标签', () => {
    expect(AI_RISK_LEVEL_LABEL).toEqual({ redline: '红线', high: '高', medium: '中', low: '低', gray: '灰度' });
    expect(AI_RISK_TYPE_LABEL).toEqual({ legal: '法律强制要求', platform: '平台审核风险', business: '商业建议' });
    expect(AI_CONCLUSION_LABEL).toEqual({ compliant: '合规', risky: '有风险', redline: '红线必改' });
    expect(aiOverallLevelLabel('none')).toBe('无');
    expect(aiOverallLevelLabel('redline')).toBe('红线');
    expect(aiOverallLevelLabel('gray')).toBe('灰度');
  });

  it('仅 AI 命中（含 ai-direct）→ 按命中档定级：high → violation，medium → suspected', () => {
    const aiHits = [makeHit({ origin: 'ai' }), makeHit({ id: 'hit-2', origin: 'ai-direct', severity: 'high' })];
    expect(deriveStatusFromAi(undefined, aiHits)).toBe('violation');
    // 中/低档 → 疑似
    const mildHits = [
      makeHit({ origin: 'ai', severity: 'medium' }),
      makeHit({ id: 'hit-2', origin: 'ai-direct', severity: 'low' }),
    ];
    expect(deriveStatusFromAi(undefined, mildHits)).toBe('suspected');
    expect(deriveStatusFromAi(undefined, [])).toBe('passed');
  });

  it('computeReviewSummary 统计 aiAssisted / aiFailed / aiHits / aiDirectHits / aiGrayFindings', () => {
    const base = {
      size: 1000,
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
        id: '1',
        name: 'a.png',
        status: 'suspected',
        matches: [makeHit({ origin: 'ai-direct', aiRiskLevel: 'high' })],
        ai: {
          status: 'ok',
          quotes: [],
          overall: { conclusion: 'risky', level: 'high', summary: 's' },
          findings: [makeFinding({ riskLevel: 'gray' }), makeFinding({ riskLevel: 'high' })],
        },
      },
      {
        ...base,
        id: '2',
        name: 'b.png',
        status: 'passed',
        matches: [],
        ai: { status: 'error', error: 'x' },
      },
      {
        ...base,
        id: '3',
        name: 'c.png',
        status: 'passed',
        matches: [],
        ai: { status: 'skipped', reason: '未配置 API Key' },
      },
      {
        ...base,
        id: '4',
        name: 'd.png',
        status: 'violation',
        matches: [makeHit({ id: 'hit-1' }), makeHit({ id: 'hit-2', origin: 'ai' })],
      },
      { ...base, id: '5', name: 'e.png', status: 'passed', matches: [] },
    ];
    const summary = computeReviewSummary(items);
    expect(summary.aiAssisted).toBe(1);
    expect(summary.aiFailed).toBe(1);
    // v17：aiHits 累加全部命中（已无本地 OCR 命中）
    expect(summary.aiHits).toBe(3);
    expect(summary.aiDirectHits).toBe(1);
    expect(summary.aiGrayFindings).toBe(1);
    expect(summary.totalHits).toBe(3);
    // fuzzyHits = 非确定命中（!hitIsDefinite）：item1 的 ai-direct（1 条）；
    // item4 的 2 条命中为 origin='ai' / 缺省（兜底视为 ai）且精确非低置信度 → 确定，不计入
    expect(summary.fuzzyHits).toBe(1);
    // 空列表全 0
    const empty = computeReviewSummary([]);
    expect(empty.aiAssisted).toBe(0);
    expect(empty.aiFailed).toBe(0);
    expect(empty.aiHits).toBe(0);
    expect(empty.aiDirectHits).toBe(0);
    expect(empty.aiGrayFindings).toBe(0);
  });
});
