/**
 * 违禁内容匹配引擎（纯函数、可单测）。
 *
 * 流程：
 *  1. normalizeText：NFKC 全半角统一 → 小写 → 仅保留 字母/数字/% → 常见 OCR 混淆字等价。
 *  2. buildDocFromOcr / buildDocFromText：构建「归一化字符流 + 每个字符对应的 OCR 词下标/原字符」。
 *  3. matchRules：逐规则匹配（精确词 / * 通配话术 / 正则 / 编辑距离容错 / 正则原文回退），
 *     再剔除「命中区间完整落在规则有效豁免短语内」的命中（合规豁免，含否定前缀保护），
 *     最后将位置重叠的命中合并为一条 MatchHit（保留最高严重级别与全部关联规则）。
 *  4. mapMatchToBBox：把归一化下标区间映射回原图像素框（涉及词框的并集）。
 */
import type {
  BBox,
  Certainty,
  MatchHit,
  MatchMode,
  OcrLine,
  OcrResult,
  OcrWord,
  Rule,
  RuleRef,
  Severity,
} from './types';
import { escapeRegExp, round2, truncate } from './utils';
import { isRegexSafe } from './regexSafety';

/** 词平均置信度低于该值时，该命中按「疑似」处理 */
export const LOW_CONFIDENCE_THRESHOLD = 55;

/** 通配符 `*` 匹配的最大字符数（0-4 个任意字符） */
export const MAX_WILDCARD_GAP = 4;

/**
 * 豁免短语的否定前缀集合（归一化字符）。
 * 豁免短语出现位置的前一个字符属于其中之一时，该次出现不产生豁免效果：
 * 例如「非官方正品」仍命中「官方」，「不满足新国标测试要求」仍命中「新国标」。
 */
export const EXCEPTION_NEGATION_PREFIXES: ReadonlySet<string> = new Set([
  '不',
  '未',
  '非',
  '无',
  '否',
  '勿',
  '别',
  '没',
]);

/** 归一化时保留的字符：任意语言的字母、数字、百分号 */
const KEEP_RE = /[\p{L}\p{N}%]/u;

/**
 * 常见 OCR 混淆字等价表（作用在归一化后的字符上，规则侧与文本侧一致应用）。
 * 只收录低风险、不会破坏中文语义的映射。
 */
const CONFUSABLE: Record<string, string> = {
  // 破折号 / 减号 → 汉字「一」
  '—': '一',
  '–': '一',
  '―': '一',
  '‐': '一',
  '−': '一',
  '﹣': '一',
  // 形近汉字
  '朂': '最',
  '冣': '最',
  '笫': '第',
  '薇': '微',
  '徽': '微',
  '伩': '信',
  '巳': '已',
  '己': '已',
  // 英文/数字混淆（两侧同时映射，不影响一致性）
  l: '1',
  i: '1',
  o: '0',
};

/**
 * 文本归一化：全角转半角、英文小写、去空白与标点装饰符号、统一易混淆字符。
 * 保留中文与 %，避免破坏「100%」等语义。
 */
