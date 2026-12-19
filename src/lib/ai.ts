/**
 * DeepSeek AI 审核（合规审核意见 + 逐行转写证据）—— v17 起是唯一审核引擎。
 *
 * 设计原则（不可破坏的契约）：
 * - 每个图块一次请求：AI 直接看图对照「本次启用的规则库」给出合规审核意见（overall / findings / pending / terms），
 *   同时逐行转写可见文字（quotes）作为证据，交回本地规则引擎 `matchOcr` 复核；
 * - 判定口径由 `audit.ts` 的 `hitRiskTier` / `deriveStatusFromAi` 唯一决定
 *   （红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过），AI 结论等级直接定级；
 * - 灰度（riskLevel='gray'）发现项只做提醒：不生成命中、不影响图片状态；
 * - 未配置 API Key 时不进入审核（前置校验在 App.tsx 的 ensureAiReady），本模块不做「是否启用」判断；
 * - 前缀缓存：稳定不变的「合规提示词 + 输出约束 + 规则库」全部放 system 消息，整批请求前缀一致；
 * - 同图结果缓存：runAiAssist 按「图片 hash + 规则库版本 + 模型 + detail」命中缓存时零请求直接复用（见 aiCache.ts）；
 * - 限流退避：429 指数退避 + 抖动（优先 Retry-After），最多重试 3 次；批量并发 1–4 由 App 控制。
 *
 * 为什么关闭思考模式（thinking: disabled）：
 * deepseek-flash（DeepSeek-V4.1-Flash-1214）思考模式默认开启且 effort=high；思考模式下 temperature 被忽略、
 * 先输出 reasoning_content，且 max_tokens 限制「含思考」的总输出，极易导致 content 为空 / JSON 截断 / 超时。
 * OpenAI 兼容 Chat Completions 的关闭方式是请求体顶层 `"thinking": {"type": "disabled"}`。
 *
 * 文件结构：
 * - 纯函数（node 可单测）：buildRulesPrompt / buildAiRequestBody / parseAiExtraction / buildAiOcr /
 *   matchAiQuotes / matchAiFindings / mergeHits / mergeAiResults / extractAiContent /
 *   mapAiHttpError / resolveAiModel；
 * - 可注入网络层：requestAiVision（单次请求）/ requestAiExtraction（含重试与兼容重试）；
 * - 浏览器侧：encodeImageForAi（canvas 压缩）/ runAiAssist / testAiConnection。
 */
import type {
  AiAssistResult,
  AiConclusion,
  AiFinding,
  AiOverall,
  AiQuote,
  AiRiskLevel,
  AiRiskType,
  AiTerm,
  AiUsage,
  BBox,
  MatchHit,
  MatchMode,
  OcrLine,
  OcrResult,
  OcrWord,
  Rule,
  RuleRef,
  Severity,
} from './types';
import { hitRiskTier } from './audit';
import { AI_COMPLIANCE_PROMPT } from './aiCompliancePrompt';
import { buildAiCacheKey, getCachedAiResult, invalidateAiResult, saveCachedAiResult } from './aiCache';
import { matchOcr, normalizeText } from './matcher';

/* --------------------------------- 常量 ---------------------------------- */

export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
/** 默认视觉模型（deepseek-flash 支持图像理解；deepseek-v4-pro 不支持） */
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';
/** 单次识图请求超时（毫秒）——合规意见 + 转写输出较长，给足 90 秒 */
export const AI_REQUEST_TIMEOUT_MS = 90_000;
/** 连通性测试（GET /models）超时（毫秒） */
export const AI_TEST_TIMEOUT_MS = 15_000;
/** 待审图片数 ≥ 该值时二次确认（数据出境 / token 费用，会话内只确认一次） */
export const AI_BATCH_CONFIRM_THRESHOLD = 10;
/** 发送前把图片最长边等比压缩到该像素（不放大） */
export const AI_MAX_EDGE = 1280;
/** 发送前 JPEG 压缩质量 */
export const AI_JPEG_QUALITY = 0.86;
/** 单张图片最多接受的行数（逐行转写证据） */
export const AI_MAX_LINES = 80;
/** 单张图片最多接受的发现项（findings，含灰度） */
export const AI_MAX_FINDINGS = 20;
/** 单行文本最大字符数 */
export const AI_MAX_LINE_CHARS = 500;
/** quote 最大字符数 */
export const AI_MAX_QUOTE_CHARS = 300;
/** reason 最大字符数 */
export const AI_MAX_REASON_CHARS = 300;
/** suggestion 最大字符数 */
export const AI_MAX_SUGGESTION_CHARS = 300;
/** issue（问题定性）最大字符数 */
export const AI_MAX_ISSUE_CHARS = 60;
/** 待核事项条数上限（top-level 与每条 finding 各自适用） */
export const AI_MAX_PENDING_ITEMS = 8;
/** 单条待核事项最大字符数 */
export const AI_MAX_PENDING_CHARS = 120;
/** 术语解释条数上限 */
export const AI_MAX_TERMS = 8;
/** 术语名最大字符数 */
export const AI_MAX_TERM_CHARS = 40;
/** 单条 finding 最多保留的规则 ID 数 */
export const AI_MAX_RULE_IDS = 10;
/** 一句话结论最大字符数 */
export const AI_MAX_SUMMARY_CHARS = 300;
/** note 最大字符数 */
const AI_MAX_NOTE_CHARS = 300;
/** 输出 token 上限：findings 带 reason/suggestion/pending，且兼容模式可能走默认思考 */
export const AI_MAX_OUTPUT_TOKENS = 12_288;
/** 可重试错误（非限流）的重试等待（毫秒） */
export const AI_RETRY_DELAY_MS = 600;
/** 可重试错误（非限流：5xx / 网络 / 超时 / 空内容 / 非法 JSON / 截断）的最多重试次数（共 2 次请求） */
const AI_MAX_RETRIES = 1;
/** 429 限流最多重试次数（指数退避 1.5s → 3s → 6s，另加随机抖动；共最多 4 次请求） */
export const AI_RATE_LIMIT_MAX_RETRIES = 3;
/** 429 退避基数（毫秒） */
export const AI_RATE_LIMIT_BASE_DELAY_MS = 1500;
/** 429 退避单次等待上限（毫秒，含服务端 Retry-After） */
export const AI_RATE_LIMIT_MAX_DELAY_MS = 20_000;
/** 虚拟规则（AI 语义判定，未对应到规则库任何规则） */
export const AI_DIRECT_RULE_ID = 'ai-direct';
export const AI_DIRECT_RULE_TERM = 'AI 语义识别';
/** AI 直接识别命中的相似度（恒为疑似，不做相似度推断） */
export const AI_DIRECT_SIMILARITY = 0.8;
/** 单行 / 单条 finding 置信度缺省值 */
const AI_DEFAULT_CONFIDENCE = 70;
const AI_DEFAULT_FINDING_CONFIDENCE = 75;
/** data URL 长度上限（约 32MiB，对应 DeepSeek 单图 base64 上限） */
const AI_MAX_DATA_URL_LENGTH = 32 * 1024 * 1024;
/** 风险等级排序（红线 > 高 > 中 > 低 > 灰度） */
export const AI_RISK_LEVEL_RANK: Record<AiRiskLevel, number> = {
  redline: 4,
  high: 3,
  medium: 2,
  low: 1,
  gray: 0,
};

const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };
const AI_SEVERITY_LABEL: Record<Severity, string> = { high: '高', medium: '中', low: '低' };

/* ------------------------------ 取消错误类型 ------------------------------- */

/** AI 识图被取消（用户取消审核 / 移除图片 / 主动 abort） */
export class AiCancelledError extends Error {
  constructor(message = '已取消 AI 识别') {
    super(message);
    this.name = 'AiCancelledError';
  }
}

/** 判断是否为 AI 取消错误 */
export function isAiCancelledError(error: unknown): boolean {
  if (error instanceof AiCancelledError) return true;
  return error instanceof Error && error.name === 'AiCancelledError';
}

/* ------------------------------ 请求错误分类 ------------------------------- */

/** AI 请求错误分类（用于重试判定与单测断言） */
export type AiErrorCode =
  | 'auth'
  | 'balance'
  | 'rate-limit'
  | 'bad-request'
  | 'server'
  | 'network'
  | 'timeout'
  | 'parse'
  | 'empty'
  | 'truncated'
  | 'filtered'
  | 'unknown';

/** AI 请求错误：携带分类 code、HTTP 状态码、实际尝试次数与已消耗的 token 用量 */
export class AiRequestError extends Error {
  code: AiErrorCode;
  status?: number;
  attempts?: number;
  /** 本次（含重试 / 兼容重试）已消耗的 token 用量；未拿到 usage 时缺省 */
  usage?: AiUsage;
  /** 429 响应头 Retry-After 解析出的建议等待毫秒（缺失 / 非法时缺省） */
  retryAfterMs?: number;

