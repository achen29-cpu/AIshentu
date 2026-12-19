/**
 * v17 导出边界补充测试（QA 独立编写）。
 *
 * 覆盖点：
 * 1. 总览「AI 转写文本」2000 字符截断的精确边界（1999 / 2000 / 2001）；
 * 2. JSON 报告：schemaVersion、无 OCR 字段与 ai.trigger、hits[].origin 缺省兜底、ai 缺失为 null、quotes 完整；
 * 3. 报告信息「说明」逐字一致（架构 §6.6）；
 * 4. 命中明细第 13 / 25 列取值只有两种来源文案；
 * 5. CSV 文本层面的列数（总览 17 / 命中明细 28）。
 */
import { describe, expect, it } from 'vitest';
import {
  HIT_HEADERS,
  OVERVIEW_HEADERS,
  OVERVIEW_TRANSCRIPT_MAX_CHARS,
  buildHitRows,
  buildOverviewRows,
  buildReportJson,
  createExportMeta,
} from '../export';
import { toCsvText } from '../utils';
import type { AiQuote, ImageItem, MatchHit } from '../types';

/** 架构 §6.6 / PRD §12.3 规定的「说明」逐字文案 */
const INFO_NOTE =
  '人工复核结论优先于机器判定。AI 为唯一审核引擎：AI 判定风险等级为红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过；灰度提醒只提醒、不生成命中、不影响状态；转写文本经本地规则引擎复核，低置信度（< 55）命中按疑似处理。AI 结论可能存在误判与漏判，请人工复核确认。';

function makeQuote(text: string, partial: Partial<AiQuote> = {}): AiQuote {
  return {
    text,
    bbox: { x: 10, y: 20, w: 300, h: 40 },
    confidence: 90,
    stylized: false,
    ...partial,
  };
}

function makeItem(partial: Partial<ImageItem>): ImageItem {
  return {
    id: 'img-1',
    name: 'a.png',
    size: 1024,
    type: 'image/png',
    url: 'blob:x',
    width: 800,
    height: 800,
    status: 'passed',
    matches: [],
    humanReview: 'none',
    addedAt: 0,
    ...partial,
  };
}