export function normalizeText(input: string): string {
  if (!input) return '';
  const nfkc = input.normalize('NFKC').toLowerCase();
  let out = '';
  for (const ch of nfkc) {
    const mapped = CONFUSABLE[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    if (!KEEP_RE.test(ch)) continue;
    out += ch;
  }
  return out;
}

/** 归一化文档：字符流 + 反查映射 */
export interface NormalizedDoc {
  /** 归一化后的连续字符流（无空格标点） */
  normalized: string;
  /** 归一化下标 → OCR 词下标（纯文本文档为空数组） */
  normToWord: number[];
  /** 归一化下标 → 原始字符（NFKC + 小写，未做混淆映射） */
  normToChar: string[];
  words: OcrWord[];
  lines: OcrLine[];
  width: number;
  height: number;
}

/** 从 OCR 结果构建归一化文档（保持词框阅读顺序，天然支持跨行拼接） */
export function buildDocFromOcr(ocr: OcrResult): NormalizedDoc {
  const normalized: string[] = [];
  const normToWord: number[] = [];
  const normToChar: string[] = [];
  const words = ocr.words ?? [];
  words.forEach((word, wi) => {
    const text = (word.text ?? '').normalize('NFKC').toLowerCase();
    for (const ch of text) {
      const mapped = CONFUSABLE[ch];
      if (mapped !== undefined) {
        normalized.push(mapped);
        normToWord.push(wi);
        normToChar.push(ch);
        continue;
      }
      if (!KEEP_RE.test(ch)) continue;
      normalized.push(ch);
      normToWord.push(wi);
      normToChar.push(ch);
    }
  });
  return {
    normalized: normalized.join(''),
    normToWord,
    normToChar,
    words,
    lines: ocr.lines ?? [],
    width: ocr.width,
    height: ocr.height,
  };
}

/** 从纯文本构建归一化文档（用于单测与纯文本预览） */
export function buildDocFromText(text: string): NormalizedDoc {
  const normalized: string[] = [];
  const normToChar: string[] = [];
  const nfkc = (text ?? '').normalize('NFKC').toLowerCase();
  for (const ch of nfkc) {
    const mapped = CONFUSABLE[ch];
    if (mapped !== undefined) {
      normalized.push(mapped);
      normToChar.push(ch);
      continue;
    }
    if (!KEEP_RE.test(ch)) continue;
    normalized.push(ch);
    normToChar.push(ch);
  }
  return {
    normalized: normalized.join(''),
    normToWord: [],
    normToChar,
    words: [],
    lines: [],
    width: 0,
    height: 0,
  };
}

/** 区间内涉及的 OCR 词下标（去重、升序） */
export function wordIndexesForSpan(doc: NormalizedDoc, start: number, end: number): number[] {
  const out: number[] = [];
  const s = Math.max(0, start);
  const e = Math.min(end, doc.normToWord.length);
  for (let i = s; i < e; i += 1) {
    const wi = doc.normToWord[i];
    if (wi !== undefined && !out.includes(wi)) out.push(wi);
  }
  return out;
}

/** 多个 bbox 的并集；为空时返回零框 */
export function unionBoxes(boxes: BBox[]): BBox {
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (!b) continue;
    if (b.w <= 0 && b.h <= 0) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return { x: 0, y: 0, w: 0, h: 0 };
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    w: Math.round(maxX - minX),
    h: Math.round(maxY - minY),
  };
}

/**
 * 把归一化文本区间映射回原图像素框。
 *
 * 定位策略（实测 tesseract.js v6 中文场景调优）：
 * - tesseract 对中文常按单字切词，部分单字词框会带上偏旁/相邻字，垂直方向明显偏高偏大；
 *   而「行框」由引擎按整行排版给出，垂直方向紧贴文字。因此：
 *   垂直范围取行框，水平范围取涉及词框并集（裁剪到行框内）；
 * - 命中未覆盖到行尾时，右边界收敛到行内下一个未命中词的起始 x（中文词框常向右外扩）；
 * - 跨行命中按行分别求框后取并集；
 * - 不属于任何行的词（例如无行结构的文档）直接使用词框并集。
 *
 * @param doc 归一化文档
 * @param start 归一化起始下标（含）
 * @param end 归一化结束下标（不含）
 */
export function mapMatchToBBox(doc: NormalizedDoc, start: number, end: number): BBox {
  if (start < 0 || end <= start) return { x: 0, y: 0, w: 0, h: 0 };
  const idxs = wordIndexesForSpan(doc, start, end);
  return bboxForWordIndexes(doc, idxs);
}

/** 词框并集（保持原有语义，不做行裁剪） */
export function rawWordUnionBox(doc: NormalizedDoc, indexes: number[]): BBox {
  const boxes: BBox[] = [];
  for (const wi of indexes) {
    const word = doc.words[wi];
    if (word && word.bbox && (word.bbox.w > 0 || word.bbox.h > 0)) boxes.push(word.bbox);
  }
  return unionBoxes(boxes);
}

/** 把水平区间裁剪到 [lx1, lx2]；无有效交集时返回 null */
function clampHorizontal(box: BBox, lx1: number, lx2: number): BBox | null {
  const x1 = Math.max(lx1, Math.min(box.x, lx2));
  const x2 = Math.min(lx2, Math.max(box.x + box.w, lx1));
  const w = x2 - x1;
  if (w <= 0) return null;
  return { x: x1, y: box.y, w, h: box.h };
}

