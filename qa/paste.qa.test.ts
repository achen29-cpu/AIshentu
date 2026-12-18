/**
 * QA 独立验证：粘贴上传纯函数（v14 新契约）
 *
 * 被测实现：src/lib/files.ts（工程师 2026-12-18 版本）
 *   - extractClipboardImageFiles(clipboardData) → File[]
 *   - renamePastedImageFile(file, index, now?) → File
 *   - formatPasteStamp(date?) → 'MMDD-HHmmss'
 *   - extensionForMime(mime) → 扩展名（未知回退 'png'）
 *   - readClipboardImages() → Promise<File[]>（navigator.clipboard.read，异常一律 []）
 *
 * 覆盖：
 * - extractClipboardImageFiles：items / files 回退 / 去重 / 非图过滤 / 空 / 异常 / 0 字节
 * - renamePastedImageFile：通用名（image / image.png / blob / paste）重命名、保留有意义原名、
 *   无扩展名按 MIME 补、索引 +1、字节与 MIME 保留、File 构造失败兜底
 * - formatPasteStamp：MMDD-HHmmss 补零
 * - extensionForMime：常见图片 MIME → 扩展名、未知回退
 * - readClipboardImages：mock navigator.clipboard.read 成功 / 仅文本 / 空 / 无权限 / 不支持 / 多图 / getType 抛错
 *
 * 说明：粘贴纯函数落点模块由工程师决定（files.ts / clipboard.ts / paste.ts 等），
 * 这里用 import.meta.glob 在运行期合并候选模块的导出，避免因模块路径不同而整文件无法加载。
 *
 * 运行：npx vitest run --config qa/vitest.qa.config.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';

const pasteModules = import.meta.glob([
  '../src/lib/clipboard.ts',
  '../src/lib/paste.ts',
  '../src/lib/clipboardPaste.ts',
  '../src/lib/pasteFiles.ts',
  '../src/lib/files.ts',
]);

let mod: Record<string, any> = {};

beforeAll(async () => {
  const merged: Record<string, any> = {};
  for (const key of Object.keys(pasteModules)) {
    try {
      const loaded = (await pasteModules[key]()) as Record<string, any>;
      for (const [name, value] of Object.entries(loaded)) merged[name] = value;
    } catch {
      /* 单个候选模块加载失败不影响其余候选 */
    }
  }
  mod = merged;
});

function fn(name: string): (...args: any[]) => any {
  const target = mod[name];
  if (typeof target !== 'function') {
    throw new Error(`[QA] 未找到粘贴相关导出：${name}（已加载模块导出：${Object.keys(mod).slice(0, 40).join(', ')}）`);
  }
  return target as (...args: any[]) => any;
}

/* --------------------------------- 夹具 ---------------------------------- */

const STAMP_DATE = new Date(2026, 11, 18, 9, 45, 12); // 2026-12-18 09:45:12 → 1218-094512
const STAMP = '1218-094512';

function fileOf(name: string, type = 'image/png', bytes = 8): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

interface ClipItem {
  kind?: string;
  type?: string;
  getAsFile: () => File | null;
}

function clipItem(file: File | null, type = 'image/png', opts: { kind?: string; throwOnGet?: boolean } = {}): ClipItem {
  return {
    kind: opts.kind ?? 'file',
    type,
    getAsFile: () => {
      if (opts.throwOnGet) throw new Error('getAsFile boom');
      return file;
    },
  };
}

function fakeClipboard(opts: { items?: any[]; files?: File[] }): any {
  return { items: opts.items ?? [], files: opts.files ?? [] };
}

/* ========================= 1. 导出存在性（契约入口） ====================== */

describe('QA · 粘贴纯函数导出存在性', () => {
  it('候选模块导出 5 个粘贴相关函数（extractClipboardImageFiles / renamePastedImageFile / formatPasteStamp / extensionForMime / readClipboardImages）', () => {
    for (const name of [
      'extractClipboardImageFiles',
      'renamePastedImageFile',
      'formatPasteStamp',
      'extensionForMime',
      'readClipboardImages',
    ]) {
      expect(typeof mod[name], `缺少导出 ${name}`).toBe('function');
    }
  });
});

/* ====================== 2. extractClipboardImageFiles ===================== */

