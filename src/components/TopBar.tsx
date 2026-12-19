import { useState } from 'react';
import { Menu, MenuItem } from '@mui/material';
import {
  BookOpenText,
  ChevronDown,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Settings2,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import type { ExportKind } from '../lib/types';
import { cn } from '../lib/utils';
import { BrandShield, BrandWordmark } from './BrandLogo';

interface TopBarProps {
  ruleTotal: number;
  ruleEnabled: number;
  running: boolean;
  canStart: boolean;
  hasItems: boolean;
  queueCollapsed: boolean;
  concurrency: number;
  /** AI 是否已就绪（已填写 API Key；v17 起没有「启用 / 停用」开关） */
  aiReady: boolean;
  /** 队列内所有有效图片都已出结论（「开始审核」会重新发送 AI 请求并计费） */
  allDone: boolean;
  onStart: () => void;
  onCancel: () => void;
  onOpenRules: () => void;
  onOpenAi: () => void;
  onExport: (kind: ExportKind) => void;
  onConcurrencyChange: (value: number) => void;
  onToggleQueue: () => void;
}

function ExportMenu({ onExport, disabled }: { onExport: (kind: ExportKind) => void; disabled: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = (): void => setAnchor(null);
  const pick = (kind: ExportKind): void => {
    close();
    onExport(kind);
  };
  return (
    <>
      <button
        type="button"
        className="btn btn-ghost-dark"
        disabled={disabled}
        onClick={(event) => setAnchor(event.currentTarget)}
        title={disabled ? '审核进行中，完成后可导出' : '导出审核报告'}
      >
        <Download size={15} />
        <span>导出</span>
        <ChevronDown size={13} />
      </button>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        transformOrigin={{ horizontal: 'right', vertical: 'top' }}
        anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
        slotProps={{ paper: { className: 'export-menu' } }}
      >
        <div className="menu-caption">审核报告</div>
        <MenuItem onClick={() => pick('xlsx')}>
          <FileSpreadsheet size={16} />
          <span>Excel 报告（含 AI 审核意见）</span>
        </MenuItem>
        <MenuItem onClick={() => pick('csv-overview')}>
          <FileText size={16} />
          <span>CSV · 审核总览（含 AI 转写文本）</span>
        </MenuItem>
        <MenuItem onClick={() => pick('csv-hits')}>
          <FileText size={16} />
          <span>CSV · 命中明细（含坐标 / 相似度）</span>
        </MenuItem>
        <MenuItem onClick={() => pick('json')}>
          <FileJson size={16} />
          <span>JSON · 完整数据</span>
        </MenuItem>
      </Menu>
    </>
  );
}

/** 上传前仅展示配置，进入工作台后显示审核、队列和导出操作。 */
export default function TopBar({
  ruleTotal,
  ruleEnabled,
  running,
  canStart,
  hasItems,
  queueCollapsed,
  concurrency,
  aiReady,
  allDone,
  onStart,
  onCancel,
  onOpenRules,
  onOpenAi,
  onExport,
  onConcurrencyChange,
  onToggleQueue,
}: TopBarProps) {
  return (
    <header className={cn('workspace-header', !hasItems && 'home-header')}>
      <div className="wordmark-group">
        <BrandShield />
        <BrandWordmark />
        <span className="product-label">电商合规审图</span>
      </div>
      <div className="header-tools">
        <button type="button" className="head-link" onClick={onOpenRules} disabled={running}>
          <BookOpenText size={17} />规则库 <span className="head-count" title={ruleTotal + ' 条规则中已启用 ' + ruleEnabled + ' 条'}>{ruleEnabled}</span>
        </button>
        <button type="button" className="head-link" onClick={onOpenAi} disabled={running}>
          <Settings2 size={17} /> AI 设置
          <span className={cn('config-state', aiReady && 'ready')}><i />{aiReady ? '已就绪' : '待配置'}</span>
        </button>
        {hasItems && <>
          <span className="tool-rule" />
          <label className="lanes" title="同时审核的图片数">
            <SlidersHorizontal size={15} />并发
            <select value={concurrency} disabled={running} onChange={event => onConcurrencyChange(Number(event.target.value))}>
              {[1, 2, 3, 4].map(n => <option key={n}>{n}</option>)}
            </select>
          </label>
          <button type="button" className="head-link queue-toggle" onClick={onToggleQueue} title={queueCollapsed ? '展开队列' : '收起队列'}>
            {queueCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}队列
          </button>
          <ExportMenu onExport={onExport} disabled={running} />

          {running ? (
            <button type="button" className="btn btn-danger" onClick={onCancel}>
              <Square size={14} fill="currentColor" />
              <span>取消审核</span>
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={onStart} disabled={!canStart} title={allDone ? '重新检查队列，完整结果可复用缓存' : '图片与启用的规则会发送至 AI 服务，按用量计费'}>
              <Play size={14} fill="currentColor" />
              <span>{allDone ? '重新审核' : '开始审核'}</span>
            </button>
          )}
        </>}
      </div>
    </header>
  );
}