/**
 * 由一组 OCR 词下标求贴合文字的像素框（行框定垂直范围、词框定水平范围）。
 * 供命中框映射与正则原文回退共用。
 */
export function bboxForWordIndexes(doc: NormalizedDoc, indexes: number[]): BBox {
  if (!indexes.length) return { x: 0, y: 0, w: 0, h: 0 };
  const wanted = new Set<number>(indexes);
  const handled = new Set<number>();
  const boxes: BBox[] = [];

  for (const line of doc.lines ?? []) {
    const lineIdx = line.wordIndexes ?? [];
    const positions: number[] = [];
    lineIdx.forEach((wi, pos) => {
      if (wanted.has(wi)) positions.push(pos);
    });
    if (!positions.length) continue;
    const inLine = positions.map((pos) => lineIdx[pos]);
    for (const wi of inLine) handled.add(wi);

    let wordUnion = rawWordUnionBox(doc, inLine);
    const hasWordBox = wordUnion.w > 0 || wordUnion.h > 0;

    // 右侧收敛：中文单字/双字词框常向右外扩到相邻字（甚至整行）。
    // 若命中未覆盖到行尾，右边界不超过行内下一个未命中词的起始 x。
    const lastPos = positions[positions.length - 1];
    const nextWi = lineIdx[lastPos + 1];
    if (hasWordBox && nextWi !== undefined && !wanted.has(nextWi)) {
      const nextX = doc.words[nextWi]?.bbox?.x;
      const right = wordUnion.x + wordUnion.w;
      if (typeof nextX === 'number' && nextX > wordUnion.x && nextX < right) {
        wordUnion = { ...wordUnion, w: nextX - wordUnion.x };
      }
    }

    const lb = line.bbox;
    const hasLineBox = !!lb && lb.w > 0 && lb.h > 0;

    if (hasLineBox && hasWordBox) {
      const clamped = clampHorizontal(wordUnion, lb.x, lb.x + lb.w);
      if (clamped) {
        // 垂直用行框，水平用裁剪后的词框并集
        boxes.push({ x: clamped.x, y: lb.y, w: clamped.w, h: lb.h });
      } else {
        boxes.push(lb);
      }
    } else if (hasLineBox) {
      boxes.push(lb);
    } else if (hasWordBox) {
      boxes.push(wordUnion);
    }
  }

  // 未归属到任何行的词：直接使用词框
  const rest: number[] = [];
  for (const wi of indexes) {
    if (!handled.has(wi)) rest.push(wi);
  }
  if (rest.length) {
    const restBox = rawWordUnionBox(doc, rest);
    if (restBox.w > 0 || restBox.h > 0) boxes.push(restBox);
  }

  return unionBoxes(boxes);
}

/** 带阈值提前退出的编辑距离（超过 max 时返回 max+1） */
export function boundedLevenshtein(a: string, b: string, max: number): number {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > max) return max + 1;
  let prev: number[] = new Array<number>(m + 1);
  let cur: number[] = new Array<number>(m + 1);
  for (let j = 0; j <= m; j += 1) prev[j] = j;
  for (let i = 1; i <= n; i += 1) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= m; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const value = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      cur[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[m];
}

function severityRank(severity: Severity): number {
  if (severity === 'high') return 3;
  if (severity === 'medium') return 2;
  return 1;
}

function certaintyRank(certainty: Certainty): number {
  return certainty === 'exact' ? 1 : 0;
}

interface CompiledLiteral {
  kind: 'literal';
  rule: Rule;
  source: string;
  needle: string;
  maxDist: number;
}
interface CompiledWildcard {
  kind: 'wildcard';
  rule: Rule;
  source: string;
  regex: RegExp;
}
interface CompiledRegex {
  kind: 'regex';
  rule: Rule;
  source: string;
  pattern: string;
  flags: string;
  regex: RegExp;
}
type Compiled = CompiledLiteral | CompiledWildcard | CompiledRegex;

interface RawMatch {
  rule: Rule;
  source: string;
  mode: MatchMode;
  start: number;
  end: number;
  certainty: Certainty;
  similarity: number;
}

interface RawFallbackHit {
  rule: Rule;
  source: string;
  matchedText: string;
  wordIndexes: number[];
  bbox: BBox;
  context: string;
}

