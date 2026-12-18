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
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
} from 'lucide-react';
import type { ExportKind } from '../lib/types';
import { cn } from '../lib/utils';

interface TopBarProps {
  ruleTotal: number;
  ruleEnabled: number;
  running: boolean;
  canStart: boolean;
  hasItems: boolean;
  queueCollapsed: boolean;
  concurrency: number;
  /** AI 识图兜底是否已开启（开启后隐私徽标变为琥珀色提示） */
  aiEnabled: boolean;
  /** AI 是否默认全量主审（每张图都发 AI；false 表示仅兜底场景触发） */
  aiAlways: boolean;
  /** AI 兜底是否已就绪（已开启且填写了 API Key） */
  aiReady: boolean;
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
        title={disabled ? '队列为空，暂无可导出内容' : '导出审核报告'}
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
          <span>Excel 报告（总览 + 命中明细 + 规则库）</span>
        </MenuItem>
        <MenuItem onClick={() => pick('csv-overview')}>
          <FileText size={16} />
          <span>CSV · 审核总览（含 OCR 全文）</span>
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

/** 顶部品牌栏：品牌、本地处理标识、规则库状态、并发、队列折叠、导出、开始/取消 */
export default function TopBar({
  ruleTotal,
  ruleEnabled,
  running,
  canStart,
  hasItems,
  queueCollapsed,
  concurrency,
  aiEnabled,
  aiAlways,
  aiReady,
  onStart,
  onCancel,
  onOpenRules,
  onOpenAi,
  onExport,
  onConcurrencyChange,
  onToggleQueue,
}: TopBarProps) {
  const aiStateText = !aiEnabled ? '未开启' : aiReady ? '已开启' : '待配置 Key';
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">
          <ScanSearch size={20} strokeWidth={2.2} />
        </div>
        <div className="brand-text">
          <span className="brand-name">图审哨兵</span>
          <span className="brand-sub">电商上新图审台</span>
        </div>
      </div>

      <div className="topbar-divider" />

      {aiEnabled ? (
        aiAlways ? (
          <div
            className="privacy-badge ai-on"
            title="已开启 AI 全量主审（默认）：本地 OCR 照常完成，同时每张审核图片都会压缩为 base64 发送至 DeepSeek 直接看图识别（合规审核意见 + 逐行转写证据），AI 转写文本再交回本地规则引擎复核；AI 命中一律按疑似处理、不升级为违规。可在 AI 设置中关闭「所有图片都走 AI 主审」改回仅兜底"
          >
            <ShieldAlert size={14} />
            <span>本地 OCR + 每张图发送至 DeepSeek AI 主审（AI 转写文本经本地规则复核）</span>
          </div>
        ) : (
          <div
            className="privacy-badge ai-on"
            title="已开启 AI 识图兜底：本地 OCR 照常完成；仅在触发兜底（OCR 失败 / 无文字 / 低置信度 / 仅疑似命中）或手动识图时，才把图片压缩为 base64 发送至 DeepSeek 直接看图识别（合规审核意见 + 逐行转写证据），AI 命中一律按疑似处理、不升级为违规"
          >
            <ShieldAlert size={14} />
            <span>本地 OCR · 触发兜底的图片将发送至 DeepSeek 直接识别</span>
          </div>
        )
      ) : (
        <div className="privacy-badge" title="OCR 与违禁词匹配全部在浏览器本地完成，图片不会上传到任何服务器">
          <ShieldCheck size={14} />
          <span>本地处理 · 图片不上传</span>
        </div>
      )}

      <button type="button" className="rules-status" onClick={onOpenRules} title="查看 / 维护违禁词规则库">
        <BookOpenText size={15} />
        <span>规则库</span>
        <span className="rules-count">
          <b>{ruleEnabled}</b>/{ruleTotal}
        </span>
      </button>

      <button
        type="button"
        className={cn('ai-status', aiEnabled && 'on')}
        onClick={onOpenAi}
        title="配置 DeepSeek AI 识图兜底（默认关闭；API Key 仅存本机浏览器）"
      >
        <Sparkles size={15} />
        <span>AI 兜底</span>
        <span className="ai-state">{aiStateText}</span>
      </button>

      <div className="topbar-spacer" />

      <label className="conc-control" title="同时识别的图片数量：1 更稳定，2 更快（需更多内存）">
        <span>并发</span>
        <select
          value={concurrency}
          disabled={running}
          onChange={(event) => onConcurrencyChange(Number(event.target.value))}
        >
          <option value={1}>1</option>
          <option value={2}>2</option>
        </select>
      </label>

      {hasItems && (
        <button
          type="button"
          className="btn btn-ghost-dark"
          onClick={onToggleQueue}
          title={queueCollapsed ? '展开待审队列' : '收起待审队列'}
        >
          {queueCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          <span>队列</span>
        </button>
      )}

      <ExportMenu onExport={onExport} disabled={!hasItems} />

      {running ? (
        <button type="button" className="btn btn-danger" onClick={onCancel}>
          <Square size={14} fill="currentColor" />
          <span>取消审核</span>
        </button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={onStart} disabled={!canStart}>
          <Play size={14} fill="currentColor" />
          <span>开始审核</span>
        </button>
      )}
    </header>
  );
}
