import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, Switch } from '@mui/material';
import {
  Check,
  FileDown,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { MatchMode, Rule, Severity } from '../lib/types';
import {
  BUILTIN_LIBRARY_LABEL,
  MODE_LABEL,
  RULE_CATEGORIES,
  SEVERITY_LABEL,
  SOURCE_LABEL,
} from '../lib/rules';
import { checkRegexSafety } from '../lib/regexSafety';
import { cn } from '../lib/utils';

interface RulesDialogProps {
  open: boolean;
  onClose: () => void;
  rules: Rule[];
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
  onAdd: (draft: Omit<Rule, 'id' | 'source' | 'enabled'>) => void;
  onReset: () => void;
  onUploadFile: (file: File) => void;
  onDownloadTemplateCsv: () => void;
  onDownloadTemplateXlsx: () => void;
}

function splitAliases(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,，;；、|]/)) {
    const value = part.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

interface AddRuleFormProps {
  onAdd: (draft: Omit<Rule, 'id' | 'source' | 'enabled'>) => void;
  onCancel: () => void;
}

function AddRuleForm({ onAdd, onCancel }: AddRuleFormProps) {
  const [term, setTerm] = useState('');
  const [category, setCategory] = useState('自定义');
  const [severity, setSeverity] = useState<Severity>('medium');
  const [mode, setMode] = useState<MatchMode>('word');
  const [aliases, setAliases] = useState('');
  const [exceptions, setExceptions] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');

  const submit = (): void => {
    const trimmed = term.trim();
    if (!trimmed) {
      setError('请填写违禁词 / 话术 / 正则');
      return;
    }
    if (mode === 'regex') {
      const match = /^\/([\s\S]+)\/([a-z]*)$/.exec(trimmed);
      const body = match ? match[1] : trimmed;
      try {
        // eslint-disable-next-line no-new
        new RegExp(body);
      } catch {
        setError('正则表达式无效，请检查语法');
        return;
      }
      // 拒绝过长 / 嵌套量词等存在灾难性回溯风险的正则
      const safety = checkRegexSafety(body);
      if (!safety.safe) {
        setError(safety.reason);
        return;
      }
    }
    onAdd({
      term: trimmed,
      aliases: splitAliases(aliases),
      exceptions: splitAliases(exceptions),
      category: category.trim() || '自定义',
      severity,
      mode,
      description: description.trim(),
    });
  };

  return (
    <div className="add-rule-form">
      <div className="add-rule-row">
        <label className="field grow">
          <span>违禁词 / 话术 / 正则</span>
          <input
            value={term}
            onChange={(event) => {
              setTerm(event.target.value);
              setError('');
            }}
            placeholder="如：全网最低  或  最*便宜  或  /1[3-9]\d{9}/"
            autoFocus
          />
        </label>
        <label className="field">
          <span>类别</span>
          <input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="自定义" />
        </label>
        <label className="field">
          <span>严重级别</span>
          <select value={severity} onChange={(event) => setSeverity(event.target.value as Severity)}>
            <option value="high">高</option>
            <option value="medium">中</option>
            <option value="low">低</option>
          </select>
        </label>
        <label className="field">
          <span>匹配方式</span>
          <select value={mode} onChange={(event) => setMode(event.target.value as MatchMode)}>
            <option value="word">精确词</option>
            <option value="phrase">话术通配</option>
            <option value="regex">正则</option>
          </select>
        </label>
      </div>
      <div className="add-rule-row">
        <label className="field grow">
          <span>别名 / 变体（逗号或 | 分隔，可选）</span>
          <input value={aliases} onChange={(event) => setAliases(event.target.value)} placeholder="如：最廉价|最划算" />
        </label>
        <label className="field grow">
          <span>豁免短语（可选，支持 * 通配）</span>
          <input
            value={exceptions}
            onChange={(event) => setExceptions(event.target.value)}
            placeholder="如：官方正品|官方店铺"
          />
        </label>
        <label className="field grow-2">
          <span>说明（可选）</span>
          <input
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="如：绝对化用语，广告法禁用"
          />
        </label>
      </div>
      <div className="add-rule-foot">
        {error && <span className="field-error">{error}</span>}
        <span className="add-rule-hint">
          {mode === 'word' && '精确词：支持别名，长度 ≥3 允许 1 个字符容错，≥6 允许 2 个；'}
          {mode === 'phrase' && '话术通配：* 匹配 0-4 个任意字符，如 加*微信、最*便宜；'}
          {mode === 'regex' && '正则：可写 /pattern/flags 或裸表达式，作用于归一化文本，匹配不到时回退转写原文；'}
          豁免短语：命中片段落在其中时不报（支持 * 通配）
        </span>
        <div className="add-rule-actions">
          <button type="button" className="btn btn-soft btn-sm" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={submit}>
            <Check size={14} />
            <span>保存规则</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** 规则库管理弹窗：启用/停用、删除、新增、上传导入、模板下载、恢复默认 */
export default function RulesDialog({
  open,
  onClose,
  rules,
  onToggle,
  onDelete,
  onAdd,
  onReset,
  onUploadFile,
  onDownloadTemplateCsv,
  onDownloadTemplateXlsx,
}: RulesDialogProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [addOpen, setAddOpen] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setAddOpen(false);
      setResetConfirm(false);
    }
  }, [open]);

  const categories = useMemo(() => {
    const present = new Set<string>();
    rules.forEach((rule) => present.add(rule.category));
    const ordered: string[] = RULE_CATEGORIES.filter((item) => present.has(item));
    for (const item of present) {
      if (!ordered.includes(item)) ordered.push(item);
    }
    return ordered;
  }, [rules]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return rules.filter((rule) => {
      if (category !== 'all' && rule.category !== category) return false;
      if (!keyword) return true;
      return (
        rule.term.toLowerCase().includes(keyword) ||
        rule.aliases.some((alias) => alias.toLowerCase().includes(keyword)) ||
        (rule.exceptions ?? []).some((exception) => exception.toLowerCase().includes(keyword)) ||
        rule.category.toLowerCase().includes(keyword) ||
        rule.description.toLowerCase().includes(keyword)
      );
    });
  }, [rules, search, category]);

  const enabledCount = rules.filter((rule) => rule.enabled).length;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="lg"
      fullWidth
      slotProps={{ paper: { className: 'rules-dialog' } }}
    >
      <div className="dialog-head">
        <div>
          <h2>违禁词规则库</h2>
          <p>
            内置词库：{BUILTIN_LIBRARY_LABEL} · 共 {rules.length} 条 / {categories.length} 类；自有规则可导入，启用的规则将随图片发送给 AI，并在浏览器内复核；规则库自动保存在本机浏览器。
          </p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} title="关闭">
          <X size={18} />
        </button>
      </div>

      <div className="rules-toolbar">
        <div className="rules-search">
          <Search size={15} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索词 / 话术 / 类别 / 说明 / 豁免"
          />
          {search && (
            <button type="button" className="icon-btn" onClick={() => setSearch('')} title="清空搜索">
              <X size={13} />
            </button>
          )}
        </div>
        <select className="rules-category" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="all">全部类别</option>
          {categories.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <div className="spacer" />
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.csv,.xlsx,.xls"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onUploadFile(file);
          }}
        />
        <button type="button" className="btn btn-soft btn-sm" onClick={() => fileRef.current?.click()}>
          <Upload size={14} />
          <span>导入规则文档</span>
        </button>
        <button type="button" className="btn btn-soft btn-sm" onClick={onDownloadTemplateCsv}>
          <FileDown size={14} />
          <span>模板 CSV</span>
        </button>
        <button type="button" className="btn btn-soft btn-sm" onClick={onDownloadTemplateXlsx}>
          <FileDown size={14} />
          <span>模板 XLSX</span>
        </button>
        <button
          type="button"
          className="btn btn-soft btn-sm"
          onClick={() => setResetConfirm(true)}
          title="丢弃当前全部规则（含导入与自定义），恢复内置示例规则库"
        >
          <RotateCcw size={14} />
          <span>恢复默认</span>
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setAddOpen((prev) => !prev)}>
          <Plus size={14} />
          <span>{addOpen ? '收起新增' : '新增规则'}</span>
        </button>
      </div>

      {resetConfirm && (
        <div className="inline-confirm">
          <span>确认恢复内置默认规则库？当前已导入 / 自定义的规则将被清空。</span>
          <div className="inline-confirm-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => {
                onReset();
                setResetConfirm(false);
              }}
            >
              确认恢复
            </button>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => setResetConfirm(false)}>
              取消
            </button>
          </div>
        </div>
      )}

      {addOpen && (
        <AddRuleForm
          onAdd={(draft) => {
            onAdd(draft);
            setAddOpen(false);
          }}
          onCancel={() => setAddOpen(false)}
        />
      )}

      <div className="rules-summary">
        <span>
          共 <b>{rules.length}</b> 条 · 启用 <b>{enabledCount}</b> 条 · 当前显示 <b>{filtered.length}</b> 条
        </span>
        <span className="rules-format-hint">
          豁免短语：命中片段落在其中时不报（支持 * 通配）；导入格式：TXT（每行一条，可用 | 分隔：词|类别|级别|说明）、CSV、XLSX / XLS；表头自动识别，UTF-8 / GBK 自动容错
        </span>
      </div>

      <div className="rules-table-wrap">
        <table className="rules-table">
          <thead>
            <tr>
              <th className="col-switch">启用</th>
              <th>违禁词 / 话术</th>
              <th>类别</th>
              <th>级别</th>
              <th>方式</th>
              <th>别名 / 变体</th>
              <th>说明</th>
              <th>来源</th>
              <th className="col-action" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((rule) => (
              <tr key={rule.id} className={cn(!rule.enabled && 'disabled')}>
                <td className="col-switch">
                  <Switch
                    size="small"
                    checked={rule.enabled}
                    onChange={() => onToggle(rule.id)}
                    inputProps={{ 'aria-label': `启用规则 ${rule.term}` }}
                  />
                </td>
                <td className="term-cell">
                  <code>{rule.term}</code>
                </td>
                <td>
                  <span className="cat-tag">{rule.category}</span>
                </td>
                <td>
                  <span className={cn('chip', `sev-${rule.severity}`)}>{SEVERITY_LABEL[rule.severity]}</span>
                </td>
                <td className="mode-cell">{MODE_LABEL[rule.mode]}</td>
                <td className="alias-cell">
                  <div>{rule.aliases.length ? rule.aliases.join('、') : '—'}</div>
                  {(rule.exceptions ?? []).length > 0 && (
                    <div className="exception-line" title={`命中片段落在豁免短语内时不报：${rule.exceptions?.join('、')}`}>
                      豁免：{rule.exceptions?.join('、')}
                    </div>
                  )}
                </td>
                <td className="desc-cell">{rule.description || '—'}</td>
                <td>
                  <span className={cn('source-tag', rule.source)}>{SOURCE_LABEL[rule.source]}</span>
                </td>
                <td className="col-action">
                  <button
                    type="button"
                    className="icon-btn danger"
                    onClick={() => onDelete(rule.id)}
                    title="删除规则"
                  >
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && <div className="rules-empty">没有符合条件的规则</div>}
      </div>
    </Dialog>
  );
}
