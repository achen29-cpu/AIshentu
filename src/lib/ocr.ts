/**
 * 浏览器本地 OCR：tesseract.js v6（chi_sim + eng）。
 *
 * - 引擎 worker / core wasm / 语言模型全部位于 public/ 下，随站点分发，无需外部网络（不依赖 CDN）。
 * - OCR 前做温和预处理：透明 PNG 合成白底；很小的图等比放大（最多 2.5 倍），
 *   超大图降采样到 2400，最长边不超过 2400；不做二值化（实测放大 800px 示例图反而降低识别率）。
 * - 识别框按预处理缩放比例映射回原图像素坐标。
 * - 健壮性：初始化 30s 超时、单张识别 90s 超时、支持 AbortSignal 取消（取消后立即终止 worker 且不再回调进度）。
 */
import { createWorker, OEM, PSM } from 'tesseract.js';
import type { BBox, OcrLine, OcrResult, OcrWord } from './types';
import { clamp } from './utils';
import {
  OCR_BOOT_TIMEOUT_MS,
  OCR_BOOT_TIMEOUT_MESSAGE,
  OCR_MODEL_LOAD_FAILED_MESSAGE,
  OCR_RECOGNIZE_TIMEOUT_MS,
  OCR_RECOGNIZE_TIMEOUT_MESSAGE,
  OcrCancelledError,
  isOcrCancelledError,
  mapOcrError,
} from './ocrErrors';

export {
  OCR_BOOT_TIMEOUT_MS,
  OCR_BOOT_TIMEOUT_MESSAGE,
  OCR_MODEL_LOAD_FAILED_MESSAGE,
  OCR_RECOGNIZE_TIMEOUT_MS,
  OCR_RECOGNIZE_TIMEOUT_MESSAGE,
  OcrCancelledError,
  isOcrCancelledError,
  mapOcrError,
};

export const OCR_LANG = 'chi_sim+eng';

/**
 * 预处理缩放参数（经真实浏览器 + tesseract.js v6 实测调优）：
 * - tesseract 对「过大的文字」识别反而更差：把 800px 示例图放大到 1600px 会让多行文案被误读。
 *   因此只对最长边 < 700px 的小图做放大（最多 2.5 倍，目标约 1400px）；
 * - 最长边 > 2600px 的大图降采样到 2400px，控制耗时与内存；
 * - 所有情况最长边不超过 2400px，且不做二值化等损伤文字的变换。
 */
const UPSCALE_THRESHOLD = 700;
const UPSCALE_TARGET = 1400;
const MAX_UPSCALE = 2.5;
const DOWNSAMPLE_MAX = 2600;
const OCR_MAX_EDGE = 2400;

export interface OcrProgress {
  /** tesseract 原始状态字符串 */
  status: string;
  /** 0-1 */
  progress: number;
}

/** tesseract.js Page 的最小结构（避免直接依赖其命名空间类型） */
interface TessBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface TessWord {
  text: string;
  confidence: number;
  bbox: TessBbox;
}
interface TessLine {
  text: string;
  confidence: number;
  bbox: TessBbox;
  words?: TessWord[];
}
interface TessParagraph {
  lines?: TessLine[];
}
interface TessBlock {
  paragraphs?: TessParagraph[];
}
export interface TessPage {
  text?: string;
  confidence?: number;
  blocks?: TessBlock[] | null;
}

/** OCR worker 句柄（每个并发通道一个） */
export interface OcrWorkerHandle {
  recognize(canvas: HTMLCanvasElement, onProgress: (progress: OcrProgress) => void): Promise<TessPage>;
  terminate(): Promise<void>;
}

/** 预处理结果 */
export interface PreprocessResult {
  canvas: HTMLCanvasElement;
  /** 预处理画布 / 原图 的缩放比例 */
  scale: number;
  width: number;
  height: number;
}

const STATUS_ZH: Record<string, string> = {
  'loading tesseract core': '加载识别引擎',
  'initializing tesseract': '初始化识别引擎',
  'loading language traineddata': '加载语言模型',
  'initializing api': '初始化识别接口',
  'recognizing text': '识别图片文字',
};

/** tesseract 状态 → 中文阶段名 */
export function translateOcrStatus(status: string): string {
  if (!status) return '准备中';
  return STATUS_ZH[status] ?? status;
}

/** 基于页面地址解析 public 资源根 URL（兼容 base './'） */
function assetBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  const href = new URL(base, window.location.href).href;
  return href.endsWith('/') ? href : `${href}/`;
}

/** 创建 worker 的选项 */
export interface CreateOcrWorkerOptions {
  /** 引擎加载阶段的进度回调（加载 core / 语言模型 / 初始化 API）；取消或终止后不会再被调用 */
  onBootProgress?: (progress: OcrProgress) => void;
  /** 中止信号：取消审核时 abort；若创建在取消后才完成，会立即终止该 worker 并抛出 OcrCancelledError */
  signal?: AbortSignal;
  /** 初始化超时（毫秒），默认 OCR_BOOT_TIMEOUT_MS */
  bootTimeoutMs?: number;
  /** 单张识别超时（毫秒），默认 OCR_RECOGNIZE_TIMEOUT_MS */
  recognizeTimeoutMs?: number;
}

