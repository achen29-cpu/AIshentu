import { CircleAlert, CircleCheck, CircleX, ClipboardCheck, Layers, ShieldAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { QueueFilter, ReviewSummary } from '../lib/types';
import { cn } from '../lib/utils';

interface StatsBarProps {
  summary: ReviewSummary;
  filter: QueueFilter;
  onFilter: (filter: QueueFilter) => void;
}

interface StatTile {
  key: QueueFilter;
  label: string;
  value: number;
  tone: 'neutral' | 'high' | 'medium' | 'pass' | 'fail' | 'review';
  icon: LucideIcon;
  hint?: string;
}

/** 「待复核」卡 hint：已复核 N · AI 累计 X tokens（tokens 为 0 时不显示） */
function buildReviewHint(summary: ReviewSummary): string | undefined {
  const parts: string[] = [];
  const reviewed = summary.confirmed + summary.falsePositive;
  if (reviewed > 0) parts.push(`已复核 ${reviewed}`);
  if (summary.aiTotalTokens > 0) parts.push(`AI 累计 ${summary.aiTotalTokens} tokens`);
  return parts.length ? parts.join(' · ') : undefined;
}

/** 顶部统计条：点击卡片可同步切换队列筛选 */
export default function StatsBar({ summary, filter, onFilter }: StatsBarProps) {
  const tiles: StatTile[] = [
    {
      key: 'all',
      label: '图片总数',
      value: summary.total,
      tone: 'neutral',
      icon: Layers,
      hint: summary.pending + summary.processing > 0 ? `待审 ${summary.pending + summary.processing}` : undefined,
    },
    { key: 'violation', label: '违规', value: summary.violation, tone: 'high', icon: ShieldAlert },
    { key: 'suspected', label: '疑似', value: summary.suspected, tone: 'medium', icon: CircleAlert },
    { key: 'passed', label: '通过', value: summary.passed, tone: 'pass', icon: CircleCheck },
    { key: 'failed', label: '审核失败', value: summary.failed, tone: 'fail', icon: CircleX },
    {
      key: 'unreviewed',
      label: '待复核',
      value: summary.unreviewed,
      tone: 'review',
      icon: ClipboardCheck,
      hint: buildReviewHint(summary),
    },
  ];

  return (
    <div className="statsbar">
      {tiles.map((tile) => {
        const Icon = tile.icon;
        const active = filter === tile.key;
        return (
          <button
            key={tile.key}
            type="button"
            className={cn('stat-tile', `tone-${tile.tone}`, active && 'active')}
            onClick={() => onFilter(tile.key)}
            title={`筛选：${tile.label}`}
          >
            <span className="stat-icon">
              <Icon size={16} strokeWidth={2.2} />
            </span>
            <span className="stat-body">
              <span className="stat-value">{tile.value}</span>
              <span className="stat-label">{tile.label}</span>
            </span>
            {tile.hint && <span className="stat-hint">{tile.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}
