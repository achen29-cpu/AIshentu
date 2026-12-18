/**
 * 规则正则安全性校验（防止用户导入 / 自建的危险正则造成灾难性回溯卡死页面）。
 * 纯函数、无依赖，供规则解析（rules.ts）、匹配引擎（matcher.ts）与规则表单（RulesDialog）共用。
 */

/** 规则正则允许的最大长度（字符） */
export const MAX_REGEX_LENGTH = 300;

/**
 * 「组内量词 + 组外量词」：如 (a+)+、(.*)+、(.+)*、(a+|b)+、(\d+){2,}
 * 这类模式在匹配失败时会产生指数级回溯。
 */
const NESTED_QUANTIFIER_RE =
  /\((?:[^()\\]|\\.)*(?:[+*]|\{\s*\d+\s*,\s*\d*\s*\})(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\s*\d+\s*,\s*\d*\s*\})/;

export interface RegexSafetyResult {
  /** 是否安全（可参与匹配） */
  safe: boolean;
  /** 不安全原因（中文，可直接展示给用户）；安全时为空串 */
  reason: string;
}

/**
 * 检测嵌套量词：直接检测 `(a+)+` 这类形式；对多层括号（如 `((a+))+`）
 * 逐层去掉最内层括号后再检测，最多 6 层。
 */
function hasNestedQuantifier(pattern: string): boolean {
  let current = pattern;
  for (let round = 0; round < 6; round += 1) {
    if (NESTED_QUANTIFIER_RE.test(current)) return true;
    const next = current.replace(/\(([^()]*)\)/g, '$1');
    if (next === current) break;
    current = next;
  }
  return false;
}

/**
 * 校验正则是否存在明显的回溯风险。
 * @param pattern 正则表达式正文（不含两侧 / 与 flags）
 */
export function checkRegexSafety(pattern: string): RegexSafetyResult {
  const text = (pattern ?? '').trim();
  if (text.length > MAX_REGEX_LENGTH) {
    return {
      safe: false,
      reason: `正则存在回溯风险（长度 ${text.length} 超过上限 ${MAX_REGEX_LENGTH}），已跳过`,
    };
  }
  if (hasNestedQuantifier(text)) {
    return { safe: false, reason: '正则存在回溯风险（嵌套量词，如 (a+)+ / (.*)+），已跳过' };
  }
  return { safe: true, reason: '' };
}

/** 便捷布尔判断 */
export function isRegexSafe(pattern: string): boolean {
  return checkRegexSafety(pattern).safe;
}
