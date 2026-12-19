/** 审核报告导出：CSV（总览 / 命中明细）、XLSX（多工作表）、JSON */
import * as XLSX from 'xlsx';
import type { AiAssistResult, ExportKind, ImageItem, MatchHit, Rule } from './types';
import { downloadBlob, formatDateTime, timestampTag, toCsvText, truncate } from './utils';
import {
  AI_CONCLUSION_LABEL,
  AI_RISK_LEVEL_LABEL,
  AI_RISK_TYPE_LABEL,
  aiOverallLevelLabel,
  computeReviewSummary,
  finalConclusion,
  FINAL_LABEL,
  highestSeverity,
  hitDisplaySeverity,
  incompleteAudit,
  hitCertaintyLabel,
  hitIsDefinite,
  hitModeLabel,
  HUMAN_REVIEW_LABEL,
  STATUS_LABEL,
  summarizeHitTerms,
} from './audit';
import { BUILTIN_LIBRARY_LABEL, MODE_LABEL, SEVERITY_LABEL, SOURCE_LABEL } from './rules';

export interface ExportMeta {
  /** 导出时间（本地时间字符串） */
  exportedAt: string;
  ruleTotal: number;
  ruleEnabled: number;
}

/** 生成导出元信息 */
export function createExportMeta(rules: Rule[]): ExportMeta {
  return {
    exportedAt: formatDateTime(new Date()),
    ruleTotal: rules.length,
    ruleEnabled: rules.filter((rule) => rule.enabled).length,
  };
}

/** 总览「AI 转写文本」列的字符上限（超出截断并加 …） */
export const OVERVIEW_TRANSCRIPT_MAX_CHARS = 2000;

export const OVERVIEW_HEADERS = [
  '序号',
  '文件名',
  '机器结论',
  '人工复核',
  '最终结论',
  '命中数',
  '最高级别',
  '命中词摘要',
  '尺寸(px)',
  '文件大小(KB)',
  '审核耗时(ms)',
  '命中明细',
  'AI 转写文本',
  '错误信息',
  '导出时间',
  '规则库(启用/总数)',
  'AI 审核',
];

export const HIT_HEADERS = [
  '图片序号',
  '文件名',
  '最终结论',
  '命中序号',
  '规则词/话术',
  '类别',
  '严重级别',
  '匹配方式',
  '确定/疑似',
  '低置信度',
  '相似度',
  '命中原文',
  '转写上下文',
  'x',
  'y',
  '宽',
  '高',
  '相对x%',
  '相对y%',
  '相对宽%',
  '相对高%',
  '关联规则',
  '词平均置信度',
  '导出时间',
  '命中来源',
  'AI 判定理由',
  'AI 风险等级',
  'AI 改写建议',
];

/** 命中来源展示文案（v17 起只有两种取值，位置均由 AI 估算） */
function originLabel(hit: MatchHit): string {
  if (hit.origin === 'ai-direct') return 'AI 直接识别（位置为 AI 估算）';
  return 'AI 转写（位置为 AI 估算）';
}

/** 总览「AI 转写文本」列的值：quotes[].text 以 ` / ` 连接，超长截断加 … */
function transcriptText(ai: AiAssistResult | undefined): string {
  const quotes = ai?.quotes ?? [];
  if (!quotes.length) return '';
  return truncate(quotes.map((quote) => quote.text).join(' / '), OVERVIEW_TRANSCRIPT_MAX_CHARS);
}

/**
 * 总览「AI 审核」列的值：
 * `红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）` / `合规（…）` / `有风险（…）`；
 * 失败 / 未执行 / 进行中 / 已取消沿用原文案。
 */
function aiSummary(ai: AiAssistResult | undefined): string {
  if (!ai) return '';
  if (ai.status === 'running') return '进行中';
  if (ai.status === 'error') return `失败：${truncate(ai.error ?? '未知错误', 120)}`;
  if (ai.status === 'skipped') return `未执行：${ai.reason ?? '未配置 API Key'}`;
  if (ai.status !== 'ok') return '已取消';
  const findings = ai.findings ?? [];
  const gray = findings.filter((finding) => finding.riskLevel === 'gray').length;
  const direct = findings.length - gray;
  const conclusion = ai.overall?.conclusion ?? 'compliant';
  const label = incompleteAudit(ai) && conclusion === 'compliant' ? '识别不完整，待复核' : AI_CONCLUSION_LABEL[conclusion] ?? '合规';
  const parts = [`直接识别 ${direct} 处`];
  if (gray > 0) parts.push(`灰度 ${gray} 项`);
  parts.push(`转写 ${(ai.quotes ?? []).length} 行`);
  return `${label}（${parts.join(' · ')}）`;
}