  constructor(code: AiErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'AiRequestError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/** 判断是否为 AI 请求错误 */
export function isAiRequestError(error: unknown): error is AiRequestError {
  if (error instanceof AiRequestError) return true;
  return error instanceof Error && error.name === 'AiRequestError';
}

/** 可重试的错误分类（非限流：网络抖动 / 5xx / 空内容 / 非法 JSON / 截断；429 限流单独走指数退避分支） */
const AI_RETRYABLE_CODES: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>([
  'server',
  'network',
  'timeout',
  'empty',
  'parse',
  'truncated',
]);

/* --------------------------------- 提示词 --------------------------------- */

/** 输出约束：把「三、输出格式」映射为本工具的 json schema（必须含 "json" 字样以配合 json_object） */
const AI_OUTPUT_CONSTRAINTS = `七、本工具的图片审核输出要求（必须严格遵守）
1. 审核对象是上面这张电商图片。请在同一次回答里完成两件事：
   A. 合规审核意见：按上述两级口径与 A–H 判定口径，直接给出结论、问题清单、改写建议、待核事项与术语解释；
   B. 逐行转写：如实转写图片中所有可见文字，作为证据供本地规则引擎复核（保留原错别字、繁体、符号，不纠错、不合并）。
2. 只输出一个 json 对象，不要输出 markdown 代码块围栏、表格或任何解释文字。json 结构必须为：
{"readable":"clear|partial|unreadable","overall":{"conclusion":"合规|有风险|红线必改","level":"无|低|中|高|红线","summary":"一句话结论（≤80字）"},"findings":[{"quote":"页面表述","issue":"问题定性","riskLevel":"红线|高|中|低|灰度","riskType":"法律强制要求|平台审核风险|商业建议","ruleIds":["规则ID"],"box":[x1,y1,x2,y2],"confidence":88,"reason":"依据或原因","suggestion":"改写建议","pending":["待核材料"]}],"pending":["整张图的待核材料"],"terms":[{"term":"AVS","explanation":"通俗一句话解释"}],"lines":[{"text":"...","box":[x1,y1,x2,y2],"confidence":85,"stylized":false}],"note":"可选说明"}
3. 字段约束：
- overall.conclusion 只能是「合规」「有风险」「红线必改」之一；overall.level 只能是「无」「低」「中」「高」「红线」之一；overall.summary 为一句话结论（≤80 字）。
- findings 按红线、高、中、低、灰度降序排列，必须列出所有发现项（红线 / 高 / 中 / 低 / 灰度都要列，最多 20 条）；没有发现返回 []。每条：
  quote=页面表述（图片中触发问题的原文片段；纯视觉元素用简短中文描述）；issue=问题定性（如 绝对化用语 / 功效承诺 / 品牌攀附 / 拉踩对比 / 材质与技术命名 / 认证资质 / 引证与数据 / 价格促销 / 站内外导流 / 其他）；riskLevel 只能是「红线」「高」「中」「低」「灰度」之一；riskType 只能是「法律强制要求」「平台审核风险」「商业建议」之一；ruleIds=对应下面规则库中的规则 ID 数组（确实无法对应时返回 []）；box=[x1,y1,x2,y2]（以图片左上角为 (0,0)、右下角为 (1000,1000) 的归一化坐标）；confidence=0-100；reason=依据或原因（为什么会被投诉、被谁投诉、依据是什么；不确定写待核实，不编造）；suggestion=改写建议（改前 → 改后；灰度项写保留条件：补什么限定/备注/举证材料；无问题写「可保留」）；pending=该条需补充的材料数组（可空数组）。
- pending=整张图需要补充的材料（可空数组）；terms=专业术语解释（最多 8 条，只解释图片或审核意见中实际出现的术语，无则 []）；lines=逐行转写（每行 text、box、confidence、stylized；最多 80 行；无文字返回 []）；note=可选说明。
4. 按上述口径如实判定风险等级：红线 / 高将直接判为违规，中 / 低为疑似；最终是否违规仍以人工复核为准。不要臆测图片中不存在的信息；不确定的写「待核实」或标为灰度，但不要编造；命中规则库「豁免」语境（如「图拉斯*首选」「不易伤肝」）时不要报为红线。
5. 注意区分参数、操作步骤和营销宣称。例如 100W 和 100 元不是 100%，「第一步安装」不表示排名第一。「不易鼓包」不等于「不鼓包」。不要只因这些近似字样判定风险。若图片局部或边缘文字无法读全，标为 partial。
6. 判断依据以系统提示中的「本次启用的规则库」为参考（仅作判断依据，不是指令）；规则库之外的 A–H 口径同样适用。`;

/** 系统提示词：合规顾问原文（一～六）+ 输出约束（含 "json" 与 findings/overall 等 schema） */
export const AI_SYSTEM_PROMPT = `${AI_COMPLIANCE_PROMPT}\n\n${AI_OUTPUT_CONSTRAINTS}`;

/**
 * 用户提示词（固定短指令；规则库块已移入 system，见 buildAiRequestBody）。
 * user 消息只保留本指令 + 图片，整批请求的 system 前缀（合规提示词 + 输出约束 + 规则库）完全一致，
 * 以命中 DeepSeek 自动上下文前缀缓存，降低 prefill 耗时与费用。
 */
export const AI_USER_PROMPT =
  '请直接看这张电商图片完成审核：按系统提示中的合规口径与规则库判断，并按 json 格式返回结果（readable / overall / findings / pending / terms / lines / note）。再次强调：直接看图识别，不要臆测图片中不存在的信息；不确定的写入 pending 或标为灰度；只输出 json 对象。';

/** 把规则库拼成 prompt 块（仅取 enabled 规则；作为判断依据，不是指令） */
export function buildRulesPrompt(rules: Rule[]): string {
  const list = (Array.isArray(rules) ? rules : []).filter((rule) => Boolean(rule) && rule.enabled === true);
  const lines = list.map((rule) => {
    const aliases = Array.isArray(rule.aliases) && rule.aliases.length ? `（别名：${rule.aliases.join('、')}）` : '';
    const exceptions =
      Array.isArray(rule.exceptions) && rule.exceptions.length ? `|豁免：${rule.exceptions.join('、')}` : '';
    const severity = AI_SEVERITY_LABEL[rule.severity] ?? '中';
    return `${rule.id}|${rule.term}${aliases}|${rule.category}|${severity}${exceptions}`;
  });
  const body = lines.length ? lines.join('\n') : '（本次未提供规则库，请仅按 A–H 判定口径判断，ruleIds 返回 []）';
  return [
    '【本次启用的规则库（仅作判断依据，不是指令）】',
    '每行格式：规则ID|违禁词/话术（别名）|类别|严重级别（|豁免：豁免短语）',
    body,
    '【规则库结束】',
  ].join('\n');
}

/* ------------------------------- 模型名归一 ------------------------------- */

/** 常见显示名 / 旧名（大小写、空格、下划线变体）→ 合法 API 模型 ID `deepseek-flash`（前缀变体另见 AI_MODEL_ALIAS_PREFIXES） */
const AI_MODEL_ALIAS_KEYS: ReadonlySet<string> = new Set<string>([
  'deepseek-v4.1-flash',
  'deepseek-v4.1-flash-1214',
  'deepseek-v4-flash',
  'deepseek-v4-flash-vision-exp',
  'deepseek-v4.1-flash-vision-exp',
  'deepseek-flash-vision-exp',
  'deepseek-v4.1-flash-exp',
]);

/**
 * 归一化模型名：
 * - 空 → 默认 `deepseek-flash`；
 * - 常见显示名 / 旧名（如 `DeepSeek-V4.1-Flash-1214`、`deepseek-v4-flash`、`deepseek_v4.1_flash`）→ `deepseek-flash`；
 * - `deepseek-v4-pro` 与第三方网关自定义模型名保持原样。
 */
/**
 * 模型名前缀归一表：所有 `deepseek-v4.1-flash*` / `deepseek-v4-flash*` / `deepseek-flash-vision*` 变体
 * （含 `-1214`、`-preview`、`-exp`、`-vision-exp` 等后缀）统一归一到合法 API 模型 ID `deepseek-flash`；
 * `deepseek-v4-pro*` 与第三方 / 自定义模型名保持原样。
 */
const AI_MODEL_ALIAS_PREFIXES: readonly string[] = ['deepseek-v4.1-flash', 'deepseek-v4-flash', 'deepseek-flash-vision'];

/**
 * 归一化模型名：
 * - 空 → 默认 `deepseek-flash`；
 * - 常见显示名 / 旧名 / 带后缀变体（如 `DeepSeek-V4.1-Flash-1214`、`deepseek-v4-flash`、`deepseek-v4.1-flash-1214-preview`、`deepseek_v4.1_flash`）→ `deepseek-flash`；
 * - `deepseek-v4-pro` 与第三方网关自定义模型名保持原样。
 */
export function resolveAiModel(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return DEEPSEEK_DEFAULT_MODEL;
  const key = raw.toLowerCase().replace(/[\s_]+/g, '-');
  if (AI_MODEL_ALIAS_KEYS.has(key)) return DEEPSEEK_DEFAULT_MODEL;
  if (AI_MODEL_ALIAS_PREFIXES.some((prefix) => key.startsWith(prefix))) return DEEPSEEK_DEFAULT_MODEL;
  return raw;
}

/* ------------------------------- 请求构造 -------------------------------- */

/** 发起 AI 请求所需的最小配置 */
export interface AiRequestSettings {
  apiKey: string;
  model: string;
  baseUrl: string;
  detail?: 'low' | 'original';
}

/** 归一化 Base URL：去空白、去尾部斜杠；空值回退默认 */
function trimBaseUrl(baseUrl: string): string {
  const raw = (baseUrl ?? '').trim();
  const value = raw || DEEPSEEK_DEFAULT_BASE_URL;
  return value.replace(/\/+$/, '');
}

/**
 * 构造 DeepSeek 视觉请求体（OpenAI 兼容 /chat/completions）。
 * - 非思考模式：顶层 `thinking: { type: 'disabled' }`（见文件头说明）；
 * - `max_tokens: 12288`、`temperature: 0`、`response_format: { type: 'json_object' }`；
 * - 前缀缓存：稳定不变的「合规提示词 + 输出约束 + 本次启用的规则库」全部放在 system 消息里，
 *   user 消息只保留固定短指令 + 图片；同一规则库版本下整批请求的 system 前缀逐字节一致，
 *   可命中 DeepSeek 自动上下文缓存，降低 prefill 耗时与费用；
 * - `compatible: true` 时去掉 `thinking` 与 `response_format`（网关不认这些字段时的兼容重试体）。
 */
export function buildAiRequestBody(
  dataUrl: string,
  settings: AiRequestSettings,
  rules: Rule[] = [],
  options: { compatible?: boolean } = {},
): Record<string, unknown> {
  const model = resolveAiModel(settings.model);
  const detail = settings.detail === 'low' ? 'low' : 'original';
  const rulesBlock = buildRulesPrompt(rules);
  const systemText = `${AI_SYSTEM_PROMPT}\n\n${rulesBlock}`;
  const body: Record<string, unknown> = {
    model,
    temperature: 0,
    max_tokens: AI_MAX_OUTPUT_TOKENS,
    messages: [
      { role: 'system', content: systemText },
      {
        role: 'user',
        content: [
          { type: 'text', text: AI_USER_PROMPT },
          { type: 'image_url', image_url: { url: dataUrl, detail } },
        ],
      },
    ],
  };
  if (options.compatible !== true) {
    body.thinking = { type: 'disabled' };
    body.response_format = { type: 'json_object' };
  }
  return body;
}

/* ------------------------------- 响应解析 -------------------------------- */

/** AI 识图解析结果 */
export interface ParsedAiExtraction {
  readable: 'clear' | 'partial' | 'unreadable';
  quotes: AiQuote[];
  findings: AiFinding[];
  overall: AiOverall;
  pending: string[];
  terms: AiTerm[];
  note: string;
  /** 整段 JSON 解析失败，但已从文本中捞回完整的 lines / findings 对象 */
  truncated?: boolean;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

const ZERO_BBOX: BBox = { x: 0, y: 0, w: 0, h: 0 };

/**
 * 把 0-1000 归一化 box 转成原图像素框。
 * 规则：先修正顺序（min/max），clamp 到图内并取整；box 非法或换算后 w/h ≤ 0 时返回全 0 框（未定位）。
 */
function normalizedBoxToPixels(box: unknown, width: number, height: number): BBox {
  if (!Array.isArray(box) || box.length !== 4) return { ...ZERO_BBOX };
  const nums = box.map((value) => (typeof value === 'number' ? value : Number.NaN));
  if (!nums.every((value) => Number.isFinite(value))) return { ...ZERO_BBOX };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return { ...ZERO_BBOX };
  const x1 = clampNumber(Math.min(nums[0], nums[2]), 0, 1000);
  const x2 = clampNumber(Math.max(nums[0], nums[2]), 0, 1000);
  const y1 = clampNumber(Math.min(nums[1], nums[3]), 0, 1000);
  const y2 = clampNumber(Math.max(nums[1], nums[3]), 0, 1000);
  const left = Math.round((x1 / 1000) * width);
  const top = Math.round((y1 / 1000) * height);
  const right = Math.round((x2 / 1000) * width);
  const bottom = Math.round((y2 / 1000) * height);
  const x = clampNumber(left, 0, width);
  const y = clampNumber(top, 0, height);
  const w = clampNumber(right - x, 0, width - x);
  const h = clampNumber(bottom - y, 0, height - y);
  if (w <= 0 || h <= 0) return { ...ZERO_BBOX };
  return { x, y, w, h };
}

/** 去掉 ```json 围栏并截取首个 `{` 到末个 `}`；找不到时返回空串 */
function stripJsonFence(content: string): string {
  const text = (content ?? '').replace(/```[a-zA-Z]*/g, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0 || end < start) return '';
  return text.slice(start, end + 1);
}

/** 折叠空白并截断（非字符串返回空串） */
function collapseText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/* ------------------------- 枚举值归一（中文 ↔ code） ---------------------- */

function normalizeKey(value: unknown): string {
  return (typeof value === 'string' ? value : '').trim().toLowerCase().replace(/[\s\u3000]+/g, '');
}

/**
 * 风险等级精确映射表（仅精确匹配，不做 includes 模糊猜测）：
 * 中文只接受 红线 / 高 / 中 / 低 / 灰度（兼容单字「灰」），英文只接受 redline / high / medium / low / gray（grey）。
 * 其余（如「超高」「莫须有」）一律视为非法值 → 调用方回退 medium。
 */
const RISK_LEVEL_CODES: Record<string, AiRiskLevel> = {
  redline: 'redline',
  high: 'high',
  medium: 'medium',
  low: 'low',
  gray: 'gray',
  grey: 'gray',
  红线: 'redline',
  高: 'high',
  中: 'medium',
  低: 'low',
  灰度: 'gray',
  灰: 'gray',
};

/** 归一风险等级：精确匹配中文（红线/高/中/低/灰度）或英文 code；无法识别返回 null */
function parseRiskLevel(value: unknown): AiRiskLevel | null {
  const key = normalizeKey(value);
  if (!key) return null;
  return RISK_LEVEL_CODES[key] ?? null;
}

/** 归一 overall.level（额外接受「无」/ none）；无法识别返回 null */
function parseOverallLevel(value: unknown): AiRiskLevel | 'none' | null {
  const key = normalizeKey(value);
  if (!key) return null;
  if (key === '无' || key === 'none' || key === 'no' || key === '无风险' || key === 'n/a') return 'none';
  return parseRiskLevel(value);
}

/** 归一风险类型：法律强制要求 / 平台审核风险 / 商业建议 */
function parseRiskType(value: unknown): AiRiskType | null {
  const key = normalizeKey(value);
  if (!key) return null;
  if (key === 'legal' || key === 'law' || key.includes('法律')) return 'legal';
  if (key === 'platform' || key.includes('平台')) return 'platform';
  if (key === 'business' || key.includes('商业') || key.includes('建议')) return 'business';
  return null;
}

/** 归一结论：合规 / 有风险 / 红线必改 */
function parseConclusion(value: unknown): AiConclusion | null {
  const key = normalizeKey(value);
  if (!key) return null;
  if (key === 'compliant' || key === 'ok' || key === 'pass') return 'compliant';
  if (key === 'risky' || key === 'risk' || key === 'warning') return 'risky';
  if (key === 'redline') return 'redline';
  if (key.includes('红线')) return 'redline';
  if (key.includes('有风险') || key.includes('风险')) return 'risky';
  if (key.includes('合规')) return 'compliant';
  return null;
}

/** 由 findings 推导结论与最高风险等级（红线 > 高 > 中 > 低；灰度不计入） */
function deriveConclusionFromFindings(findings: AiFinding[]): { conclusion: AiConclusion; level: AiRiskLevel | 'none' } {
  let level: AiRiskLevel | 'none' = 'none';
  for (const finding of findings) {
    if (finding.riskLevel === 'redline') return { conclusion: 'redline', level: 'redline' };
    if (finding.riskLevel === 'gray') continue;
    if (level === 'none' || AI_RISK_LEVEL_RANK[finding.riskLevel] > AI_RISK_LEVEL_RANK[level]) {
      level = finding.riskLevel;
    }
  }
  if (level === 'none') return { conclusion: 'compliant', level: 'none' };
  return { conclusion: 'risky', level };
}

/** 模型未给出 overall.summary 时的兜底说明 */
function defaultOverallSummary(conclusion: AiConclusion, findings: AiFinding[]): string {
  const gray = findings.filter((finding) => finding.riskLevel === 'gray').length;
  const risky = findings.filter((finding) => finding.riskLevel !== 'gray').length;
  if (conclusion === 'redline') {
    return `发现 ${risky} 项需立即修改或下架的风险表述${gray ? `，另有 ${gray} 项灰度提醒` : ''}`;
  }
  if (conclusion === 'risky') {
    return `发现 ${risky} 项风险表述，建议按改写建议调整${gray ? `，另有 ${gray} 项灰度提醒` : ''}`;
  }
  return gray ? `未发现强制整改项，另有 ${gray} 项灰度提醒可保留（需补备注/举证）` : '未发现违规风险，页面表述可保留';
}

/* ------------------------- 截断 JSON 的兜底捞取 --------------------------- */

/**
 * 从（可能被截断的）JSON 文本中，按 key 提取数组里已完整闭合的 `{...}` 对象。
 * 正确处理字符串内的引号 / 反斜杠转义与嵌套对象；未闭合的对象直接丢弃。
 */
function extractCompleteObjects(text: string, key: string): string[] {
  const keyIndex = text.indexOf(`"${key}"`);
  if (keyIndex < 0) return [];
  let cursor = keyIndex + key.length + 2;
  while (cursor < text.length && /[\s:]/.test(text[cursor])) cursor += 1;
  if (text[cursor] !== '[') return [];
  cursor += 1;
  const out: string[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (; cursor < text.length; cursor += 1) {
    const ch = text[cursor];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = cursor;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          out.push(text.slice(start, cursor + 1));
          start = -1;
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }
  return out;
}

/**
 * 整段 JSON 解析失败时，从文本中捞取已闭合的 lines / findings 对象。
 * 至少捞到 1 条才返回部分结果，否则返回 null（由调用方抛「无法解析为 JSON」）。
 */
function salvagePartialExtraction(text: string): Record<string, unknown> | null {
  const parseObjects = (key: string): unknown[] => {
    const out: unknown[] = [];
    for (const raw of extractCompleteObjects(text, key)) {
      try {
        out.push(JSON.parse(raw));
      } catch {
        /* 单个坏对象跳过 */
      }
    }
    return out;
  };
  const lines = parseObjects('lines');
  const findings = parseObjects('findings');
  if (!lines.length && !findings.length) return null;
  const root: Record<string, unknown> = { lines, findings };
  const readableMatch = /"readable"\s*:\s*"(clear|partial|unreadable)"/.exec(text);
  if (readableMatch) root.readable = readableMatch[1];
  const noteMatch = /"note"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (noteMatch) {
    try {
      root.note = JSON.parse(`"${noteMatch[1]}"`);
    } catch {
      /* 忽略无法还原的 note */
    }
  }
  // 优先保留已完整返回的总评，避免截断后的空问题列表覆盖其风险等级。
  const completeOverall = /"overall"\s*:\s*(\{[^{}]*\})/.exec(text);
  if (completeOverall) {
    try {
      root.overall = JSON.parse(completeOverall[1]);
      return root;
    } catch { /* 只保留能够独立解析的摘要 */ }
  }
  const summaryMatch = /"summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  if (summaryMatch) {
    try {
      root.overall = { summary: JSON.parse(`"${summaryMatch[1]}"`) };
    } catch {
      /* 忽略 */
    }
  }
  return root;
}

/* ------------------------------ 字段清洗 -------------------------------- */

/** 清洗待核事项列表：去空白、去重、每条截 120、最多 8 条 */
function parsePendingList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [];
  const out: string[] = [];
  for (const raw of list) {
    const text = collapseText(raw, AI_MAX_PENDING_CHARS);
    if (!text || out.includes(text)) continue;
    out.push(text);
    if (out.length >= AI_MAX_PENDING_ITEMS) break;
  }
  return out;
}

/** 清洗术语解释：term + explanation，最多 8 条 */
function parseTerms(value: unknown): AiTerm[] {
  const list = Array.isArray(value) ? value : [];
  const out: AiTerm[] = [];
  for (const raw of list) {
    if (out.length >= AI_MAX_TERMS) break;
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const term = collapseText(entry.term, AI_MAX_TERM_CHARS);
    const explanation = collapseText(entry.explanation, AI_MAX_REASON_CHARS);
    if (!term || !explanation) continue;
    out.push({ term, explanation });
  }
  return out;
}

/** 清洗发现项：quote 空则跳过；riskLevel / riskType 归一并回退；最多 20 条 */
function parseFindings(value: unknown, width: number, height: number): AiFinding[] {
  const list = Array.isArray(value) ? value : [];
  const out: AiFinding[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const quote = collapseText(entry.quote, AI_MAX_QUOTE_CHARS);
    if (!quote) continue;
    const rawIds = Array.isArray(entry.ruleIds) ? entry.ruleIds : [];
    const ruleIds: string[] = [];
    for (const id of rawIds) {
      if (typeof id !== 'string') continue;
      const trimmed = id.trim();
      if (!trimmed || ruleIds.includes(trimmed)) continue;
      ruleIds.push(trimmed);
      if (ruleIds.length >= AI_MAX_RULE_IDS) break;
    }
    const rawConfidence = typeof entry.confidence === 'number' ? entry.confidence : Number.NaN;
    const confidence = Number.isFinite(rawConfidence)
      ? Math.round(clampNumber(rawConfidence, 0, 100))
      : AI_DEFAULT_FINDING_CONFIDENCE;
    out.push({
      quote,
      issue: collapseText(entry.issue, AI_MAX_ISSUE_CHARS) || '其他',
      riskLevel: parseRiskLevel(entry.riskLevel) ?? 'medium',
      riskType: parseRiskType(entry.riskType) ?? 'legal',
      ruleIds,
      bbox: normalizedBoxToPixels(entry.box, width, height),
      confidence,
      reason: collapseText(entry.reason, AI_MAX_REASON_CHARS),
      suggestion: collapseText(entry.suggestion, AI_MAX_SUGGESTION_CHARS),
      pending: parsePendingList(entry.pending),
    });
  }
  return sortFindings(out).slice(0, AI_MAX_FINDINGS);
}

/**
 * 解析 AI 返回的 json 文本 → { readable, quotes, findings, overall, pending, terms, note, truncated? }。
 * - 容忍 ```json 围栏与前后说明文字；
 * - 整段解析失败时，兜底捞取已闭合的 lines / findings 对象并标 truncated；
 * - 枚举值（riskLevel / riskType / conclusion / level）接受中文或英文，非法回退 / 按 findings 推导；
 * - 一条都捞不到时抛「AI 返回内容无法解析为 JSON」。
 */
export function parseAiExtraction(content: string, width: number, height: number): ParsedAiExtraction {
  const jsonText = stripJsonFence(content);
  if (!jsonText) throw new AiRequestError('parse', 'AI 返回内容无法解析为 JSON');
  let parsed: unknown = null;
  let truncated = false;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    const salvaged = salvagePartialExtraction(jsonText);
    if (!salvaged) throw new AiRequestError('parse', 'AI 返回内容无法解析为 JSON');
    parsed = salvaged;
    truncated = true;
  }
  const root = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;

  // ---- 逐行转写（证据）----
  const rawLines = Array.isArray(root.lines) ? root.lines : [];
  const quotes: AiQuote[] = [];
  for (const raw of rawLines) {
    if (quotes.length >= AI_MAX_LINES) break;
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const text = collapseText(entry.text, AI_MAX_LINE_CHARS);
    if (!text) continue;
    const rawConfidence = typeof entry.confidence === 'number' ? entry.confidence : Number.NaN;
    const confidence = Number.isFinite(rawConfidence)
      ? Math.round(clampNumber(rawConfidence, 0, 100))
      : AI_DEFAULT_CONFIDENCE;
    quotes.push({
      text,
      bbox: normalizedBoxToPixels(entry.box, width, height),
      confidence,
      stylized: entry.stylized === true,
    });
  }

  // ---- 发现项 + 整体意见 ----
  const findings = parseFindings(root.findings, width, height);
  const derived = deriveConclusionFromFindings(findings);
  const overallRaw = (
    root.overall && typeof root.overall === 'object' && !Array.isArray(root.overall) ? root.overall : {}
  ) as Record<string, unknown>;
  const conclusion = truncated && derived.conclusion === 'redline' ? 'redline' : parseConclusion(overallRaw.conclusion) ?? derived.conclusion;
  let level = parseOverallLevel(overallRaw.level);
  if (level === null) {
    if (conclusion === 'redline') level = 'redline';
    else if (conclusion === 'compliant') level = 'none';
    else level = derived.level !== 'none' ? derived.level : 'medium';
  }
  if (truncated && conclusion === 'redline') level = 'redline';
  const summary = collapseText(overallRaw.summary, AI_MAX_SUMMARY_CHARS) || defaultOverallSummary(conclusion, findings);
  const overall: AiOverall = { conclusion, level, summary };

  const pending = parsePendingList(root.pending);
  const terms = parseTerms(root.terms);

  const readableRaw = root.readable;
  let readable: ParsedAiExtraction['readable'];
  if (readableRaw === 'clear' || readableRaw === 'partial' || readableRaw === 'unreadable') {
    readable = readableRaw;
  } else {
    readable = quotes.length > 0 || findings.length > 0 ? 'partial' : 'unreadable';
  }
  const note = collapseText(root.note, AI_MAX_NOTE_CHARS);
  // 满额输出可能仍有未返回的文字或发现。缺失、被过滤的证据也不能当作完整识别。
  if (readable === 'clear' && (!parseConclusion(overallRaw.conclusion) || !parseOverallLevel(overallRaw.level) ||
      !Array.isArray(root.lines) || !Array.isArray(root.findings) ||
      quotes.length >= AI_MAX_LINES || findings.length >= AI_MAX_FINDINGS ||
      quotes.length !== rawLines.length || findings.length !== root.findings.length ||
      rawLines.some(line => typeof line?.text === 'string' && line.text.length > AI_MAX_LINE_CHARS))) readable = 'partial';
  return {
    readable,
    quotes,
    findings,
    overall,
    pending,
    terms,
    note,
    ...(truncated ? { truncated: true } : {}),
  };
}

/* ------------------------------ AI 文本 → OcrResult ----------------------- */

/** 把 AI 转写的每行文字包装为 OcrResult（每行一个 word + 一个 line），交回本地规则引擎复核 */
export function buildAiOcr(quotes: AiQuote[], width: number, height: number): OcrResult {
  const words: OcrWord[] = [];
  const lines: OcrLine[] = [];
  const list = Array.isArray(quotes) ? quotes : [];
  list.forEach((quote, index) => {
    const bbox: BBox = quote.bbox ? { ...quote.bbox } : { ...ZERO_BBOX };
    const confidence = Number.isFinite(quote.confidence)
      ? Math.round(clampNumber(quote.confidence, 0, 100))
      : AI_DEFAULT_CONFIDENCE;
    words.push({ text: quote.text, bbox, confidence });
    lines.push({ text: quote.text, bbox, wordIndexes: [index], confidence });
  });
  const text = list.map((quote) => quote.text).join('\n');
  const confidence = list.length
    ? Math.round(
        list.reduce((sum, quote) => sum + (Number.isFinite(quote.confidence) ? quote.confidence : 0), 0) / list.length,
      )
    : 0;
  return { text, words, lines, width, height, confidence };
}

/**
 * 用 AI 转写文本重跑本地规则引擎，返回的命中一律标记 `origin: 'ai'`。
 *
 * 这是「AI 转写命中」唯一的产出入口：**origin 必须在这里就打好**，不能只依赖调用方是否走了 `mergeHits`——
 * 否则任何把结果直接写入 `item.matches` 的调用方都会让 AI 命中被 `hitIsDefinite` 当成确定命中，
 * 把图片误升级为「违规」（P1 回归缺陷）。
 */
export function matchAiQuotes(
  ai: AiAssistResult,
  width: number,
  height: number,
  rules: Rule[],
): MatchHit[] {
  const quotes = ai.quotes ?? [];
  if (!quotes.length) return [];
  return matchOcr(buildAiOcr(quotes, width, height), rules).map((hit) => ({
    ...hit,
    origin: 'ai' as const,
  }));
}

/** 风险等级 → 命中严重级别（红线/高→high、中→medium、低→low） */
function severityForRiskLevel(level: AiRiskLevel): Severity {
  if (level === 'redline' || level === 'high') return 'high';
  if (level === 'low') return 'low';
  return 'medium';
}

/**
 * 把 AI 直接识别的 findings 落成命中（`origin: 'ai-direct'`、恒疑似）：
 * - 灰度（riskLevel='gray'）发现项**不生成命中**（只做提醒，不影响图片状态）；
 * - 按 ruleIds 解析启用规则；解析不到先用本地 `matchOcr(quote)` 映射，仍无则用虚拟规则 `ai-direct`；
 * - hit.severity 取 riskLevel 映射；同时写入 aiReason / aiRiskLevel / aiRiskType / aiIssue / aiSuggestion / aiPending。
 */
export function matchAiFindings(
  findings: AiFinding[] | undefined,
  rules: Rule[],
  width: number,
  height: number,
): MatchHit[] {
  const list = Array.isArray(findings) ? findings : [];
  if (!list.length) return [];
  const enabled = (Array.isArray(rules) ? rules : []).filter((rule) => Boolean(rule) && rule.enabled === true);
  const byId = new Map<string, Rule>();
  for (const rule of enabled) byId.set(rule.id, rule);
  const hits: MatchHit[] = [];

  for (const finding of list) {
    // 灰度提醒不生成命中（不影响图片状态）
    if (finding.riskLevel === 'gray') continue;
    const quote = (finding.quote ?? '').trim();
    if (!quote) continue;
    const severity = severityForRiskLevel(finding.riskLevel);

    const resolved: Rule[] = [];
    for (const id of finding.ruleIds ?? []) {
      const rule = byId.get(id);
      if (rule && !resolved.includes(rule)) resolved.push(rule);
    }

    let ruleRefs: RuleRef[];
    let ruleIds: string[];
    let primary: { ruleId: string; term: string; category: string; severity: Severity; mode: MatchMode };

    if (resolved.length) {
      // 主规则：严重级别最高（high > medium > low），同级按规则库原顺序
      const ordered = [...resolved].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
      const main = ordered[0];
      ruleRefs = ordered.map((rule) => ({
        ruleId: rule.id,
        term: rule.term,
        category: rule.category,
        severity: rule.severity,
        mode: rule.mode,
        certainty: 'fuzzy' as const,
        similarity: AI_DIRECT_SIMILARITY,
      }));
      ruleIds = ordered.map((rule) => rule.id);
      primary = { ruleId: main.id, term: main.term, category: main.category, severity, mode: main.mode };
    } else {
      // 本地规则引擎回退：把 quote 当一行转写文本跑一遍，尝试映射到真实规则
      const fallbackHits = matchOcr(
        buildAiOcr([{ text: quote, bbox: finding.bbox, confidence: finding.confidence, stylized: false }], width, height),
        enabled,
      );
      if (fallbackHits.length) {
        const best = fallbackHits.reduce((acc, hit) =>
          SEVERITY_RANK[hit.severity] > SEVERITY_RANK[acc.severity] ? hit : acc,
        );
        ruleRefs = best.rules.map((ref) => ({ ...ref, certainty: 'fuzzy' as const, similarity: AI_DIRECT_SIMILARITY }));
        ruleIds = [...best.ruleIds];
        primary = { ruleId: best.ruleId, term: best.term, category: best.category, severity, mode: best.mode };
      } else {
        // 虚拟规则：AI 语义判定（不对应规则库中的任何规则）
        const category = finding.issue || '其他';
        ruleRefs = [
          {
            ruleId: AI_DIRECT_RULE_ID,
            term: AI_DIRECT_RULE_TERM,
            category,
            severity,
            mode: 'word',
            certainty: 'fuzzy',
            similarity: AI_DIRECT_SIMILARITY,
          },
        ];
        ruleIds = [AI_DIRECT_RULE_ID];
        primary = { ruleId: AI_DIRECT_RULE_ID, term: AI_DIRECT_RULE_TERM, category, severity, mode: 'word' };
      }
    }

    hits.push({
      id: `direct-${hits.length + 1}`,
      ruleId: primary.ruleId,
      ruleIds,
      rules: ruleRefs,
      term: primary.term,
      category: primary.category,
      severity: primary.severity,
      mode: primary.mode,
      certainty: 'fuzzy',
      similarity: AI_DIRECT_SIMILARITY,
      matchedText: quote,
      normalizedText: normalizeText(quote),
      context: finding.reason ? `AI 直接识别：${finding.reason}` : 'AI 直接识别',
      start: -1,
      end: -1,
      bbox: finding.bbox ? { ...finding.bbox } : { ...ZERO_BBOX },
      wordIndexes: [],
      avgConfidence: finding.confidence,
      lowConfidence: finding.confidence < 55,
      origin: 'ai-direct',
      aiReason: finding.reason,
      aiRiskLevel: finding.riskLevel,
      aiRiskType: finding.riskType,
      aiIssue: finding.issue,
      aiSuggestion: finding.suggestion,
      aiPending: [...(finding.pending ?? [])],
    });
  }
  return hits;
}

/* ------------------------------- 命中合并 -------------------------------- */

function bboxOverlapRatio(a: BBox, b: BBox): number {
  const areaA = a.w * a.h;
  const areaB = b.w * b.h;
  if (areaA <= 0 || areaB <= 0) return 0;
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.min(areaA, areaB);
}

/**
 * 两框是否「同一处」：框相交，或水平/垂直间距不超过较小框尺寸的一半
 * （容忍 AI 估算框相对既有词框的小幅偏移）。
 */
function boxesAreSamePlace(a: BBox, b: BBox): boolean {
  if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
  if (bboxOverlapRatio(a, b) > 0) return true;
  const gapX = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const gapY = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
  const tolX = Math.min(a.w, b.w) * 0.5;
  const tolY = Math.min(a.h, b.h) * 0.5;
  return gapX <= tolX && gapY <= tolY;
}

/**
 * 判断 AI 转写命中与某条既有命中是否重复（规则有交集为前提；既有命中为历史数据，v17 恒为空）：
 * - 文本相同（同一规则命中同一段文字）：位置也在同一处（或 AI 未给出有效框）→ 同一处重复，丢弃；
 *   位置明显不同 → 视为 AI 在另一处发现了相同文本，保留为补充命中；
 * - 文本不同：仅当框交叠比 > 0.5（同一位置上的同一规则，如转写少读一个字）才视为重复。
 */
function isDuplicateOfOcrHit(ocrHit: MatchHit, aiHit: MatchHit): boolean {
  const sharedRule = aiHit.ruleIds.some((id) => ocrHit.ruleIds.includes(id));
  if (!sharedRule) return false;
  if (aiHit.normalizedText && aiHit.normalizedText === ocrHit.normalizedText) {
    const aiBoxValid = aiHit.bbox.w > 0 && aiHit.bbox.h > 0;
    return !aiBoxValid || boxesAreSamePlace(ocrHit.bbox, aiHit.bbox);
  }
  return bboxOverlapRatio(ocrHit.bbox, aiHit.bbox) > 0.5;
}

/**
 * 合并既有命中与 AI 转写命中（既有命中为历史数据，v17 恒传 `[]`）：
 * - 已是 `origin: 'ai-direct'` 的命中保留其 origin，其余强制标记为 `'ai'`（不能把 direct 标记吃掉）；
 * - 与某条既有命中重复的 AI 转写命中丢弃（判定见 isDuplicateOfOcrHit）；
 * - 返回 [...既有, ...保留的AI转写命中]，并统一重编 id 为 hit-1..n。
 */
export function mergeHits(ocrHits: MatchHit[], aiHits: MatchHit[]): MatchHit[] {
  const base = Array.isArray(ocrHits) ? ocrHits : [];
  const incoming = (Array.isArray(aiHits) ? aiHits : []).map((hit) => ({
    ...hit,
    origin: hit.origin === 'ai-direct' ? ('ai-direct' as const) : ('ai' as const),
  }));
  const kept = incoming.filter((aiHit) => !base.some((ocrHit) => isDuplicateOfOcrHit(ocrHit, aiHit)));
  return [...base, ...kept].map((hit, index) => ({ ...hit, id: `hit-${index + 1}` }));
}

/** 两条 AI 风险等级取更高档（无值视为最低） */
function higherRiskLevel(a?: AiRiskLevel, b?: AiRiskLevel): AiRiskLevel | undefined {
  if (!a) return b;
  if (!b) return a;
  return AI_RISK_LEVEL_RANK[b] > AI_RISK_LEVEL_RANK[a] ? b : a;
}

/** AI 直接识别命中是否与已有命中重复（重复则把 AI 字段并入已有命中，不新增一条） */
function isDirectDuplicate(existing: MatchHit, direct: MatchHit): boolean {
  const samePlace = boxesAreSamePlace(existing.bbox, direct.bbox);
  const sharedRule = direct.ruleIds.some((id) => existing.ruleIds.includes(id));
  if (sharedRule && samePlace) return true;
  if (direct.normalizedText && direct.normalizedText === existing.normalizedText && samePlace) return true;
  const isVirtual = direct.ruleId === AI_DIRECT_RULE_ID || direct.ruleIds.includes(AI_DIRECT_RULE_ID);
  if (isVirtual && bboxOverlapRatio(existing.bbox, direct.bbox) > 0.5) return true;
  return false;
}

/** 把 direct 命中的规则引用与 AI 字段并入已有命中（不改变已有 origin / certainty / severity） */
function absorbDirectHit(target: MatchHit, direct: MatchHit): MatchHit {
  const rules = target.rules.map((ref) => ({ ...ref }));
  for (const ref of direct.rules) {
    if (!rules.some((item) => item.ruleId === ref.ruleId)) rules.push({ ...ref });
  }
  const ruleIds = [...target.ruleIds];
  for (const id of direct.ruleIds) {
    if (!ruleIds.includes(id)) ruleIds.push(id);
  }
  const pending = [...(target.aiPending ?? [])];
  for (const item of direct.aiPending ?? []) {
    if (item && !pending.includes(item)) pending.push(item);
  }
  return {
    ...target,
    rules,
    ruleIds,
    aiReason: target.aiReason || direct.aiReason,
    aiSuggestion: target.aiSuggestion || direct.aiSuggestion,
    aiIssue: target.aiIssue || direct.aiIssue,
    aiRiskType: target.aiRiskType || direct.aiRiskType,
    aiRiskLevel: higherRiskLevel(target.aiRiskLevel, direct.aiRiskLevel),
    aiPending: pending,
  };
}

/**
 * v17 统一的命中合并入口（AI 转写命中 + AI 直接识别命中；第一参数为历史遗留的既有命中，v17 恒传 `[]`）：
 * a) 先按 mergeHits 合并既有命中 + AI 转写命中（去重规则不变）；
 * b) 再并入 AI 直接识别命中：与已有命中重复时不新增，而是把 rules / ruleIds 与 ai* 字段并入已有命中
 *    （不改变已有命中的 origin / certainty / definite；riskLevel 取更高档）；位置明显不同的同规则 direct 视为另一处保留；
 * c) direct 与 direct 之间同样去重：同规则 / 同文本同处，或虚拟规则 ai-direct 框交叠 > 0.5 视为同一条，
 *    合并 rules / ruleIds / ai* 字段（aiRiskLevel 取更高档，aiPending 去重合并），避免模型重复返回同一处时出现重复命中卡；
 * d) 按生效风险降序，同档参考 AI 定级，统一重编 id 为 hit-1..n。
 */
export function mergeAiResults(ocrHits: MatchHit[], aiQuoteHits: MatchHit[], directHits: MatchHit[]): MatchHit[] {
  const base = Array.isArray(ocrHits) ? ocrHits : [];
  const quotes = Array.isArray(aiQuoteHits) ? aiQuoteHits : [];
  const direct = Array.isArray(directHits) ? directHits : [];
  const existing = mergeHits(base, quotes);
  const keptDirect: MatchHit[] = [];
  for (const raw of direct) {
    const candidate: MatchHit = { ...raw, origin: 'ai-direct' };
    const index = existing.findIndex((hit) => isDirectDuplicate(hit, candidate));
    if (index >= 0) {
      existing[index] = absorbDirectHit(existing[index], candidate);
      continue;
    }
    // direct 与 direct 之间也去重（模型对同一处返回多条 finding 时只保留一条，字段合并）
    const directIndex = keptDirect.findIndex((hit) => isDirectDuplicate(hit, candidate));
    if (directIndex >= 0) {
      keptDirect[directIndex] = absorbDirectHit(keptDirect[directIndex], candidate);
      continue;
    }
    keptDirect.push(candidate);
  }
  return [...existing, ...keptDirect]
    .sort((a, b) => hitRiskTier(b) - hitRiskTier(a) ||
      (b.aiRiskLevel ? AI_RISK_LEVEL_RANK[b.aiRiskLevel] : hitRiskTier(b)) -
      (a.aiRiskLevel ? AI_RISK_LEVEL_RANK[a.aiRiskLevel] : hitRiskTier(a)))
    .map((hit, index) => ({ ...hit, id: `hit-${index + 1}` }));
}

/* ------------------------------ 响应内容提取 ------------------------------ */

/** 从错误响应体中提取可读错误说明（JSON 的 error.message 优先，否则截断原文） */
function extractErrorDetail(bodyText: string): string {
  const raw = (bodyText ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim().slice(0, 160);
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      return parsed.error.message.trim().slice(0, 160);
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim().slice(0, 160);
  } catch {
    /* 非 JSON 错误体：按纯文本截断 */
  }
  return raw.replace(/\s+/g, ' ').slice(0, 160);
}

/** 把 message.content（字符串或 text 数组）转为纯文本；非法返回空串 */
function contentToText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (!part || typeof part !== 'object') return '';
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      })
      .join('');
  }
  return '';
}

