import { useEffect, useMemo, useState } from 'react';
import { Dialog } from '@mui/material';
import { BookPlus, Check, X } from 'lucide-react';
import type { MatchMode, Rule, Severity } from '../lib/types';
import type { RuleDraftFromAi } from '../lib/ruleSuggestion';
import {
  buildAiRuleDescription,
  inferRuleCategory,
  severityFromAiRisk,
  validateRuleDraft,
} from '../lib/ruleSuggestion';
import { AI_RISK_LEVEL_LABEL, AI_RISK_TYPE_LABEL } from '../lib/audit';
import { MODE_LABEL, RULE_CATEGORIES, SEVERITY_LABEL } from '../lib/rules';
import { normalizeText } from '../lib/matcher';
import { cn } from '../lib/utils';

interface AiRuleDialogProps {
  open: boolean;
  draft: RuleDraftFromAi | null;
  /** draft.targetRuleId 对应的现有规则（由 App 查出传入；不存在时为 null） */
  existingRule?: Rule | null;
  /** 当前规则库（用于「新建模式」的重复表述提示） */
  rules?: Rule[];
  onClose: () => void;
  onConfirm: (draft: RuleDraftFromAi) => void;
}

/** 目标选择：补充到现有规则（加别名）/ 新建一条独立规则 */
type TargetKind = 'existing' | 'new';

