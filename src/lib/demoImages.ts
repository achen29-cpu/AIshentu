/**
 * 演示图片生成：用 Canvas 绘制 5 张 800×800 的电商风格主图。
 * 文字使用大号加粗中文字体、深色字 + 白色卡片 + 充足留白，保证 tesseract 可稳定识别。
 */

const FONT_STACK =
  '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", "Segoe UI", sans-serif';

type ProductKind = 'tee' | 'bottle' | 'gift' | 'fabric' | 'premium';

interface DemoSpec {
  fileName: string;
  headline: string[];
  subline: string;
  badge: string;
  price: string;
  theme: {
    from: string;
    to: string;
    accent: string;
    accentSoft: string;
  };
  product: ProductKind;
}

const DEMO_SPECS: DemoSpec[] = [
  {
    fileName: '演示-01-全网最低价.png',
    headline: ['全网最低价', '错过等一年'],
    subline: '爆款纯棉T恤 限时特惠',
    badge: '新品首发',
    price: '¥59',
    theme: { from: '#fff3e8', to: '#ffd9c2', accent: '#c2410c', accentSoft: '#fde3d3' },
    product: 'tee',
  },
  {
    fileName: '演示-02-根治痘痘.png',
    headline: ['7天根治痘痘', '无效退款'],
    subline: '皮肤科医生推荐 无副作用',
    badge: '热销单品',
    price: '¥128',
    theme: { from: '#eef6ff', to: '#d5e7ff', accent: '#1d4ed8', accentSoft: '#dbe8ff' },
    product: 'bottle',
  },
  {
    fileName: '演示-03-加微信领券.png',
    headline: ['加微信 领取内部优惠', '扫码领取 专属福利'],
    subline: '客服一对一 专属折扣',
    badge: '粉丝福利',
    price: '¥0',
    theme: { from: '#eefbf3', to: '#d2f2df', accent: '#047857', accentSoft: '#d5f2e2' },
    product: 'gift',
  },
  {
    fileName: '演示-04-纯棉T恤.png',
    headline: ['纯棉T恤 舒适透气', '亲肤面料 柔软耐穿'],
    subline: '不起球 不变形 不缩水',
    badge: '基础款',
    price: '¥79',
    theme: { from: '#f4f6f9', to: '#e1e8f0', accent: '#334155', accentSoft: '#e2e8f0' },
    product: 'fabric',
  },
  {
    fileName: '演示-05-顶级面料.png',
    headline: ['顶级面料 100%纯棉', '绝对舒适 国家级品质'],
    subline: '匠心工艺 值得信赖',
    badge: '品质优选',
    price: '¥199',
    theme: { from: '#eef1ff', to: '#d9e1ff', accent: '#3730a3', accentSoft: '#dde3ff' },
    product: 'premium',
  },
];

