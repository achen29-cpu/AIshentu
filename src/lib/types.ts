/**
 * 全局共享类型定义。
 *
 * 约定：
 * - 所有 bbox 均使用「原图像素坐标」(x, y 为左上角，w/h 为宽高)。
 * - MatchHit.start / end 为归一化文本流 (NormalizedDoc.normalized) 的下标区间，
 *   正则原文回退命中时为 -1。
 */

/** 严重级别 */
export type Severity = 'high' | 'medium' | 'low';

/** 规则匹配方式：精确词 / 话术（支持 * 通配）/ 正则 */
export type MatchMode = 'word' | 'phrase' | 'regex';

/** 命中确定性：exact=确定命中，fuzzy=疑似命中（编辑距离/容错命中） */
export type Certainty = 'exact' | 'fuzzy';

/**
 * 命中来源（v17 起只剩两种）：
 * - ai=AI 转写文本经本地规则引擎复核命中；
 * - ai-direct=AI 直接看图识别给出的违规线索（未对应到规则库时为虚拟规则 `ai-direct`）。
 * 命中是否升级为违规由风险档（audit.ts 的 hitRiskTier）决定，与来源无关。
 */
export type HitOrigin = 'ai' | 'ai-direct';

/** 规则来源 */
export type RuleSource = 'builtin' | 'imported' | 'custom';

/** 违禁规则 */
export interface Rule {
  id: string;
  /** 违禁词 / 话术 / 正则源（`/pattern/flags` 或裸 pattern） */
  term: string;
  /** 别名 / 变体（仅 word / phrase 生效） */
  aliases: string[];
  /** 类别，如 极限夸大 / 医疗功效 / 诱导交易 */
  category: string;
  severity: Severity;
  mode: MatchMode;
  /** 说明 / 备注 */
  description: string;
  enabled: boolean;
  source: RuleSource;
  /**
   * 合规豁免短语（可选，缺省视为 []）：命中区间完整落在某次豁免短语出现区间内时不报。
   * 支持 `*` 通配（0-4 个归一化字符，非贪婪）；出现位置前一个归一化字符为否定词
   * （不 / 未 / 非 / 无 / 否 / 勿 / 别 / 没）时不生效。
   */
  exceptions?: string[];
}

/** 像素矩形（原图坐标） */
export interface BBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 文本证据模型的词（由 buildAiOcr 从 ai.quotes 构造） */
export interface OcrWord {
  text: string;
  bbox: BBox;
  /** 0-100 */
  confidence: number;
}

/** 文本证据模型的行（一行 = 一个词 = quotes 的一个下标） */
export interface OcrLine {
  text: string;
  bbox: BBox;
  /** 指向 OcrResult.words 的下标，按阅读顺序 */
  wordIndexes: number[];
  confidence: number;
}

/**
 * 文本证据模型：由 `buildAiOcr(ai.quotes, w, h)` 从 AI 逐行转写构造，
 * 仅作为本地规则引擎 `matchOcr` 的输入（字符流与坐标映射依赖该结构）。
 * 坐标为原图像素（AI 估算框）。
 */
export interface OcrResult {
  /** 转写文本全文（行间以 \n 分隔；AI 逐行转写拼接） */
  text: string;
  words: OcrWord[];
  lines: OcrLine[];
  /** 原图宽高（像素） */
  width: number;
  height: number;
  /** 页面平均置信度 0-100 */
  confidence: number;
}

/** 合并命中时保留的单条规则引用 */
export interface RuleRef {
  ruleId: string;
  /** 实际命中的词/话术/正则源（别名时为别名原文） */
  term: string;
  category: string;
  severity: Severity;
  mode: MatchMode;
  certainty: Certainty;
  similarity: number;
}

