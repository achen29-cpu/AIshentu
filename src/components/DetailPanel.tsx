import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookPlus,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  ClipboardCheck,
  Copy,
  Info,
  Lightbulb,
  LoaderCircle,
  Play,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Sparkles,
  Undo2,
} from 'lucide-react';
import type { AiFinding, HumanReview, ImageItem, ImageStatus, MatchHit, Severity } from '../lib/types';
import type { AiSettings } from '../lib/aiSettings';
import { isAiReady } from '../lib/aiSettings';
import {
  AI_CONCLUSION_LABEL,
  AI_RISK_LEVEL_LABEL,
  AI_RISK_TYPE_LABEL,
  aiOverallLevelLabel,
  describeVerdict,
  finalConclusion,
  FINAL_LABEL,
  hitDisplaySeverity,
  incompleteAudit,
  HUMAN_REVIEW_LABEL,
  RISK_DISPLAY_LABEL,
  STATUS_LABEL,
} from '../lib/audit';
import { cn, copyToClipboard } from '../lib/utils';

interface DetailPanelProps {
  item: ImageItem | null;
  activeHitId: string | null;
  onSelectHit: (id: string) => void;
  onReview: (review: HumanReview) => void;
  onRetry: () => void;
  onStart: () => void;
  running: boolean;
  /** 当前 AI 设置（用于判断是否已配置 API Key） */
  aiSettings: AiSettings;
  /** 打开 AI 设置弹窗 */
  onOpenAi: () => void;
  /** 手动对当前图片重新执行一次 AI 审核 */
  onAiReview: () => void;
  /** AI 相关操作是否正忙（批量审核进行中，或手动 AI 审核进行中） */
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

/** 沉淀按钮统一 title（与 AiRuleDialog 一致） */
const SINK_TITLE = '把这条 AI 发现加入规则库，后续 AI 转写读到相同表述即可由规则库直接命中，无需再次判读';

function StatusIcon({ status }: { status: ImageStatus }) {
  if (status === 'violation') return <ShieldAlert size={16} />;
  if (status === 'suspected') return <CircleAlert size={16} />;
  if (status === 'passed') return <CircleCheck size={16} />;
  if (status === 'failed') return <CircleX size={16} />;
  return <LoaderCircle size={16} className={status === 'processing' ? 'spin' : undefined} />;
}

/** 右侧审核结论与命中详情 / 转写文本 / AI 审核意见 */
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
  const [tab, setTab] = useState<'hits' | 'transcript' | 'ai'>('hits');
  const [copied, setCopied] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const itemId = item?.id ?? null;
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (tab === 'hits' && activeHitId) {
      const card = body.querySelector<HTMLElement>('.hit-card.active');
      if (card) {
        const delta = card.getBoundingClientRect().top - body.getBoundingClientRect().top;
        if (delta < 0 || delta + card.offsetHeight > body.clientHeight) body.scrollTop += delta - 12;
      }
    } else {
      body.scrollTop = 0;
    }
  }, [itemId, tab, activeHitId]);
  useEffect(() => {
    setTab('hits');
    setCopied(false);
  }, [itemId]);

  useEffect(() => {
    if (activeHitId) setTab('hits');
  }, [activeHitId]);

  // 词下标 → 最高级别的命中（转写命中的 wordIndexes 即 ai.quotes 的下标，用于转写文本高亮）
  const hitByWord = useMemo(() => {
    const map = new Map<number, MatchHit>();
    if (!item) return map;
    for (const hit of item.matches) {
      for (const wi of hit.wordIndexes) {
        const prev = map.get(wi);
        if (!prev || SEVERITY_RANK[hitDisplaySeverity(hit)] > SEVERITY_RANK[hitDisplaySeverity(prev)]) {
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
          <div className="detail-placeholder-text">
            从左侧队列选择一张图片，查看审核结论、命中原文与 AI 转写文本。
          </div>
        </div>
      </aside>
    );
  }

  const final = finalConclusion(item);
  const reviewable = item.status === 'violation' || item.status === 'suspected' || item.status === 'passed';

  const ai = item.ai;
  const incomplete = incompleteAudit(ai);
  const aiReady = isAiReady(aiSettings);
  const aiQuotes = ai?.quotes ?? [];
  const aiFindings = ai?.findings ?? [];
  const aiTerms = ai?.terms ?? [];
  const aiOverall = ai?.status === 'ok' ? ai.overall : undefined;
  const aiRunning = ai?.status === 'running';
  const canRunAi = Boolean(item.url) && item.width > 0 && item.height > 0 && !aiBusy;
  const grayCount = aiFindings.filter((finding) => finding.riskLevel === 'gray').length;
  const directCount = aiFindings.length - grayCount;
  const avgConfidence = aiQuotes.length
    ? Math.round(aiQuotes.reduce((sum, quote) => sum + quote.confidence, 0) / aiQuotes.length)
    : 0;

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

  // 结论区一句话说明：统一走 audit.ts 的 describeVerdict（PRD §7.4 模板）
  const verdictText = describeVerdict(item);

  const transcriptFullText = aiQuotes.map((quote) => quote.text).join('\n');

  const handleCopy = async (): Promise<void> => {
    if (!transcriptFullText) return;
    const ok = await copyToClipboard(transcriptFullText);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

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
        {incomplete && item.status === 'violation' && <div className="ai-truncated">部分内容未完整识别，请核对原图</div>}
        {aiOverall && !incomplete && (
          <div className={cn('verdict-ai', `ai-conc-${aiOverall.conclusion}`)}>
            <span className="verdict-ai-label">AI 审核意见：</span>
            <b>{AI_CONCLUSION_LABEL[aiOverall.conclusion]}</b>
            <span>（{aiOverallLevelLabel(aiOverall.level)}）</span>
            {aiOverall.summary && <span className="verdict-ai-summary"> · {aiOverall.summary}</span>}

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
          <span>风险详情</span>
          <b>{item.matches.length}</b>
        </button>
        <button
          type="button"
          className={cn('detail-tab', tab === 'transcript' && 'active')}
          onClick={() => setTab('transcript')}
          title="AI 逐行转写文本（证据）：转写文本会交回本地规则库复核，命中片段自动高亮"
        >
          <span>转写文本</span>
          <b>{aiQuotes.length}</b>
        </button>
        <button
          type="button"
          className={cn('detail-tab', tab === 'ai' && 'active')}
          onClick={() => setTab('ai')}
          title="AI 审核意见：合规结论 + 问题清单 + 逐行转写证据（AI 是唯一审核引擎，结论直接定级）"
        >
          <span>AI 审核意见</span>
          {aiRunning ? <LoaderCircle size={12} className="spin" /> : <b>{aiFindings.length}</b>}
        </button>
      </div>

      <div className="detail-body" ref={bodyRef}>
        {tab === 'hits' &&
          (item.status === 'pending' || item.status === 'processing' ? (
            <div className="detail-empty">
              <LoaderCircle size={24} className={item.status === 'processing' ? 'spin' : undefined} />
              <div className="detail-empty-title">
                {item.status === 'processing' ? 'AI 审核中…' : '这张图片还没有审核'}
              </div>
              <div className="detail-empty-text">
                AI 审核完成后，这里会逐条列出命中的规则、命中原文、上下文与判定理由。
              </div>
              {item.status === 'pending' && (
                <button type="button" className="btn btn-primary btn-sm" onClick={onStart} disabled={running}>
                  <Play size={14} />
                  <span>审核此图</span>
                </button>
              )}
            </div>
          ) : item.status === 'failed' ? (
            <div className="detail-empty error">
              <CircleX size={24} />
              <div className="detail-empty-title">审核失败</div>
              <div className="detail-empty-text">{item.error ?? '未知错误'}</div>
              {item.url && (
                <button type="button" className="btn btn-soft btn-sm" onClick={onRetry} disabled={running}>
                  <RefreshCw size={14} />
                  <span>重新 AI 审核</span>
                </button>
              )}
            </div>
          ) : item.matches.length === 0 && item.status !== 'passed' ? (
            <div className="detail-empty incomplete">
              <CircleAlert size={26}/>
              <div className="detail-empty-title">{incomplete ? '识别不完整' : '需要人工复核'}</div>
              <p className="detail-empty-text">{verdictText}</p>
              <button className="btn btn-soft" disabled={!canRunAi} onClick={onAiReview}><RefreshCw size={14}/>重新 AI 审核</button>
            </div>
          ) : item.matches.length === 0 ? (
            <div className="detail-empty pass">
              <CircleCheck size={24} />
              <div className="detail-empty-title">未发现违禁内容</div>
              <div className="detail-empty-text">
                已按当前启用的规则库检查 AI 转写文本，未命中违禁词或违禁话术。
              </div>
              <button type="button" className="btn btn-soft btn-sm" onClick={() => setTab('transcript')}>
                查看转写文本
              </button>
            </div>
          ) : (
            <div className="hit-list">
              {item.matches.map((hit, index) => {
                const active = hit.id === activeHitId;
                const displaySeverity = hitDisplaySeverity(hit);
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
                      `sev-${displaySeverity}`,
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
                      <span className="hit-term">{hit.aiIssue || (hit.mode === 'regex' ? hit.category : hit.term)}</span>
                      <span className={cn('risk-badge', `sev-${displaySeverity}`)}>
                        {hit.aiRiskLevel === 'redline' ? '红线必改' : RISK_DISPLAY_LABEL[displaySeverity]}
                      </span>
                    </div>
                    <div className="hit-quote">“{hit.matchedText}”</div>
                    {hit.origin === 'ai' && hit.certainty === 'fuzzy' && <div className="hit-context">近似匹配「{hit.term}」 · 请复核原文</div>}
                    {!isAiDirect && hit.context && hit.context !== hit.matchedText && <div className="hit-context" title={hit.context}>上下文：{hit.context}</div>}
                    {hasAiAdvice && (
                      <div className="hit-ai-advice">
                        {hit.aiReason && (
                          <div className="advice-block reason">
                            <div className="advice-label">
                              <Info size={14} />
                              <span>判定理由</span>
                            </div>
                            <div className="advice-text">{hit.aiReason}</div>
                          </div>
                        )}
                        {hit.aiSuggestion && (
                          <div className="advice-block suggestion">
                            <div className="advice-label">
                              <Lightbulb size={14} />
                              <span>优化建议</span>
                            </div>
                            <div className="advice-text">{hit.aiSuggestion}</div>
                          </div>
                        )}
                        {hit.aiPending && hit.aiPending.length > 0 && (
                          <div className="advice-block pending">
                            <div className="advice-label">
                              <CircleAlert size={13} />
                              <span>待核事项</span>
                            </div>
                            <div className="advice-text">{hit.aiPending.join('；')}</div>
                          </div>
                        )}
                      </div>
                    )}
                    {hit.rules.length > 1 && (
                      <details className="hit-related" onClick={event => event.stopPropagation()}>
                        <summary>查看命中的 {hit.rules.length} 条规则</summary>
                        {hit.rules.map(r => r.term).join('、')}
                      </details>
                    )}
                    {isAiDirect && (
                      <div className="hit-sink-row">
                        <button
                          type="button"
                          className="hit-sink-btn"
                          data-testid="hit-sink-btn"
                          title={SINK_TITLE}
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

        {tab === 'transcript' &&
          (aiQuotes.length > 0 ? (
            <>
              <div className="ocr-toolbar">
                <span>
                  AI 转写 {aiQuotes.length} 行 · 平均置信度 {avgConfidence}
                </span>
                <button type="button" className="mini-btn" onClick={() => void handleCopy()}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? '已复制' : '复制全文'}</span>
                </button>
              </div>
              <div className="ocr-text">
                {aiQuotes.map((quote, quoteIndex) => {
                  const hit = hitByWord.get(quoteIndex);
                  return (
                    <div key={quoteIndex} className="ocr-line">
                      <span
                        className={cn(
                          'ocr-word',
                          hit && `hl sev-${hitDisplaySeverity(hit)}`,
                          quote.confidence < 55 && 'low',
                        )}
                        title={`置信度 ${quote.confidence}`}
                      >
                        {quote.text}
                      </span>
                      {(quote.confidence < 55 || quote.stylized) && (
                        <div className="ai-quote-meta">
                          {quote.confidence < 55 && <span>置信度偏低 {quote.confidence}</span>}
                          {quote.confidence < 55 && quote.stylized && <span className="dot">·</span>}
                          {quote.stylized && <span>艺术字</span>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="ocr-legend">
                <span className="legend-item">
                  <i className="legend-swatch sev-high" />高（明确违规）
                </span>
                <span className="legend-item">
                  <i className="legend-swatch sev-medium" />中风险
                </span>
                <span className="legend-item">
                  <i className="legend-swatch sev-low" />低风险
                </span>
                <span className="legend-item">
                  <i className="legend-swatch low-conf" />低置信度行（&lt;55）
                </span>
              </div>
              <div className="ai-hint-line">
                以上文字由 AI 逐行转写，已交回本地规则引擎复核；低置信度（&lt;55）命中按疑似处理。
              </div>
            </>
          ) : (
            <div className="detail-empty">
              <div className="detail-empty-title">尚无转写文本</div>
              <div className="detail-empty-text">
                {ai?.status === 'ok' && ai.readable === 'unreadable'
                  ? 'AI 未能读出图片文字（readable=unreadable），未产生转写文本，请人工复核该图片。'
                  : 'AI 审核完成后，这里会逐行展示 AI 转写的图片文字，命中片段会自动高亮。'}
              </div>
            </div>
          ))}

        {tab === 'ai' &&
          (!aiReady ? (
            <div className="detail-empty">
              <Sparkles size={24} />
              <div className="detail-empty-title">未配置 API Key</div>
              <div className="detail-empty-text">
                AI 是唯一审核引擎：未配置 DeepSeek API Key 时无法开始任何审核。配置后，每张图片都会发送至 DeepSeek
                直接看图识别（合规审核意见 + 逐行转写证据），AI 结论直接定级。
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAi}>
                <Settings2 size={14} />
                <span>配置 AI 设置</span>
              </button>
            </div>
          ) : !ai ? (
            <div className="detail-empty">
              <Sparkles size={24} />
              <div className="detail-empty-title">本图尚未审核</div>
              <div className="detail-empty-text">
                点击下方按钮让 AI 审核这张图片：合规审核意见 + 逐行转写证据，结论直接定级（红线/高 → 违规，中/低 →
                疑似，合规 → 通过）。
              </div>
              <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                <Sparkles size={14} />
                <span>AI 审核此图</span>
              </button>
            </div>
          ) : ai.status === 'running' ? (
            <div className="detail-empty">
              <LoaderCircle size={24} className="spin" />
              <div className="detail-empty-title">AI 审核中…</div>
              <div className="detail-empty-text">
                正在调用 {ai.model || aiSettings.model} 直接看图识别（合规审核意见 + 逐行转写证据）。
              </div>
            </div>
          ) : ai.status === 'ok' ? (
            <div className="ai-panel">
              <div className={cn('ai-summary', incomplete ? 'ai-conc-risky' : `ai-conc-${aiOverall?.conclusion ?? 'compliant'}`)}>
                <div className="ai-summary-head">
                  <Sparkles size={14} />
                  <b>AI 审核意见：{incomplete ? '识别不完整，待复核' : AI_CONCLUSION_LABEL[aiOverall?.conclusion ?? 'compliant']}</b>
                  <span className="chip ai-level">等级 {aiOverallLevelLabel(aiOverall?.level ?? 'none')}</span>
                </div>
                {!incomplete && aiOverall?.summary && <div className="ai-overall-summary">{aiOverall.summary}</div>}
                <div className="ai-summary-sub">
                  <span className="mono">{ai.model ?? ''}</span>
                  {ai.cached ? (
                    <span className="ai-cached-note">· 同图缓存命中 · 未发起请求（规则库 / 模型未变）</span>
                  ) : (
                    <>
                      {ai.ms !== undefined && <span className="mono">· {ai.ms}ms</span>}
                      {ai.usage && (
                        <span className="mono">
                          · 用量 输入 {ai.usage.promptTokens} / 输出 {ai.usage.completionTokens} tokens
                        </span>
                      )}
                    </>
                  )}
                  <span>· 转写 {aiQuotes.length} 行</span>
                  <span>· 直接识别 {directCount} 处</span>
                  {grayCount > 0 && <span>· 灰度 {grayCount} 项</span>}
                  {ai.attempts !== undefined && ai.attempts > 1 && (
                    <>
                      <span className="dot">·</span>
                      <span>共请求 {ai.attempts} 次（含分段和重试）</span>
                    </>
                  )}
                  <span className="dot">·</span>
                  <span>可读性：{AI_READABLE_LABEL[ai.readable ?? 'partial']}</span>
                </div>
                {ai.truncated && <div className="ai-truncated">AI 输出较长，已保留完整部分</div>}
                {ai.note && <div className="ai-note">说明：{ai.note}</div>}
              </div>

              <div className="ai-section">
                <div className="ai-section-title">问题清单 · {aiFindings.length} 项 {aiFindings.length > 1 && <small>风险从高到低</small>}</div>
                {aiFindings.length === 0 ? (
                  <div className="ocr-empty">{incomplete ? '未完整识别，请核对原图' : 'AI 未发现违规风险'}</div>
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
                        </div>
                        {finding.riskLevel !== 'gray' ? (
                          <div className="ai-finding-actions">
                            <button
                              type="button"
                              className="btn btn-soft btn-sm ai-finding-sink"
                              data-testid={`ai-finding-sink-${findingIndex}`}
                              title={SINK_TITLE}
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
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="ai-actions">
                <span className="ai-hint">
                  重新审核将跳过缓存并产生新的请求费用。
                </span>
                <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                  <RefreshCw size={14} />
                  <span>重新 AI 审核此图</span>
                </button>
              </div>
            </div>
          ) : ai.status === 'error' ? (
            <div className="detail-empty error">
              <CircleX size={24} />
              <div className="detail-empty-title">AI 审核失败</div>
              <div className="detail-empty-text">{ai.error ?? 'AI 审核失败'}</div>
              {ai.attempts !== undefined && ai.attempts > 1 && (
                <div className="detail-empty-text">
                  共请求 {ai.attempts} 次（含分段和重试）
                </div>
              )}
              <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                <RefreshCw size={14} />
                <span>重新 AI 审核此图</span>
              </button>
            </div>
          ) : ai.status === 'cancelled' ? (
            <div className="detail-empty">
              <div className="detail-empty-title">AI 审核已取消</div>
              <div className="detail-empty-text">已取消本次 AI 审核，图片回到待审核状态，可重新发起审核。</div>
              <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                <RefreshCw size={14} />
                <span>重新 AI 审核此图</span>
              </button>
            </div>
          ) : (
            <div className="detail-empty">
              <div className="detail-empty-title">AI 审核未执行</div>
              <div className="detail-empty-text">{ai.reason ?? '未配置 API Key'}</div>
              <div className="ai-skipped-actions">
                <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAi}>
                  <Settings2 size={14} />
                  <span>配置 AI 设置</span>
                </button>
                <button type="button" className="btn btn-soft btn-sm" onClick={onAiReview} disabled={!canRunAi}>
                  <RefreshCw size={14} />
                  <span>重新 AI 审核此图</span>
                </button>
              </div>
            </div>
          ))}
      </div>
    </aside>
  );
}
