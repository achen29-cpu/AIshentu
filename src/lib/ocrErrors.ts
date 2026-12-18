/**
 * OCR 错误与超时（纯函数、无依赖，方便单测）。
 *
 * - 引擎初始化（加载 core wasm / 语言模型 / 初始化 API）超过 OCR_BOOT_TIMEOUT_MS 视为失败；
 * - 单张识别超过 OCR_RECOGNIZE_TIMEOUT_MS 视为失败并跳过，避免 worker 挂死永久占住批次；
 * - 取消审核抛出 OcrCancelledError，调用方据此回退为待审核而不是「识别失败」；
 * - 网络 / 资源加载类错误统一映射为中文可读提示。
 */

/** worker 初始化超时（毫秒）：加载 core wasm 与中英文语言模型 */
export const OCR_BOOT_TIMEOUT_MS = 30_000;

/** 单张识别超时（毫秒） */
export const OCR_RECOGNIZE_TIMEOUT_MS = 90_000;

/** 模型 / 资源加载失败时的统一中文提示 */
export const OCR_MODEL_LOAD_FAILED_MESSAGE = 'OCR 模型加载失败，请检查本地资源或刷新重试';

/** 引擎初始化超时提示 */
export const OCR_BOOT_TIMEOUT_MESSAGE = `OCR 引擎初始化超时（${Math.round(OCR_BOOT_TIMEOUT_MS / 1000)} 秒），请检查本地 OCR 资源或刷新重试`;

/** 单张识别超时提示 */
export const OCR_RECOGNIZE_TIMEOUT_MESSAGE = `OCR 识别超时（${Math.round(OCR_RECOGNIZE_TIMEOUT_MS / 1000)} 秒），已跳过该图片`;

/** 取消审核时抛出的错误（可识别，不当作识别失败展示） */
export class OcrCancelledError extends Error {
  constructor(message = '已取消') {
    super(message);
    this.name = 'OcrCancelledError';
  }
}

/** 是否为取消错误 */
export function isOcrCancelledError(error: unknown): boolean {
  if (error instanceof OcrCancelledError) return true;
  return error instanceof Error && error.name === 'OcrCancelledError';
}

/** 网络 / 资源加载类底层错误特征（浏览器与 tesseract.js 的各种表述） */
const NETWORK_ERROR_RE =
  /failed to fetch|networkerror|load failed|network request failed|importscripts|error loading|error in body stream|err_[a-z_]+|fetch/i;

/**
 * 把底层 OCR 错误映射为中文可读提示。
 * - 取消错误原样返回；
 * - 超时提示原样返回（已是中文）；
 * - 网络 / 资源加载类错误（Failed to fetch、NetworkError 等）→ 统一中文提示；
 * - 其余保留原始信息。
 * @param error 底层错误（可能是字符串：tesseract.js 的 job reject 会直接抛字符串）
 * @param phase 'boot' 初始化阶段 / 'recognize' 识别阶段
 */
export function mapOcrError(error: unknown, phase: 'boot' | 'recognize' = 'recognize'): Error {
  if (isOcrCancelledError(error)) return error as Error;
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error ?? '');
  const text = raw.trim();
  if (!text) return new Error(phase === 'boot' ? OCR_MODEL_LOAD_FAILED_MESSAGE : 'OCR 识别失败：未知错误');
  if (/超时/.test(text)) return new Error(text);
  if (NETWORK_ERROR_RE.test(text)) return new Error(OCR_MODEL_LOAD_FAILED_MESSAGE);
  return new Error(text);
}