/** 一处命中（同一位置被多条规则命中时已合并） */
export interface MatchHit {
  id: string;
  /** 主规则（严重级别最高，其次精确、相似度最高） */
  ruleId: string;
  ruleIds: string[];
  rules: RuleRef[];
  term: string;
  category: string;
  severity: Severity;
  mode: MatchMode;
  certainty: Certainty;
  /** 0-1，精确命中为 1 */
  similarity: number;
  /** 命中的原文片段（转写文本或 AI 直接识别的页面表述） */
  matchedText: string;
  /** 归一化后的命中片段 */
  normalizedText: string;
  /** 命中所处的行文本（转写上下文 / AI 直接识别理由） */
  context: string;
  /** 归一化文本流下标；原文回退命中为 -1 */
  start: number;
  end: number;
  bbox: BBox;
  /** 涉及的词下标（转写命中的下标即 ai.quotes 的下标） */
  wordIndexes: number[];
  /** 涉及词的平均置信度；无词框时为 null */
  avgConfidence: number | null;
  /** 是否低置信度（平均 < 55）：转写命中会被封顶为「中」档（见 audit.ts hitRiskTier） */
  lowConfidence: boolean;
  /**
   * 命中来源：缺省 / undefined 视为 'ai'（AI 转写经规则引擎命中），
   * AI 直接看图识别给出的线索写 'ai-direct'。
   * v17 起不再有 'ocr' 来源，命中档位由 hitRiskTier 计算。
   */
  origin?: HitOrigin;
  /** AI 直接识别的判定理由（依据或原因） */
  aiReason?: string;
  /** AI 风险等级（红线/高/中/低/灰度）；仅 AI 直接识别命中会有 */
  aiRiskLevel?: AiRiskLevel;
  /** AI 风险类型（法律强制要求 / 平台审核风险 / 商业建议） */
  aiRiskType?: AiRiskType;
  /** AI 问题定性 */
  aiIssue?: string;
  /** AI 改写建议（改前 → 改后） */
  aiSuggestion?: string;
  /** AI 待核事项（需补充的材料） */
  aiPending?: string[];
}

/** 图片机器判定状态 */
export type ImageStatus = 'pending' | 'processing' | 'violation' | 'suspected' | 'passed' | 'failed';

/** 人工复核动作 */
export type HumanReview = 'none' | 'confirmed' | 'false_positive';

/**
 * AI 审核状态：
 * - running / ok / error / cancelled 是 v17 正常流程会产生的四种状态；
 * - skipped 仅作历史数据兼容（v17 起未配置 API Key 时不会进入审核，不再产生）。
 */
export type AiAssistStatus = 'running' | 'ok' | 'error' | 'skipped' | 'cancelled';

/** AI 转写的一行文字（bbox 为原图像素；未能定位时为全 0） */
export interface AiQuote {
  text: string;
  bbox: BBox;
  /** 0-100 */
  confidence: number;
  /** 是否艺术字 / 变形 / 低对比 / 遮挡 */
  stylized: boolean;
}

/** AI 风险等级：红线 / 高 / 中 / 低 / 灰度（灰度 = 可保留，仅提醒、不生成命中） */
export type AiRiskLevel = 'redline' | 'high' | 'medium' | 'low' | 'gray';

/** AI 风险类型：法律强制要求 / 平台审核风险 / 商业建议 */
export type AiRiskType = 'legal' | 'platform' | 'business';

/** AI 一句话结论：合规 / 有风险 / 红线必改 */
export type AiConclusion = 'compliant' | 'risky' | 'redline';

/** AI 整体审核意见（overall） */
export interface AiOverall {
  conclusion: AiConclusion;
  /** 最高风险等级；无风险为 'none'（展示为「无」） */
  level: AiRiskLevel | 'none';
  /** 一句话结论说明（≤80 字） */
  summary: string;
}

/**
 * AI 直接看图识别给出的一条发现项（findings）。
 * - quote：触发问题的页面表述（图片中可见文字；纯视觉元素为简短中文描述）；
 * - issue：问题定性（如 绝对化用语 / 功效承诺 / 品牌攀附 …）；
 * - riskLevel / riskType：风险等级（红线/高/中/低/灰度）与风险类型（法律强制要求/平台审核风险/商业建议）；
 * - ruleIds：模型认为命中的规则库规则 ID（无法对应时为 []，落库时用虚拟规则 `ai-direct` 表示）；
 * - bbox：原图像素坐标（由模型给出的 0-1000 归一化框换算，未定位时为全 0）；
 * - reason：依据或原因；suggestion：改写建议；pending：该条待补充的核实材料。
 * 仅作疑似线索，最终由人工复核。
 */
export interface AiFinding {
  quote: string;
  issue: string;
  riskLevel: AiRiskLevel;
  riskType: AiRiskType;
  ruleIds: string[];
  bbox: BBox;
  /** 0-100 */
  confidence: number;
  reason: string;
  suggestion: string;
  pending: string[];
}

/** AI 术语解释（如 AVS / 3C / MFi / ZVS） */
export interface AiTerm {
  term: string;
  explanation: string;
}

/**
 * 单次 AI 识图请求消耗的 token 用量（来自接口响应 usage；多次尝试为累加值）。
 * - promptTokens / completionTokens 来自 usage.prompt_tokens / usage.completion_tokens；
 * - totalTokens 来自 usage.total_tokens，缺失时取 promptTokens + completionTokens。
 */