type TesseractWorker = Awaited<ReturnType<typeof createWorker>>;

/** 终止 tesseract worker（幂等、吞掉任何终止异常） */
async function terminateTesseract(worker: TesseractWorker | null | undefined): Promise<void> {
  if (!worker) return;
  try {
    await worker.terminate();
  } catch {
    /* 已终止或终止异常：忽略 */
  }
}

/**
 * 创建 OCR worker（首次调用会加载引擎与语言模型，耗时数秒）。
 *
 * 取消与超时语义：
 * - `signal` 在初始化期间 abort → 立即以 OcrCancelledError 拒绝；若底层 createWorker 稍后才 resolve，
 *   会立刻终止该 worker（不泄漏）；
 * - 初始化超过 bootTimeoutMs → 以中文超时错误拒绝，迟到 resolve 的 worker 同样会被终止；
 * - 返回的句柄 `terminate()` 幂等；终止后进度回调（logger）不再触发。
 */
export async function createOcrWorker(options: CreateOcrWorkerOptions = {}): Promise<OcrWorkerHandle> {
  const {
    onBootProgress,
    signal,
    bootTimeoutMs = OCR_BOOT_TIMEOUT_MS,
    recognizeTimeoutMs = OCR_RECOGNIZE_TIMEOUT_MS,
  } = options;
  const base = assetBaseUrl();
  /** 当前进度回调；取消 / 终止 / 放弃后置空，保证迟到的进度事件不会再触发回调 */
  let logger: ((progress: OcrProgress) => void) | null = onBootProgress ?? null;
  /** 是否仍允许派发进度回调 */
  let active = true;
  const emit = (message: OcrProgress): void => {
    if (!active || !logger) return;
    if (signal?.aborted) return;
    try {
      logger({ status: message.status, progress: message.progress });
    } catch {
      /* 回调异常不影响识别 */
    }
  };

  const bootPromise = createWorker(OCR_LANG, OEM.LSTM_ONLY, {
    workerPath: `${base}tesseract/worker.min.js`,
    corePath: `${base}tesseract-core`,
    langPath: `${base}tessdata`,
    gzip: true,
    logger: emit,
    errorHandler: (error) => {
      // 用 warn 而不是 error：加载失败最终会由超时 / 错误映射统一以中文提示呈现给用户
      if (active) console.warn('[tesseract]', error);
    },
  });

  /**
   * 是否已放弃本次启动（取消 / 超时 / 失败）。
   * 放弃后底层 createWorker 若才 resolve，必须立刻终止该 worker，避免泄漏与后续事件。
   */
  let abandoned = false;
  bootPromise.then(
    (late) => {
      if (!abandoned) return;
      active = false;
      logger = null;
      void terminateTesseract(late);
    },
    () => {
      /* 启动失败：错误由下方竞速分支统一处理 */
    },
  );

  let worker: TesseractWorker;
  try {
    worker = await new Promise<TesseractWorker>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let settled = false;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = (): void => {
        abandoned = true;
        finish(() => reject(new OcrCancelledError()));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        abandoned = true;
        finish(() => reject(new Error(OCR_BOOT_TIMEOUT_MESSAGE)));
      }, bootTimeoutMs);
      bootPromise.then(
        (created) => finish(() => resolve(created)),
        (error) => finish(() => reject(error)),
      );
    });
  } catch (error) {
    abandoned = true;
    if (isOcrCancelledError(error)) throw error;
    throw mapOcrError(error, 'boot');
  }

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: '1',
    });
  } catch (error) {
    console.warn('[tesseract] setParameters 失败，使用默认参数', error);
  }

  // 取消可能发生在 setParameters 期间：此处立即终止并抛出取消错误，避免返回已取消的句柄
  if (signal?.aborted) {
    abandoned = true;
    active = false;
    logger = null;
    await terminateTesseract(worker);
    throw new OcrCancelledError();
  }

  let terminated = false;

  return {
    async recognize(canvas, onProgress) {
      if (terminated || signal?.aborted) throw new OcrCancelledError();
      logger = onProgress;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(OCR_RECOGNIZE_TIMEOUT_MESSAGE)), recognizeTimeoutMs);
        });
        const task = worker.recognize(canvas, {}, { blocks: true, text: true });
        // 取消后该任务可能迟到地拒绝（或永不落定），提前挂上处理器避免成为未处理拒绝
        task.catch(() => undefined);
        const result = await Promise.race([task, timeout]);
        return result.data as unknown as TessPage;
      } catch (error) {
        throw mapOcrError(error, 'recognize');
      } finally {
        if (timer !== null) clearTimeout(timer);
        logger = null;
      }
    },
    async terminate() {
      if (terminated) return;
      terminated = true;
      active = false;
      logger = null;
      await terminateTesseract(worker);
    },
  };
}

/** 加载图片元素（用于预处理与尺寸校验） */
export function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = url;
  });
}

/**
 * OCR 预处理：透明底合成白底；小图放大、超大图降采样。
 * 只做高质量重采样，不做二值化等会损伤文字的变换。
 */
