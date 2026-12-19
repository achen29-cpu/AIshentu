import { useEffect } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  CircleX,
  LoaderCircle,
  Maximize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  ScanLine,
  Type,
} from 'lucide-react';
import type { ImageItem } from '../lib/types';
import { hitDisplaySeverity, hitIsDefinite, RISK_DISPLAY_LABEL } from '../lib/audit';
import { useElementSize } from '../hooks/useElementSize';
import { formatBytes, formatDuration, cn } from '../lib/utils';

export interface PreviewProgress {
  /** 0-1 总体进度 */
  percent: number;
  stage: string;
}

interface PreviewStageProps {
  item: ImageItem;
  positionLabel: string;
  activeHitId: string | null;
  onSelectHit: (id: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onRetry: () => void;
  onStart: () => void;
  running: boolean;
  progress: PreviewProgress | null;
  zoom: 'fit' | number;
  onZoomChange: (zoom: 'fit' | number) => void;
  showBoxes: boolean;
  onToggleBoxes: () => void;
  showWords: boolean;
  onToggleWords: () => void;
}

const PREVIEW_PADDING = 36;

/** 中间图片预览区：缩放、违规框叠加、AI 转写框、处理进度与状态提示 */
export default function PreviewStage({
  item,
  positionLabel,
  activeHitId,
  onSelectHit,
  onPrev,
  onNext,
  onRetry,
  onStart,
  running,
  progress,
  zoom,
  onZoomChange,
  showBoxes,
  onToggleBoxes,
  showWords,
  onToggleWords,
}: PreviewStageProps) {
  const [containerRef, containerSize] = useElementSize<HTMLDivElement>();

  const availW = Math.max(140, containerSize.width - PREVIEW_PADDING);
  const availH = Math.max(140, containerSize.height - PREVIEW_PADDING);
  const fitScale =
    item.width > 0 && item.height > 0
      ? Math.min(availW / item.width, availH / item.height, 1)
      : 1;
  // 长详情图默认按宽度适配，点选风险后滚动到对应位置。
  const longImage = item.height > item.width * 2;
  const scale = zoom === 'fit' && longImage && item.width ? Math.min(1, availW / item.width) : zoom === 'fit' ? fitScale : zoom;
  useEffect(() => {
    const canvas = containerRef.current;
    if (canvas) canvas.scrollTop = 0;
  }, [item.id, containerRef]);
  useEffect(() => {
    if (activeHitId && showBoxes) {
      containerRef.current?.querySelector('.hit-box.active')?.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }, [activeHitId, showBoxes, containerRef, scale]);
  const displayW = Math.max(1, Math.round(item.width * scale));
  const displayH = Math.max(1, Math.round(item.height * scale));

  const currentScale = scale;
  const stepZoom = (delta: number): void => {
    const next = Math.min(3, Math.max(0.25, Math.round((currentScale + delta) * 100) / 100));
    onZoomChange(next);
  };

  const processing = item.status === 'processing';
  const queued = item.status === 'pending' && running;
  const percent = progress ? Math.round(Math.max(0, Math.min(1, progress.percent)) * 100) : 0;
  const hasImage = Boolean(item.url) && item.width > 0 && item.height > 0;

  return (
    <>
      <div className="preview-toolbar">
        <div className="nav-group">
          <button type="button" className="icon-btn" onClick={onPrev} title="上一张（←）">
            <ChevronLeft size={18} />
          </button>
          <span className="nav-pos">{positionLabel}</span>
          <button type="button" className="icon-btn" onClick={onNext} title="下一张（→）">
            <ChevronRight size={18} />
          </button>
        </div>

        <div className="preview-title">
          <span className="preview-name" title={item.name}>
            {item.name}
          </span>
          <span className="preview-sub">
            {item.width > 0 ? `${item.width}×${item.height}` : '尺寸未知'}
            {item.size > 0 ? ` · ${formatBytes(item.size)}` : ''}
            {item.ai?.status === 'ok'
              ? item.ai.cached
                ? ' · 缓存命中'
                : item.ai.ms !== undefined
                  ? ` · AI ${formatDuration(item.ai.ms)}`
                  : ''
              : ''}
            {item.ai?.status === 'ok' ? ` · 转写 ${(item.ai.quotes ?? []).length} 行` : ''}
          </span>
        </div>

        <div className="preview-tools">
          <div className="tool-toggle">
            <button
              type="button"
              className={cn('tool-btn', showBoxes && 'on')}
              onClick={onToggleBoxes}
              title="显示 / 隐藏违禁命中框"
            >
              <ScanLine size={15} />
              <span>违规框</span>
            </button>
            <button
              type="button"
              className={cn('tool-btn', showWords && 'on')}
              onClick={onToggleWords}
              title="显示 / 隐藏 AI 转写框（位置由 AI 估算，未定位的行不绘制）"
            >
              <Type size={15} />
              <span>转写框</span>
            </button>
          </div>
          <div className="zoom-group">
            <button type="button" className="icon-btn" onClick={() => stepZoom(-0.25)} title="缩小">
              <Minus size={16} />
            </button>
            <button
              type="button"
              className="zoom-value"
              onClick={() => onZoomChange('fit')}
              title="点击适应窗口"
            >
              {zoom === 'fit' ? longImage ? '适宽' : '适应' : `${Math.round(zoom * 100)}%`}
            </button>
            <button type="button" className="icon-btn" onClick={() => stepZoom(0.25)} title="放大">
              <Plus size={16} />
            </button>
            <button
              type="button"
              className={cn('icon-btn', zoom === 1 && 'on')}
              onClick={() => onZoomChange(1)}
              title="按 100% 原始像素查看"
            >
              <Maximize2 size={15} />
            </button>
          </div>
        </div>
      </div>

      <div className="preview-body" ref={containerRef}>
        {item.status === 'failed' && (
          <div className="preview-banner error">
            <CircleX size={16} />
            <span className="preview-banner-text">{item.error ?? '审核失败'}</span>
            {item.url && (
              <button type="button" className="banner-btn" onClick={onRetry} disabled={running}>
                <RefreshCw size={13} />
                <span>重新 AI 审核</span>
              </button>
            )}
          </div>
        )}
        {item.status === 'pending' && !running && (
          <div className="preview-banner info">
            <span className="preview-banner-text">这张图片尚未审核，可点击「开始审核」批量审核，或单独审核此图。</span>
            <button type="button" className="banner-btn" onClick={onStart}>
              <Play size={13} />
              <span>审核此图</span>
            </button>
          </div>
        )}
        {queued && (
          <div className="preview-banner info">
            <span className="preview-banner-text">排队等待审核…</span>
          </div>
        )}

        {!hasImage ? (
          <div className="preview-placeholder">
            <CircleX size={26} />
            <div className="preview-placeholder-title">无法预览这张图片</div>
            <div className="preview-placeholder-text">{item.error ?? '文件未通过校验'}</div>
          </div>
        ) : (
          <div className="preview-canvas" style={{ width: displayW, height: displayH }}>
            <img src={item.url} alt={item.name} draggable={false} />

            {showBoxes &&
              item.matches.map((hit, index) => {
                if (hit.bbox.w <= 0 || hit.bbox.h <= 0) return null;
                const active = hit.id === activeHitId;
                // 确定命中仅用于展示（ai 转写 + 精确 + 非低置信度），与状态推导无关
                const definite = hitIsDefinite(hit);
                const displaySeverity = hitDisplaySeverity(hit);
                let originPrefix = '';
                if (hit.origin === 'ai-direct') originPrefix = '[AI直接识别] ';
                else if (hit.origin === 'ai') originPrefix = '[AI转写] ';
                return (
                  <button
                    key={hit.id}
                    type="button"
                    className={cn(
                      'hit-box',
                      `sev-${displaySeverity}`,
                      definite ? 'definite' : 'suspected',
                      active && 'active',
                    )}
                    style={{
                      left: `${(hit.bbox.x / item.width) * 100}%`,
                      top: `${(hit.bbox.y / item.height) * 100}%`,
                      width: `${(hit.bbox.w / item.width) * 100}%`,
                      height: `${(hit.bbox.h / item.height) * 100}%`,
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelectHit(hit.id);
                    }}
                    title={`${originPrefix}#${index + 1} ${hit.term} · ${RISK_DISPLAY_LABEL[displaySeverity]} · ${hit.matchedText}`}
                  >
                    <span className="hit-box-index">{index + 1}</span>
                    {active && <span className="hit-box-label">{hit.term}</span>}
                  </button>
                );
              })}

            {showWords &&
              (item.ai?.quotes ?? []).map((quote, index) => {
                if (quote.bbox.w <= 0 || quote.bbox.h <= 0) return null;
                return (
                  <span
                    key={index}
                    className={cn('word-box', quote.confidence < 55 && 'low')}
                    style={{
                      left: `${(quote.bbox.x / item.width) * 100}%`,
                      top: `${(quote.bbox.y / item.height) * 100}%`,
                      width: `${(quote.bbox.w / item.width) * 100}%`,
                      height: `${(quote.bbox.h / item.height) * 100}%`,
                    }}
                    title={`${quote.text} · 置信度 ${quote.confidence}`}
                  />
                );
              })}

            {processing && (
              <div className="stage-progress">
                <div className="stage-progress-head">
                  <LoaderCircle size={16} className="spin" />
                  <span>{progress?.stage ?? 'AI 审核中…'}</span>
                  <span className="mono">{percent}%</span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${Math.max(4, percent)}%` }} />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
