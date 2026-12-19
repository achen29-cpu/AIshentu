/**
 * QA 回归总控（P1 取消审核竞态修复后使用）
 *   node qa/regress.mjs [--skip-build-check]
 *
 * 依次执行：
 *   0) 新鲜度守卫：dist 是否比 src 新（否则测试的是旧构建，直接失败并提示重新构建）
 *   1) 独立逻辑单测：npx vitest run --config qa/vitest.qa.config.ts（29 例）
 *   2) P1 缺陷复现脚本：qa/repro-cancel-stuck.mjs（A/B 场景 stuck 必须为 0，且无 pageerror/console error）
 *   3) 端到端全量：qa/verify.mjs（读取 qa/verify-result.json，FAIL 必须为 0）
 *
 * 产物：qa/logs/regress.json、qa/logs/regress.log
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const LOG_DIR = path.join(ROOT, 'qa', 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const lines = [];
const log = (s) => { lines.push(s); console.log(s); };
const steps = {};

const newestMtime = (dir) => {
  let max = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else max = Math.max(max, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return max;
};

const run = (cmd, args, timeout = 600000) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, shell: true, encoding: 'utf8', timeout, env: { ...process.env, FORCE_COLOR: '0' } });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

const summary = { startedAt: new Date().toISOString(), steps, verdict: 'PASS', blockers: [] };
const skipBuildCheck = process.argv.includes('--skip-build-check');

// ---------- 0) 新鲜度守卫 ----------
log('== 0) dist 新鲜度检查 ==');
const srcNewest = newestMtime(path.join(ROOT, 'src'));
const distIndex = path.join(ROOT, 'dist', 'index.html');
if (!fs.existsSync(distIndex)) {
  steps.freshness = { ok: false, reason: 'dist/index.html 不存在，请先 npm run build' };
} else {
  const distM = fs.statSync(distIndex).mtimeMs;
  steps.freshness = { ok: distM >= srcNewest || skipBuildCheck, distAt: new Date(distM).toISOString(), srcAt: new Date(srcNewest).toISOString() };
}
log(`   dist=${steps.freshness.distAt ?? '-'} src=${steps.freshness.srcAt ?? '-'} ok=${steps.freshness.ok}`);
if (!steps.freshness.ok) {
  summary.verdict = 'FAIL';
  summary.blockers.push('dist 落后于 src：请先执行 npm run build 并确认 4173 预览服务已重启（vite preview 会读新 dist）');
}

// ---------- 1) 独立逻辑单测 ----------
log('== 1) 独立逻辑单测（vitest） ==');
if (steps.freshness.ok) {
  const r = run('npx', ['vitest', 'run', '--config', 'qa/vitest.qa.config.ts'], 300000);
  const out = r.out;
  const m = out.match(/Tests\s+(\d+)\s+passed\s+\((\d+)\)/) || out.match(/Tests\s+(.+)/);
  const failed = /(\d+)\s+failed/.exec(out);
  steps.vitest = { status: r.status, summary: m ? m[0].trim() : '未解析到摘要', failed: failed ? Number(failed[1]) : 0 };
  log(`   exit=${r.status} ${steps.vitest.summary}`);
  if (r.status !== 0) {
    summary.verdict = 'FAIL';
    summary.blockers.push(`vitest 失败（exit=${r.status}），见 qa/logs/regress.log 末尾片段`);
    log(out.split('\n').filter((l) => /FAIL|AssertionError|expected|✗|×/.test(l)).slice(0, 30).join('\n'));
  }
}

// ---------- 2) P1 缺陷复现脚本 ----------
log('== 2) P1 取消审核竞态复现（A 引擎加载阶段 / B 识别阶段） ==');
if (steps.freshness.ok) {
  const r = run('node', ['qa/repro-cancel-stuck.mjs'], 300000);
  let data = null;
  try { data = JSON.parse(fs.readFileSync(path.join(LOG_DIR, 'repro-cancel-stuck.json'), 'utf8')); } catch { /* ignore */ }
  const A = data?.summary?.A_bootPhase;
  const B = data?.summary?.B_recognizingPhase;
  const errs = [...(A?.details ?? []), ...(B?.details ?? [])].flatMap((d) => d.errs ?? []);
  steps.repro = { status: r.status, A_stuck: A?.stuck ?? -1, A_rounds: A?.rounds ?? 0, B_stuck: B?.stuck ?? -1, B_rounds: B?.rounds ?? 0, pageErrors: errs.length, errSample: errs.slice(0, 3) };
  log(`   A: ${steps.repro.A_stuck}/${steps.repro.A_rounds} 卡死 · B: ${steps.repro.B_stuck}/${steps.repro.B_rounds} 卡死 · 报错 ${errs.length}`);
  if (steps.repro.A_stuck !== 0 || steps.repro.B_stuck !== 0) {
    summary.verdict = 'FAIL';
    summary.blockers.push(`P1 仍可复现：A ${steps.repro.A_stuck}/${steps.repro.A_rounds}、B ${steps.repro.B_stuck}/${steps.repro.B_rounds} 卡在「取消审核」`);
  }
  if (errs.length) {
    summary.verdict = 'FAIL';
    summary.blockers.push(`复现脚本捕获到 ${errs.length} 条页面/控制台报错：${errs.slice(0, 2).join(' | ')}`);
  }
}

