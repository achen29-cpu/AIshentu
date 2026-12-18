/**
 * QA 独立测试夹具生成器（不依赖工程师任何脚本）：
 *   node qa/make-fixtures.mjs
 * 产物：qa/fixtures/*
 *  - rules-upload.xlsx       中文表头「违禁词/类别/严重级别/说明」，含命中演示图4的词 + * 通配话术
 *  - rules-upload.txt        「词|类别|级别|说明」+ 正则规则 + 注释行
 *  - rules-upload-errors.csv 含正常行 / 缺词行 / 非法正则行 / 空行
 *  - empty.png（0 字节）、broken.png（损坏图片）、note.txt（非图片）、valid.png（合法空白 PNG）、large.png（>20MB）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

const OUT = path.resolve('qa/fixtures');
fs.mkdirSync(OUT, { recursive: true });

/* ------------------------------- XLSX 规则文档 ------------------------------ */
// 表头严格使用需求指定的中文表头；* 话术不写匹配方式列，由词面自动推断为 phrase
const xlsxRows = [
  ['违禁词', '类别', '严重级别', '说明'],
  ['纯棉T恤', 'QA自定义-服饰', '高', 'QA 夹具：命中演示图4「纯棉T恤 舒适透气」'],
  ['纯棉*舒适', 'QA自定义-服饰', '中', 'QA 夹具：* 通配话术，命中「纯棉T恤 舒适透气」'],
];
const wb = XLSX.utils.book_new();
const ws = XLSX.utils.aoa_to_sheet(xlsxRows);
ws['!cols'] = [{ wch: 20 }, { wch: 18 }, { wch: 10 }, { wch: 44 }];
XLSX.utils.book_append_sheet(wb, ws, '规则');
fs.writeFileSync(path.join(OUT, 'rules-upload.xlsx'), XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }));

/* ------------------------------- TXT 规则文档 ------------------------------- */
const txt = [
  '# QA 独立夹具：词|类别|级别|说明',
  '亲肤面料|QA自定义-面料|中|命中演示图4副文案「亲肤面料 柔软耐穿」',
  '/不[起变]球/|QA自定义-正则|高|正则命中演示图4「不起球 不变形 不缩水」',
  '',
].join('\n');
fs.writeFileSync(path.join(OUT, 'rules-upload.txt'), `\uFEFF${txt}`, 'utf-8');

/* ------------------------------ 含错误行 CSV -------------------------------- */
const csv = [
  '违禁词,类别,严重级别,匹配方式,说明',
  'QA正常词,QA自定义,高,词,正常行应可导入',
  ',QA自定义,高,词,缺少违禁词应报错',
  '/[unclosed,QA自定义,高,正则,非法正则应报错',
  '',
  '"QA带引号,逗号词",QA自定义,中,词,"说明里也有,逗号与""引号"""',
  '',
].join('\r\n');
fs.writeFileSync(path.join(OUT, 'rules-upload-errors.csv'), `\uFEFF${csv}`, 'utf-8');

/* --------------------------- V1.2 豁免短语夹具 ----------------------------- */
// 7 列模板（第 7 列「豁免短语」）；覆盖：多条豁免用 | 分隔、整句覆盖命中区间、无豁免规则作为阳性对照。
// 选词对齐演示图 OCR 实际文本（演示-03 实测 OCR 全文：「加 微 信 领取 内 部 优惠 / 扫 码 领取 专属 福利 …」），
// 便于在真实浏览器里验证豁免生效：
//   - 加微信（豁免「加微信领取」）→ 演示-03 的「加微信领取…」应不报
//   - 内部优惠（无豁免）→ 演示-03 仍报（阳性对照，证明规则确实导入并生效）
const excHeader = ['违禁词/话术', '类别', '严重级别', '匹配方式', '别名/变体', '说明', '豁免短语'];
const excRows = [
  excHeader,
  ['官方*', '绝对承诺', '高', '话术通配', '', 'QA豁免夹具：官方推荐/官方认证报，官方正品/官方店铺不报', '官方正品|官方店铺'],
  ['加微信', '诱导交易', '高', '精确词', '', 'QA豁免夹具：整句「加微信领取」豁免，演示-03 不应报', '加微信领取'],
  ['内部优惠', '诱导交易', '中', '精确词', '', 'QA豁免夹具：无豁免的阳性对照，演示-03 仍应报', ''],
];
const csvCell = (c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
const excCsv = `${excRows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
fs.writeFileSync(path.join(OUT, 'rules-exceptions.csv'), `\uFEFF${excCsv}`, 'utf-8');
const wb2 = XLSX.utils.book_new();
const ws2 = XLSX.utils.aoa_to_sheet(excRows);
ws2['!cols'] = [{ wch: 18 }, { wch: 16 }, { wch: 8 }, { wch: 12 }, { wch: 12 }, { wch: 42 }, { wch: 28 }];
XLSX.utils.book_append_sheet(wb2, ws2, '规则');
fs.writeFileSync(path.join(OUT, 'rules-exceptions.xlsx'), XLSX.write(wb2, { bookType: 'xlsx', type: 'buffer' }));

/* -------------------------------- 图片夹具 --------------------------------- */
// 最小 PNG 编码器（zlib + CRC32），自行生成合法 PNG，不借用任何外部图片
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makePng(width, height, pixelFn) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelFn(x, y);
      const p = rowStart + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
      raw[p + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// 合法但无文字的浅色 PNG：用于验证「正常图片不被异常文件阻断」，OCR 结果应为通过
const validPng = makePng(600, 300, (x, y) => {
  const inBand = y > 110 && y < 190 && x > 60 && x < 540;
  return inBand ? [226, 232, 240, 255] : [255, 255, 255, 255];
});
fs.writeFileSync(path.join(OUT, 'valid.png'), validPng);

// 空文件 / 损坏图片 / 非图片文本 / 超大文件
fs.writeFileSync(path.join(OUT, 'empty.png'), Buffer.alloc(0));
fs.writeFileSync(
  path.join(OUT, 'broken.png'),
  Buffer.from('this is definitely not a png file \x00\x01\x02\x03 not-an-image', 'binary'),
);
fs.writeFileSync(path.join(OUT, 'note.txt'), '这是一个非图片的纯文本文件，用于验证格式校验。', 'utf-8');
fs.writeFileSync(path.join(OUT, 'large.png'), Buffer.alloc(21 * 1024 * 1024, 0x41));

const listing = fs.readdirSync(OUT).map((name) => {
  const stat = fs.statSync(path.join(OUT, name));
  return `${name}  ${stat.size} bytes`;
});
console.log('fixtures generated:\n' + listing.join('\n'));
