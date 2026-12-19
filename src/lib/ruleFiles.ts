/**
 * 规则文档解析与 XLSX 模板下载（按需懒加载）：
 * 这里集中了唯一依赖 `xlsx`（体积较大）的逻辑，App 在用户上传规则文件 / 下载 XLSX 模板时才动态 import，
 * 避免 xlsx 被打进首屏主包，显著缩短首次打开耗时。
 */
import * as XLSX from 'xlsx';
import type { ParsedRuleError, ParsedRuleFile, Rule } from './types';
import {
  RULE_TEMPLATE_HEADERS,
  RULE_TEMPLATE_ROWS,
  buildRuleFromCells,
  decodeTextBytes,
  detectDelimiter,
  mapHeaderRow,
  parseDelimited,
} from './rules';
import type { FieldKey } from './rules';
import { downloadBlob } from './utils';

/**
 * 解析规则文档。
 * @param fileName 文件名（用于判断格式）
 * @param data 文件二进制内容（ArrayBuffer）
 * @throws 格式不支持 / 文件为空 / 非法 Excel 时抛出 Error
 */
export function parseRuleFile(fileName: string, data: ArrayBuffer): ParsedRuleFile {
  const lower = (fileName ?? '').toLowerCase();
  const format: ParsedRuleFile['format'] = lower.endsWith('.txt')
    ? 'txt'
    : lower.endsWith('.csv')
      ? 'csv'
      : lower.endsWith('.xlsx') || lower.endsWith('.xls')
        ? 'xlsx'
        : 'unknown';
  if (format === 'unknown') {
    throw new Error('不支持的文件格式，请上传 TXT / CSV / XLSX / XLS 规则文档');
  }
  if (data.byteLength === 0) throw new Error('文件内容为空');

  let rows: string[][] = [];
  let encoding = '';
  if (format === 'xlsx') {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(new Uint8Array(data), { type: 'array' });
    } catch {
      throw new Error('Excel 文件解析失败，请确认文件未损坏');
    }
    if (!workbook.SheetNames.length) throw new Error('Excel 文件中没有工作表');
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' });
    rows = raw.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []));
    encoding = 'xlsx';
  } else {
    const decoded = decodeTextBytes(new Uint8Array(data));
    encoding = decoded.encoding;
    if (format === 'csv') {
      rows = parseDelimited(decoded.text, detectDelimiter(decoded.text));
    } else {
      rows = decoded.text
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('//'))
        .map((line) => {
          if (line.includes('|')) return line.split('|').map((cell) => cell.trim());
          if (line.includes('\t')) return line.split('\t').map((cell) => cell.trim());
          return [line];
        });
    }
  }

  // 去掉全空行，保留原始行号（从 1 开始）
  const indexed: Array<{ rowNo: number; cells: string[] }> = [];
  rows.forEach((cells, index) => {
    const normalizedCells = cells.map((cell) => (cell ?? '').trim());
    if (normalizedCells.some((cell) => cell !== '')) {
      indexed.push({ rowNo: index + 1, cells: normalizedCells });
    }
  });

  const errors: ParsedRuleError[] = [];
  const rules: Rule[] = [];
  if (!indexed.length) {
    return { fileName, format, encoding, totalRows: 0, rules, errors };
  }

  let startIndex = 0;
  let colMap: Partial<Record<FieldKey, number>> | null = null;
  const headerMap = mapHeaderRow(indexed[0].cells);
  if (headerMap) {
    colMap = headerMap;
    startIndex = 1;
  }
  // 无表头时按合理列顺序兜底：词 / 类别 / 级别 / 说明 / 别名 / 匹配方式 / 豁免短语
  const effectiveMap: Partial<Record<FieldKey, number>> = colMap ?? {
    term: 0,
    category: 1,
    severity: 2,
    description: 3,
    aliases: 4,
    mode: 5,
    exceptions: 6,
  };

  if (colMap && colMap.term === undefined) {
    errors.push({ row: indexed[0].rowNo, message: '表头中未找到「违禁词 / 关键词 / 话术」列，无法导入' });
    return { fileName, format, encoding, totalRows: 0, rules, errors };
  }

  for (let i = startIndex; i < indexed.length; i += 1) {
    const { rowNo, cells } = indexed[i];
    const rule = buildRuleFromCells(cells, effectiveMap, rowNo, errors);
    if (rule) rules.push(rule);
  }

  return {
    fileName,
    format,
    encoding,
    totalRows: indexed.length - startIndex,
    rules,
    errors,
  };
}

/** 下载 XLSX 规则模板（按需懒加载 xlsx） */
export function downloadRuleTemplateXlsx(): void {
  const sheet = XLSX.utils.aoa_to_sheet([RULE_TEMPLATE_HEADERS, ...RULE_TEMPLATE_ROWS]);
  sheet['!cols'] = [
    { wch: 26 },
    { wch: 14 },
    { wch: 10 },
    { wch: 12 },
    { wch: 26 },
    { wch: 44 },
    { wch: 36 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, '规则模板');
  const output = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const blob = new Blob([output], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadBlob(blob, '违禁词规则模板.xlsx');
}