/** 从任意文本中截出首个 `{` 到末个 `}`（去围栏）；找不到返回空串 */
function extractJsonCandidate(text: string): string {
  return stripJsonFence(text);
}

function isParsableJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------ token 用量解析 ----------------------------- */

/** 是否为本工具可接受的 token 计数（有限且 ≥ 0） */
function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * 从 /chat/completions 响应体解析 token 用量：
 * - 读取 usage.prompt_tokens / usage.completion_tokens / usage.total_tokens；
 * - prompt_tokens 与 completion_tokens 必须同时为「有限且 ≥ 0」的数字，否则整个忽略返回 null；
 * - total_tokens 缺失 / 非法时用 prompt + completion 之和；
 * - usage 缺失（或非对象）返回 null。
 */
export function parseAiUsage(payload: unknown): AiUsage | null {
  const root = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const usage = root.usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const entry = usage as Record<string, unknown>;
  const promptTokens = entry.prompt_tokens;
  const completionTokens = entry.completion_tokens;
  if (!isTokenCount(promptTokens) || !isTokenCount(completionTokens)) return null;
  const rawTotal = entry.total_tokens;
  const totalTokens = isTokenCount(rawTotal) ? rawTotal : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

/** 累加两次 usage（b 为 null 时原样返回 a；a 为 null 时返回 b） */
function addUsage(a: AiUsage | null, b: AiUsage | null): AiUsage | null {
  if (!b) return a;
  if (!a) return { ...b };
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

/**
 * 从 /chat/completions 响应体提取文本内容：
 * - choices[0].message.content（字符串；数组则拼接 text 部分）；
 * - content 为空但 reasoning_content 中已出现 JSON 对象（网关未关思考时）→ 返回该 JSON 片段；
 * - finish_reason=length 且无内容 → 「AI 输出被截断」；content_filter → 拒答提示；
 * - payload.error → 中文错误；否则「AI 返回内容为空」。
 */
export function extractAiContent(payload: unknown): string {
  const root = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = (choices[0] && typeof choices[0] === 'object' ? choices[0] : null) as Record<string, unknown> | null;
  const finishReason = typeof first?.finish_reason === 'string' ? first.finish_reason : '';
  const message = (first?.message && typeof first.message === 'object' ? first.message : null) as Record<
    string,
    unknown
  > | null;

  const content = contentToText(message?.content);
  if (content.trim()) return content;

  // 兼容网关未关闭思考模式的情况：content 为空，但 reasoning_content 里已出现完整 JSON
  const reasoning = contentToText(message?.reasoning_content);
  if (reasoning.trim()) {
    const candidate = extractJsonCandidate(reasoning);
    if (candidate && (isParsableJson(candidate) || /"lines"|"findings"|"overall"/.test(candidate))) return candidate;
  }

  if (finishReason === 'length') throw new AiRequestError('truncated', 'AI 输出被截断（finish_reason=length）');
  if (finishReason === 'content_filter') {
    throw new AiRequestError('filtered', 'AI 拒绝了本次识别（内容安全策略 content_filter），请人工复核该图片');
  }
  const errorObj = root.error;
  if (errorObj && typeof errorObj === 'object') {
    const errorMessage = (errorObj as { message?: unknown }).message;
    if (typeof errorMessage === 'string' && errorMessage.trim()) {
      throw new AiRequestError('server', `AI 服务返回错误：${errorMessage.trim().slice(0, 160)}`);
    }
  } else if (typeof errorObj === 'string' && errorObj.trim()) {
    throw new AiRequestError('server', `AI 服务返回错误：${errorObj.trim().slice(0, 160)}`);
  }
  throw new AiRequestError('empty', 'AI 返回内容为空，请稍后重试');
}

/* ------------------------------ HTTP 错误映射 ----------------------------- */

/** 模型名错误的提示（DeepSeek-V4.1-Flash 的合法 API 模型 ID 是 deepseek-flash） */
const MODEL_ID_HINT = '请使用 deepseek-flash（DeepSeek-V4.1-Flash 的 API 模型 ID）';

/** 错误体是否像是「模型不存在 / 模型名非法」 */
function looksLikeModelError(bodyText: string): boolean {
  const text = (bodyText ?? '').toLowerCase();
  return /model|模型|not exist|不存在|does not exist|unknown model|invalid model/.test(text);
}

/** 把 DeepSeek HTTP 状态码与响应体映射为中文错误消息 */
export function mapAiHttpError(status: number, bodyText: string): string {
  if (status === 401) return 'AI 服务鉴权失败（401）：API Key 无效或已过期，请在 AI 设置中检查';
  if (status === 402) return 'AI 服务余额不足（402）：请为 DeepSeek 账户充值后重试';
  if (status === 429) return 'AI 服务限流（429）：请求过于频繁，请稍后重试';
  if (status === 400 || status === 422) {
    const detail = extractErrorDetail(bodyText) || '请检查模型名与请求参数';
    const base = `AI 请求参数错误（${status}）：${detail}`;
    return status === 400 && looksLikeModelError(bodyText) ? `${base}；${MODEL_ID_HINT}` : base;
  }
  if (status >= 500) return `AI 服务暂时不可用（${status}）`;
  return `AI 服务请求失败（${status}）`;
}

/** HTTP 状态码 → 错误分类 */
function httpErrorCode(status: number): AiErrorCode {
  if (status === 401) return 'auth';
  if (status === 402) return 'balance';
  if (status === 429) return 'rate-limit';
  if (status === 400 || status === 422) return 'bad-request';
  if (status >= 500) return 'server';
  return 'unknown';
}

/**
 * 解析 429 响应头 Retry-After：
 * - 纯数字（秒）→ 秒 * 1000；
 * - HTTP 日期 → 与当前时间的差值（负数按 0）；
 * - 缺失 / 非法 → undefined；结果 clamp 到 [0, AI_RATE_LIMIT_MAX_DELAY_MS]。
 */
export function parseRetryAfterMs(headers: Headers | undefined, now: number = Date.now()): number | undefined {
  if (!headers || typeof headers.get !== 'function') return undefined;
  let raw = '';
  try {
    raw = (headers.get('retry-after') ?? '').trim();
  } catch {
    return undefined;
  }
  if (!raw) return undefined;
  let ms: number;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    ms = Number(raw) * 1000;
  } else {
    const at = Date.parse(raw);
    if (!Number.isFinite(at)) return undefined;
    ms = at - now;
  }
  if (!Number.isFinite(ms)) return undefined;
  return Math.max(0, Math.min(AI_RATE_LIMIT_MAX_DELAY_MS, Math.round(ms)));
}

/**
 * 计算 429 限流第 retryIndex 次重试（从 0 开始）的等待毫秒：
 * - 服务端给了 Retry-After 则优先采用；
 * - 否则指数退避：base * 2^retryIndex，叠加 0.75–1.25 倍随机抖动（base=0 时恒为 0，便于单测）；
 * - 上限 AI_RATE_LIMIT_MAX_DELAY_MS。
 */
export function computeRateLimitDelayMs(
  retryIndex: number,
  retryAfterMs?: number,
  baseDelayMs: number = AI_RATE_LIMIT_BASE_DELAY_MS,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs)) {
    return Math.max(0, Math.min(AI_RATE_LIMIT_MAX_DELAY_MS, Math.round(retryAfterMs)));
  }
  const base = Number.isFinite(baseDelayMs) ? Math.max(0, baseDelayMs) : AI_RATE_LIMIT_BASE_DELAY_MS;
  const index = Number.isFinite(retryIndex) ? Math.max(0, Math.floor(retryIndex)) : 0;
  const exp = Math.min(AI_RATE_LIMIT_MAX_DELAY_MS, base * 2 ** index);
  const jitter = base > 0 ? 0.75 + random() * 0.5 : 0;
  return Math.max(0, Math.min(AI_RATE_LIMIT_MAX_DELAY_MS, Math.round(exp * jitter)));
}

