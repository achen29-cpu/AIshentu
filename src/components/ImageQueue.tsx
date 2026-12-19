import {
  ClipboardPaste,
  FolderOpen,
  ImageOff,
  ImagePlus,
  Images,
  PanelLeftClose,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ImageItem, QueueFilter } from '../lib/types';
import { STATUS_LABEL } from '../lib/audit';
import { cn } from '../lib/utils';

interface ImageQueueProps {
  items: ImageItem[];
  totalCount: number;
  orderMap: Record<string, number>;
  filter: QueueFilter;
  filterCounts: Record<QueueFilter, number>;
  onFilterChange: (filter: QueueFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
  onAddFolder: () => void;
  /** 粘贴剪贴板图片（也可直接 Ctrl+V） */
  onPaste: () => void;
  onClear: () => void;
  onCollapse: () => void;
  busy: boolean;
}

const FILTER_OPTIONS: Array<{ value: QueueFilter; label: string; tone: string }> = [
  { value: 'all', label: '全部', tone: 'neutral' },
  { value: 'violation', label: '违规', tone: 'high' },
  { value: 'suspected', label: '疑似', tone: 'medium' },
  { value: 'passed', label: '通过', tone: 'pass' },
  { value: 'failed', label: '失败', tone: 'fail' },
  { value: 'pending', label: '待审', tone: 'pending' },
  { value: 'unreviewed', label: '待复核', tone: 'review' },
];

interface QueueRowProps {
  item: ImageItem;
  order: number;
  selected: boolean;
  /** 审核进行中：禁止移除（避免计数错乱 / 对象 URL 在识别中被释放） */
  busy: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
}

function QueueRow({ item, order, selected, busy, onSelect, onRemove }: QueueRowProps) {
  return (
    <div
      className={cn('queue-item', selected && 'selected', `status-${item.status}`)}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(item.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(item.id);
        }
      }}
    >
      <span className="queue-order">{String(order).padStart(2, '0')}</span>
      <span className="queue-thumb">
        {item.url ? <img src={item.url} alt="" loading="lazy" draggable={false} /> : <ImageOff size={18} />}
        {item.status === 'processing' && <span className="thumb-spinner" />}
      </span>
      <span className="queue-info">
        <span className="queue-name" title={item.name}>
          {item.name}
        </span>
        <span className="queue-meta">
          <span className={cn('status-dot', item.status)} />
          <span className="queue-status">{STATUS_LABEL[item.status]}</span>
          {item.matches.length > 0 && <span className="queue-hits">{item.matches.length} 处</span>}
          {item.humanReview !== 'none' && (
            <span className={cn('review-tag', item.humanReview)}>
              {item.humanReview === 'confirmed' ? '已确认' : '误报'}
            </span>
          )}
          {item.status === 'failed' && item.error && (
            <span className="queue-err" title={item.error}>
              {item.error}
            </span>
          )}
        </span>
      </span>
      <button
        type="button"
        className="icon-btn queue-remove"
        title={busy ? '审核进行中，请先取消审核或等待完成后再移除' : '移除这张图片'}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          if (busy) return;
          onRemove(item.id);
        }}
      >
        <X size={14} />
      </button>
    </div>
  );
}

/** 左侧待审图片队列：搜索、状态筛选、缩略图列表、追加/清空 */
export default function ImageQueue({
  items,
  totalCount,
  orderMap,
  filter,
  filterCounts,
  onFilterChange,
  query,
  onQueryChange,
  selectedId,
  onSelect,
  onRemove,
  onAdd,
  onAddFolder,
  onPaste,
  onClear,
  onCollapse,
  busy,
}: ImageQueueProps) {
  return (
    <aside className="panel queue-panel">
      <div className="panel-head">
        <div className="panel-title">
          <Images size={16} />
          <span>图片队列</span>
          <span className="count-pill">{totalCount}</span>
        </div>
        <button type="button" className="icon-btn" onClick={onCollapse} title="收起队列">
          <PanelLeftClose size={16} />
        </button>
      </div>

      <div className="queue-search">
        <Search size={15} />
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索文件名…"
          aria-label="搜索文件名"
        />
        {query && (
          <button type="button" className="icon-btn" onClick={() => onQueryChange('')} title="清空搜索">
            <X size={13} />
          </button>
        )}
      </div>

      <div className="queue-filters">
        {FILTER_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={cn(
              'filter-chip',
              `tone-${option.tone}`,
              filter === option.value && 'active',
            )}
            onClick={() => onFilterChange(option.value)}
          >
            <span>{option.label}</span>
            <b>{filterCounts[option.value] ?? 0}</b>
          </button>
        ))}
      </div>

      <div className="queue-list">
        {items.length === 0 ? (
          <div className="queue-empty">
            {totalCount === 0 ? '还没有图片，点击下方「添加图片」' : '没有符合当前筛选条件的图片'}
          </div>
        ) : (
          items.map((item) => (
            <QueueRow
              key={item.id}
              item={item}
              order={orderMap[item.id] ?? 0}
              selected={item.id === selectedId}
              busy={busy}
              onSelect={onSelect}
              onRemove={onRemove}
            />
          ))
        )}
      </div>

      <div className="queue-foot">
        <button type="button" className="btn btn-soft btn-sm" onClick={onAdd} disabled={busy}>
          <ImagePlus size={15} />
          <span>添加图片</span>
        </button>
        <button type="button" className="btn btn-soft btn-sm" onClick={onAddFolder} disabled={busy}>
          <FolderOpen size={15} />
          <span>文件夹</span>
        </button>
        <button
          type="button"
          className="btn btn-soft btn-sm queue-paste-btn"
          onClick={onPaste}
          disabled={busy}
          title={busy ? '审核进行中，请等待完成或取消审核后再粘贴' : '粘贴剪贴板图片（Ctrl+V）'}
        >
          <ClipboardPaste size={15} />
          <span>粘贴</span>
        </button>
        <button
          type="button"
          className="btn btn-soft btn-sm btn-danger-soft"
          onClick={onClear}
          disabled={busy || totalCount === 0}
          title={busy ? '审核进行中，请先取消审核或等待完成后再清空' : '清空队列'}
        >
          <Trash2 size={15} />
          <span>清空</span>
        </button>
      </div>
    </aside>
  );
}
