import { describe, expect, it } from 'vitest';
import {
  OCR_BOOT_TIMEOUT_MS,
  OCR_BOOT_TIMEOUT_MESSAGE,
  OCR_MODEL_LOAD_FAILED_MESSAGE,
  OCR_RECOGNIZE_TIMEOUT_MS,
  OCR_RECOGNIZE_TIMEOUT_MESSAGE,
  OcrCancelledError,
  isOcrCancelledError,
  mapOcrError,
} from '../ocrErrors';

describe('OCR 超时常量', () => {
  it('初始化 30s、识别 90s，提示文案为中文且含秒数', () => {
    expect(OCR_BOOT_TIMEOUT_MS).toBe(30_000);
    expect(OCR_RECOGNIZE_TIMEOUT_MS).toBe(90_000);
    expect(OCR_BOOT_TIMEOUT_MESSAGE).toContain('30 秒');
    expect(OCR_BOOT_TIMEOUT_MESSAGE).toContain('OCR 引擎初始化超时');
    expect(OCR_RECOGNIZE_TIMEOUT_MESSAGE).toContain('90 秒');
    expect(OCR_RECOGNIZE_TIMEOUT_MESSAGE).toContain('OCR 识别超时');
  });
});

describe('OcrCancelledError', () => {
  it('可被识别为取消错误', () => {
    const error = new OcrCancelledError();
    expect(error.name).toBe('OcrCancelledError');
    expect(error.message).toBe('已取消');
    expect(isOcrCancelledError(error)).toBe(true);
    expect(isOcrCancelledError(new Error('已取消'))).toBe(false);
    expect(isOcrCancelledError('已取消')).toBe(false);
  });

  it('mapOcrError 原样返回取消错误', () => {
    const error = new OcrCancelledError();
    const mapped = mapOcrError(error, 'boot');
    expect(mapped).toBe(error);
    expect(isOcrCancelledError(mapped)).toBe(true);
  });
});

describe('mapOcrError 中文化', () => {
  it('网络 / 资源加载类错误映射为中文提示', () => {
    const cases = [
      new Error('Failed to fetch'),
      new Error('TypeError: Failed to fetch'),
      new TypeError('NetworkError when attempting to fetch resource.'),
      new Error('Load failed'),
      'NetworkError: network request failed',
      new Error('Error in body stream'),
    ];
    for (const raw of cases) {
      expect(mapOcrError(raw, 'boot').message).toBe(OCR_MODEL_LOAD_FAILED_MESSAGE);
      expect(mapOcrError(raw, 'recognize').message).toBe(OCR_MODEL_LOAD_FAILED_MESSAGE);
    }
    expect(OCR_MODEL_LOAD_FAILED_MESSAGE).toBe('OCR 模型加载失败，请检查本地资源或刷新重试');
  });

  it('超时提示原样返回（已是中文）', () => {
    expect(mapOcrError(new Error(OCR_BOOT_TIMEOUT_MESSAGE), 'boot').message).toBe(OCR_BOOT_TIMEOUT_MESSAGE);
    expect(mapOcrError(new Error(OCR_RECOGNIZE_TIMEOUT_MESSAGE), 'recognize').message).toBe(
      OCR_RECOGNIZE_TIMEOUT_MESSAGE,
    );
  });

  it('其他错误保留原文；空错误给出兜底文案', () => {
    expect(mapOcrError(new Error('识别引擎内部异常'), 'recognize').message).toBe('识别引擎内部异常');
    expect(mapOcrError('', 'recognize').message).toBe('OCR 识别失败：未知错误');
    expect(mapOcrError('', 'boot').message).toBe(OCR_MODEL_LOAD_FAILED_MESSAGE);
    expect(mapOcrError(null, 'recognize').message).toBe('OCR 识别失败：未知错误');
  });
});