/** 解析 `/pattern/flags` 或裸 pattern */
function parseRegexRule(term: string): { pattern: string; flags: string } {
  const trimmed = term.trim();
  const match = /^\/([\s\S]+)\/([a-z]*)$/.exec(trimmed);
  if (match) return { pattern: match[1], flags: match[2] };
  return { pattern: trimmed, flags: '' };
}

/** 规范化正则 flags：去重、去掉 g/y，保证带 g，可追加额外 flag */
function ensureFlags(flags: string, extra: string): string {
  const set = new Set<string>();
  for (const ch of flags) {
    if (ch === 'g' || ch === 'y') continue;
    set.add(ch);
  }
  for (const ch of extra) set.add(ch);
  return `${Array.from(set).join('')}g`;
}

function tryCreateRegex(pattern: string, flags: string): RegExp | null {
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/** 把规则编译为可执行的模式集合（跳过停用、空词、非法正则） */
function compileRules(rules: Rule[]): Compiled[] {
  const compiled: Compiled[] = [];
  for (const rule of rules) {
    if (!rule || !rule.enabled) continue;
    const term = (rule.term ?? '').trim();
    if (!term) continue;

    if (rule.mode === 'regex') {
      const { pattern, flags } = parseRegexRule(term);
      // 回溯风险正则（过长 / 嵌套量词）直接跳过，避免用户导入的危险正则卡死页面
      if (!isRegexSafe(pattern)) continue;
      // 归一化流会把 o/i/l 映射为 0/1/1，模式需做同域翻译（原始 pattern 仍用于原文回退）
      const normalizedPattern = expandRegexPatternForNormalized(pattern);
      const regex = tryCreateRegex(normalizedPattern, ensureFlags(flags, 'i'));
      if (regex) compiled.push({ kind: 'regex', rule, source: term, pattern, flags, regex });
      continue;
    }

    const variants = [term, ...(rule.aliases ?? []).map((a) => (a ?? '').trim()).filter(Boolean)];
    for (const variant of variants) {
      if (rule.mode === 'phrase' && variant.includes('*')) {
        const parts = variant.split('*').map((p) => normalizeText(p));
        if (parts.every((p) => p === '')) continue;
        const source = parts.map((p) => escapeRegExp(p)).join(`.{0,${MAX_WILDCARD_GAP}}?`);
        const regex = tryCreateRegex(source, 'gi');
        if (regex) compiled.push({ kind: 'wildcard', rule, source: variant, regex });
        continue;
      }
      const needle = normalizeText(variant);
      if (!needle) continue;
      let maxDist = 0;
      if (rule.mode === 'word') {
        if (needle.length >= 6) maxDist = 2;
        else if (needle.length >= 3) maxDist = 1;
      }
      compiled.push({ kind: 'literal', rule, source: variant, needle, maxDist });
    }
  }
  return compiled;
}

/**
 * 把正则模式翻译到「归一化字符流」域：
 * - 归一化会把英文 o/i/l 统一映射为 0/1/1，所以模式里的字面 o/i/l 需同时匹配两种写法
 *   （如 top → t[o0]p，才能命中归一化后的 t0p）；
 * - 只含字母范围、不含数字的字符类（如 [a-z]）在归一化域里应同时匹配 0/1，
 *   否则 April（归一化为 apr11）会被 apr(?![a-z]) 误命中；
 * - 转义序列（\d、\. 等）与已含数字的字符类（如 [a-z0-9]）保持原样；
 * - 原始模式仍保留，用于 OCR 原文行回退匹配。
 */
export function expandRegexPatternForNormalized(pattern: string): string {
  const literalMap: Record<string, string> = { o: '[o0]', i: '[i1]', l: '[l1]' };
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '\\') {
      out += pattern.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let body = '';
      if (pattern[j] === '^') {
        body += '^';
        j += 1;
      }
      if (pattern[j] === ']') {
        body += ']';
        j += 1;
      }
      while (j < pattern.length && pattern[j] !== ']') {
        if (pattern[j] === '\\') {
          body += pattern.slice(j, j + 2);
          j += 2;
        } else {
          body += pattern[j];
          j += 1;
        }
      }
      if (j < pattern.length) {
        const hasRange = body.includes('a-z');
        const hasDigit = /[0-9]/.test(body);
        out += `[${body}${hasRange && !hasDigit ? '10' : ''}]`;
        i = j + 1;
      } else {
        out += ch;
        i += 1;
      }
      continue;
    }
    out += literalMap[ch] ?? ch;
    i += 1;
  }
  return out;
}