export async function preprocessImage(url: string): Promise<PreprocessResult> {
  const image = await loadImageElement(url);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!width || !height) throw new Error('图片尺寸无效');

  const maxDim = Math.max(width, height);
  let scale = 1;
  if (maxDim < UPSCALE_THRESHOLD) {
    // 仅对很小的图做放大（文字像素过少时才需要），放大倍数封顶避免文字过大导致 tesseract 误识别
    scale = Math.min(UPSCALE_TARGET / maxDim, MAX_UPSCALE);
  } else if (maxDim > DOWNSAMPLE_MAX) {
    // 超大图降采样，控制 OCR 耗时与内存
    scale = OCR_MAX_EDGE / maxDim;
  }
  // 最长边硬上限
  if (maxDim * scale > OCR_MAX_EDGE) scale = OCR_MAX_EDGE / maxDim;

  const canvasW = Math.max(1, Math.round(width * scale));
  const canvasH = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D');

  // 白底（透明 PNG 合成到白底，提高 OCR 对比度）
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasW, canvasH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvasW, canvasH);

  return { canvas, scale: canvasW / width, width, height };
}

/** 把 tesseract 画布坐标框映射回原图像素坐标 */
function toOriginalBox(bbox: TessBbox, pre: { scale: number; width: number; height: number }): BBox {
  const safeScale = pre.scale > 0 ? pre.scale : 1;
  const x = clamp(Math.round(bbox.x0 / safeScale), 0, pre.width);
  const y = clamp(Math.round(bbox.y0 / safeScale), 0, pre.height);
  const w = clamp(Math.round((bbox.x1 - bbox.x0) / safeScale), 0, pre.width - x);
  const h = clamp(Math.round((bbox.y1 - bbox.y0) / safeScale), 0, pre.height - y);
  return { x, y, w, h };
}

/**
 * 把词框裁剪到所在行框内。
 * tesseract 对中文按单字切词时，个别单字词框会带偏旁/相邻字外扩（明显偏高偏大），
 * 行框垂直方向更贴合文字，裁剪后高亮框更准确；无有效交集时保留原词框。
 */
function clampBoxToLine(box: BBox, line: BBox): BBox {
  if (!line || line.w <= 0 || line.h <= 0) return box;
  const x1 = Math.max(box.x, line.x);
  const y1 = Math.max(box.y, line.y);
  const x2 = Math.min(box.x + box.w, line.x + line.w);
  const y2 = Math.min(box.y + box.h, line.y + line.h);
  const w = x2 - x1;
  const h = y2 - y1;
  if (w <= 0 || h <= 0) return box;
  return { x: x1, y: y1, w, h };
}

/**
 * 将 tesseract Page 转换为 OcrResult（原图坐标）。
 * 逐层提取 blocks → paragraphs → lines → words；若 words 缺失则用行框兜底。
 */
export function buildOcrResult(
  page: TessPage,
  pre: { scale: number; width: number; height: number },
): OcrResult {
  const words: OcrWord[] = [];
  const lines: OcrLine[] = [];

  for (const block of page.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const lineWords = (line.words ?? []).filter((w) => (w.text ?? '').trim() !== '');
        const lineBox = toOriginalBox(line.bbox, pre);
        const wordIndexes: number[] = [];
        for (const word of lineWords) {
          const text = (word.text ?? '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          wordIndexes.push(words.length);
          words.push({
            text,
            bbox: clampBoxToLine(toOriginalBox(word.bbox, pre), lineBox),
            confidence: Math.round(word.confidence ?? 0),
          });
        }
        const lineText =
          (line.text ?? '').replace(/\s+/g, ' ').trim() ||
          lineWords.map((w) => (w.text ?? '').trim()).join(' ');
        if (!wordIndexes.length && lineText) {
          // words 缺失：用行框作为单个「词」兜底
          wordIndexes.push(words.length);
          words.push({
            text: lineText,
            bbox: lineBox,
            confidence: Math.round(line.confidence ?? 0),
          });
        }
        if (lineText || wordIndexes.length) {
          lines.push({
            text: lineText,
            bbox: lineBox,
            wordIndexes,
            confidence: Math.round(line.confidence ?? 0),
          });
        }
      }
    }
  }

  // 极端兜底：blocks 为空但整页有文本（例如兼容输出被关闭）→ 整图单框
  if (!words.length) {
    const rawText = (page.text ?? '').trim();
    if (rawText) {
      const lineTexts = rawText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const fullBox: BBox = { x: 0, y: 0, w: pre.width, h: pre.height };
      for (const text of lineTexts) {
        const index = words.length;
        words.push({ text, bbox: fullBox, confidence: Math.round(page.confidence ?? 0) });
        lines.push({ text, bbox: fullBox, wordIndexes: [index], confidence: Math.round(page.confidence ?? 0) });
      }
    }
  }

  const text = (page.text ?? '').trim() || lines.map((l) => l.text).join('\n');
  return {
    text,
    words,
    lines,
    width: pre.width,
    height: pre.height,
    confidence: Math.round(page.confidence ?? 0),
  };
}