// ---------- 3) 端到端全量 ----------
log('== 3) 端到端全量（qa/verify.mjs） ==');
if (steps.freshness.ok) {
  const t0 = Date.now();
  const r = run('node', ['qa/verify.mjs'], 900000);
  let res = null;
  try { res = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa', 'verify-result.json'), 'utf8')); } catch { /* ignore */ }
  const list = res?.results ?? [];
  const fails = list.filter((x) => x.status === 'FAIL');
  const pass = list.filter((x) => x.status === 'PASS').length;
  const info = list.filter((x) => x.status === 'INFO').length;
  const errs = (res?.pageErrors ?? []).length + (res?.consoleErrorsAll ?? res?.consoleErrors ?? []).length;
  steps.verify = { exit: r.status, pass, fail: fails.length, info, pageErrors: (res?.pageErrors ?? []).length, consoleErrors: (res?.consoleErrorsAll ?? res?.consoleErrors ?? []).length, externalRequests: (res?.externalRequests ?? []).length, durationSec: Math.round((Date.now() - t0) / 1000), failIds: fails.map((f) => f.id), failDesc: fails.map((f) => `${f.id} ${f.desc} :: ${String(f.detail ?? '').slice(0, 300)}`) };
  log(`   PASS ${pass} / FAIL ${fails.length} / INFO ${info} · pageerror ${steps.verify.pageErrors} · console error ${steps.verify.consoleErrors} · 外部请求 ${steps.verify.externalRequests} · 用时 ${steps.verify.durationSec}s`);
  for (const f of fails) log(`   FAIL ${f.id} ${f.desc} :: ${String(f.detail ?? '').slice(0, 300)}`);
  if (fails.length || errs || steps.verify.externalRequests || r.status !== 0) {
    summary.verdict = 'FAIL';
    if (fails.length) summary.blockers.push(`端到端 ${fails.length} 项失败：${fails.map((f) => f.id).join(', ')}`);
    if (errs) summary.blockers.push(`端到端期间出现 ${errs} 条 pageerror/console error`);
    if (steps.verify.externalRequests) summary.blockers.push(`端到端期间出现 ${steps.verify.externalRequests} 个非本机请求`);
    if (r.status !== 0) summary.blockers.push(`verify.mjs exit=${r.status}`);
  }
}

summary.finishedAt = new Date().toISOString();
log(`== 结论：${summary.verdict} ==`);
for (const b of summary.blockers) log(`   * ${b}`);
fs.writeFileSync(path.join(LOG_DIR, 'regress.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(LOG_DIR, 'regress.log'), lines.join('\n') + '\n');
process.exit(summary.verdict === 'PASS' ? 0 : 1);