function makeHit(partial: Partial<MatchHit> = {}): MatchHit {
  return {
    id: 'hit-1',
    ruleId: 'r1',
    ruleIds: ['r1'],
    rules: [],
    term: '限时特惠',
    category: '促销合规',
    severity: 'medium',
    mode: 'word',
    certainty: 'exact',
    similarity: 1,
    matchedText: '限时特惠',
    normalizedText: '限时特惠',
    context: '限时特惠 最后一天',
    start: 0,
    end: 4,
    bbox: { x: 10, y: 20, w: 100, h: 30 },
    wordIndexes: [0],
    avgConfidence: 90,
    lowConfidence: false,
    origin: 'ai',
    ...partial,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. 「AI 转写文本」列截断边界                                                  */
/* -------------------------------------------------------------------------- */

describe('总览「AI 转写文本」列：2000 字符截断边界', () => {
  function transcriptCell(text: string): string {
    const item = makeItem({
      ai: { status: 'ok', quotes: [makeQuote(text)], findings: [] },
    });
    const rows = buildOverviewRows([item], createExportMeta([]));
    return String(rows[1][12]);
  }

  it('常量值为 2000', () => {
    expect(OVERVIEW_TRANSCRIPT_MAX_CHARS).toBe(2000);
  });

  it('恰好 2000 字符：原样输出，不加省略号', () => {
    const cell = transcriptCell('夸'.repeat(2000));
    expect(cell).toHaveLength(2000);
    expect(cell.endsWith('…')).toBe(false);
  });

  it('2001 字符：截断到 2000 并以 … 结尾', () => {
    const cell = transcriptCell('夸'.repeat(2001));
    expect(cell).toHaveLength(2000);
    expect(cell.endsWith('…')).toBe(true);
    expect(cell.slice(0, -1)).toBe('夸'.repeat(1999));
  });

  it('多行 quotes 用 ` / ` 连接后统一按 2000 截断（连接符计入长度）', () => {
    const item = makeItem({
      ai: { status: 'ok', quotes: [makeQuote('第一行'), makeQuote('第二行')], findings: [] },
    });
    const rows = buildOverviewRows([item], createExportMeta([]));
    expect(rows[1][12]).toBe('第一行 / 第二行');
  });

  it('无 ai / quotes 为空 → 空字符串（不报错）', () => {
    expect(buildOverviewRows([makeItem({})], createExportMeta([]))[1][12]).toBe('');
    expect(
      buildOverviewRows([makeItem({ ai: { status: 'ok', quotes: [], findings: [] } })], createExportMeta([]))[1][12],
    ).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/* 2. JSON 报告结构                                                             */
/* -------------------------------------------------------------------------- */

describe('JSON 报告：schemaVersion 与字段裁剪', () => {
  const items: ImageItem[] = [
    makeItem({
      id: 'img-1',
      status: 'suspected',
      matches: [makeHit()],
      ai: {
        status: 'ok',
        model: 'deepseek-flash',
        ms: 1200,
        readable: 'clear',
        quotes: [makeQuote('限时特惠 最后一天')],
        overall: { conclusion: 'risky', level: 'medium', summary: '有风险' },
        findings: [],
        attempts: 1,
      },
    }),
    makeItem({ id: 'img-2', status: 'pending' }),
  ];

  it('schemaVersion=2，且不存在任何 OCR 字段与 ai.trigger', () => {
    const report = buildReportJson(items, [], createExportMeta([]));
    expect(report.schemaVersion).toBe(2);
    const serialized = JSON.stringify(report);
    for (const key of ['ocrMs', 'ocrConfidence', 'ocrText', 'ocrWords', 'trigger', 'ocr']) {
      expect(serialized).not.toContain(`"${key}"`);
    }
  });

  it('无 ai 的图片：ai 为 null；有 ai 的图片：quotes 完整保留（text/bbox/confidence/stylized）', () => {
    const report = buildReportJson(items, [], createExportMeta([]));
    const rows = report.items as Array<{
      name: string;
      ai: Record<string, unknown> | null;
      hits: Array<Record<string, unknown>>;
    }>;
    expect(rows[1].ai).toBeNull();
    const ai = rows[0].ai as { quotes: Array<Record<string, unknown>>; ms: number; status: string };
    expect(ai.status).toBe('ok');
    expect(ai.ms).toBe(1200);
    expect(ai.quotes).toHaveLength(1);
    expect(ai.quotes[0]).toEqual({
      text: '限时特惠 最后一天',
      bbox: { x: 10, y: 20, w: 300, h: 40 },
      confidence: 90,
      stylized: false,
    });
  });

  it('hits[].origin 缺省（历史数据）兜底为 ai，originLabel 同步', () => {
    const legacy = makeItem({
      matches: [makeHit({ origin: undefined })],
      status: 'suspected',
    });
    const report = buildReportJson([legacy], [], createExportMeta([]));
    const rows = report.items as Array<{ hits: Array<Record<string, unknown>> }>;
    expect(rows[0].hits[0].origin).toBe('ai');
    expect(rows[0].hits[0].originLabel).toBe('AI 转写（位置为 AI 估算）');
    expect(rows[0].hits[0].certaintyLabel).toBe('确定（AI 转写）');
    // origin 缺省（历史数据）与 hitRiskTier / 导出一致，按 'ai' 兜底：definite 与 origin=ai 输出完全一致
    expect(rows[0].hits[0].definite).toBe(true);
    // origin 显式为 'ai' 时 definite 为 true
    const modern = buildReportJson([makeItem({ matches: [makeHit({ origin: 'ai' })] })], [], createExportMeta([]));
    const modernRows = modern.items as Array<{ hits: Array<Record<string, unknown>> }>;
    expect(modernRows[0].hits[0].definite).toBe(true);
  });

  it('summary 的 aiHits / aiDirectHits / tokens 口径在 JSON 中一致', () => {
    const report = buildReportJson(items, [], createExportMeta([]));
    const summary = report.summary as Record<string, number>;
    expect(summary.aiHits).toBe(1);
    expect(summary.aiDirectHits).toBe(0);
    expect(summary.totalHits).toBe(1);
    expect(summary.aiTotalTokens).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. 命中明细列取值                                                            */
/* -------------------------------------------------------------------------- */

describe('命中明细：列名与来源取值', () => {
  it('第 13 列「转写上下文」取 hit.context；第 25 列「命中来源」只有两种取值', () => {
    expect(HIT_HEADERS[12]).toBe('转写上下文');
    expect(HIT_HEADERS[24]).toBe('命中来源');
    const items = [
      makeItem({
        status: 'violation',
        matches: [
          makeHit({ id: 'hit-1', origin: 'ai' }),
          makeHit({ id: 'hit-2', origin: 'ai-direct', aiRiskLevel: 'redline' }),
          makeHit({ id: 'hit-3', origin: undefined }),
        ],
      }),
    ];
    const rows = buildHitRows(items, createExportMeta([]));
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row).toHaveLength(28);
    expect(rows[1][12]).toBe('限时特惠 最后一天');
    expect(rows[1][24]).toBe('AI 转写（位置为 AI 估算）');
    expect(rows[2][24]).toBe('AI 直接识别（位置为 AI 估算）');
    // origin 缺省同样归为「AI 转写」
    expect(rows[3][24]).toBe('AI 转写（位置为 AI 估算）');
    // 第 9 列「确定/疑似」按新标签
    expect(rows[1][8]).toBe('确定（AI 转写）');
    expect(rows[2][8]).toBe('AI 判定（红线）');
  });
});

/* -------------------------------------------------------------------------- */
/* 4. CSV 文本层面列数                                                          */
/* -------------------------------------------------------------------------- */

describe('CSV 文本层面：总览 17 列 / 命中明细 28 列', () => {
  it('表头行按逗号切分后列数与常量一致', () => {
    expect(OVERVIEW_HEADERS).toHaveLength(17);
    expect(HIT_HEADERS).toHaveLength(28);
    const overviewCsv = toCsvText(buildOverviewRows([makeItem({})], createExportMeta([])));
    const headerLine = overviewCsv.split('\r\n')[0];
    expect(headerLine.split(',')).toHaveLength(17);
    expect(headerLine).toContain('审核耗时(ms)');
    expect(headerLine).toContain('AI 转写文本');
    expect(headerLine).toContain('AI 审核');
    expect(headerLine).not.toContain('OCR');
    const hitCsv = toCsvText(buildHitRows([makeItem({ matches: [makeHit()] })], createExportMeta([])));
    expect(hitCsv.split('\r\n')[0].split(',')).toHaveLength(28);
    expect(hitCsv.split('\r\n')[0]).toContain('转写上下文');
  });
});

/* -------------------------------------------------------------------------- */
/* 5. 报告信息「说明」逐字                                                      */
/* -------------------------------------------------------------------------- */

describe('报告信息「说明」文案（架构 §6.6 逐字）', () => {
  it('exportXlsx 写入的说明与设计文档逐字一致', async () => {
    const XLSX = await import('xlsx');
    const { exportXlsx } = await import('../export');
    const blobs: Blob[] = [];
    const stubbed = {
      URL: {
        createObjectURL: (blob: Blob): string => {
          blobs.push(blob);
          return 'blob:mock';
        },
        revokeObjectURL: (): void => {},
      },
      document: {
        createElement: () => ({ style: {} as Record<string, string>, click: (): void => {} }),
        body: { appendChild: (): void => {}, removeChild: (): void => {} },
      },
      window: { setTimeout: (): number => 0 },
    };
    const original = {
      URL: (globalThis as { URL?: unknown }).URL,
      document: (globalThis as { document?: unknown }).document,
      window: (globalThis as { window?: unknown }).window,
    };
    Object.assign(globalThis, stubbed);
    try {
      const items = [makeItem({ matches: [makeHit()], status: 'suspected' })];
      exportXlsx(items, [], createExportMeta([]));
      const buffer = await blobs[0].arrayBuffer();
      const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
      const info = XLSX.utils.sheet_to_json(workbook.Sheets['报告信息'], {
        header: 1,
        defval: '',
      }) as unknown[][];
      const map = new Map<string, unknown>(info.map((row) => [String(row[0]), row[1]]));
      expect(map.get('说明')).toBe(INFO_NOTE);
      // 行名：审核失败 + AI 审核系列 + 3 行 tokens
      for (const key of [
        '审核失败',
        'AI 审核图片数',
        'AI 审核失败',
        'AI 审核命中',
        'AI 直接识别命中',
        'AI 灰度提醒',
        'AI 输入 tokens',
        'AI 输出 tokens',
        'AI 累计 tokens',
      ]) {
        expect(map.has(key)).toBe(true);
      }
    } finally {
      Object.assign(globalThis, original);
    }
  });
});
