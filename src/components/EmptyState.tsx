import {
  BookOpenText, ChevronRight, ClipboardPaste, FileDown, FolderOpen, ImagePlus,
  CirclePlay, ShieldCheck, Gauge, Sparkles,
} from 'lucide-react';

interface EmptyStateProps {
  concurrency: number;
  onConcurrencyChange: (n: number) => void;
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
  concurrency, onConcurrencyChange, ruleTotal,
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
    <section className="launchpad">
      <div className="launch-heading">
        <div>
          <h1>图片合规审核 <Sparkles size={24} aria-hidden="true" /></h1>
          <p>批量检查商品主图和详情图，定位风险文案并获取修改建议。</p>
        </div>
        <button type="button" className="sample-link" onClick={onDemo} disabled={generating} title="生成演示图片并调用 AI 审核，会产生用量费用">
          <CirclePlay size={17}/>{generating ? '生成中…' : '体验示例'}
        </button>
      </div>
      <div className="intake">
        <div className="drop-field">
          <button type="button" className="drop-target" aria-label="点击上传商品图片" onClick={onPickFiles} />
          <img src={import.meta.env.BASE_URL + 'upload.svg'} alt="" className="upload-art" draggable={false} />
          <h2>拖放图片或文件夹到这里</h2>
          <p>支持 JPG、PNG、WEBP、BMP、GIF，单张不超过 20 MB</p>
          <div className="launch-actions">
            <button type="button" className="btn btn-primary" onClick={onPickFiles}>
              <ImagePlus size={18} /> 选择图片
            </button>
            <button type="button" className="btn btn-soft" onClick={onPickFolder}>
              <FolderOpen size={18} /> 选择文件夹
            </button>
            <button type="button" className="btn btn-soft paste" onClick={onPaste}>
              <ClipboardPaste size={17} /> 粘贴图片 <kbd>Ctrl V</kbd>
            </button>
          </div>
        </div>
        <div className="setup-strip">
          <button type="button" className="setup-rules" onClick={onOpenRules}>
            <span className="setup-icon"><BookOpenText size={18}/></span>
            <span>审核规则 <small>已启用 <b>{ruleEnabled}</b> / {ruleTotal} 条</small></span>
            <ChevronRight size={16}/>
          </button>
          <div className="setup-templates">
            <span className="setup-icon"><FileDown size={18}/></span>
            <span>规则模板 <small><button type="button" onClick={onDownloadTemplateXlsx}>XLSX</button><i/><button type="button" onClick={onDownloadTemplateCsv}>CSV</button></small></span>
          </div>
          <label className="setup-speed">
            <span className="setup-icon"><Gauge size={19}/></span>
            <span>审核并发 <small>同时处理的图片数</small></span>
            <select value={concurrency} onChange={event => onConcurrencyChange(Number(event.target.value))}>
              {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} 张</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="launch-notice">
        <ShieldCheck size={15} />
        <span>审核时，图片与启用的规则将发送至 AI 服务，可能涉及数据出境。长图自动分段，按实际用量计费。</span>
      </div>
    </section>
  );
}