/** 手绘圆角矩形路径（避免依赖 ctx.roundRect 兼容性） */
function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** 自适应字号：在 maxWidth 内从 startSize 递减，返回最终字号 */
function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  startSize: number,
  minSize: number,
  weight: number,
): number {
  let size = startSize;
  while (size > minSize) {
    ctx.font = `${weight} ${size}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 2;
  }
  return size;
}

function drawProductTile(
  ctx: CanvasRenderingContext2D,
  kind: ProductKind,
  x: number,
  y: number,
  size: number,
  accent: string,
  soft: string,
): void {
  ctx.save();
  roundRectPath(ctx, x, y, size, size, 28);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = soft;
  ctx.stroke();

  const cx = x + size / 2;
  const cy = y + size / 2;

  if (kind === 'tee') {
    // 简化的 T 恤轮廓
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(cx - 46, cy - 40);
    ctx.lineTo(cx - 22, cy - 52);
    ctx.quadraticCurveTo(cx, cy - 34, cx + 22, cy - 52);
    ctx.lineTo(cx + 46, cy - 40);
    ctx.lineTo(cx + 62, cy - 8);
    ctx.lineTo(cx + 40, cy + 4);
    ctx.lineTo(cx + 40, cy + 56);
    ctx.lineTo(cx - 40, cy + 56);
    ctx.lineTo(cx - 40, cy + 4);
    ctx.lineTo(cx - 62, cy - 8);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'bottle') {
    ctx.fillStyle = accent;
    roundRectPath(ctx, cx - 26, cy - 24, 52, 84, 16);
    ctx.fill();
    roundRectPath(ctx, cx - 14, cy - 56, 28, 28, 8);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    roundRectPath(ctx, cx - 18, cy - 2, 36, 34, 8);
    ctx.fill();
  } else if (kind === 'gift') {
    ctx.fillStyle = accent;
    roundRectPath(ctx, cx - 52, cy - 22, 104, 70, 12);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 7, cy - 22, 14, 70);
    ctx.fillRect(cx - 52, cy + 6, 104, 12);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(cx - 16, cy - 30, 12, 0, Math.PI * 2);
    ctx.arc(cx + 16, cy - 30, 12, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'fabric') {
    ctx.fillStyle = soft;
    ctx.beginPath();
    ctx.arc(cx, cy, 54, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 5;
    for (let i = -2; i <= 2; i += 1) {
      ctx.beginPath();
      ctx.moveTo(cx - 48, cy + i * 16);
      ctx.quadraticCurveTo(cx, cy + i * 16 + 10, cx + 48, cy + i * 16);
      ctx.stroke();
    }
  } else {
    // premium：菱形徽章
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 54);
    ctx.lineTo(cx + 48, cy);
    ctx.lineTo(cx, cy + 54);
    ctx.lineTo(cx - 48, cy);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawDemoScene(ctx: CanvasRenderingContext2D, spec: DemoSpec): void {
  const W = 800;
  const H = 800;

  // 背景渐变
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, spec.theme.from);
  bg.addColorStop(1, spec.theme.to);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // 低对比装饰圆
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(700, 110, 150, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(90, 720, 110, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 徽标胶囊
  ctx.font = `700 24px ${FONT_STACK}`;
  const badgeWidth = Math.round(ctx.measureText(spec.badge).width) + 44;
  roundRectPath(ctx, 48, 74, badgeWidth, 46, 23);
  ctx.fillStyle = spec.theme.accent;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.badge, 70, 98);

  // 白色文案卡片（高对比，利于 OCR）
  const cardX = 44;
  const cardY = 146;
  const cardW = W - 88;
  const cardH = 392;
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 10;
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 30);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  // 卡片内主文案：自动适配字号
  const maxTextWidth = cardW - 92;
  const sizes = spec.headline.map((line) => fitFontSize(ctx, line, maxTextWidth, 78, 44, 800));
  const lineHeights = sizes.map((size) => Math.round(size * 1.3));
  const totalHeight = lineHeights.reduce((sum, h) => sum + h, 0);
  let cursorY = cardY + (cardH - totalHeight) / 2;
  spec.headline.forEach((line, index) => {
    const size = sizes[index];
    const lineHeight = lineHeights[index];
    ctx.font = `800 ${size}px ${FONT_STACK}`;
    ctx.fillStyle = '#141d26';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(line, cardX + 46, cursorY + lineHeight / 2);
    cursorY += lineHeight;
  });

  // 副文案
  const subSize = fitFontSize(ctx, spec.subline, W - 120, 36, 24, 600);
  ctx.font = `600 ${subSize}px ${FONT_STACK}`;
  ctx.fillStyle = spec.theme.accent;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.subline, 52, 606);

  // 左下角产品图块
  drawProductTile(ctx, spec.product, 52, 648, 128, spec.theme.accent, spec.theme.accentSoft);

  // 右下角价格胶囊
  ctx.font = `800 52px ${FONT_STACK}`;
  const priceTextWidth = ctx.measureText(spec.price).width;
  const pillW = Math.max(190, Math.round(priceTextWidth) + 80);
  const pillX = W - 52 - pillW;
  roundRectPath(ctx, pillX, 664, pillW, 96, 48);
  ctx.fillStyle = spec.theme.accent;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.price, pillX + pillW / 2, 714);
}

function canvasToFile(canvas: HTMLCanvasElement, fileName: string): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('演示图片生成失败'));
        return;
      }
      resolve(new File([blob], fileName, { type: 'image/png' }));
    }, 'image/png');
  });
}

/** 生成 5 张演示图片（PNG File 对象，可直接进入审核队列） */
export async function generateDemoImages(): Promise<File[]> {
  const files: File[] = [];
  for (const spec of DEMO_SPECS) {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D，无法生成演示图片');
    drawDemoScene(ctx, spec);
    files.push(await canvasToFile(canvas, spec.fileName));
  }
  return files;
}

/** 演示图片说明（用于空状态提示） */
export const DEMO_IMAGE_HINT = '5 张 800×800 示例主图：4 张含违规文案，1 张合规，用于零素材体验与验收。';
