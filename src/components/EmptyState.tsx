import {
  BookOpenText,
  ClipboardPaste,
  FileDown,
  FolderOpen,
  ImagePlus,
  ScanText,
  ShieldCheck,
  Sparkles,
  TextSearch,
  Upload,
} from 'lucide-react';
import { DEMO_IMAGE_HINT } from '../lib/demoImages';

interface EmptyStateProps {
  ruleTotal: number;
  ruleEnabled: number;
  generating: boolean;
  onPickFiles: () => void;
  onPickFolder: () => void;
  /** 粘贴剪贴板图片（Ctrl+V / 按钮） */
  onPaste: () => void;
  onDemo: () => void;
  onDownloadTemplateCsv: () => void;
  onDownloadTemplateXlsx: () => void;
  onOpenRules: () => void;
}

/** 空状态：引导拖拽 / 粘贴上传、生成演示图片、下载规则模板 */
export default function EmptyState({
  ruleTotal,
  ruleEnabled,
  generating,
  onPickFiles,
  onPickFolder,
  onPaste,
  onDemo,
  onDownloadTemplateCsv,
  onDownloadTemplateXlsx,
  onOpenRules,
}: EmptyStateProps) {
  return (
    <section className="empty-state">
      <div className="empty-hero">
        <div className="empty-eyebrow">
          <ShieldCheck size={14} />
          <span>电商上新 · 图片合规审核 · 全流程本地处理</span>
        </div>
        <h1 className="empty-title">上新前，先把违禁文案筛一遍</h1>
        <p className="empty-desc">
          批量拖入商品主图 / 详情图，在浏览器本地完成 OCR 文字识别与违禁词、违禁话术匹配，
          逐张复核命中位置与原文，一键导出可追溯的审核报告。图片与文字不会离开这台电脑。
        </p>
      </div>

      <div className="empty-drop">
        <div className="empty-drop-icon">
          <Upload size={26} strokeWidth={1.9} />
        </div>
        <div className="empty-drop-title">拖拽图片或文件夹到这里</div>
        <div className="empty-drop-hint">
          支持拖拽、点击选择，或直接按 Ctrl+V 粘贴截图 · JPG / JPEG / PNG / WEBP / BMP / GIF · 单张 ≤ 20 MB
        </div>
        <div className="empty-drop-actions">
          <button type="button" className="btn btn-primary btn-lg" onClick={onPickFiles}>
            <ImagePlus size={16} />
            <span>选择图片</span>
          </button>
          <button type="button" className="btn btn-soft btn-lg" onClick={onPickFolder}>
            <FolderOpen size={16} />
            <span>选择文件夹</span>
          </button>
          <button
            type="button"
            className="btn btn-soft btn-lg"
            onClick={onPaste}
            title="粘贴剪贴板中的图片（也可直接按 Ctrl+V）"
          >
            <ClipboardPaste size={16} />
            <span>粘贴图片（Ctrl+V）</span>
          </button>
        </div>
      </div>

      <div className="empty-actions">
        <button type="button" className="btn btn-accent btn-lg" onClick={onDemo} disabled={generating}>
          <Sparkles size={16} />
          <span>{generating ? '正在生成演示图片…' : '生成演示图片并一键体验'}</span>
        </button>
        <span className="empty-actions-hint">{DEMO_IMAGE_HINT}</span>
      </div>

      <div className="empty-grid">
        <div className="empty-feature">
          <span className="empty-feature-icon">
            <ScanText size={18} />
          </span>
          <div>
            <div className="empty-feature-title">本地 OCR · 中英双语</div>
            <div className="empty-feature-text">内置 chi_sim + eng 模型与 wasm 引擎，资源随站点分发、无需外部网络，词级坐标回填到原图。</div>
          </div>
        </div>
        <div className="empty-feature">
          <span className="empty-feature-icon">
            <TextSearch size={18} />
          </span>
          <div>
            <div className="empty-feature-title">规则引擎 · 精确 / 通配 / 正则 / 容错</div>
            <div className="empty-feature-text">支持别名、* 通配话术、正则与编辑距离容错，确定命中与疑似命中分级呈现。</div>
          </div>
        </div>
        <div className="empty-feature">
          <span className="empty-feature-icon">
            <BookOpenText size={18} />
          </span>
          <div>
            <div className="empty-feature-title">规则库 · {ruleEnabled}/{ruleTotal} 条已启用</div>
            <div className="empty-feature-text">
              上传 TXT / CSV / XLSX 规则文档，自动识别表头与编码；也可
              <button type="button" className="link-btn" onClick={onOpenRules}>
                查看 / 维护规则库
              </button>
              。
            </div>
          </div>
        </div>
      </div>

      <div className="empty-templates">
        <span className="empty-templates-label">规则文档模板：</span>
        <button type="button" className="link-btn" onClick={onDownloadTemplateCsv}>
          <FileDown size={14} /> CSV 模板
        </button>
        <button type="button" className="link-btn" onClick={onDownloadTemplateXlsx}>
          <FileDown size={14} /> XLSX 模板
        </button>
      </div>
    </section>
  );
}