function pct(value: number, total: number): string {
  if (!total) return '0.0';
  return ((value / total) * 100).toFixed(1);
}

function hitBrief(hit: MatchHit): string {
  let prefix = '';
  if (hit.origin === 'ai-direct') prefix = '[AI直接识别] ';
  else if (hit.origin === 'ai') prefix = '[AI转写] ';
  return `${prefix}#${hit.id.replace('hit-', '')} ${hit.term}［${SEVERITY_LABEL[hitDisplaySeverity(hit)]}/${hitModeLabel(hit)}/${hitCertaintyLabel(hit)}］“${hit.matchedText}” @(${hit.bbox.x},${hit.bbox.y},${hit.bbox.w},${hit.bbox.h})`;
}

/** 总览表（每张图片一行） */
export function buildOverviewRows(items: ImageItem[], meta: ExportMeta): unknown[][] {
  const rows: unknown[][] = [OVERVIEW_HEADERS];
  items.forEach((item, index) => {
    const top = highestSeverity(item.matches);
    rows.push([
      index + 1,
      item.name,
      STATUS_LABEL[item.status],
      HUMAN_REVIEW_LABEL[item.humanReview],
      FINAL_LABEL[finalConclusion(item)],
      item.matches.length,
      top ? SEVERITY_LABEL[top] : '',
      summarizeHitTerms(item.matches, 6),
      `${item.width}×${item.height}`,
      (item.size / 1024).toFixed(1),
      item.ai?.ms ?? '',
      item.matches.map(hitBrief).join(' | '),
      transcriptText(item.ai),
      item.error ?? '',
      meta.exportedAt,
      `${meta.ruleEnabled}/${meta.ruleTotal}`,
      aiSummary(item.ai),
    ]);
  });
  return rows;
}

/** 命中明细表（每条命中一行） */
export function buildHitRows(items: ImageItem[], meta: ExportMeta): unknown[][] {
  const rows: unknown[][] = [HIT_HEADERS];
  items.forEach((item, index) => {
    const finalLabel = FINAL_LABEL[finalConclusion(item)];
    item.matches.forEach((hit, hitIndex) => {
      rows.push([
        index + 1,
        item.name,
        finalLabel,
        hitIndex + 1,
        hit.term,
        hit.category,
        SEVERITY_LABEL[hitDisplaySeverity(hit)],
        hitModeLabel(hit),
        hitCertaintyLabel(hit),
        hit.lowConfidence ? '是' : '否',
        hit.similarity.toFixed(2),
        hit.matchedText,
        hit.context,
        hit.bbox.x,
        hit.bbox.y,
        hit.bbox.w,
        hit.bbox.h,
        pct(hit.bbox.x, item.width),
        pct(hit.bbox.y, item.height),
        pct(hit.bbox.w, item.width),
        pct(hit.bbox.h, item.height),
        hit.rules.map((r) => `${r.term}（${SEVERITY_LABEL[r.severity]}）`).join('；'),
        hit.avgConfidence ?? '',
        meta.exportedAt,
        originLabel(hit),
        hit.aiReason ?? '',
        hit.aiRiskLevel ? AI_RISK_LEVEL_LABEL[hit.aiRiskLevel] : '',
        hit.aiSuggestion ?? '',
      ]);
    });
  });
  return rows;
}

/** 规则库表（10 列：「豁免短语」位于「别名/变体」之后，多条用 ` | ` 连接，空则为空字符串） */
export function buildRuleRows(rules: Rule[]): unknown[][] {
  const rows: unknown[][] = [
    [
      '规则ID',
      '违禁词/话术',
      '类别',
      '严重级别',
      '匹配方式',
      '别名/变体',
      '豁免短语',
      '说明',
      '启用',
      '来源',
    ],
  ];
  for (const rule of rules) {
    rows.push([
      rule.id,
      rule.term,
      rule.category,
      SEVERITY_LABEL[rule.severity],
      MODE_LABEL[rule.mode],
      rule.aliases.join(' | '),
      (rule.exceptions ?? []).join(' | '),
      rule.description,
      rule.enabled ? '是' : '否',
      SOURCE_LABEL[rule.source],
    ]);
  }
  return rows;
}