function execAll(regex: RegExp, hay: string): Array<{ index: number; text: string }> {
  const out: Array<{ index: number; text: string }> = [];
  if (!hay) return out;
  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(hay);
  let guard = 0;
  while (match !== null && guard < 5000) {
    guard += 1;
    if (match[0].length === 0) {
      regex.lastIndex += 1;
    } else {
      out.push({ index: match.index, text: match[0] });
    }
    match = regex.exec(hay);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 合规豁免短语                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 把规则的豁免短语编译为归一化流上的全局正则。
 * 短语内的 `*` 表示 0-4 个任意归一化字符（非贪婪），字面部分按归一化后转义。
 * 全部短语均无有效字面字符时返回 null。
 */
function compileExceptionRegex(exceptions: string[]): RegExp | null {
  const sources: string[] = [];
  for (const raw of exceptions ?? []) {
    const phrase = (raw ?? '').trim();
    if (!phrase) continue;
    const parts = phrase.split('*').map((part) => normalizeText(part));
    if (parts.every((part) => part === '')) continue;
    const source = parts.map((part) => escapeRegExp(part)).join(`.{0,${MAX_WILDCARD_GAP}}?`);
    if (source && !sources.includes(source)) sources.push(source);
  }
  if (!sources.length) return null;
  return tryCreateRegex(sources.join('|'), 'g');
}

/**
 * 计算某条规则在归一化文本中的「有效豁免区间」。
 *
 * 豁免短语的每次出现记为区间 [start, end)；若该次出现的前一个归一化字符属于
 * 否定前缀（不 / 未 / 非 / 无 / 否 / 勿 / 别 / 没），则该次出现不生效。
 * 例如「非官方正品」中「官方正品」前是「非」，不产生豁免区间，规则「官方」仍命中。
 */
export function collectExemptionSpans(rule: Rule, hay: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const exceptions = rule.exceptions ?? [];
  if (!hay || !exceptions.length) return spans;
  const regex = compileExceptionRegex(exceptions);
  if (!regex) return spans;
  for (const m of execAll(regex, hay)) {
    const start = m.index;
    const end = m.index + m.text.length;
    if (end <= start) continue;
    const prev = start > 0 ? hay[start - 1] : '';
    if (prev && EXCEPTION_NEGATION_PREFIXES.has(prev)) continue;
    spans.push([start, end]);
  }
  return spans;
}

/** 规则命中区间 [start, end) 是否完整落在某个有效豁免区间内 */
export function isSpanExempted(spans: Array<[number, number]>, start: number, end: number): boolean {
  if (!spans.length || start < 0 || end <= start) return false;
  return spans.some(([a, b]) => a <= start && end <= b);
}

/**
 * 编辑距离容错扫描：在 hay 中寻找与 needle 编辑距离 1..maxDist 的窗口。
 * 已占用的区间（精确命中/已接受的容错命中）会被跳过，避免重叠重复。
 */
function fuzzyScan(
  hay: string,
  needle: string,
  maxDist: number,
  intervals: Array<[number, number]>,
): Array<{ start: number; end: number; similarity: number }> {
  const out: Array<{ start: number; end: number; similarity: number }> = [];
  const needleLen = needle.length;
  const hayLen = hay.length;
  if (needleLen === 0 || hayLen === 0 || maxDist <= 0) return out;

  const overlaps = (s: number, e: number): boolean => intervals.some(([a, b]) => s < b && e > a);
  // 窗口长度尝试顺序：优先与原词等长，其次长度差 1，再差 2（避免优先接受过短的窗口）
  const lens: number[] = [];
  for (let d = 0; d <= maxDist; d += 1) {
    if (needleLen - d >= 1) lens.push(needleLen - d);
    if (d > 0) lens.push(needleLen + d);
  }

  for (let i = 0; i < hayLen; i += 1) {
    if (overlaps(i, i + 1)) continue;
    for (const len of lens) {
      const j = i + len;
      if (j > hayLen) continue;
      if (overlaps(i, j)) continue;
      const sub = hay.slice(i, j);
      if (sub === needle) continue;
      const dist = boundedLevenshtein(sub, needle, maxDist);
      if (dist >= 1 && dist <= maxDist) {
        const similarity = Math.max(0, 1 - dist / Math.max(len, needleLen));
        out.push({ start: i, end: j, similarity });
        intervals.push([i, j]);
        break;
      }
    }
  }
  return out;
}

function avgWordConfidence(doc: NormalizedDoc, wordIndexes: number[]): number | null {
  const values: number[] = [];
  for (const wi of wordIndexes) {
    const word = doc.words[wi];
    if (word && typeof word.confidence === 'number' && Number.isFinite(word.confidence)) {
      values.push(word.confidence);
    }
  }
  if (!values.length) return null;
  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}

function buildContext(doc: NormalizedDoc, start: number, end: number, wordIndexes: number[]): string {
  if (doc.lines.length && wordIndexes.length) {
    const set = new Set(wordIndexes);
    const texts: string[] = [];
    for (const line of doc.lines) {
      if (line.wordIndexes.some((wi) => set.has(wi))) {
        const text = (line.text ?? '').replace(/\s+/g, ' ').trim();
        if (text) texts.push(text);
      }
    }
    if (texts.length) return truncate(texts.join(' / '), 120);
  }
  const s = Math.max(0, start - 12);
  const e = Math.min(doc.normalized.length, end + 12);
  return truncate(doc.normalized.slice(s, e), 120);
}

/** 在 OCR 原文行上执行正则（用于含标点/符号、归一化流上匹配不到的模式） */
function matchRegexOnRawLines(
  doc: NormalizedDoc,
  regex: RegExp,
  rule: Rule,
  source: string,
): RawFallbackHit[] {
  const out: RawFallbackHit[] = [];
  const lines = doc.lines;
  if (!lines.length) return out;

  let raw = '';
  const starts: number[] = [];
  lines.forEach((line, i) => {
    starts.push(raw.length);
    raw += line.text ?? '';
    if (i < lines.length - 1) raw += '\n';
  });

  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(raw);
  let guard = 0;
  while (match !== null && guard < 2000) {
    guard += 1;
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      match = regex.exec(raw);
      continue;
    }
    const mStart = match.index;
    const mEnd = match.index + match[0].length;
    const touched: number[] = [];
    lines.forEach((line, i) => {
      const ls = starts[i];
      const le = ls + (line.text ?? '').length;
      if (ls < mEnd && le > mStart) touched.push(i);
    });
    if (touched.length) {
      const wordIndexes: number[] = [];
      const lineBoxes: BBox[] = [];
      for (const li of touched) {
        const line = lines[li];
        if (line.wordIndexes.length) {
          for (const wi of line.wordIndexes) {
            if (!wordIndexes.includes(wi)) wordIndexes.push(wi);
          }
        } else if (line.bbox && (line.bbox.w > 0 || line.bbox.h > 0)) {
          lineBoxes.push(line.bbox);
        }
      }
      // 词框按行贴合（行框定垂直范围），整行无词时退回行框
      const wordBox = bboxForWordIndexes(doc, wordIndexes);
      if (wordBox.w > 0 || wordBox.h > 0) lineBoxes.push(wordBox);
      const context = truncate(
        touched
          .map((i) => (lines[i].text ?? '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .join(' / '),
        120,
      );
      out.push({
        rule,
        source,
        matchedText: match[0],
        wordIndexes,
        bbox: unionBoxes(lineBoxes),
        context,
      });
    }
    match = regex.exec(raw);
  }
  return out;
}

/** 用涉及的 OCR 词原文拼接可读片段（中文直接相连，英文/数字之间补空格） */
function joinWordTexts(words: OcrWord[], indexes: number[]): string {
  const parts: string[] = [];
  for (const wi of indexes) {
    const text = (words[wi]?.text ?? '').trim();
    if (text) parts.push(text);
  }
  let out = '';
  for (const part of parts) {
    if (!out) {
      out = part;
      continue;
    }
    const prev = out[out.length - 1];
    const next = part[0];
    const needSpace = /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next);
    out += needSpace ? ` ${part}` : part;
  }
  return out || parts.join('');
}

function buildHitFromCluster(doc: NormalizedDoc, cluster: RawMatch[]): MatchHit | null {
  let start = Infinity;
  let end = -Infinity;
  for (const m of cluster) {
    start = Math.min(start, m.start);
    end = Math.max(end, m.end);
  }
  if (!Number.isFinite(start) || end <= start) return null;

  // 同一规则多条命中合并为一个引用（保留更确定/相似度更高的）
  const refMap = new Map<string, RuleRef>();
  for (const m of cluster) {
    const ref: RuleRef = {
      ruleId: m.rule.id,
      term: m.source,
      category: m.rule.category,
      severity: m.rule.severity,
      mode: m.mode,
      certainty: m.certainty,
      similarity: round2(m.similarity),
    };
    const prev = refMap.get(m.rule.id);
    if (!prev) {
      refMap.set(m.rule.id, ref);
      continue;
    }
    const prevScore = certaintyRank(prev.certainty) * 10 + prev.similarity;
    const curScore = certaintyRank(ref.certainty) * 10 + ref.similarity;
    if (curScore > prevScore) refMap.set(m.rule.id, ref);
  }

  const refs = Array.from(refMap.values());
  refs.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      certaintyRank(b.certainty) - certaintyRank(a.certainty) ||
      b.similarity - a.similarity,
  );
  const primary = refs[0];
  const certainty: Certainty = refs.some((r) => r.certainty === 'exact') ? 'exact' : 'fuzzy';
  const similarity = Math.max(...refs.map((r) => r.similarity));
  const wordIndexes = wordIndexesForSpan(doc, start, end);
  const avgConfidence = avgWordConfidence(doc, wordIndexes);
  const lowConfidence = avgConfidence !== null && avgConfidence < LOW_CONFIDENCE_THRESHOLD;

  return {
    id: '',
    ruleId: primary.ruleId,
    ruleIds: refs.map((r) => r.ruleId),
    rules: refs,
    term: primary.term,
    category: primary.category,
    severity: primary.severity,
    mode: primary.mode,
    certainty,
    similarity: round2(similarity),
    matchedText: wordIndexes.length
      ? joinWordTexts(doc.words, wordIndexes)
      : doc.normToChar.slice(start, end).join(''),
    normalizedText: doc.normalized.slice(start, end),
    context: buildContext(doc, start, end, wordIndexes),
    start,
    end,
    bbox: mapMatchToBBox(doc, start, end),
    wordIndexes,
    avgConfidence,
    lowConfidence,
  };
}

function buildFallbackHit(doc: NormalizedDoc, fb: RawFallbackHit): MatchHit {
  const avgConfidence = avgWordConfidence(doc, fb.wordIndexes);
  const lowConfidence = avgConfidence !== null && avgConfidence < LOW_CONFIDENCE_THRESHOLD;
  const ref: RuleRef = {
    ruleId: fb.rule.id,
    term: fb.source,
    category: fb.rule.category,
    severity: fb.rule.severity,
    mode: 'regex',
    certainty: 'exact',
    similarity: 1,
  };
  return {
    id: '',
    ruleId: fb.rule.id,
    ruleIds: [fb.rule.id],
    rules: [ref],
    term: fb.source,
    category: fb.rule.category,
    severity: fb.rule.severity,
    mode: 'regex',
    certainty: 'exact',
    similarity: 1,
    matchedText: fb.matchedText,
    normalizedText: normalizeText(fb.matchedText),
    context: fb.context,
    start: -1,
    end: -1,
    bbox: fb.bbox,
    wordIndexes: fb.wordIndexes,
    avgConfidence,
    lowConfidence,
  };
}

function boxesOverlapRatio(a: BBox, b: BBox): number {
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
 * 执行规则匹配，返回合并、排序后的命中列表。
 * 纯函数：不修改 doc / rules。
 */
export function matchRules(doc: NormalizedDoc, rules: Rule[]): MatchHit[] {
  const hay = doc.normalized;
  const compiled = compileRules(rules);
  const raw: RawMatch[] = [];
  const rawFallbacks: RawFallbackHit[] = [];

  // 合规豁免：仅对带 exceptions 的启用规则预计算一次有效豁免区间
  const exemptionSpans = new Map<string, Array<[number, number]>>();
  for (const rule of rules) {
    if (!rule || !rule.enabled) continue;
    if (!(rule.exceptions ?? []).length) continue;
    if (exemptionSpans.has(rule.id)) continue;
    exemptionSpans.set(rule.id, collectExemptionSpans(rule, hay));
  }

  for (const item of compiled) {
    if (item.kind === 'literal') {
      const intervals: Array<[number, number]> = [];
      // 1) 精确命中（同一模式内不重叠）
      if (hay && item.needle) {
        let from = 0;
        while (from <= hay.length - item.needle.length) {
          const idx = hay.indexOf(item.needle, from);
          if (idx < 0) break;
          raw.push({
            rule: item.rule,
            source: item.source,
            mode: 'word',
            start: idx,
            end: idx + item.needle.length,
            certainty: 'exact',
            similarity: 1,
          });
          intervals.push([idx, idx + item.needle.length]);
          from = idx + item.needle.length;
        }
      }
      // 2) 容错命中（仅 word 且长度 ≥ 3）
      if (item.maxDist > 0) {
        const fuzzy = fuzzyScan(hay, item.needle, item.maxDist, intervals);
        for (const f of fuzzy) {
          raw.push({
            rule: item.rule,
            source: item.source,
            mode: 'word',
            start: f.start,
            end: f.end,
            certainty: 'fuzzy',
            similarity: f.similarity,
          });
        }
      }
    } else if (item.kind === 'wildcard') {
      for (const m of execAll(item.regex, hay)) {
        raw.push({
          rule: item.rule,
          source: item.source,
          mode: 'phrase',
          start: m.index,
          end: m.index + m.text.length,
          certainty: 'exact',
          similarity: 1,
        });
      }
    } else {
      const hits = execAll(item.regex, hay);
      if (hits.length) {
        for (const m of hits) {
          raw.push({
            rule: item.rule,
            source: item.source,
            mode: 'regex',
            start: m.index,
            end: m.index + m.text.length,
            certainty: 'exact',
            similarity: 1,
          });
        }
      } else if (doc.lines.length) {
        // 归一化流上无命中：回退到 OCR 原文行（支持 URL、符号等含标点的正则）
        const rawRegex = tryCreateRegex(item.pattern, ensureFlags(item.flags, ''));
        if (rawRegex) {
          rawFallbacks.push(...matchRegexOnRawLines(doc, rawRegex, item.rule, item.source));
        }
      }
    }
  }

  // 过滤合规豁免：命中区间完整落在某条规则的有效豁免区间内时不产出该命中
  // （对精确词 / 容错 / 通配话术 / 正则归一化流命中一视同仁）
  const effective = raw.filter((m) => !isSpanExempted(exemptionSpans.get(m.rule.id) ?? [], m.start, m.end));

  // 按起点排序，合并重叠区间
  effective.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - b.start - (a.end - a.start) ||
      severityRank(b.rule.severity) - severityRank(a.rule.severity),
  );

  const hits: MatchHit[] = [];
  let cluster: RawMatch[] = [];
  let clusterEnd = -1;
  const flush = (): void => {
    if (!cluster.length) return;
    const hit = buildHitFromCluster(doc, cluster);
    if (hit) hits.push(hit);
    cluster = [];
    clusterEnd = -1;
  };
  for (const m of effective) {
    if (cluster.length && m.start < clusterEnd) {
      cluster.push(m);
      clusterEnd = Math.max(clusterEnd, m.end);
    } else {
      flush();
      cluster = [m];
      clusterEnd = m.end;
    }
  }
  flush();

  // 原文回退命中：与已有命中 bbox 高度重叠时跳过
  for (const fb of rawFallbacks) {
    const dup = hits.some(
      (h) => h.ruleIds.includes(fb.rule.id) && boxesOverlapRatio(h.bbox, fb.bbox) > 0.5,
    );
    if (!dup) hits.push(buildFallbackHit(doc, fb));
  }

  // 阅读顺序排序：归一化流命中的按 start；原文回退的排在后面按位置
  hits.sort((a, b) => {
    if (a.start >= 0 && b.start >= 0) return a.start - b.start;
    if (a.start >= 0) return -1;
    if (b.start >= 0) return 1;
    return a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x;
  });

  return hits.map((hit, index) => ({ ...hit, id: `hit-${index + 1}` }));
}

/** 便捷入口：OCR 结果 + 规则 → 命中列表 */
export function matchOcr(ocr: OcrResult, rules: Rule[]): MatchHit[] {
  return matchRules(buildDocFromOcr(ocr), rules);
}