/** 拆分逗号 / 分号 / 竖线分隔的别名列表（去空去重） */
function splitList(text: string): string[] {
  const out: string[] = [];
  for (const part of (text ?? '').split(/[,，;；、|]/)) {
    const value = part.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

/** 规则库中是否已有归一化后与 term 相同的规则（term 或任一别名） */
function findDuplicateRule(rules: Rule[], term: string): Rule | null {
  const key = normalizeText(term ?? '');
  if (!key) return null;
  return (
    rules.find(
      (rule) =>
        normalizeText(rule.term ?? '') === key ||
        (rule.aliases ?? []).some((alias) => normalizeText(alias ?? '') === key),
    ) ?? null
  );
}

/**
 * 「沉淀为规则」确认弹窗：把一条 AI 发现（或 AI 命中）写入规则库。
 *
 * - 补充模式（draft.targetRuleId 且现有规则存在）：把 AI 原文作为别名追加到现有规则，
 *   现有规则的词 / 类别 / 级别 / 匹配方式保持不变（只读展示）；若现有规则被禁用，保存时会同时启用；
 * - 新建模式：完整表单（规则词 / 匹配方式 / 类别 / 级别 / 别名 / 豁免短语 / 说明）；
 * - 确认前调用 validateRuleDraft 校验（空词 / 非法正则 / 不安全正则 / 空类别），错误就地展示不关闭弹窗。
 */
export default function AiRuleDialog({
  open,
  draft,
  existingRule = null,
  rules = [],
  onClose,
  onConfirm,
}: AiRuleDialogProps) {
  const [target, setTarget] = useState<TargetKind>('new');
  const [term, setTerm] = useState('');
  const [mode, setMode] = useState<MatchMode>('word');
  const [category, setCategory] = useState('');
  const [severity, setSeverity] = useState<Severity>('medium');
  const [aliases, setAliases] = useState('');
  const [exceptions, setExceptions] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');

  const existing = draft?.targetRuleId ? existingRule : null;
  const canChooseTarget = Boolean(draft?.targetRuleId && existingRule);

  // 每次打开（草稿变化）时以草稿重置表单
  useEffect(() => {
    if (!draft) return;
    const useExisting = Boolean(draft.targetRuleId && existingRule);
    setTarget(useExisting ? 'existing' : 'new');
    setTerm(draft.term ?? '');
    setMode(draft.mode);
    setCategory(draft.category ?? '');
    setSeverity(draft.severity);
    setAliases((draft.aliases ?? []).join('，'));
    setExceptions((draft.exceptions ?? []).join('，'));
    setDescription(draft.description ?? '');
    setError('');
    // existingRule 变化时无需重置表单（同一草稿下规则对象引用稳定），仅依赖草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  /** 新建模式下的重复表述提示（归一化 term 与规则库已有规则相同） */
  const duplicateRule = useMemo(() => {
    if (!draft || target !== 'new') return null;
    return findDuplicateRule(rules, term);
  }, [draft, rules, target, term]);

  if (!draft) return null;

  const isExisting = target === 'existing' && Boolean(existing);

  /** 切换到「补充现有规则」：回填 AI 原文 + 现有规则字段 */
  const switchToExisting = (): void => {
    if (!existing) return;
    setTarget('existing');
    setTerm(draft.term ?? '');
    setMode(existing.mode);
    setCategory(existing.category);
    setSeverity(existing.severity);
    setDescription(existing.description ?? '');
    setError('');
  };

  /** 切换到「新建独立规则」：按 AI 发现重新推导类别 / 级别 / 说明 */
  const switchToNew = (): void => {
    setTarget('new');
    setTerm(draft.term ?? '');
    setMode((draft.term ?? '').includes('*') ? 'phrase' : 'word');
    setCategory(inferRuleCategory(draft.issue ?? ''));
    setSeverity(severityFromAiRisk(draft.riskLevel));
    setDescription(
      buildAiRuleDescription({
        issue: draft.issue ?? '',
        riskLevel: draft.riskLevel,
        riskType: draft.riskType,
        reason: draft.reason ?? '',
      }),
    );
    setAliases((draft.aliases ?? []).join('，'));
    setExceptions((draft.exceptions ?? []).join('，'));
    setError('');
  };

  /** 由当前表单 + 目标选择组装最新草稿 */
  const buildNextDraft = (): RuleDraftFromAi => {
    if (isExisting && existing) {
      return {
        ...draft,
        targetRuleId: existing.id,
        term: term.trim(),
        mode: existing.mode,
        category: existing.category,
        severity: existing.severity,
        description: existing.description ?? '',
        aliases: [],
        exceptions: [],
        existingRuleTerm: existing.term,
      };
    }
    return {
      ...draft,
      targetRuleId: null,
      term: term.trim(),
      mode,
      category: category.trim(),
      severity,
      description: description.trim(),
      aliases: splitList(aliases),
      exceptions: splitList(exceptions),
    };
  };

  const handleConfirm = (): void => {
    const next = buildNextDraft();
    const invalid = validateRuleDraft(next);
    if (invalid) {
      setError(invalid);
      return;
    }
    onConfirm(next);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ paper: { className: 'ai-rule-dialog' } }}
    >
      <div className="dialog-head">
        <div>
          <h2>沉淀为规则</h2>
          <p>把 AI 发现加入规则库，后续 OCR 读到相同表述即可直接命中，无需再调用 AI 识图</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="关闭">
          <X size={18} />
        </button>
      </div>

      <div className="ai-rule-body" data-testid="ai-rule-dialog">
        {/* AI 发现摘要 */}
        <div className="ai-rule-quote-card">
          <div className="ai-rule-quote-head">
            <span className="ai-rule-quote-label">AI 发现</span>
            <span className={cn('chip', 'risk', `risk-${draft.riskLevel}`)}>
              {AI_RISK_LEVEL_LABEL[draft.riskLevel]}
            </span>
            <span className="chip ai-risk-type">{AI_RISK_TYPE_LABEL[draft.riskType]}</span>
            {draft.issue && <span className="ai-rule-issue">{draft.issue}</span>}
          </div>
          <div className="ai-rule-quote" data-testid="ai-rule-quote">
            “{draft.quote || draft.term}”
          </div>
          {draft.reason && <div className="ai-rule-reason">依据或原因：{draft.reason}</div>}
          {draft.suggestion && <div className="ai-rule-suggestion">改写建议：{draft.suggestion}</div>}
          {draft.pending.length > 0 && (
            <div className="ai-rule-pending">待核事项：{draft.pending.join('；')}</div>
          )}
        </div>

        {/* 目标选择（仅当命中现有规则时可切换） */}
        {canChooseTarget && (
          <div className="ai-rule-target">
            <label
              className={cn('ai-rule-target-opt', target === 'existing' && 'active')}
              data-testid="ai-rule-target-existing"
            >
              <input
                type="radio"
                name="ai-rule-target"
                checked={target === 'existing'}
                onChange={switchToExisting}
              />
              <span>补充到现有规则「{existingRule?.term}」（添加为别名，默认）</span>
            </label>
            <label
              className={cn('ai-rule-target-opt', target === 'new' && 'active')}
              data-testid="ai-rule-target-new"
            >
              <input type="radio" name="ai-rule-target" checked={target === 'new'} onChange={switchToNew} />
              <span>新建一条独立规则</span>
            </label>
          </div>
        )}

        {isExisting && existing ? (
          <>
            <label className="field">
              <span>新增别名 / 变体（来自 AI 原文）</span>
              <input
                value={term}
                onChange={(event) => {
                  setTerm(event.target.value);
                  setError('');
                }}
                placeholder="如：航天级钛合金"
                data-testid="ai-rule-term"
                autoFocus
              />
            </label>
            <div className="ai-rule-existing">
              <div className="ai-rule-existing-row">
                <span className="ai-rule-existing-label">现有规则</span>
                <code>{existing.term}</code>
              </div>
              <div className="ai-rule-existing-meta">
                <span>类别 {existing.category || '未分类'}</span>
                <span className="dot">·</span>
                <span>级别 {SEVERITY_LABEL[existing.severity]}</span>
                <span className="dot">·</span>
                <span>方式 {MODE_LABEL[existing.mode]}</span>
                <span className="dot">·</span>
                <span>当前别名 {existing.aliases.length} 个</span>
                <span className="dot">·</span>
                <span>{existing.enabled ? '已启用' : '已禁用'}</span>
              </div>
              <div className="ai-rule-hint">
                别名与规则词一样参与精确 / 容错匹配；若现有规则已禁用，保存时会同时启用。
              </div>
            </div>
          </>
        ) : (
          <>
            <label className="field">
              <span>规则词 / 话术 / 正则（必填）</span>
              <input
                value={term}
                onChange={(event) => {
                  setTerm(event.target.value);
                  setError('');
                }}
                placeholder="如：航天级钛合金  或  最*便宜  或  /1[3-9]\d{9}/"
                data-testid="ai-rule-term"
                autoFocus
              />
            </label>
            <div className="ai-rule-row">
              <label className="field grow">
                <span>匹配方式</span>
                <select
                  value={mode}
                  onChange={(event) => setMode(event.target.value as MatchMode)}
                  data-testid="ai-rule-mode"
                >
                  <option value="word">精确词</option>
                  <option value="phrase">话术通配</option>
                  <option value="regex">正则</option>
                </select>
              </label>
              <label className="field grow">
                <span>类别</span>
                <input
                  value={category}
                  onChange={(event) => {
                    setCategory(event.target.value);
                    setError('');
                  }}
                  placeholder="如：极限夸大"
                  list="ai-rule-category-options"
                  data-testid="ai-rule-category"
                />
                <datalist id="ai-rule-category-options">
                  {RULE_CATEGORIES.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </label>
              <label className="field">
                <span>严重级别</span>
                <select
                  value={severity}
                  onChange={(event) => setSeverity(event.target.value as Severity)}
                  data-testid="ai-rule-severity"
                >
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </select>
              </label>
            </div>
            <div className="ai-rule-row">
              <label className="field grow">
                <span>别名 / 变体（逗号或 | 分隔，可选）</span>
                <input
                  value={aliases}
                  onChange={(event) => setAliases(event.target.value)}
                  placeholder="如：航天级|太空级"
                  data-testid="ai-rule-aliases"
                />
              </label>
              <label className="field grow">
                <span>豁免短语（可选，支持 * 通配）</span>
                <input
                  value={exceptions}
                  onChange={(event) => setExceptions(event.target.value)}
                  placeholder="如：官方正品|官方店铺"
                  data-testid="ai-rule-exceptions"
                />
              </label>
            </div>
            <label className="field">
              <span>说明 / 依据</span>
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                placeholder="如：依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：广告法禁用绝对化表述"
                data-testid="ai-rule-description"
              />
            </label>
            {duplicateRule && (
              <div className="ai-rule-dup" data-testid="ai-rule-dup">
                规则库已有相同表述的规则（「{duplicateRule.term}」），保存时将自动合并 / 启用该规则。
              </div>
            )}
          </>
        )}

        <div className="ai-rule-foot">
          {error && (
            <div className="field-error" data-testid="ai-rule-error">
              {error}
            </div>
          )}
          <div className="ai-rule-actions">
            <button type="button" className="btn btn-soft btn-sm" onClick={onClose} data-testid="ai-rule-cancel">
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleConfirm}
              data-testid="ai-rule-confirm"
            >
              <Check size={14} />
              <span>{isExisting ? '补充到规则库' : '加入规则库'}</span>
            </button>
          </div>
        </div>

        <div className="ai-rule-foot-hint">
          <BookPlus size={12} />
          <span>
            新规则来源记为「自建」并写入本机规则库（tushan.rules.v1）；规则匹配依赖 OCR 真实读出的文字，
            纯视觉问题或艺术字读不出时规则不会命中，仍需 AI / 人工复核。
          </span>
        </div>
      </div>
    </Dialog>
  );
}