describe('QA · extractClipboardImageFiles', () => {
  const extract = (...args: any[]): File[] => fn('extractClipboardImageFiles')(...args);

  it('items 中 image/png 的 file 项 → 提取为 File', () => {
    const file = fileOf('clip.png');
    const out = extract(fakeClipboard({ items: [clipItem(file)] }));
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('clip.png');
    expect(out[0].type).toBe('image/png');
  });

  it('items 混合：仅取 kind=file 且 type 以 image/ 开头的项（文本 / 非图被过滤）', () => {
    const img = fileOf('a.png');
    const out = extract(
      fakeClipboard({
        items: [
          { kind: 'string', type: 'text/plain', getAsFile: () => null },
          clipItem(img, 'image/png'),
          clipItem(fileOf('doc.pdf', 'application/pdf'), 'application/pdf'),
        ],
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('a.png');
  });

  it('items 为空时回退读取 files（过滤非图片）', () => {
    const out = extract(
      fakeClipboard({
        items: [],
        files: [fileOf('one.jpg', 'image/jpeg'), fileOf('note.txt', 'text/plain'), fileOf('two.webp', 'image/webp')],
      }),
    );
    expect(out.map((f) => f.name)).toEqual(['one.jpg', 'two.webp']);
  });

  it('同一 File 同时出现在 items 与 files 中 → 去重为 1 个', () => {
    const file = fileOf('dup.png');
    const out = extract(fakeClipboard({ items: [clipItem(file)], files: [file] }));
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('dup.png');
  });

  it('items 内重复的同一文件（name|size|type 相同）→ 去重为 1 个', () => {
    const file = fileOf('dup.png');
    const out = extract(fakeClipboard({ items: [clipItem(file), clipItem(file)] }));
    expect(out).toHaveLength(1);
  });

  it('不同图片文件（名字不同）全部保留，顺序稳定', () => {
    const files = [fileOf('a.png'), fileOf('b.png'), fileOf('c.png')];
    const out = extract(fakeClipboard({ items: files.map((f) => clipItem(f)) }));
    expect(out.map((f) => f.name)).toEqual(['a.png', 'b.png', 'c.png']);
  });

  it('getAsFile 返回 null 的项被跳过', () => {
    const out = extract(fakeClipboard({ items: [clipItem(null), clipItem(fileOf('ok.png'))] }));
    expect(out.map((f) => f.name)).toEqual(['ok.png']);
  });

  it('getAsFile 抛异常时跳过该项且不抛出，其余项照常提取', () => {
    const out = extract(
      fakeClipboard({
        items: [clipItem(fileOf('bad.png'), 'image/png', { throwOnGet: true }), clipItem(fileOf('good.png'))],
      }),
    );
    expect(out.map((f) => f.name)).toEqual(['good.png']);
  });

  it('空剪贴板（null / undefined / {} / 空 items+files）→ []', () => {
    expect(extract(null)).toEqual([]);
    expect(extract(undefined)).toEqual([]);
    expect(extract({})).toEqual([]);
    expect(extract(fakeClipboard({ items: [], files: [] }))).toEqual([]);
  });

  it('files 中含 0 字节图片仍保留（校验交给 validateImageFile，不在粘贴提取阶段丢弃）', () => {
    const empty = new File([], 'empty.png', { type: 'image/png' });
    const out = extract(fakeClipboard({ items: [], files: [empty] }));
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('empty.png');
  });

  it('items 为 undefined 但 files 有图片 → 仍能提取', () => {
    const out = extract({ files: [fileOf('only-files.png')] });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('only-files.png');
  });

  it('items 里 type 为空但文件名扩展名受支持（.png）→ 仍尝试 getAsFile 提取', () => {
    const out = extract(fakeClipboard({ items: [clipItem(fileOf('typed-empty.png', ''), '')] }));
    expect(out.map((f) => f.name)).toEqual(['typed-empty.png']);
  });
});

/* ======================= 3. renamePastedImageFile ======================== */
/* 签名：renamePastedImageFile(file, index, now?) —— index 从 0 开始，输出 -${index + 1} */

describe('QA · renamePastedImageFile', () => {
  const rename = (...args: any[]): File => fn('renamePastedImageFile')(...args);

  it('通用名 image.png（index=0）→ 粘贴图片-1218-094512-1.png', () => {
    const out = rename(fileOf('image.png'), 0, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-1.png`);
    expect(out.type).toBe('image/png');
  });

  it('通用名 image.jpeg（index=1）→ 粘贴图片-<stamp>-2.jpg（MIME 归一为 jpg）', () => {
    const out = rename(fileOf('image.jpeg', 'image/jpeg'), 1, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-2.jpg`);
  });

  it('通用名 image（无扩展名）→ 按 MIME 补扩展名并重命名', () => {
    const out = rename(fileOf('image', 'image/png'), 0, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-1.png`);
  });

  it('通用名 blob（无扩展名，jpeg MIME）→ 重命名并补 .jpg', () => {
    const out = rename(fileOf('blob', 'image/jpeg'), 2, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-3.jpg`);
  });

  it('通用名 paste（无扩展名）→ 重命名', () => {
    const out = rename(fileOf('paste', 'image/webp'), 0, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-1.webp`);
  });

  it('有意义原名（商品主图-01.png）保持原样，返回同一 File 实例', () => {
    const src = fileOf('商品主图-01.png');
    const out = rename(src, 0, STAMP_DATE);
    expect(out.name).toBe('商品主图-01.png');
    expect(out).toBe(src);
  });

  it('空文件名按 MIME 补扩展名并重命名', () => {
    const out = rename(fileOf('', 'image/webp'), 3, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-4.webp`);
  });

  it('索引为 11 时输出 -12（index 从 0 开始）', () => {
    const out = rename(fileOf('image.png'), 11, STAMP_DATE);
    expect(out.name).toBe(`粘贴图片-${STAMP}-12.png`);
  });

  it('重命名后的 File 保留字节内容与 MIME', async () => {
    const src = new File([new Uint8Array([1, 2, 3, 4])], 'image.png', { type: 'image/png' });
    const out = rename(src, 0, STAMP_DATE);
    expect(out.size).toBe(4);
    expect(out.type).toBe('image/png');
    const bytes = new Uint8Array(await out.arrayBuffer());
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
  });

  it('File 构造失败时不抛出，返回原文件（兜底）', () => {
    const src = fileOf('image.png');
    const OriginalFile = (globalThis as any).File;
    (globalThis as any).File = function BrokenFile(): never {
      throw new Error('File constructor unavailable');
    };
    let out: any;
    try {
      out = rename(src, 0, STAMP_DATE);
    } finally {
      (globalThis as any).File = OriginalFile;
    }
    expect(out).toBeTruthy();
    expect(out.name).toBe('image.png');
  });

  it('未传 now（使用当前时间）时不抛出，格式匹配 粘贴图片-\\d{4}-\\d{6}-1\\.png', () => {
    const out = rename(fileOf('image.png'), 0);
    expect(out.name).toMatch(/^粘贴图片-\d{4}-\d{6}-1\.png$/);
  });
});

/* ========================= 4. formatPasteStamp / mime ==================== */

describe('QA · formatPasteStamp', () => {
  const stamp = (...args: any[]): string => fn('formatPasteStamp')(...args);

  it('格式为 MMDD-HHmmss（月日-时分秒）', () => {
    expect(stamp(new Date(2026, 11, 18, 9, 45, 12))).toBe('1218-094512');
  });

  it('月/日/时/分/秒不足两位补零', () => {
    expect(stamp(new Date(2026, 0, 5, 3, 4, 6))).toBe('0105-030406');
  });

  it('不传参时使用当前时间，格式匹配 /^\\d{4}-\\d{6}$/', () => {
    expect(stamp()).toMatch(/^\d{4}-\d{6}$/);
  });
});

describe('QA · extensionForMime', () => {
  const ext = (...args: any[]): string => fn('extensionForMime')(...args);

  it('常见图片 MIME → 扩展名（png / webp / gif / bmp）', () => {
    expect(ext('image/png')).toBe('png');
    expect(ext('image/webp')).toBe('webp');
    expect(ext('image/gif')).toBe('gif');
    expect(ext('image/bmp')).toBe('bmp');
  });

  it('image/jpeg / image/jpg → jpg（或 jpeg）', () => {
    expect(ext('image/jpeg')).toMatch(/^jpe?g$/);
    expect(ext('image/jpg')).toMatch(/^jpe?g$/);
  });

  it('大小写与空白容错（IMAGE/PNG）', () => {
    expect(ext('  IMAGE/PNG ')).toBe('png');
  });

  it('未知 / 空 MIME 回退为 png（不抛出）', () => {
    expect(ext('application/octet-stream')).toBe('png');
    expect(ext('')).toBe('png');
  });
});

/* =========================== 5. readClipboardImages ====================== */

describe('QA · readClipboardImages（mock navigator.clipboard.read）', () => {
  const read = (): Promise<File[]> => fn('readClipboardImages')();

  function installNavigator(clipboard: any): () => void {
    const g: any = globalThis as any;
    const had = Object.prototype.hasOwnProperty.call(g, 'navigator');
    const prev = g.navigator;
    Object.defineProperty(g, 'navigator', { value: { clipboard }, configurable: true, writable: true });
    return () => {
      if (had) Object.defineProperty(g, 'navigator', { value: prev, configurable: true, writable: true });
      else delete g.navigator;
    };
  }

  function mockClipboardItem(types: string[], blobs: Record<string, Blob | null>): any {
    return {
      types,
      getType: async (type: string) => blobs[type] ?? null,
    };
  }

  it('剪贴板有 image/png → 返回 1 个图片 File（带粘贴命名）', async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const restore = installNavigator({
      read: async () => [mockClipboardItem(['image/png'], { 'image/png': blob })],
    });
    try {
      const files = await read();
      expect(files).toHaveLength(1);
      expect(files[0].type).toBe('image/png');
      expect(files[0].name).toMatch(/^粘贴图片-\d{4}-\d{6}-1\.png$/);
      expect(files[0].size).toBe(4);
    } finally {
      restore();
    }
  });

  it('剪贴板只有文本（无 image/* 类型）→ []', async () => {
    const restore = installNavigator({
      read: async () => [mockClipboardItem(['text/plain'], { 'text/plain': new Blob(['hello'], { type: 'text/plain' }) })],
    });
    try {
      expect(await read()).toEqual([]);
    } finally {
      restore();
    }
  });

  it('剪贴板为空数组 → []', async () => {
    const restore = installNavigator({ read: async () => [] });
    try {
      expect(await read()).toEqual([]);
    } finally {
      restore();
    }
  });

  it('无权限（read 抛 NotAllowedError）→ []（不抛出）', async () => {
    const restore = installNavigator({
      read: async () => {
        const err = new Error('Read permission denied');
        err.name = 'NotAllowedError';
        throw err;
      },
    });
    try {
      expect(await read()).toEqual([]);
    } finally {
      restore();
    }
  });

  it('navigator.clipboard 不存在 / read 不是函数 → []', async () => {
    let restore = installNavigator(undefined);
    try {
      expect(await read()).toEqual([]);
    } finally {
      restore();
    }
    restore = installNavigator({});
    try {
      expect(await read()).toEqual([]);
    } finally {
      restore();
    }
  });

  it('多个剪贴板项含图片 → 全部返回且序号递增', async () => {
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const jpg = new Blob([new Uint8Array([4, 5, 6])], { type: 'image/jpeg' });
    const restore = installNavigator({
      read: async () => [
        mockClipboardItem(['image/png'], { 'image/png': png }),
        mockClipboardItem(['image/jpeg'], { 'image/jpeg': jpg }),
      ],
    });
    try {
      const files = await read();
      expect(files).toHaveLength(2);
      expect(files.map((f) => f.type)).toEqual(['image/png', 'image/jpeg']);
      expect(files[0].name).toMatch(/-1\.png$/);
      expect(files[1].name).toMatch(/-2\.jpg$/);
    } finally {
      restore();
    }
  });

  it('getType 返回 null 的条目被跳过（不计入序号）', async () => {
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const restore = installNavigator({
      read: async () => [mockClipboardItem(['image/png'], { 'image/png': null }), mockClipboardItem(['image/png'], { 'image/png': png })],
    });
    try {
      const files = await read();
      expect(files).toHaveLength(1);
      expect(files[0].name).toMatch(/-1\.png$/);
    } finally {
      restore();
    }
  });

  it('getType 抛异常时整体兜底返回 []（契约：任何异常不抛出）', async () => {
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const restore = installNavigator({
      read: async () => [
        { types: ['image/png'], getType: async () => { throw new Error('getType boom'); } },
        mockClipboardItem(['image/png'], { 'image/png': png }),
      ],
    });
    try {
      await expect(read()).resolves.toEqual([]);
    } finally {
      restore();
    }
  });
});
