import { useEffect, useMemo, useState } from 'react';
import {
  BookPlus,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  ClipboardCheck,
  Copy,
  LoaderCircle,
  Play,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Sparkles,
  Undo2,
} from 'lucide-react';
import type {
  AiFinding,
  AiTrigger,
  HumanReview,
  ImageItem,
  ImageStatus,
  MatchHit,
  Severity,
} from '../lib/types';
import type { AiSettings } from '../lib/aiSettings';
import { isAiReady } from '../lib/aiSettings';
import {
  AI_CONCLUSION_LABEL,
  AI_RISK_LEVEL_LABEL,
  AI_RISK_TYPE_LABEL,
  aiOverallLevelLabel,
  finalConclusion,
  FINAL_LABEL,
  hitCertaintyLabel,
  hitIsDefinite,
  hitModeLabel,
  HUMAN_REVIEW_LABEL,
  highestSeverity,
  STATUS_LABEL,
} from '../lib/audit';
import { SEVERITY_LABEL } from '../lib/rules';
import { cn, copyToClipboard } from '../lib/utils';

interface DetailPanelProps {
  item: ImageItem | null;
  activeHitId: string | null;
  onSelectHit: (id: string) => void;
  onReview: (review: HumanReview) => void;
  onRetry: () => void;
  onStart: () => void;
  running: boolean;
  /** 当前 AI 兜底配置（用于判断是否已开启 / 已配置 Key） */
  aiSettings: AiSettings;
  /** 打开 AI 设置弹窗 */
  onOpenAi: () => void;
  /** 手动对当前图片执行 AI 识图 */
  onAiReview: () => void;
  /** AI 相关操作是否正忙（批量审核进行中，或手动 AI 识图进行中） */
  aiBusy: boolean;
  /** 把「问题清单」里的一条 AI 发现沉淀为规则（灰度项不提供） */
  onSinkFinding: (finding: AiFinding, index: number) => void;
  /** 把一条 AI 直接识别命中沉淀 / 完善为规则 */
  onSinkHit: (hit: MatchHit) => void;
}

const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

/** AI 可读性标签 */
const AI_READABLE_LABEL: Record<'clear' | 'partial' | 'unreadable', string> = {
  clear: '清晰',
  partial: '部分可读',
  unreadable: '不可读',
};

/** AI 触发原因标签 */
const AI_TRIGGER_LABEL: Record<AiTrigger, string> = {
  'ocr-failed': 'OCR 失败',
  'no-text': '未识别到文字',
  'low-confidence': 'OCR 置信度偏低',
  'fuzzy-only': '仅疑似命中',
  always: '全部图片识图',
  manual: '手动触发',
};

function StatusIcon({ status }: { status: ImageStatus }) {
  if (status === 'violation') return <ShieldAlert size={16} />;
  if (status === 'suspected') return <CircleAlert size={16} />;
  if (status === 'passed') return <CircleCheck size={16} />;
  if (status === 'failed') return <CircleX size={16} />;
  return <LoaderCircle size={16} className={status === 'processing' ? 'spin' : undefined} />;
}

