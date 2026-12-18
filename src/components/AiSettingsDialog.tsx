import { useEffect, useState } from 'react';
import { Dialog, Switch } from '@mui/material';
import { Check, Eye, EyeOff, LoaderCircle, PlugZap, ShieldAlert, Sparkles, X } from 'lucide-react';
import type { AiSettings } from '../lib/aiSettings';
import { DEFAULT_AI_SETTINGS, normalizeAiBaseUrl, normalizeAiSettings } from '../lib/aiSettings';
import { DEEPSEEK_DEFAULT_MODEL, resolveAiModel, testAiConnection } from '../lib/ai';
import { cn } from '../lib/utils';

interface AiSettingsDialogProps {
  open: boolean;
  settings: AiSettings;
  onClose: () => void;
  onSave: (next: AiSettings) => void;
}

interface TestState {
  ok: boolean;
  message: string;
}

/** AI 识图兜底（DeepSeek）配置弹窗：启用开关、API Key、模型、Base URL、图片精度、触发策略、连通性测试 */
export default function AiSettingsDialog({ open, settings, onClose, onSave }: AiSettingsDialogProps) {
  const [draft, setDraft] = useState<AiSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const [testState, setTestState] = useState<TestState | null>(null);

  // 每次打开时以当前配置重置草稿与提示
  useEffect(() => {
    if (!open) return;
    setDraft({ ...DEFAULT_AI_SETTINGS, ...settings });
    setShowKey(false);
    setError('');
    setTestState(null);
    setTesting(false);
  }, [open, settings]);

  const patch = (partial: Partial<AiSettings>): void => {
    setDraft((prev) => ({ ...prev, ...partial }));
    setError('');
    setTestState(null);
  };

  const handleTest = async (): Promise<void> => {
    const apiKey = draft.apiKey.trim();
    if (!apiKey) {
      setTestState({ ok: false, message: '请先填写 API Key 再测试连接' });
      return;
    }
    setTesting(true);
    setTestState(null);
    try {
      const result = await testAiConnection({
        apiKey,
        model: resolveAiModel(draft.model),
        baseUrl: normalizeAiBaseUrl(draft.baseUrl),
        detail: draft.detail,
      });
      const model = resolveAiModel(draft.model);
      const modelNote = result.hasModel
        ? `当前模型 ${model} 可用`
        : `当前模型 ${model} 不在返回列表中（可用模型：${result.models.slice(0, 5).join('、') || '无'}）`;
      setTestState({ ok: true, message: `连接成功：返回 ${result.models.length} 个模型 · ${modelNote}` });
    } catch (err) {
      setTestState({ ok: false, message: err instanceof Error ? err.message : '连接测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = (): void => {
    const apiKey = draft.apiKey.trim();
    const baseUrlRaw = draft.baseUrl.trim();
    if (baseUrlRaw) {
      let valid = false;
      try {
        const parsed = new URL(baseUrlRaw);
        valid = parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        valid = false;
      }
      if (!valid) {
        setError('Base URL 需以 http:// 或 https:// 开头，例如 https://api.deepseek.com');
        return;
      }
    }
    if (draft.enabled && !apiKey) {
      setError('启用 AI 兜底需要填写 API Key');
      return;
    }
    onSave(
      normalizeAiSettings({
        ...draft,
        apiKey,
        model: resolveAiModel(draft.model),
        baseUrl: normalizeAiBaseUrl(baseUrlRaw),
      }),
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ paper: { className: 'ai-dialog' } }}
    >
      <div className="dialog-head">
        <div>
          <h2>AI 识图兜底（DeepSeek）</h2>
          <p>
            默认关闭 · AI 直接看图识别（合规审核意见）+ 转写证据双通道；命中一律按「疑似」处理，不升级为违规
          </p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="关闭">
          <X size={18} />
        </button>
      </div>

      <div className="ai-body" data-testid="ai-dialog">
        <div className="ai-notice">
          <div className="ai-notice-title">
            <ShieldAlert size={14} />
            <span>使用前请知悉</span>
          </div>
          <ul>
            <li>
              判断依据是「资深电商广告合规审核顾问」框架：<b>两级口径</b>（红线必改 / 灰度可保留 + 补备注），
              <b>三类风险分开标注</b>（法律强制要求 / 平台审核风险 / 商业建议），并给出依据、改写建议与待核事项；
              法条与数据不编造，拿不准的写「待核实」。
            </li>
            <li>
              AI 在同一次请求里做两件事：<b>直接看图识别</b>（对照本次启用的规则库给出疑似违规线索）+
              <b>逐行转写</b>（作为证据交回本地规则引擎复核）。
            </li>
            <li>
              AI 命中（直接识别或转写经规则引擎复核）一律按「<b>疑似</b>」处理，<b>不会</b>把图片升级为「违规」；
              灰度提醒项（可保留）不生成命中、不影响图片状态；最终是否违规由人工复核确认。
            </li>
            <li>
              请求采用非思考模式（thinking: disabled）+ JSON 输出；网络抖动 / 限流 / 5xx / 偶发非法 JSON
              会自动重试一次（400/422 改用兼容请求体），输出被截断时保留已解析部分。
            </li>
            <li>
              开启后，每张审核图片都会压缩为 JPEG 并以 base64 发送至 DeepSeek API（默认全量主审；关闭「所有图片都走 AI 主审」后仅兜底场景或手动识图时发送，数据将离开本机，请自行评估）；未开启时完全本地处理，不发起任何外部请求。
            </li>
            <li>API Key 仅保存在本机浏览器（localStorage / sessionStorage），不会上传到任何其他服务器。</li>
          </ul>
        </div>

        <div className="ai-switch-row">
          <div className="ai-switch-text">
            <b>启用 AI 识图兜底</b>
            <span>默认每张图都走 AI 主审（直接识别 + 规则引擎复核 AI 转写文本）；可在下方关闭全量，改回仅兜底触发</span>
          </div>
          <span className="ai-switch-wrap" data-testid="ai-enabled-switch">
            <Switch
              checked={draft.enabled}
              onChange={(event) => patch({ enabled: event.target.checked })}
              inputProps={{ 'aria-label': '启用 AI 识图兜底' }}
            />
          </span>
        </div>

        <label className="field">
          <span>DeepSeek API Key（仅存本机浏览器）</span>
          <div className="ai-key-row">
            <input
              type={showKey ? 'text' : 'password'}
              value={draft.apiKey}
              onChange={(event) => patch({ apiKey: event.target.value })}
              placeholder="sk-..."
              autoComplete="off"
              spellCheck={false}
              data-testid="ai-key-input"
            />
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowKey((prev) => !prev)}
              title={showKey ? '隐藏 API Key' : '显示 API Key'}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        <div className="ai-row">
          <label className="field grow">
            <span>模型（默认 deepseek-flash = DeepSeek-V4.1-Flash，支持图像理解）</span>
            <input
              value={draft.model}
              onChange={(event) => patch({ model: event.target.value })}
              placeholder={DEEPSEEK_DEFAULT_MODEL}
              list="ai-model-options"
              spellCheck={false}
              data-testid="ai-model-input"
            />
            <datalist id="ai-model-options">
              <option value={DEEPSEEK_DEFAULT_MODEL} />
            </datalist>
          </label>
          <label className="field grow-2">
            <span>Base URL（OpenAI 兼容端点，需 http/https）</span>
            <input
              value={draft.baseUrl}
              onChange={(event) => patch({ baseUrl: event.target.value })}
              placeholder="https://api.deepseek.com"
              spellCheck={false}
              data-testid="ai-baseurl-input"
            />
          </label>
        </div>

        <div className="ai-row">
          <label className="field grow">
            <span>图片精度 detail</span>
            <select
              value={draft.detail}
              onChange={(event) => patch({ detail: event.target.value === 'low' ? 'low' : 'original' })}
              data-testid="ai-detail-select"
            >
              <option value="original">original（精度更高，默认）</option>
              <option value="low">low（更省 token）</option>
            </select>
          </label>
        </div>

        <label className="ai-check">
          <input
            type="checkbox"
            checked={draft.always}
            onChange={(event) => patch({ always: event.target.checked })}
            data-testid="ai-always-checkbox"
          />
          <span>所有图片都走 AI 主审（默认开启；取消则仅兜底：OCR 失败 / 无文字 / 低置信度 / 仅疑似命中）</span>
        </label>
        <label className="ai-check">
          <input
            type="checkbox"
            checked={draft.rememberKey}
            onChange={(event) => patch({ rememberKey: event.target.checked })}
            data-testid="ai-remember-checkbox"
          />
          <span>在本机记住 API Key（取消则仅本次会话有效）</span>
        </label>

        {testState && (
          <div className={cn('ai-test-result', testState.ok ? 'ok' : 'error')} data-testid="ai-test-result">
            {testState.message}
          </div>
        )}
        {error && (
          <div className="field-error" data-testid="ai-error">
            {error}
          </div>
        )}
      </div>

      <div className="dialog-actions ai-dialog-actions">
        <button
          type="button"
          className="btn btn-soft btn-sm ai-test-btn"
          onClick={() => void handleTest()}
          disabled={!draft.apiKey.trim() || testing}
          title={!draft.apiKey.trim() ? '填写 API Key 后可测试连接' : '调用 GET /models 测试连通性与鉴权'}
          data-testid="ai-test-btn"
        >
          {testing ? <LoaderCircle size={14} className="spin" /> : <PlugZap size={14} />}
          <span>{testing ? '测试中…' : '测试连接'}</span>
        </button>
        <button type="button" className="btn btn-soft btn-sm" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={handleSave} data-testid="ai-save-btn">
          <Check size={14} />
          <span>保存</span>
        </button>
      </div>

      <div className="ai-foot-hint">
        <Sparkles size={12} />
        <span>
          未开启时不会发起任何外部请求；开启后默认每张图都会发送至 DeepSeek 做 AI 主审（可关闭全量改回仅兜底）。AI
          命中一律按「疑似」处理，请人工复核。
        </span>
      </div>
    </Dialog>
  );
}