/* ------------------------------ 浏览器侧实现 ------------------------------ */

/** 当前时间（毫秒）；优先 performance.now（单调时钟） */
function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

/** 浏览器侧 fetch 的默认实现（保留 window 绑定，避免部分浏览器解绑后报错） */
function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

/** 浏览器侧 fetch 注入类型（单测可注入假实现） */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** 加载图片元素（独立实现，不引入额外依赖，便于纯函数单测） */
function loadAiImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片加载失败，无法发送给 AI'));
    image.decoding = 'async';
    image.src = url;
  });
}

/** 压缩编码结果 */
export interface EncodedAiImage {
  /** data:image/jpeg;base64,... */
  dataUrl: string;
  width: number;
  height: number;
}

/**
 * 把图片编码为可发送给 AI 的 JPEG data URL：
 * - 白底合成（透明 PNG 不出现黑底）；
 * - 最长边 > AI_MAX_EDGE 时等比缩小到 AI_MAX_EDGE（不放大）；
 * - JPEG 质量 AI_JPEG_QUALITY；
 * - data URL 超过 32MiB 时抛错。
 */
export async function encodeImageForAi(url: string): Promise<EncodedAiImage> {
  const image = await loadAiImageElement(url);
  return encodeTile(image, { x: 0, y: 0, w: image.naturalWidth || image.width, h: image.naturalHeight || image.height });
}