/** 右侧审核结论与命中详情 / OCR 全文 / AI 识图（合规审核意见 + 转写证据） */
export default function DetailPanel({
  item,
  activeHitId,
  onSelectHit,
  onReview,
  onRetry,
  onStart,
  running,
  aiSettings,
  onOpenAi,
  onAiReview,
  aiBusy,
  onSinkFinding,
  onSinkHit,
}: DetailPanelProps) {
  const [tab, setTab] = useState<'hits' | 'ocr' | 'ai'>('hits');
  const [copied, setCopied] = useState(false);

  const itemId = item?.id ?? null;
  useEffect(() => {
    setTab('hits');
    setCopied(false);
  }, [itemId]);

  useEffect(() => {
    if (activeHitId) setTab('hits');
  }, [activeHitId]);

  // 词下标 → 最高级别的命中（用于 OCR 全文高亮）
  const hitByWord = useMemo(() => {
    const map = new Map<number, MatchHit>();
    if (!item) return map;
    for (const hit of item.matches) {
      for (const wi of hit.wordIndexes) {
        const prev = map.get(wi);
        if (!prev || SEVERITY_RANK[hit.severity] > SEVERITY_RANK[prev.severity]) {
          map.set(wi, hit);
        }
      }
    }
    return map;
  }, [item]);

  if (!item) {
    return (
      <aside className="panel detail-panel">
        <div className="detail-placeholder">
          <ClipboardCheck size={24} />
          <div className="detail-placeholder-title">审核结论与命中详情</div>
          <div className="detail-placeholder-text">从左侧队列选择一张图片，查看违规判定、命中原文、位置与 OCR 全文。</div>
        </div>
      </aside>
    );
  }

  const final = finalConclusion(item);
  const topSeverity = highestSeverity(item.matches);
  const definiteCount = item.matches.filter(hitIsDefinite).length;
  const aiHitCount = item.matches.filter((hit) => hit.origin === 'ai' || hit.origin === 'ai-direct').length;
  const reviewable = item.status === 'violation' || item.status === 'suspected' || item.status === 'passed';
  const width = item.width || 0;
  const height = item.height || 0;

  const ai = item.ai;
  const aiReady = isAiReady(aiSettings);
  const aiQuotes = ai?.quotes ?? [];
  const aiFindings = ai?.findings ?? [];
  const aiTerms = ai?.terms ?? [];
  const aiOverall = ai?.status === 'ok' ? ai.overall : undefined;
  const aiRunning = ai?.status === 'running';
  const canRunAi = Boolean(item.url) && item.width > 0 && item.height > 0 && !aiBusy;
  const grayCount = aiFindings.filter((finding) => finding.riskLevel === 'gray').length;
  const directCount = aiFindings.length - grayCount;

  // 待核事项聚合：整图 pending + 各 finding 的 pending（去重）
  const pendingAll: string[] = [];
  for (const text of ai?.pending ?? []) {
    if (text && !pendingAll.includes(text)) pendingAll.push(text);
  }
  for (const finding of aiFindings) {
    for (const text of finding.pending ?? []) {
      if (text && !pendingAll.includes(text)) pendingAll.push(text);
    }
  }

  let verdictText = '';
  if (item.status === 'pending') verdictText = '尚未识别，点击下方按钮开始。';
  else if (item.status === 'processing') verdictText = '正在识别图片文字…';
  else if (item.status === 'failed') verdictText = item.error ?? '识别失败';
  else if (item.status === 'passed') {
    verdictText = `未命中任何违禁词 / 违禁话术${item.ocr ? ` · 页面置信度 ${item.ocr.confidence}` : ''}`;
  } else if (item.status === 'violation') {
    verdictText = `${item.matches.length} 处命中 · 最高级别「${topSeverity ? SEVERITY_LABEL[topSeverity] : '—'}」· 确定 ${definiteCount} 处`;
  } else if (item.matches.length > 0 && aiHitCount === item.matches.length) {
    verdictText = `${item.matches.length} 处 AI 识图疑似命中（含直接识别 / 转写，请人工复核）`;
  } else {
    verdictText = `${item.matches.length} 处疑似命中（容错匹配或低置信度），建议人工复核`;
  }

  const handleCopy = async (): Promise<void> => {
    if (!item.ocr?.text) return;
    const ok = await copyToClipboard(item.ocr.text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const pctOf = (value: number, total: number): string => (total > 0 ? ((value / total) * 100).toFixed(1) : '0.0');
  const ocrBadgeCount = item.ocr ? item.ocr.words.length : ai?.status === 'ok' ? aiQuotes.length : 0;

  return (
    <aside className="panel detail-panel">
      <div className={cn('verdict', `status-${item.status}`)}>
        <div className="verdict-head">
          <span className="verdict-badge">
            <StatusIcon status={item.status} />
            <span>{STATUS_LABEL[item.status]}</span>
          </span>
          <span className="verdict-final">
            最终结论 <b className={cn('final', `final-${final}`)}>{FINAL_LABEL[final]}</b>
          </span>
        </div>
        <div className="verdict-desc">{verdictText}</div>
        {aiOverall && (
          <div className={cn('verdict-ai', `ai-conc-${aiOverall.conclusion}`)}>
            <span className="verdict-ai-label">AI 审核意见：</span>
            <b>{AI_CONCLUSION_LABEL[aiOverall.conclusion]}</b>
            <span>（{aiOverallLevelLabel(aiOverall.level)}）</span>
            {aiOverall.summary && <span className="verdict-ai-summary"> · {aiOverall.summary}</span>}
            <span className="verdict-ai-note">（AI 仅提供疑似线索，不改变机器判定，仍需人工复核）</span>
          </div>
        )}

        {reviewable && (
          <div className="review-actions">
            <button
              type="button"
              className={cn('review-btn confirm', item.humanReview === 'confirmed' && 'active')}
              onClick={() => onReview('confirmed')}
            >
              <ClipboardCheck size={15} />
              <span>{item.humanReview === 'confirmed' ? '已确认违规' : '确认违规'}</span>
            </button>
            <button
              type="button"
              className={cn('review-btn ignore', item.humanReview === 'false_positive' && 'active')}
              onClick={() => onReview('false_positive')}
              disabled={item.status === 'passed'}
              title={item.status === 'passed' ? '机器判定为通过，无需标记误报' : '人工标记为误报，最终结论按通过导出'}
            >
              <CircleX size={15} />
              <span>{item.humanReview === 'false_positive' ? '已标记误报' : '标记误报'}</span>
            </button>
          </div>
        )}

        {item.humanReview !== 'none' && (
          <div className="verdict-review-line">
            <span className={cn('review-state', item.humanReview)}>
              人工复核：{HUMAN_REVIEW_LABEL[item.humanReview]}
            </span>
            <button type="button" className="undo-btn" onClick={() => onReview('none')}>
              <Undo2 size={13} />
              <span>撤销</span>
            </button>
          </div>
        )}
      </div>

      <div className="detail-tabs">
        <button
          type="button"
          className={cn('detail-tab', tab === 'hits' && 'active')}
          onClick={() => setTab('hits')}
        >
          <span>命中详情</span>
          <b>{item.matches.length}</b>
        </button>
        <button
          type="button"
          className={cn('detail-tab', tab === 'ocr' && 'active')}
          onClick={() => setTab('ocr')}
        >
          <span>OCR 全文</span>
          <b>{ocrBadgeCount}</b>
        </button>
        <button
          type="button"
          className={cn('detail-tab', tab === 'ai' && 'active')}
          onClick={() => setTab('ai')}
          title="AI 识图：直接看图识别（合规审核意见）+ 转写证据；AI 命中一律按疑似处理，灰度提醒不生成命中"
        >
          <span>AI 识图</span>
          {aiRunning ? <LoaderCircle size={12} className="spin" /> : <b>{aiFindings.length + aiQuotes.length}</b>}
        </button>
      </div>

      <div className="detail-body">
        {tab === 'hits' &&
          (item.status === 'pending' || item.status === 'processing' ? (
            <div className="detail-empty">
              <LoaderCircle size={24} className={item.status === 'processing' ? 'spin' : undefined} />
              <div className="detail-empty-title">
                {item.status === 'processing' ? '正在识别图片文字…' : '这张图片还没有审核'}
              </div>
              <div className="detail-empty-text">
                识别完成后，这里会逐条列出命中的规则、命中原文、OCR 上下文与像素坐标。
              </div>
              {item.status === 'pending' && (
                <button type="button" className="btn btn-primary btn-sm" onClick={onStart} disabled={running}>
                  <Play size={14} />
                  <span>识别此图</span>
                </button>
              )}
            </div>
          ) : item.status === 'failed' ? (
            <div className="detail-empty error">
              <CircleX size={24} />
              <div className="detail-empty-title">识别失败</div>
              <div className="detail-empty-text">{item.error ?? '未知错误'}</div>
              {item.url && (
                <button type="button" className="btn btn-soft btn-sm" onClick={onRetry} disabled={running}>
                  <RefreshCw size={14} />
                  <span>重试识别</span>
                </button>
              )}
            </div>
          ) : item.matches.length === 0 ? (
            <div className="detail-empty pass">
              <CircleCheck size={24} />
              <div className="detail-empty-title">未发现违禁内容</div>
              <div className="detail-empty-text">已按当前启用的规则检查 OCR 文本，未命中违禁词或违禁话术。</div>
              <button type="button" className="btn btn-soft btn-sm" onClick={() => setTab('ocr')}>
                查看 OCR 全文
              </button>
            </div>
          ) : (
            <div className="hit-list">
              {item.matches.map((hit, index) => {
                const active = hit.id === activeHitId;
                const definite = hitIsDefinite(hit);
                const isAiDirect = hit.origin === 'ai-direct';
                const isAiHit = hit.origin === 'ai' || hit.origin === 'ai-direct';
                const hasAiAdvice = Boolean(
                  hit.aiReason || hit.aiSuggestion || (hit.aiPending && hit.aiPending.length > 0),
                );
                return (
                  <div
                    key={hit.id}
                    role="button"
                    tabIndex={0}
                    className={cn(
                      'hit-card',
                      `sev-${hit.severity}`,
                      isAiHit && 'origin-ai',
                      isAiDirect && 'origin-ai-direct',
                      active && 'active',
                    )}
                    onClick={() => onSelectHit(hit.id)}
                    onKeyDown={(event) => {
                      // 仅响应卡片自身的键盘事件：内部「沉淀为规则」按钮的 Enter/Space 交给按钮处理
                      if (event.target !== event.currentTarget) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSelectHit(hit.id);
                      }
                    }}
                  >
                    <div className="hit-card-head">
                      <span className="hit-index">{index + 1}</span>
                      <span className="hit-term">{hit.term}</span>
                      <span className={cn('chip', `sev-${hit.severity}`)}>{SEVERITY_LABEL[hit.severity]}</span>
                      <span className={cn('chip', 'certainty', definite ? 'exact' : 'fuzzy')}>
                        {hitCertaintyLabel(hit)}
                      </span>
                      {hit.aiRiskLevel && (
                        <span className={cn('chip', 'risk', `risk-${hit.aiRiskLevel}`)}>
                          AI 风险 {AI_RISK_LEVEL_LABEL[hit.aiRiskLevel]}
                        </span>
                      )}
                    </div>
                    <div className="hit-card-sub">
                      <span>{hit.category}</span>
                      <span className="dot">·</span>
                      <span>{hitModeLabel(hit)}</span>
                      {isAiHit && (
                        <>
                          <span className="dot">·</span>
                          <span>{isAiDirect ? 'AI 直接识别' : 'AI 转写'}</span>
                        </>
                      )}
                      <span className="dot">·</span>
                      <span>相似度 {Math.round(hit.similarity * 100)}%</span>
                      {hit.avgConfidence !== null && (
                        <>
                          <span className="dot">·</span>
                          <span>{isAiHit ? 'AI' : 'OCR'} 置信度 {hit.avgConfidence}</span>
                        </>
                      )}
                    </div>
                    <div className="hit-quote">“{hit.matchedText}”</div>
                    <div className="hit-context" title={hit.context}>
                      上下文：{hit.context || '—'}
                    </div>
                    {hasAiAdvice && (
                      <div className="hit-ai-advice">
                        {hit.aiReason && <div className="hit-reason">判定理由：{hit.aiReason}</div>}
                        {hit.aiSuggestion && <div className="hit-suggestion">改写建议：{hit.aiSuggestion}</div>}
                        {hit.aiPending && hit.aiPending.length > 0 && (
                          <div className="hit-pending">待核事项：{hit.aiPending.join('；')}</div>
                        )}
                      </div>
                    )}
                    <div className="hit-meta">
                      <span className="mono">
                        x {hit.bbox.x} · y {hit.bbox.y} · w {hit.bbox.w} · h {hit.bbox.h}
                      </span>
                      <span className="mono">
                        {pctOf(hit.bbox.x, width)}%, {pctOf(hit.bbox.y, height)}% ·{' '}
                        {pctOf(hit.bbox.w, width)}% × {pctOf(hit.bbox.h, height)}%
                      </span>
                      {isAiHit && <span className="hit-origin-note">位置由 AI 估算</span>}
                    </div>
                    {hit.rules.length > 1 && (
                      <div className="hit-related">
                        同时命中 {hit.rules.length} 条规则：{hit.rules.map((r) => r.term).join('、')}
                      </div>
                    )}
                    {isAiDirect && (
                      <div className="hit-sink-row">
                        <button
                          type="button"
                          className="hit-sink-btn"
                          data-testid="hit-sink-btn"
                          title="把这条 AI 发现加入规则库，后续 OCR 可直接命中，无需 AI"
                          onClick={(event) => {
                            event.stopPropagation();
                            onSinkHit(hit);
                          }}
                        >
                          <BookPlus size={13} />
                          <span>{hit.ruleId === 'ai-direct' ? '沉淀为规则' : '完善规则（加别名）'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

        {tab === 'ocr' &&
          (item.ocr ? (
            <>
              <div className="ocr-toolbar">
                <span>
                  页面置信度 {item.ocr.confidence} · {item.ocr.words.length} 个词框
                </span>
                <button type="button" className="mini-btn" onClick={() => void handleCopy()}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? '已复制' : '复制全文'}</span>
                </button>
              </div>
              <div className="ocr-text">
                {item.ocr.lines.length === 0 && <div className="ocr-empty">未识别到文字</div>}
                {item.ocr.lines.map((line, lineIndex) => (
                  <div key={lineIndex} className="ocr-line">
                    {line.wordIndexes.length === 0 ? (
                      <span className="ocr-word">{line.text}</span>
                    ) : (
                      line.wordIndexes.map((wi) => {
                        const word = item.ocr?.words[wi];
                        if (!word) return null;
                        const hit = hitByWord.get(wi);
                        return (
                          <span
                            key={wi}
                            className={cn(
                              'ocr-word',
                              hit && `hl sev-${hit.severity}`,
                              word.confidence < 55 && 'low',
                            )}
                            title={`置信度 ${word.confidence}`}
                          >
                            {word.text}
                            {' '}
                          </span>
                        );
                      })
                    )}
                  </div>
                ))}
              </div>
              <div className="ocr-legend">
                <span className="legend-item"><i className="legend-swatch sev-high" />高</span>
                <span className="legend-item"><i className="legend-swatch sev-medium" />中</span>
                <span className="legend-item"><i className="legend-swatch sev-low" />低</span>
                <span className="legend-item"><i className="legend-swatch low-conf" />低置信度词（&lt;55）</span>
              </div>
            </>
          ) : ai?.status === 'ok' ? (
            <>
              <div className="ocr-toolbar">
                <span>OCR 未识别成功，以下为 AI 转写文本 · {aiQuotes.length} 行</span>
              </div>
              <div className="ocr-text">
                {aiQuotes.length === 0 && <div className="ocr-empty">AI 未转写文字</div>}
                {aiQuotes.map((quote, quoteIndex) => (
                  <div key={quoteIndex} className="ocr-line">
                    <span className="ocr-word" title={`AI 置信度 ${quote.confidence}`}>
                      {quote.text}
                    </span>
                  </div>
                ))}
              </div>
              <div className="ai-hint-line">以上文字由 AI 转写（非本地 OCR），已交回本地规则引擎复核，命中一律按疑似处理。</div>
            </>
          ) : (
            <div className="detail-empty">
              <div className="detail-empty-title">尚无 OCR 结果</div>
              <div className="detail-empty-text">识别完成后可在这里查看逐行 OCR 文本，命中片段会自动高亮。</div>
            </div>
          ))}

        {tab === 'ai' &&
          (!aiReady ? (
            <div className="detail-empty">
              <Sparkles size={24} />
              <div className="detail-empty-title">AI 兜底未开启</div>
              <div className="detail-empty-text">
                AI 识图未开启或未配置 API Key。开启后，OCR 失败 / 无文字 / 低置信度 / 仅疑似命中的图片会交给 DeepSeek
                直接看图识别（合规审核意见 + 转写证据）；AI 命中一律按疑似处理，灰度提醒不生成命中。
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAi}>
                <Settings2 size={14} />
                <span>配置 AI 兜底</span>
              </button>
            </div>
          ) : !ai ? (
            <div className="detail-empty">
              <Sparkles size={24} />
              <div className="detail-empty-title">本图未触发 AI 识图</div>
              <div className="detail-empty-text">
                OCR 结果正常，或未开启 AI 兜底。也可以手动让 AI 识图这张图片：AI 直接看图识别 + 转写证据，命中一律按疑似处理。
              </div>
              <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                <Sparkles size={14} />
                <span>AI 复核此图</span>
              </button>
            </div>
          ) : ai.status === 'running' ? (
            <div className="detail-empty">
              <LoaderCircle size={24} className="spin" />
              <div className="detail-empty-title">AI 正在识图…</div>
              <div className="detail-empty-text">
                正在调用 {ai.model || aiSettings.model} 直接看图识别（合规审核意见 + 转写证据），命中一律按疑似处理。
              </div>
            </div>
          ) : ai.status === 'ok' ? (
            <div className="ai-panel">
              <div className={cn('ai-summary', `ai-conc-${aiOverall?.conclusion ?? 'compliant'}`)}>
                <div className="ai-summary-head">
                  <Sparkles size={14} />
                  <b>AI 审核意见：{AI_CONCLUSION_LABEL[aiOverall?.conclusion ?? 'compliant']}</b>
                  <span className="chip ai-level">等级 {aiOverallLevelLabel(aiOverall?.level ?? 'none')}</span>
                </div>
                {aiOverall?.summary && <div className="ai-overall-summary">{aiOverall.summary}</div>}
                <div className="ai-summary-sub">
                  <span className="mono">{ai.model ?? ''}</span>
                  {ai.ms !== undefined && <span className="mono">· {ai.ms}ms</span>}
                  {ai.usage && (
                    <span className="mono">
                      · 用量 输入 {ai.usage.promptTokens} / 输出 {ai.usage.completionTokens} tokens
                    </span>
                  )}
                  <span>· 转写 {aiQuotes.length} 行</span>
                  <span>· 直接识别 {directCount} 处</span>
                  {grayCount > 0 && <span>· 灰度 {grayCount} 项</span>}
                  {ai.attempts !== undefined && ai.attempts > 1 && (
                    <>
                      <span className="dot">·</span>
                      <span>自动重试 1 次</span>
                    </>
                  )}
                  <span className="dot">·</span>
                  <span>可读性：{AI_READABLE_LABEL[ai.readable ?? 'partial']}</span>
                  {ai.trigger && (
                    <>
                      <span className="dot">·</span>
                      <span>触发：{AI_TRIGGER_LABEL[ai.trigger]}</span>
                    </>
                  )}
                </div>
                {ai.truncated && <div className="ai-truncated">AI 输出较长，已保留完整部分</div>}
                {ai.note && <div className="ai-note">说明：{ai.note}</div>}
              </div>

              <div className="ai-section">
                <div className="ai-section-title">问题清单 · {aiFindings.length} 项</div>
                {aiFindings.length === 0 ? (
                  <div className="ocr-empty">AI 未发现疑似违规</div>
                ) : (
                  <div className="ai-finding-list">
                    {aiFindings.map((finding, findingIndex) => (
                      <div key={findingIndex} className={cn('ai-finding', `risk-${finding.riskLevel}`)}>
                        <div className="ai-finding-head">
                          <span className={cn('ai-finding-index', `risk-${finding.riskLevel}`)}>
                            {findingIndex + 1}
                          </span>
                          <span className={cn('chip', 'risk', `risk-${finding.riskLevel}`)}>
                            {AI_RISK_LEVEL_LABEL[finding.riskLevel]}
                          </span>
                          <span className="chip ai-risk-type">{AI_RISK_TYPE_LABEL[finding.riskType]}</span>
                          <span className="ai-finding-issue">{finding.issue}</span>
                        </div>
                        <div className="ai-finding-quote">“{finding.quote}”</div>
                        {finding.riskLevel === 'gray' && (
                          <div className="ai-finding-gray">灰度提醒 · 可保留（需补备注/举证）</div>
                        )}
                        {finding.reason && <div className="ai-finding-reason">依据或原因：{finding.reason}</div>}
                        {finding.suggestion && (
                          <div className="ai-finding-suggestion">改写建议：{finding.suggestion}</div>
                        )}
                        {finding.pending.length > 0 && (
                          <div className="ai-finding-pending">待核事项：{finding.pending.join('；')}</div>
                        )}
                        <div className="ai-finding-meta">
                          <span>规则 {finding.ruleIds.length ? finding.ruleIds.join('、') : 'AI 语义判定'}</span>
                          <span className="dot">·</span>
                          <span>置信度 {finding.confidence}</span>
                          <span className="dot">·</span>
                          <span className="mono">
                            {finding.bbox.w > 0 && finding.bbox.h > 0
                              ? `位置 x ${finding.bbox.x} · y ${finding.bbox.y} · w ${finding.bbox.w} · h ${finding.bbox.h}`
                              : '未定位'}
                          </span>
                        </div>
                        {finding.riskLevel !== 'gray' ? (
                          <div className="ai-finding-actions">
                            <button
                              type="button"
                              className="btn btn-soft btn-sm ai-finding-sink"
                              data-testid={`ai-finding-sink-${findingIndex}`}
                              title="把这条 AI 发现加入规则库，后续 OCR 可直接命中，无需 AI"
                              onClick={() => onSinkFinding(finding, findingIndex)}
                            >
                              <BookPlus size={13} />
                              <span>沉淀为规则</span>
                            </button>
                          </div>
                        ) : (
                          <div className="ai-finding-gray-note">灰度提醒不生成规则</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {pendingAll.length > 0 && (
                <div className="ai-section">
                  <div className="ai-section-title">待核事项 · {pendingAll.length} 项</div>
                  <ul className="ai-pending-list">
                    {pendingAll.map((text, pendingIndex) => (
                      <li key={pendingIndex}>{text}</li>
                    ))}
                  </ul>
                </div>
              )}

              {aiTerms.length > 0 && (
                <div className="ai-section">
                  <div className="ai-section-title">术语解释 · {aiTerms.length} 条</div>
                  <div className="ai-term-list">
                    {aiTerms.map((term, termIndex) => (
                      <div key={termIndex} className="ai-term">
                        <b className="ai-term-name">{term.term}</b>
                        <span className="ai-term-text">{term.explanation}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="ai-section">
                <div className="ai-section-title">逐行转写（证据）· {aiQuotes.length} 行</div>
                {aiQuotes.length === 0 ? (
                  <div className="ocr-empty">AI 未转写文字</div>
                ) : (
                  <div className="ai-quote-list">
                    {aiQuotes.map((quote, quoteIndex) => (
                      <div key={quoteIndex} className="ai-quote">
                        <span className="ai-quote-index">{quoteIndex + 1}</span>
                        <div className="ai-quote-body">
                          <div className="ai-quote-text">{quote.text}</div>
                          <div className="ai-quote-meta">
                            <span>置信度 {quote.confidence}</span>
                            {quote.stylized && (
                              <>
                                <span className="dot">·</span>
                                <span>艺术字</span>
                              </>
                            )}
                            <span className="dot">·</span>
                            <span className="mono">
                              {quote.bbox.w > 0 && quote.bbox.h > 0
                                ? `位置 x ${quote.bbox.x} · y ${quote.bbox.y} · w ${quote.bbox.w} · h ${quote.bbox.h}`
                                : '未定位'}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="ai-actions">
                <span className="ai-hint">
                  AI 直接识别与转写命中一律按「疑似」处理，灰度提醒不生成命中，请人工复核
                </span>
                <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                  <RefreshCw size={14} />
                  <span>重新 AI 识别</span>
                </button>
              </div>
            </div>
          ) : ai.status === 'error' ? (
            <div className="detail-empty error">
              <CircleX size={24} />
              <div className="detail-empty-title">AI 识图失败</div>
              <div className="detail-empty-text">{ai.error ?? 'AI 识别失败'}</div>
              {ai.trigger && <div className="detail-empty-text">触发原因：{AI_TRIGGER_LABEL[ai.trigger]}</div>}
              {ai.attempts !== undefined && ai.attempts > 1 && (
                <div className="detail-empty-text">已自动重试 1 次（共请求 {ai.attempts} 次）</div>
              )}
              <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                <RefreshCw size={14} />
                <span>重试 AI 识别</span>
              </button>
            </div>
          ) : ai.status === 'cancelled' ? (
            <div className="detail-empty">
              <div className="detail-empty-title">AI 识图已取消</div>
              <div className="detail-empty-text">已取消本次 AI 识图，本地 OCR 结果不受影响。</div>
              <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                <RefreshCw size={14} />
                <span>重新 AI 识别</span>
              </button>
            </div>
          ) : (
            <div className="detail-empty">
              <div className="detail-empty-title">AI 识图未执行</div>
              <div className="detail-empty-text">{ai.reason ?? '未配置 API Key'}</div>
              <div className="ai-skipped-actions">
                <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAi}>
                  <Settings2 size={14} />
                  <span>配置 AI 兜底</span>
                </button>
                <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                  <RefreshCw size={14} />
                  <span>重试 AI 识别</span>
                </button>
              </div>
            </div>
          ))}
      </div>
    </aside>
  );
}
