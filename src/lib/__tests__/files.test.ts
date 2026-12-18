import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACCEPTED_EXTENSIONS,
  ACCEPTED_MIME,
  MAX_FILE_SIZE,
  extensionForMime,
  extractClipboardImageFiles,
  formatPasteStamp,
  getExtension,
  isSupportedImage,
  readClipboardImages,
  renamePastedImageFile,
  validateImageFile,
} from '../files';

/** 固定时间：2026-12-17 17:48:41（本地时间）→ 时间戳 1217-174841 */
const FIXED_DATE = new Date(2026, 11, 17, 17, 48, 41);
const FIXED_STAMP = '1217-174841';

function makeFile(name: string, type: string, size = 3): File {
  return new File([new Uint8Array(size)], name, { type });
}

/** 鸭子类型的 clipboardData（node 环境没有 DataTransfer / ClipboardEvent） */
function makeClipboardData(input: {
  items?: Array<{ kind: string; type: string; file?: File | null }>;
  files?: File[];
}): DataTransfer {
  const items = (input.items ?? []).map((entry) => ({
    kind: entry.kind,
    type: entry.type,
    getAsFile: (): File | null => entry.file ?? null,
  }));
  return { items, files: input.files ?? [] } as unknown as DataTransfer;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ------------------------------ 基础校验（回归） --------------------------- */

describe('图片文件基础校验', () => {
  it('扩展名 / MIME 白名单与 20MB 上限常量', () => {
    expect(ACCEPTED_EXTENSIONS).toEqual(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif']);
    expect(ACCEPTED_MIME).toEqual(['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/gif']);
    expect(MAX_FILE_SIZE).toBe(20 * 1024 * 1024);
    expect(getExtension('A.PNG')).toBe('png');
    expect(getExtension('noext')).toBe('');
    expect(getExtension('a.b.jpeg')).toBe('jpeg');
  });

  it('isSupportedImage：扩展名或 MIME 任一命中即通过；validateImageFile 给出明确原因', () => {
    expect(isSupportedImage(makeFile('a.png', ''))).toBe(true);
    expect(isSupportedImage(makeFile('a.bin', 'image/webp'))).toBe(true);
    expect(isSupportedImage(makeFile('a.txt', 'text/plain'))).toBe(false);

    expect(validateImageFile(makeFile('a.png', 'image/png'))).toBeNull();
    expect(validateImageFile(makeFile('a.txt', 'text/plain'))).toBe(
      '不支持的格式（txt），仅支持 JPG / JPEG / PNG / WEBP / BMP / GIF',
    );
    expect(validateImageFile(makeFile('empty.png', 'image/png', 0))).toBe('文件为空（0 字节）');
    const huge = { name: 'huge.png', type: 'image/png', size: MAX_FILE_SIZE + 1 } as File;
    expect(validateImageFile(huge)).toContain('文件过大');
    expect(validateImageFile(huge)).toContain('超过 20 MB 上限');
  });
});

/* ------------------------------- 粘贴上传辅助 ------------------------------ */

describe('extensionForMime', () => {
  it('常见图片 MIME → 扩展名；未知 / 空回退 png', () => {
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('image/jpg')).toBe('jpg');
    expect(extensionForMime('image/pjpeg')).toBe('jpg');
    expect(extensionForMime('IMAGE/PNG')).toBe('png');
    expect(extensionForMime('  image/webp  ')).toBe('webp');
    expect(extensionForMime('image/gif')).toBe('gif');
    expect(extensionForMime('image/bmp')).toBe('bmp');
    expect(extensionForMime('image/x-ms-bmp')).toBe('bmp');
    expect(extensionForMime('application/pdf')).toBe('png');
    expect(extensionForMime('')).toBe('png');
    expect(extensionForMime(undefined as unknown as string)).toBe('png');
  });
});

describe('formatPasteStamp', () => {
  it('输出本地时间 MMDD-HHmmss（补零）', () => {
    expect(formatPasteStamp(FIXED_DATE)).toBe(FIXED_STAMP);
    expect(formatPasteStamp(new Date(2026, 0, 5, 9, 7, 3))).toBe('0105-090703');
    expect(formatPasteStamp(new Date(2026, 11, 31, 23, 59, 59))).toBe('1231-235959');
    // 缺省用当前时间：格式恒定
    expect(formatPasteStamp()).toMatch(/^\d{4}-\d{6}$/);
  });
});

describe('extractClipboardImageFiles', () => {
  it('null / undefined / 空对象 → 空数组', () => {
    expect(extractClipboardImageFiles(null)).toEqual([]);
    expect(extractClipboardImageFiles(undefined)).toEqual([]);
    expect(extractClipboardImageFiles({} as DataTransfer)).toEqual([]);
  });

  it('优先从 items 取 kind=file 且 image/* 的条目；跳过文本项、非图片项与 null', () => {
    const png = makeFile('image.png', 'image/png');
    const jpg = makeFile('photo.jpg', 'image/jpeg');
    const textFile = makeFile('a.txt', 'text/plain');
    const data = makeClipboardData({
      items: [
        { kind: 'string', type: 'text/plain' },
        { kind: 'file', type: 'image/png', file: png },
        { kind: 'file', type: 'text/plain', file: textFile },
        { kind: 'file', type: 'image/jpeg', file: jpg },
        { kind: 'file', type: 'image/webp', file: null },
      ],
      files: [makeFile('fallback.png', 'image/png')],
    });
    const files = extractClipboardImageFiles(data);
    expect(files.map((file) => file.name)).toEqual(['image.png', 'photo.jpg']);
    // items 已取到图片时不回退 files
    expect(files.some((file) => file.name === 'fallback.png')).toBe(false);
  });

  it('items 没取到图片时回退 clipboardData.files，并过滤非图片', () => {
    const png = makeFile('from-files.png', 'image/png');
    const txt = makeFile('note.txt', 'text/plain');
    const data = makeClipboardData({ items: [{ kind: 'string', type: 'text/plain' }], files: [txt, png] });
    expect(extractClipboardImageFiles(data).map((file) => file.name)).toEqual(['from-files.png']);

    const onlyFiles = makeClipboardData({ files: [png] });
    expect(extractClipboardImageFiles(onlyFiles).map((file) => file.name)).toEqual(['from-files.png']);
  });

  it('按 name|size|type 去重；type 为空但扩展名受支持的条目也接受', () => {
    const png = makeFile('image.png', 'image/png');
    const sameAgain = makeFile('image.png', 'image/png');
    const noType = makeFile('screenshot.png', '');
    const data = makeClipboardData({
      items: [
        { kind: 'file', type: 'image/png', file: png },
        { kind: 'file', type: 'image/png', file: sameAgain },
        { kind: 'file', type: '', file: noType },
        { kind: 'file', type: 'image/png', file: makeFile('other.png', 'image/png', 10) },
      ],
    });
    const files = extractClipboardImageFiles(data);
    expect(files.map((file) => file.name)).toEqual(['image.png', 'screenshot.png', 'other.png']);
  });

  it('getAsFile 抛异常时忽略该条目，不整体失败', () => {
    const ok = makeFile('ok.png', 'image/png');
    const data = {
      items: [
        {
          kind: 'file',
          type: 'image/png',
          getAsFile: (): File => {
            throw new Error('boom');
          },
        },
        { kind: 'file', type: 'image/png', getAsFile: (): File => ok },
      ],
      files: [],
    } as unknown as DataTransfer;
    expect(extractClipboardImageFiles(data).map((file) => file.name)).toEqual(['ok.png']);
  });
});

describe('renamePastedImageFile', () => {
  it('通用名（image / image.png / blob / paste）或无扩展名 → 粘贴图片-MMDD-HHmmss-N.ext', () => {
    const cases: Array<{ file: File; expected: string }> = [
      { file: makeFile('image.png', 'image/png'), expected: `粘贴图片-${FIXED_STAMP}-1.png` },
      { file: makeFile('image', 'image/jpeg'), expected: `粘贴图片-${FIXED_STAMP}-1.jpg` },
      { file: makeFile('blob', 'image/webp'), expected: `粘贴图片-${FIXED_STAMP}-1.webp` },
      { file: makeFile('paste', 'image/gif'), expected: `粘贴图片-${FIXED_STAMP}-1.gif` },
      { file: makeFile('screenshot', 'image/png'), expected: `粘贴图片-${FIXED_STAMP}-1.png` },
      { file: makeFile('', 'image/png'), expected: `粘贴图片-${FIXED_STAMP}-1.png` },
      { file: makeFile('IMAGE.PNG', 'image/png'), expected: `粘贴图片-${FIXED_STAMP}-1.png` },
    ];
    for (const item of cases) {
      const renamed = renamePastedImageFile(item.file, 0, FIXED_DATE);
      expect(renamed.name).toBe(item.expected);
      expect(renamed.size).toBe(item.file.size);
      expect(renamed.type).toBe(item.file.type || 'image/png');
    }
  });

  it('index 从 0 起 → 文件名序号为 index+1（同一批粘贴不重名）', () => {
    const file = makeFile('image.png', 'image/png');
    expect(renamePastedImageFile(file, 0, FIXED_DATE).name).toBe(`粘贴图片-${FIXED_STAMP}-1.png`);
    expect(renamePastedImageFile(file, 1, FIXED_DATE).name).toBe(`粘贴图片-${FIXED_STAMP}-2.png`);
    expect(renamePastedImageFile(file, 9, FIXED_DATE).name).toBe(`粘贴图片-${FIXED_STAMP}-10.png`);
  });

  it('具名图片文件保留原名与原对象（用户主动复制的文件不被改名）', () => {
    const named = makeFile('product-main.jpg', 'image/jpeg');
    expect(renamePastedImageFile(named, 0, FIXED_DATE)).toBe(named);
    const chinese = makeFile('主图-01.png', 'image/png');
    expect(renamePastedImageFile(chinese, 0, FIXED_DATE)).toBe(chinese);
  });

  it('扩展名缺省时按 MIME 推断（type 为空才用原扩展名 / png）', () => {
    const noExtNoType = makeFile('blob', '');
    expect(renamePastedImageFile(noExtNoType, 0, FIXED_DATE).name).toBe(`粘贴图片-${FIXED_STAMP}-1.png`);
    const noExtWebp = makeFile('blob', 'image/webp');
    expect(renamePastedImageFile(noExtWebp, 0, FIXED_DATE).name).toBe(`粘贴图片-${FIXED_STAMP}-1.webp`);
  });
});

describe('readClipboardImages（异步剪贴板 API，注入 navigator 桩）', () => {
  it('逐项读取 image/* blob 并命名为 粘贴图片-MMDD-HHmmss-N.ext', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        read: async (): Promise<unknown[]> => [
          {
            types: ['text/plain', 'image/png'],
            getType: async (type: string): Promise<Blob> => new Blob([new Uint8Array(4)], { type }),
          },
          {
            types: ['image/jpeg'],
            getType: async (type: string): Promise<Blob> => new Blob([new Uint8Array(2)], { type }),
          },
          { types: ['text/plain'], getType: async (): Promise<Blob> => new Blob(['x'], { type: 'text/plain' }) },
          { getType: async (): Promise<Blob> => new Blob(['x'], { type: 'image/png' }) },
        ],
      },
    });
    const files = await readClipboardImages();
    expect(files).toHaveLength(2);
    expect(files[0].name).toMatch(/^粘贴图片-\d{4}-\d{6}-1\.png$/);
    expect(files[0].type).toBe('image/png');
    expect(files[0].size).toBe(4);
    expect(files[1].name).toMatch(/^粘贴图片-\d{4}-\d{6}-2\.jpg$/);
    expect(files[1].type).toBe('image/jpeg');
    expect(files[1].size).toBe(2);
  });

  it('剪贴板不支持 / 未授权 / 读取抛错 → 返回空数组，不抛出', async () => {
    vi.stubGlobal('navigator', {});
    await expect(readClipboardImages()).resolves.toEqual([]);

    vi.stubGlobal('navigator', { clipboard: {} });
    await expect(readClipboardImages()).resolves.toEqual([]);

    vi.stubGlobal('navigator', {
      clipboard: {
        read: async (): Promise<unknown[]> => {
          throw new Error('NotAllowedError');
        },
      },
    });
    await expect(readClipboardImages()).resolves.toEqual([]);

    vi.stubGlobal('navigator', {
      clipboard: {
        read: async (): Promise<unknown[]> => [{ types: ['text/plain'], getType: async () => new Blob(['x']) }],
      },
    });
    await expect(readClipboardImages()).resolves.toEqual([]);
  });

  it('getType 返回空值时跳过该类型', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        read: async (): Promise<unknown[]> => [
          { types: ['image/png'], getType: async (): Promise<Blob | null> => null },
        ],
      },
    });
    await expect(readClipboardImages()).resolves.toEqual([]);
  });
});