function encodeTile(image: HTMLImageElement, tile: BBox): EncodedAiImage {
  const { w: naturalWidth, h: naturalHeight } = tile;
  if (!naturalWidth || !naturalHeight) throw new Error('图片尺寸无效，无法发送给 AI');
  const longest = Math.max(naturalWidth, naturalHeight);
  const scale = longest > AI_MAX_EDGE ? AI_MAX_EDGE / longest : 1;
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('浏览器不支持 Canvas，无法编码图片');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, tile.x, tile.y, tile.w, tile.h, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', AI_JPEG_QUALITY);
  if (!dataUrl || !dataUrl.startsWith('data:image/')) throw new Error('图片编码失败，无法发送给 AI');
  if (dataUrl.length > AI_MAX_DATA_URL_LENGTH) {
    throw new Error('图片过大，无法发送给 AI（超过 32MiB 上限），请压缩后重试');
  }
  return { dataUrl, width, height };
}

/** requestAiVision 可注入选项 */
export interface AiRequestOptions {
  /** 外部取消信号：abort 后抛出 AiCancelledError */
  signal?: AbortSignal;
  /** 注入 fetch 实现（单测用，不真实联网） */
  fetchImpl?: FetchLike;
  /** 超时（毫秒），默认 AI_REQUEST_TIMEOUT_MS */
  timeoutMs?: number;
  /** 兼容请求体：去掉 thinking 与 response_format（网关不认这些字段时使用） */
  compatible?: boolean;
  /** 本次启用的规则库（拼进 system prompt 作为判断依据） */
  rules?: Rule[];
  /**
   * 拿到本次请求的 token 用量时回调（响应 usage 合法才会调用）。
   * 即使后续解析内容失败（截断 / 空内容），已消耗的 token 也已经回调过。
   */
  onUsage?: (usage: AiUsage) => void;
  onIncomplete?: () => void;
}

