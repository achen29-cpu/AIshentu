/** 图片文件校验、拖拽（含文件夹）收集、剪贴板粘贴上传辅助 */
import { formatBytes } from './utils';

export const ACCEPTED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] as const;
export const ACCEPTED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/gif'];
export const MAX_FILE_SIZE = 20 * 1024 * 1024;

/** 取小写扩展名 */
export function getExtension(name: string): string {
  const index = (name ?? '').lastIndexOf('.');
  if (index < 0) return '';
  return name.slice(index + 1).toLowerCase();
}

/** 是否支持该图片（扩展名或 MIME 任一命中） */
export function isSupportedImage(file: File): boolean {
  const ext = getExtension(file.name);
  if ((ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) return true;
  return ACCEPTED_MIME.includes((file.type || '').toLowerCase());
}

/**
 * 校验图片文件：通过返回 null，否则返回明确的失败原因。
 * 校验失败的文件仍会进入队列（灰色失败态），不会阻断批次。
 */
export function validateImageFile(file: File): string | null {
  if (!isSupportedImage(file)) {
    const ext = getExtension(file.name) || file.type || '未知类型';
    return `不支持的格式（${ext}），仅支持 JPG / JPEG / PNG / WEBP / BMP / GIF`;
  }
  if (file.size === 0) return '文件为空（0 字节）';
  if (file.size > MAX_FILE_SIZE) {
    return `文件过大（${formatBytes(file.size)}，超过 20 MB 上限）`;
  }
  return null;
}

/** 加载图片元素（读取 naturalWidth / naturalHeight，用于入队校验与坐标换算）；从已删除的 ocr.ts 迁入（历史位置），行为不变 */
export function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = url;
  });
}

/** 递归读取 FileSystemEntry（文件或文件夹） */
async function readEntry(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    try {
      const file = await new Promise<File>((resolve, reject) => {
        (entry as FileSystemFileEntry).file(resolve, reject);
      });
      out.push(file);
    } catch {
      /* 忽略单个不可读文件 */
    }
    return;
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries 每次最多返回 100 条，需要循环读到空
    for (let round = 0; round < 200; round += 1) {
      const batch = await new Promise<FileSystemEntry[]>((resolve) => {
        reader.readEntries(resolve, () => resolve([]));
      });
      if (!batch.length) break;
      for (const child of batch) {
        await readEntry(child, out);
      }
    }
  }
}

/**
 * 从拖拽事件收集文件（支持多文件与文件夹）。
 * 注意：DataTransferItem 只在 drop 事件同步阶段可用，需先同步取 entry。
 */
export async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries: FileSystemEntry[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const withEntry = item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null };
    try {
      const entry = withEntry.webkitGetAsEntry ? withEntry.webkitGetAsEntry() : null;
      if (entry) entries.push(entry);
    } catch {
      /* 忽略 */
    }
  }
  if (!entries.length) {
    return dataTransfer.files ? Array.from(dataTransfer.files) : [];
  }
  const out: File[] = [];
  for (const entry of entries) {
    await readEntry(entry, out);
  }
  return out.length ? out : Array.from(dataTransfer.files ?? []);
}

/* -------------------------------------------------------------------------- */
/* 剪贴板粘贴上传（Ctrl+V）                                                     */
/* -------------------------------------------------------------------------- */

/** MIME → 文件扩展名（用于给粘贴进来的图片命名） */
export function extensionForMime(mime: string): string {
  const value = (mime ?? '').trim().toLowerCase();
  if (value === 'image/jpeg' || value === 'image/jpg' || value === 'image/pjpeg') return 'jpg';
  if (value === 'image/png') return 'png';
  if (value === 'image/webp') return 'webp';
  if (value === 'image/gif') return 'gif';
  if (value === 'image/bmp' || value === 'image/x-ms-bmp') return 'bmp';
  return 'png';
}

/** 本地时间戳 `MMDD-HHmmss`（用于粘贴图片命名，避免同名覆盖） */
export function formatPasteStamp(date: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  return `${month}${day}-${hours}${minutes}${seconds}`;
}

/** 是否是可接受的剪贴板图片（MIME 为 image/*，或扩展名受支持） */
function isClipboardImageFile(file: File): boolean {
  const type = (file.type || '').toLowerCase();
  if (type.startsWith('image/')) return true;
  return (ACCEPTED_EXTENSIONS as readonly string[]).includes(getExtension(file.name));
}

/**
 * 从剪贴板数据中提取图片文件：
 * - 优先遍历 items 中 kind==='file' 的条目取 getAsFile()；
 * - items 没拿到时回退 clipboardData.files；
 * - 过滤 null 与非图片，按 name|size|type 去重。
 */
export function extractClipboardImageFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];
  const out: File[] = [];
  const seen = new Set<string>();
  const push = (file: File | null | undefined): void => {
    if (!file) return;
    if (!isClipboardImageFile(file)) return;
    const key = `${file.name}|${file.size}|${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(file);
  };
  const items = clipboardData.items ? Array.from(clipboardData.items) : [];
  for (const item of items) {
    if (!item || item.kind !== 'file') continue;
    const type = (item.type || '').toLowerCase();
    // 文本项直接跳过；image/* 或其他（如空 type 但扩展名受支持）都尝试取文件
    if (type && !type.startsWith('image/')) continue;
    try {
      push(item.getAsFile());
    } catch {
      /* 单个条目不可读：忽略 */
    }
  }
  if (!out.length && clipboardData.files) {
    for (const file of Array.from(clipboardData.files)) push(file);
  }
  return out;
}

/** 剪贴板 / 浏览器给出的通用文件名（无意义名）：image、image.png、blob、paste */
const GENERIC_PASTE_NAME = /^(image(\.[a-z0-9]+)?|blob|paste)$/i;

/**
 * 重命名粘贴进来的图片：
 * - 通用名（image / image.png / blob / paste）或没有扩展名 → `粘贴图片-${MMDD-HHmmss}-${index+1}.${ext}`；
 * - 其他（用户主动复制的具名图片文件）保留原名。
 */
export function renamePastedImageFile(file: File, index: number, now: Date = new Date()): File {
  const originalName = (file.name ?? '').trim();
  const ext = getExtension(originalName);
  const shouldRename = !originalName || !ext || GENERIC_PASTE_NAME.test(originalName);
  if (!shouldRename) return file;
  const finalExt = file.type ? extensionForMime(file.type) : ext || 'png';
  const name = `粘贴图片-${formatPasteStamp(now)}-${index + 1}.${finalExt}`;
  try {
    return new File([file], name, {
      type: file.type || 'image/png',
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  }
}

/**
 * 通过异步剪贴板 API 读取图片（「粘贴图片」按钮用）：
 * 逐项读取 image/* 的 blob 并命名为 `粘贴图片-${stamp}-${n}.${ext}`；
 * 任何异常 / 不支持（非安全上下文、未授权）一律返回 []，不抛出。
 */
export async function readClipboardImages(): Promise<File[]> {
  try {
    if (typeof navigator === 'undefined') return [];
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.read !== 'function') return [];
    const items = await clipboard.read();
    const stamp = formatPasteStamp();
    const out: File[] = [];
    let index = 0;
    for (const item of items) {
      const types = Array.isArray(item.types) ? item.types : [];
      for (const type of types) {
        if (!type.startsWith('image/')) continue;
        const blob = await item.getType(type);
        if (!blob) continue;
        index += 1;
        const ext = extensionForMime(type);
        out.push(new File([blob], `粘贴图片-${stamp}-${index}.${ext}`, { type: blob.type || type }));
      }
    }
    return out;
  } catch {
    return [];
  }
}