/** 「AI 审核意见」sheet 表头（18 列） */
export const AI_OPINION_HEADERS = [
  '图片序号',
  '文件名',
  'AI 结论',
  '结论等级',
  '结论说明',
  '页面表述',
  '问题定性',
  '风险类型',
  '风险等级',
  '依据或原因',
  '改写建议',
  '待核事项',
  '规则ID',
  '置信度',
  'x',
  'y',
  '宽',
  '高',
];

/**
 * 「AI 审核意见」sheet（仅列有 AI 结果的图片；灰度项也列出）。
 * - 有 findings 的图片：每条 finding 一行（overall 字段在每行重复，便于筛选/透视）；
 * - 没有 findings 但 AI 成功（如「合规」）：输出一行 overall，finding 字段留空。
 */
export function buildAiOpinionRows(items: ImageItem[]): unknown[][] {
  const rows: unknown[][] = [AI_OPINION_HEADERS];
  items.forEach((item, index) => {
    const ai = item.ai;
    if (!ai || ai.status !== 'ok') return;
    const overall = ai.overall;
    const conclusionLabel = incompleteAudit(ai) && overall?.conclusion === 'compliant' ? '识别不完整，待复核' : overall ? AI_CONCLUSION_LABEL[overall.conclusion] : '';
    const levelLabel = overall ? aiOverallLevelLabel(overall.level) : '';
    const summary = incompleteAudit(ai) && overall?.conclusion === 'compliant' ? '请人工核对原图，或重新审核' : overall?.summary ?? '';
    const findings = ai.findings ?? [];
    if (!findings.length) {
      rows.push([index + 1, item.name, conclusionLabel, levelLabel, summary, '', '', '', '', '', '', '', '', '', '', '', '', '']);
      return;
    }
    for (const finding of findings) {
      rows.push([
        index + 1,
        item.name,
        conclusionLabel,
        levelLabel,
        summary,
        finding.quote,
        finding.issue,
        AI_RISK_TYPE_LABEL[finding.riskType],
        AI_RISK_LEVEL_LABEL[finding.riskLevel],
        finding.reason,
        finding.suggestion,
        finding.pending.join(' | '),
        finding.ruleIds.join(' | '),
        finding.confidence,
        finding.bbox.x,
        finding.bbox.y,
        finding.bbox.w,
        finding.bbox.h,
      ]);
    }
  });
  return rows;
}

