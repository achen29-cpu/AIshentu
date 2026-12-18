import { useEffect, useState } from 'react';
import { Dialog } from '@mui/material';
import { Check, TriangleAlert, X } from 'lucide-react';
import type { ParsedRuleFile } from '../lib/types';
import { MODE_LABEL, SEVERITY_LABEL } from '../lib/rules';
import { cn } from '../lib/utils';

interface ImportRulesDialogProps {
  parsed: ParsedRuleFile | null;
  existingCount: number;
  onCancel: () => void;
  onApply: (parsed: ParsedRuleFile, mode: 'append' | 'replace') => void;
}

/** 规则导入预览弹窗：解析条数、错误行、前 8 条预览、追加 / 覆盖选择 */
export default function ImportRulesDialog({
  parsed,
  existingCount,
  onCancel,
  onApply,
}: ImportRulesDialogProps) {
  const [mode, setMode] = useState<'append' | 'replace'>('append');

  useEffect(() => {
    setMode('append');
  }, [parsed]);

  return (
    <Dialog
      open={Boolean(parsed)}
      onClose={onCancel}
      maxWidth="md"
      fullWidth
      slotProps={{ paper: { className: 'import-dialog' } }}
    >
      {parsed && (
        <div className="import-body">
          <div className="dialog-head">
            <div>
              <h2>导入规则预览</h2>
              <p>
                {parsed.fileName} · 格式 {parsed.format.toUpperCase()} · 编码 {parsed.encoding}
              </p>
            </div>
            <button type="button" className="icon-btn" onClick={onCancel} title="取消">
              <X size={18} />
            </button>
          </div>

          <div className="import-stats">
            <div className="import-stat">
              <span className="num">{parsed.rules.length}</span>
              <span>可导入规则</span>
            </div>
            <div className={cn('import-stat', parsed.errors.length > 0 && 'warn')}>
              <span className="num">{parsed.errors.length}</span>
              <span>错误 / 跳过行</span>
            </div>
            <div className="import-stat">
              <span className="num">{parsed.totalRows}</span>
              <span>数据行</span>
            </div>
          </div>

          {parsed.errors.length > 0 && (
            <div className="import-errors">
              <div className="import-section-title">
                <TriangleAlert size={14} />
                <span>以下行已跳过，不影响其余规则导入</span>
              </div>
              <ul>
                {parsed.errors.slice(0, 12).map((error, index) => (
                  <li key={index}>
                    第 {error.row} 行：{error.message}
                  </li>
                ))}
                {parsed.errors.length > 12 && <li>… 另有 {parsed.errors.length - 12} 条错误</li>}
              </ul>
            </div>
          )}

          <div className="import-preview">
            <div className="import-section-title">
              <span>规则预览（前 8 条，共 {parsed.rules.length} 条）</span>
            </div>
            {parsed.rules.length === 0 ? (
              <div className="rules-empty">没有可导入的规则，请对照模板检查文件格式与列名</div>
            ) : (
              <table className="rules-table import-table">
                <thead>
                  <tr>
                    <th>违禁词 / 话术</th>
                    <th>类别</th>
                    <th>级别</th>
                    <th>方式</th>
                    <th>别名</th>
                    <th>豁免短语</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.rules.slice(0, 8).map((rule) => (
                    <tr key={rule.id}>
                      <td className="term-cell">
                        <code>{rule.term}</code>
                      </td>
                      <td>
                        <span className="cat-tag">{rule.category}</span>
                      </td>
                      <td>
                        <span className={cn('chip', `sev-${rule.severity}`)}>{SEVERITY_LABEL[rule.severity]}</span>
                      </td>
                      <td>{MODE_LABEL[rule.mode]}</td>
                      <td className="alias-cell">{rule.aliases.join('、') || '—'}</td>
                      <td className="alias-cell">{(rule.exceptions ?? []).join('、') || '—'}</td>
                      <td className="desc-cell">{rule.description || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="import-mode">
            <label className={cn('radio-card', mode === 'append' && 'active')}>
              <input
                type="radio"
                name="import-mode"
                checked={mode === 'append'}
                onChange={() => setMode('append')}
              />
              <div>
                <b>追加导入</b>
                <span>
                  保留现有 {existingCount} 条规则，追加本次 {parsed.rules.length} 条
                </span>
              </div>
            </label>
            <label className={cn('radio-card', mode === 'replace' && 'active')}>
              <input
                type="radio"
                name="import-mode"
                checked={mode === 'replace'}
                onChange={() => setMode('replace')}
              />
              <div>
                <b>覆盖导入</b>
                <span>
                  清空现有全部规则（含内置），仅保留本次导入的 {parsed.rules.length} 条
                </span>
              </div>
            </label>
          </div>

          <div className="dialog-actions">
            <button type="button" className="btn btn-soft" onClick={onCancel}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={parsed.rules.length === 0}
              onClick={() => onApply(parsed, mode)}
            >
              <Check size={15} />
              <span>
                {mode === 'append' ? '追加' : '覆盖'}导入 {parsed.rules.length} 条规则
              </span>
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