export interface AiUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * 单张图片的 AI 审核结果：合规审核意见（overall）+ 发现项（findings）+ 待核/术语 + 逐行转写证据（quotes）。
 * v17 起 AI 是唯一审核引擎：结论等级直接决定图片状态（红线/高→违规，中/低→疑似，合规→通过）；
 * 灰度（riskLevel='gray'）发现项不生成命中、不影响图片状态。
 */
export interface AiAssistResult {
  status: AiAssistStatus;
  model?: string;
  /** 请求耗时（毫秒） */
  ms?: number;
  readable?: 'clear' | 'partial' | 'unreadable';
  note?: string;
  quotes?: AiQuote[];
  /** 一句话结论 + 最高风险等级 + 结论说明 */
  overall?: AiOverall;
  /** 所有发现项（按红线/高/中/低/灰度排序，每段最多 20 条） */
  findings?: AiFinding[];
  /** 整张图需要补充的待核材料 */
  pending?: string[];
  /** 专业术语解释（最多 8 条） */
  terms?: AiTerm[];
  /** 实际请求次数（1=首次成功，2=重试 / 兼容重试后成功；429 退避时最多 4 次；缓存命中为 0） */
  attempts?: number;
  /** 同图结果缓存命中（未发起网络请求、未消耗 token） */
  cached?: boolean;
  /** token 用量（来自接口响应 usage；多次尝试为累加值；接口未返回 usage 时缺省） */
  usage?: AiUsage;
  /** AI 输出被截断，仅保留了已解析的完整部分 */
  truncated?: boolean;
  /** status='error' 时的中文错误消息 */
  error?: string;
  /** status='skipped' 时的跳过原因（如「未配置 API Key」） */
  reason?: string;
}

/** 队列中的一张图片 */
export interface ImageItem {
  id: string;
  name: string;
  size: number;
  type: string;
  /** 对象 URL；校验失败（格式/大小/空文件）时为空字符串 */
  url: string;
  /** 图片内容 hash（同图结果缓存键的一部分；读取失败时缺省，不启用缓存） */
  hash?: string;
  width: number;
  height: number;
  status: ImageStatus;
  /** 失败原因 */
  error?: string;
  matches: MatchHit[];
  /** AI 审核结果（v17 起是唯一的审核结果来源；未审核时缺省） */
  ai?: AiAssistResult;
  humanReview: HumanReview;
  addedAt: number;
}

/** 规则文档解析错误行 */
export interface ParsedRuleError {
  /** 行号（从 1 开始，含表头） */
  row: number;
  message: string;
}

/** 规则文档解析结果 */
export interface ParsedRuleFile {
  fileName: string;
  format: 'txt' | 'csv' | 'xlsx' | 'unknown';
  encoding: string;
  totalRows: number;
  rules: Rule[];
  errors: ParsedRuleError[];
}

/** 审核统计 */
export interface ReviewSummary {
  total: number;
  pending: number;
  processing: number;
  violation: number;
  suspected: number;
  passed: number;
  failed: number;
  /** 机器判定为违规/疑似且尚未人工复核 */
  unreviewed: number;
  confirmed: number;
  falsePositive: number;
  finalViolation: number;
  finalPassed: number;
  finalSuspected: number;
  totalHits: number;
  highHits: number;
  mediumHits: number;
  lowHits: number;
  /** 非确定命中数量（!hitIsDefinite） */
  fuzzyHits: number;
  /** AI 审核成功的图片数（ai.status === 'ok'） */
  aiAssisted: number;
  /** AI 审核失败的图片数（ai.status === 'error'） */
  aiFailed: number;
  /** 全部命中数（v17 起命中只有 ai / ai-direct 两种来源） */
  aiHits: number;
  /** 来源为 AI 直接识别（origin='ai-direct'）的命中数 */
  aiDirectHits: number;
  /** AI 灰度提醒条数（riskLevel='gray' 的发现项：只提醒、不生成命中） */
  aiGrayFindings: number;
  /** AI 输入（prompt）tokens 累计（来自各图 ai.usage；无 usage 的图不计） */
  aiPromptTokens: number;
  /** AI 输出（completion）tokens 累计 */
  aiCompletionTokens: number;
  /** AI 总 tokens 累计（含重试 / 兼容重试的多次请求） */
  aiTotalTokens: number;
}

/** 队列筛选 */
export type QueueFilter = 'all' | 'violation' | 'suspected' | 'passed' | 'failed' | 'pending' | 'unreviewed';

/** 导出类型 */
export type ExportKind = 'csv-overview' | 'csv-hits' | 'xlsx' | 'json';