/** 完整 JSON 报告对象 */
export function buildReportJson(items: ImageItem[], rules: Rule[], meta: ExportMeta): Record<string, unknown> {
  return {
    tool: 'AdCheck · 电商合规核查工具',
    version: '1.0.0',
    /** JSON 报告 schema 版本：2 = v17（移除 v16 的本地 OCR 字段与 AI 触发原因字段） */
    schemaVersion: 2,
    exportedAt: meta.exportedAt,
    ruleLibrary: {
      library: BUILTIN_LIBRARY_LABEL,
      total: meta.ruleTotal,
      enabled: meta.ruleEnabled,
      rules: rules.map((rule) => ({
        id: rule.id,
        term: rule.term,
        aliases: rule.aliases,
        exceptions: rule.exceptions ?? [],
        category: rule.category,
        severity: rule.severity,
        mode: rule.mode,
        description: rule.description,
        enabled: rule.enabled,
        source: rule.source,
      })),
    },
    summary: computeReviewSummary(items),
    items: items.map((item, index) => ({
      index: index + 1,
      name: item.name,
      size: item.size,
      width: item.width,
      height: item.height,
      status: item.status,
      statusLabel: STATUS_LABEL[item.status],
      error: item.error ?? null,
      humanReview: item.humanReview,
      humanReviewLabel: HUMAN_REVIEW_LABEL[item.humanReview],
      finalConclusion: finalConclusion(item),
      finalConclusionLabel: FINAL_LABEL[finalConclusion(item)],
      ai: item.ai
        ? {
            status: item.ai.status,
            model: item.ai.model ?? null,
            ms: item.ai.ms ?? null,
            readable: item.ai.readable ?? null,
            note: item.ai.note ?? '',
            quotes: (item.ai.quotes ?? []).map((quote) => ({
              text: quote.text,
              bbox: quote.bbox,
              confidence: quote.confidence,
              stylized: quote.stylized,
            })),
            overall: item.ai.overall
              ? {
                  conclusion: item.ai.overall.conclusion,
                  conclusionLabel: AI_CONCLUSION_LABEL[item.ai.overall.conclusion],
                  level: item.ai.overall.level,
                  levelLabel: aiOverallLevelLabel(item.ai.overall.level),
                  summary: item.ai.overall.summary,
                }
              : null,
            findings: (item.ai.findings ?? []).map((finding) => ({
              quote: finding.quote,
              issue: finding.issue,
              riskLevel: finding.riskLevel,
              riskLevelLabel: AI_RISK_LEVEL_LABEL[finding.riskLevel],
              riskType: finding.riskType,
              riskTypeLabel: AI_RISK_TYPE_LABEL[finding.riskType],
              ruleIds: finding.ruleIds,
              bbox: finding.bbox,
              confidence: finding.confidence,
              reason: finding.reason,
              suggestion: finding.suggestion,
              pending: finding.pending,
            })),
            pending: item.ai.pending ?? [],
            terms: (item.ai.terms ?? []).map((term) => ({ term: term.term, explanation: term.explanation })),
            attempts: item.ai.attempts ?? null,
            truncated: item.ai.truncated === true,
            error: item.ai.error ?? null,
            reason: item.ai.reason ?? null,
            usage: item.ai.usage
              ? {
                  promptTokens: item.ai.usage.promptTokens,
                  completionTokens: item.ai.usage.completionTokens,
                  totalTokens: item.ai.usage.totalTokens,
                }
              : null,
          }
        : null,
      hits: item.matches.map((hit, hitIndex) => ({
        index: hitIndex + 1,
        ruleId: hit.ruleId,
        ruleIds: hit.ruleIds,
        origin: hit.origin ?? 'ai',
        originLabel: originLabel(hit),
        term: hit.term,
        category: hit.category,
        severity: hitDisplaySeverity(hit),
        severityLabel: SEVERITY_LABEL[hitDisplaySeverity(hit)],
        mode: hit.mode,
        modeLabel: hitModeLabel(hit),
        certainty: hit.certainty,
        certaintyLabel: hitCertaintyLabel(hit),
        definite: hitIsDefinite(hit),
        lowConfidence: hit.lowConfidence,
        similarity: hit.similarity,
        matchedText: hit.matchedText,
        normalizedText: hit.normalizedText,
        context: hit.context,
        bbox: hit.bbox,
        bboxPercent: {
          x: Number(pct(hit.bbox.x, item.width)),
          y: Number(pct(hit.bbox.y, item.height)),
          w: Number(pct(hit.bbox.w, item.width)),
          h: Number(pct(hit.bbox.h, item.height)),
        },
        avgConfidence: hit.avgConfidence,
        relatedRules: hit.rules,
        aiReason: hit.aiReason ?? null,
        aiRiskLevel: hit.aiRiskLevel ?? null,
        aiRiskLevelLabel: hit.aiRiskLevel ? AI_RISK_LEVEL_LABEL[hit.aiRiskLevel] : null,
        aiRiskType: hit.aiRiskType ?? null,
        aiRiskTypeLabel: hit.aiRiskType ? AI_RISK_TYPE_LABEL[hit.aiRiskType] : null,
        aiIssue: hit.aiIssue ?? null,
        aiSuggestion: hit.aiSuggestion ?? null,
        aiPending: hit.aiPending ?? [],
      })),
    })),
  };
}

/** 导出 CSV 总览（UTF-8 BOM 防 Excel 乱码） */
export function exportCsvOverview(items: ImageItem[], meta: ExportMeta): void {
  const csv = `\uFEFF${toCsvText(buildOverviewRows(items, meta))}\r\n`;
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `图审报告-总览-${timestampTag()}.csv`);
}

/** 导出 CSV 命中明细 */
export function exportCsvHits(items: ImageItem[], meta: ExportMeta): void {
  const csv = `\uFEFF${toCsvText(buildHitRows(items, meta))}\r\n`;
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `图审报告-命中明细-${timestampTag()}.csv`);
}

