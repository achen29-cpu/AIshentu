import { useEffect, useState } from 'react';
import { Dialog } from '@mui/material';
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

/**
 * AI 设置（DeepSeek）弹窗。
 * v17：AI 是唯一审核引擎，因此不再有「启用」「所有图片都走 AI 主审」开关；
 * API Key 是唯一前置条件（未配置时无法开始任何审核），其余保留模型 / Base URL / 图片精度 / 记住 Key / 连通性测试。
 */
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
    if (!apiKey) {
      setError('请填写 DeepSeek API Key：AI 是唯一审核引擎，未配置无法开始审核');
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

  const keyMissing = draft.apiKey.trim() === '';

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
          <h2>AI 设置（DeepSeek）</h2>
          <p>
            配置视觉模型和服务地址，AI 识别结果会再经本地规则库复核。
          </p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="关闭">
          <X size={18} />
        </button>
      </div>

      <div className="ai-body" data-testid="ai-dialog">
        {keyMissing && (
          <div className="field-error" data-testid="ai-key-missing">
            未配置 API Key，无法开始审核
          </div>
        )}

        <div className="ai-notice">
          <div className="ai-notice-title">
            <ShieldAlert size={14} />
            <span>使用前请知悉</span>
          </div>
          <ul>
            <li>审核图片和启用的规则将发送到 <b>{draft.baseUrl || DEFAULT_AI_SETTINGS.baseUrl}</b>，可能涉及数据出境。请确认服务地址可信。</li>
            <li>长图分段审核，按用量计费。批量审核会复用完整缓存，主动重审单图会重新请求。</li>
            <li>API Key 仅保存在当前浏览器并用于请求上述服务。公用电脑建议取消记住密钥。</li>
          </ul>
        </div>

        <label className="field">
          <span>DeepSeek API Key（必填，仅存本机浏览器）</span>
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
          识别不完整或仅近似匹配时，请核对原图后再确认最终结论。
        </span>
      </div>
    </Dialog>
  );
}