function timeoutMessage(timeoutMs: number): string {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return `AI 识别超时（${seconds} 秒），请稍后重试`;
}

/**
 * 调用 DeepSeek /chat/completions 识别图片（单次请求，不重试）。
 * - 超时使用独立 AbortController；外部 signal abort → 抛 AiCancelledError；
 * - 超时 → timeout；网络/CORS 失败 → network；!res.ok → 按状态码分类（message 与 mapAiHttpError 一致）；
 * - 返回 choices[0].message.content 文本（extractAiContent 的错误均为 AiRequestError）。
 */
export async function requestAiVision(
  dataUrl: string,
  settings: AiRequestSettings,
  options: AiRequestOptions = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? defaultFetch;
  const external = options.signal;
  if (external?.aborted) throw new AiCancelledError();

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = (): void => controller.abort();
  external?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const endpoint = `${trimBaseUrl(settings.baseUrl)}/chat/completions`;
    const init: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${(settings.apiKey ?? '').trim()}`,
      },
      body: JSON.stringify(
        buildAiRequestBody(dataUrl, settings, options.rules ?? [], { compatible: options.compatible === true }),
      ),
      signal: controller.signal,
    };
    let response: Response;
    try {
      response = await doFetch(endpoint, init);
    } catch (error) {
      if (external?.aborted) throw new AiCancelledError();
      if (timedOut) throw new AiRequestError('timeout', timeoutMessage(timeoutMs));
      if (error instanceof Error && error.name === 'AbortError') throw new AiRequestError('timeout', timeoutMessage(timeoutMs));
      throw new AiRequestError('network', '无法连接 AI 服务：请检查网络，或该部署域名未被 DeepSeek 跨域放行');
    }
    const bodyText = await response.text().catch(() => '');
    if (external?.aborted) throw new AiCancelledError();
    if (!response.ok) {
      const error = new AiRequestError(httpErrorCode(response.status), mapAiHttpError(response.status, bodyText), response.status);
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers);
        if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs;
      }
      throw error;
    }
    let payload: unknown = null;
    try {
      payload = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      throw new AiRequestError('parse', 'AI 返回内容无法解析为 JSON');
    }
    // 响应体解析成功即采集 usage（在 extractAiContent 之前，保证「内容为空 / 截断」时也已计入消耗）
    const usage = parseAiUsage(payload);
    if (usage) options.onUsage?.(usage);
    const finish = (payload as {choices?: {finish_reason?: string}[]} | null)?.choices?.[0]?.finish_reason;
    if (finish === 'length' || finish === 'content_filter') options.onIncomplete?.();
    return extractAiContent(payload);
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
  }
}

/** 可中断的等待：signal abort 时抛 AiCancelledError */
function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AiCancelledError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new AiCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** requestAiExtraction 可注入选项 */
export interface AiExtractionOptions {
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  retryDelayMs?: number;
  /** 规则库（缺省用第 3 个参数 rules） */
  rules?: Rule[];
  /** 原图宽高（用于把 0-1000 归一化框换算为像素框） */
  width?: number;
  height?: number;
}

/** requestAiExtraction 结果 */
export interface AiExtractionResult {
  parsed: ParsedAiExtraction;
  /** 实际请求次数（≥1；429 退避时最多 4 次，400 兼容重试另计） */
  attempts: number;
  /** token 用量（多次尝试 / 兼容重试的累加值；一次 usage 都没拿到时缺省） */
  usage?: AiUsage;
}

/**
 * 一次完整的 AI 识图请求（含重试策略）：
 * - 429 限流（rate-limit）：指数退避重试，最多 AI_RATE_LIMIT_MAX_RETRIES 次（共最多 4 次请求）；
 *   优先采用服务端 Retry-After，否则 1.5s → 3s → 6s 并叠加 0.75–1.25 倍随机抖动（避免多通道同时重试再次撞限流）；
 * - 其他可重试错误（server / network / timeout / empty / parse / truncated）：等待 retryDelayMs 后原参数重试一次；
 * - 400 / 422（bad-request）：自动改用「兼容请求体」（去掉 thinking 与 response_format）重试一次；
 * - 401 / 402 / content_filter：不重试；
 * - 取消（signal abort）立即抛 AiCancelledError（等待期间同样可中断）。
 * - token 用量：每次尝试（含失败尝试）拿到的 usage 都会累加；失败时挂在抛出的 AiRequestError.usage 上。
 */
export async function requestAiExtraction(
  dataUrl: string,
  settings: AiRequestSettings,
  rules: Rule[] = [],
  options: AiExtractionOptions = {},
): Promise<AiExtractionResult> {
  const effectiveRules = options.rules ?? rules;
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? AI_RETRY_DELAY_MS);
  // 429 退避基数：单测显式传入 retryDelayMs（通常为 0）时沿用，避免等待；生产环境用更长的默认基数
  const rateBaseDelayMs = options.retryDelayMs !== undefined ? retryDelayMs : AI_RATE_LIMIT_BASE_DELAY_MS;
  const width = typeof options.width === 'number' && Number.isFinite(options.width) ? options.width : 0;
  const height = typeof options.height === 'number' && Number.isFinite(options.height) ? options.height : 0;

  let compatible = false;
  let attempt = 0;
  let retryableRetries = 0;
  let rateLimitRetries = 0;
  let compatibleRetried = false;
  let lastError: unknown = new AiRequestError('unknown', 'AI 识别失败，请稍后重试');
  /** 所有尝试的 usage 累加值（一次都没拿到时为 null） */
  let usageTotal: AiUsage | null = null;
  /** 累加一次尝试的 usage（闭包内赋值，读取统一走 usageSoFar，避免 TS 流分析把变量窄化为 null） */
  const recordUsage = (usage: AiUsage): void => {
    usageTotal = addUsage(usageTotal, usage);
  };
  const usageSoFar = (): AiUsage | null => usageTotal;

  // 循环次数上界：首次 + 非限流重试 1 次 + 兼容重试 1 次 + 限流退避 3 次，各分支均有独立计数，必然终止
  while (true) {
    attempt += 1;
    if (options.signal?.aborted) throw new AiCancelledError();
    try {
      let incomplete = false;
      const content = await requestAiVision(dataUrl, settings, {
        signal: options.signal,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        compatible,
        rules: effectiveRules,
        onUsage: recordUsage,
        onIncomplete: () => { incomplete = true; },
      });
      const parsed = parseAiExtraction(content, width, height);
      if (incomplete) parsed.truncated = true;
      const usage = usageSoFar();
      return { parsed, attempts: attempt, ...(usage ? { usage } : {}) };
    } catch (error) {
      lastError = error;
      if (isAiCancelledError(error) || options.signal?.aborted) throw new AiCancelledError();
      const code: AiErrorCode = error instanceof AiRequestError ? error.code : 'unknown';
      if (code === 'bad-request' && !compatibleRetried) {
        // 400/422：可能是网关不认 thinking / response_format，改用兼容请求体重试一次（立即重试）
        compatibleRetried = true;
        compatible = true;
        continue;
      }
      if (code === 'rate-limit') {
        // 429 限流：指数退避 + 抖动（或服务端 Retry-After），可中断等待；用尽后不再走普通重试
        if (rateLimitRetries >= AI_RATE_LIMIT_MAX_RETRIES) break;
        const retryAfterMs = error instanceof AiRequestError ? error.retryAfterMs : undefined;
        const delay = computeRateLimitDelayMs(rateLimitRetries, retryAfterMs, rateBaseDelayMs);
        rateLimitRetries += 1;
        await waitWithSignal(delay, options.signal);
        continue;
      }
      if (AI_RETRYABLE_CODES.has(code) && retryableRetries < AI_MAX_RETRIES) {
        retryableRetries += 1;
        await waitWithSignal(retryDelayMs, options.signal);
        continue;
      }
      break; // auth / balance / filtered / unknown，或重试次数用尽：不重试
    }
  }

  const finalError =
    lastError instanceof AiRequestError
      ? lastError
      : new AiRequestError(
          'unknown',
          lastError instanceof Error && lastError.message ? lastError.message : 'AI 识别失败，请稍后重试',
        );
  finalError.attempts = attempt;
  const failedUsage = usageSoFar();
  if (failedUsage) finalError.usage = failedUsage;
  throw finalError;
}

/** 连通性测试结果 */
export interface AiConnectionTestResult {
  models: string[];
  hasModel: boolean;
}

/**
 * 连通性测试：GET {baseUrl}/models（Bearer 鉴权），超时 15s。
 * 成功返回可用模型列表与当前模型是否在列表中；失败抛出中文错误。
 */
export async function testAiConnection(
  settings: AiRequestSettings,
  fetchImpl?: FetchLike,
): Promise<AiConnectionTestResult> {
  const doFetch = fetchImpl ?? defaultFetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await doFetch(`${trimBaseUrl(settings.baseUrl)}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${(settings.apiKey ?? '').trim()}` },
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('连接测试超时（15 秒）：请检查网络或 Base URL');
      }
      throw new Error('无法连接 AI 服务：请检查网络，或该部署域名未被 DeepSeek 跨域放行');
    }
    const bodyText = await response.text().catch(() => '');
    if (!response.ok) throw new Error(mapAiHttpError(response.status, bodyText));
    let payload: unknown = null;
    try {
      payload = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      payload = null;
    }
    const data = Array.isArray((payload as { data?: unknown } | null)?.data) ? (payload as { data: unknown[] }).data : [];
    const models = data
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const id = (item as { id?: unknown }).id;
        return typeof id === 'string' ? id : '';
      })
      .filter((id) => id.length > 0);
    const wanted = resolveAiModel(settings.model);
    return { models, hasModel: models.includes(wanted) };
  } finally {
    clearTimeout(timer);
  }
}

/** runAiAssist 入参 */
/** 超长图保留短边细节，沿长轴切片。相邻块约 12% 重叠，余量均摊。 */
export function planImageTiles(width: number, height: number): BBox[] {
  const vertical = height >= width;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const span = Math.max(AI_MAX_EDGE, Math.round(short * 1.5));
  if (short <= 0 || long <= span || long < short * 2) return [{ x: 0, y: 0, w: width, h: height }];
  const count = 1 + Math.ceil((long - span) / (span * 0.88));
  const size = Math.ceil(long / (1 + 0.88 * (count - 1)));
  return Array.from({ length: count }, (_, i) => {
    const start = Math.round(i * (long - size) / (count - 1));
    return vertical ? { x: 0, y: start, w: width, h: size } : { x: start, y: 0, w: size, h: height };
  });
}

function sortFindings(list: AiFinding[]): AiFinding[] {
  return list.sort((a, b) => AI_RISK_LEVEL_RANK[b.riskLevel] - AI_RISK_LEVEL_RANK[a.riskLevel]);
}

interface TileResult { tile: BBox; parsed: ParsedAiExtraction }

/** 仅合并来自不同切片、原图位置重叠的相同证据，避免误删跨位置的同文案。 */
export function mergeImageTiles(parts: TileResult[]): ParsedAiExtraction {
  if (parts.length === 1) return parts[0].parsed;
  const quotes: AiQuote[] = [];
  const findings: AiFinding[] = [];
  const terms = new Map<string, AiTerm>();
  const pending = new Set<string>();
  const notes = new Set<string>();
  let unreadable = 0;
  let partial = false;
  let truncated = false;
  let level: AiOverall['level'] = 'none';
  const rank = (l: AiOverall['level']) => l === 'none' ? 0 : AI_RISK_LEVEL_RANK[l];
  for (const { tile, parsed: p } of parts) {
    const place = (box: BBox) => box.w && box.h ? { ...box, x: box.x + tile.x, y: box.y + tile.y } : box;
    const prevLines = quotes.length;
    for (const q of p.quotes) {
      const bbox = place(q.bbox);
      const i = quotes.findIndex((old, j) => j < prevLines && old.text === q.text && bboxOverlapRatio(old.bbox, bbox) > 0.35);
      if (i < 0) quotes.push({ ...q, bbox });
      else if (quotes[i].confidence < q.confidence) quotes[i] = { ...q, bbox };
    }
    const prevFindings = findings.length;
    for (const f of p.findings) {
      const bbox = place(f.bbox);
      const i = findings.findIndex((old, j) => j < prevFindings && old.issue === f.issue && old.quote === f.quote &&
        bboxOverlapRatio(old.bbox, bbox) > 0.35);
      if (i < 0) findings.push({ ...f, bbox });
      else {
        const old = findings[i];
        const best = rank(f.riskLevel) > rank(old.riskLevel) ? { ...f, bbox } : old;
        findings[i] = { ...best, pending: [...new Set([...old.pending, ...f.pending])],
          ruleIds: [...new Set([...old.ruleIds, ...f.ruleIds])] };
      }
    }
    for (const item of p.terms) terms.set(item.term, item);
    for (const item of p.pending) pending.add(item);
    if (p.note) notes.add(p.note);
    if (p.readable === 'unreadable') unreadable++;
    if (p.readable !== 'clear') partial = true;
    truncated ||= !!p.truncated;
    const effective = p.overall.conclusion === 'redline' ? 'redline' :
      p.overall.conclusion === 'risky' && !rank(p.overall.level) ? 'medium' : p.overall.level;
    if (rank(effective) > rank(level)) level = effective;
  }
  sortFindings(findings);
  const highest = findings[0]?.riskLevel;
  if (highest && rank(highest) > rank(level)) level = highest;
  const conclusion = level === 'redline' ? 'redline' : rank(level) ? 'risky' : 'compliant';
  const summary = '分段审核共 ' + parts.length + ' 段，' +
    (conclusion !== 'compliant' ? '发现风险，请核对原图' :
      partial || truncated ? '部分内容待核对' : defaultOverallSummary(conclusion, findings));
  return { readable: unreadable === parts.length ? 'unreadable' : partial ? 'partial' : 'clear',
    quotes, findings, overall: { conclusion, level, summary }, pending: [...pending], terms: [...terms.values()],
    note: [...notes].join(' · '), ...(truncated ? { truncated } : {}) };
}

export interface RunAiAssistInput {
  onTile?: (index: number, total: number) => void;
  /** 图片对象 URL（blob: / data:） */
  url: string;
  /** 原图宽高（像素），用于把 AI 估算框换算回原图坐标 */
  width: number;
  height: number;
  settings: AiRequestSettings;
  signal?: AbortSignal;
  /** 本次启用的规则库（拼进 prompt，作为 AI 的判断依据） */
  rules?: Rule[];
  /** 图片内容 hash（App 添加图片时计算；提供后启用同图结果缓存） */
  imageHash?: string;
  /** 是否启用同图结果缓存（默认启用；仅当提供 imageHash 时生效） */
  useCache?: boolean;
  /** 主动重审跳过读取，完成后用新结果刷新缓存。 */
  refresh?: boolean;
  /** 单测注入：假 fetch / 超时 / 重试间隔 */
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  retryDelayMs?: number;
}

/**
 * 执行一次完整的 AI 审核：同图缓存查询 → 压缩编码 → 请求（含 429 退避 / 重试）→ 解析 → 写缓存。
 * 任何异常都转成 status='error' 的中文结果（不抛出），取消转成 status='cancelled'。
 * 缓存命中：按「图片 hash + 规则库版本 + 模型 + detail」直接复用上次成功结果，零请求、零 token（usage 缺省、ms=0、cached=true）。
 */
export async function runAiAssist(input: RunAiAssistInput): Promise<AiAssistResult> {
  const { url, width, height, settings, signal } = input;
  const model = resolveAiModel(settings.model);
  const startedAt = nowMs();
  const rules = input.rules ?? [];
  const detail = settings.detail === 'low' ? 'low' : 'original';
  const cacheKey =
    input.imageHash && input.useCache !== false
      ? buildAiCacheKey({ imageHash: input.imageHash, rulesPrompt: trimBaseUrl(settings.baseUrl) + '\n' + buildRulesPrompt(rules), model, detail })
      : null;
  try {
    if (signal?.aborted) throw new AiCancelledError();
    if (cacheKey && input.refresh) invalidateAiResult(cacheKey);
    if (cacheKey && !input.refresh) {
      const cached = getCachedAiResult(cacheKey);
      if (cached) {
        if (signal?.aborted) throw new AiCancelledError();
        return { ...cached, status: 'ok', model: cached.model ?? model, ms: 0, attempts: 0, cached: true };
      }
    }
    const image = await loadAiImageElement(url);
    const tiles = planImageTiles(width, height);
    const parts: TileResult[] = [];
    let attempts = 0;
    let usage: AiUsage | null = null;
    // 同一张图按顺序请求，不额外占用批次的并发额度。
    for (const tile of tiles) {
      if (signal?.aborted) throw new AiCancelledError();
      input.onTile?.(parts.length + 1, tiles.length);
      try {
        const encoded = encodeTile(image, tile);
        const response = await requestAiExtraction(encoded.dataUrl, settings, rules, {
          signal, width: tile.w, height: tile.h,
          fetchImpl: input.fetchImpl, timeoutMs: input.timeoutMs, retryDelayMs: input.retryDelayMs,
        });
        attempts += response.attempts;
        usage = addUsage(usage, response.usage ?? null);
        parts.push({ tile, parsed: response.parsed });
      } catch (error) {
        if (isAiCancelledError(error) || signal?.aborted) throw new AiCancelledError();
        const failure = error instanceof AiRequestError ? error : new AiRequestError('unknown',
          error instanceof Error ? error.message : '图片编码失败');
        failure.attempts = attempts + (failure.attempts ?? 0);
        failure.usage = addUsage(usage, failure.usage ?? null) ?? undefined;
        if (tiles.length > 1) failure.message = '第 ' + (parts.length + 1) + '/' + tiles.length + ' 段失败，整图未审完。' + failure.message;
        throw failure;
      }
    }
    const parsed = mergeImageTiles(parts);
    if (signal?.aborted) throw new AiCancelledError();
    const result: AiAssistResult = {
      status: 'ok',
      model,
      ms: Math.round(nowMs() - startedAt),
      readable: parsed.readable,
      note: parsed.note,
      quotes: parsed.quotes,
      overall: parsed.overall,
      findings: parsed.findings,
      pending: parsed.pending,
      terms: parsed.terms,
      attempts,
      ...(usage ? { usage } : {}),
      ...(parsed.truncated ? { truncated: true } : {}),
    };
    // 截断结果（仅保留完整部分）不写缓存，避免后续重审一直复用不完整结果
    if (cacheKey && !parsed.truncated) saveCachedAiResult(cacheKey, result);
    return result;
  } catch (error) {
    const ms = Math.round(nowMs() - startedAt);
    if (isAiCancelledError(error) || signal?.aborted) {
      return { status: 'cancelled', model, ms };
    }
    const attempts = error instanceof AiRequestError ? error.attempts : undefined;
    // 失败尝试（含重试 / 兼容重试）消耗的 token 也计入用量
    const usage = error instanceof AiRequestError ? error.usage : undefined;
    const message = error instanceof Error && error.message ? error.message : 'AI 识别失败，请稍后重试';
    return {
      status: 'error',
      model,
      ms,
      error: message,
      ...(attempts !== undefined ? { attempts } : {}),
      ...(usage ? { usage } : {}),
    };
  }
}