/** 导出 XLSX（审核总览 / 命中明细 / 规则库 / AI 审核意见 / 报告信息） */
export function exportXlsx(items: ImageItem[], rules: Rule[], meta: ExportMeta): void {
  const workbook = XLSX.utils.book_new();

  const overviewSheet = XLSX.utils.aoa_to_sheet(buildOverviewRows(items, meta));
  overviewSheet['!cols'] = [
    { wch: 6 },
    { wch: 30 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 8 },
    { wch: 9 },
    { wch: 30 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 60 },
    { wch: 50 },
    { wch: 30 },
    { wch: 20 },
    { wch: 14 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(workbook, overviewSheet, '审核总览');

  const hitSheet = XLSX.utils.aoa_to_sheet(buildHitRows(items, meta));
  hitSheet['!cols'] = [
    { wch: 8 },
    { wch: 26 },
    { wch: 10 },
    { wch: 8 },
    { wch: 18 },
    { wch: 12 },
    { wch: 8 },
    { wch: 10 },
    { wch: 14 },
    { wch: 9 },
    { wch: 8 },
    { wch: 24 },
    { wch: 40 },
    { wch: 8 },
    { wch: 8 },
    { wch: 8 },
    { wch: 8 },
    { wch: 9 },
    { wch: 9 },
    { wch: 9 },
    { wch: 9 },
    { wch: 30 },
    { wch: 14 },
    { wch: 20 },
    { wch: 24 },
    { wch: 36 },
    { wch: 12 },
    { wch: 36 },
  ];
  XLSX.utils.book_append_sheet(workbook, hitSheet, '命中明细');

  const ruleSheet = XLSX.utils.aoa_to_sheet(buildRuleRows(rules));
  ruleSheet['!cols'] = [
    { wch: 16 },
    { wch: 28 },
    { wch: 12 },
    { wch: 9 },
    { wch: 11 },
    { wch: 26 },
    { wch: 34 },
    { wch: 44 },
    { wch: 6 },
    { wch: 8 },
  ];
  XLSX.utils.book_append_sheet(workbook, ruleSheet, '规则库');

  const opinionSheet = XLSX.utils.aoa_to_sheet(buildAiOpinionRows(items));
  opinionSheet['!cols'] = [
    { wch: 8 },
    { wch: 26 },
    { wch: 12 },
    { wch: 10 },
    { wch: 40 },
    { wch: 34 },
    { wch: 16 },
    { wch: 16 },
    { wch: 10 },
    { wch: 46 },
    { wch: 40 },
    { wch: 30 },
    { wch: 18 },
    { wch: 8 },
    { wch: 8 },
    { wch: 8 },
    { wch: 8 },
    { wch: 8 },
  ];
  XLSX.utils.book_append_sheet(workbook, opinionSheet, 'AI 审核意见');

  const summary = computeReviewSummary(items);
  const infoSheet = XLSX.utils.aoa_to_sheet([
    ['项目', '值'],
    ['工具', 'AdCheck · 电商合规核查工具'],
    ['导出时间', meta.exportedAt],
    ['规则库（启用/总数）', `${meta.ruleEnabled}/${meta.ruleTotal}`],
    ['图片总数', summary.total],
    ['违规（机器）', summary.violation],
    ['疑似（机器）', summary.suspected],
    ['通过（机器）', summary.passed],
    ['审核失败', summary.failed],
    ['待复核', summary.unreviewed],
    ['人工确认违规', summary.confirmed],
    ['人工标记误报', summary.falsePositive],
    ['最终违规', summary.finalViolation],
    ['命中总数', summary.totalHits],
    ['AI 审核图片数', summary.aiAssisted],
    ['AI 审核失败', summary.aiFailed],
    ['AI 审核命中', summary.aiHits],
    ['AI 直接识别命中', summary.aiDirectHits],
    ['AI 灰度提醒', summary.aiGrayFindings],
    ['AI 输入 tokens', summary.aiPromptTokens],
    ['AI 输出 tokens', summary.aiCompletionTokens],
    ['AI 累计 tokens', summary.aiTotalTokens],
    [
      '说明',
      '人工复核结论优先于机器判定。AI 为唯一审核引擎：AI 判定风险等级为红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过；灰度提醒只提醒、不生成命中、不影响状态；转写文本经本地规则引擎复核，低置信度（< 55）命中按疑似处理。AI 结论可能存在误判与漏判，请人工复核确认。',
    ],
  ]);
  infoSheet['!cols'] = [{ wch: 24 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(workbook, infoSheet, '报告信息');

  const output = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const blob = new Blob([output], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  downloadBlob(blob, `图审报告-${timestampTag()}.xlsx`);
}

/** 导出 JSON 完整报告 */
export function exportJson(items: ImageItem[], rules: Rule[], meta: ExportMeta): void {
  const json = JSON.stringify(buildReportJson(items, rules, meta), null, 2);
  downloadBlob(new Blob([json], { type: 'application/json;charset=utf-8' }), `图审报告-${timestampTag()}.json`);
}

/** 按导出类型分发 */
export function runExport(kind: ExportKind, items: ImageItem[], rules: Rule[]): void {
  const meta = createExportMeta(rules);
  if (kind === 'csv-overview') exportCsvOverview(items, meta);
  else if (kind === 'csv-hits') exportCsvHits(items, meta);
  else if (kind === 'xlsx') exportXlsx(items, rules, meta);
  else exportJson(items, rules, meta);
}
