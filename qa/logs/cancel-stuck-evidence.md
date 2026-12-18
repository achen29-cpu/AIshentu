# 缺陷证据：取消审核后顶栏卡在「取消审核」（需刷新页面）

- 发现人：QA（Edward / software-qa-engineer）
- 被测版本：工作区当前 dist（index-BW1YRmXA.js）+ 预览服务 http://127.0.0.1:4173/
- 复现脚本：`node qa/repro-cancel-stuck.mjs`（结果写入 `qa/logs/repro-cancel-stuck.json`）
- 截图：`qa/shots/25-cancel-stuck-bug.png`（场景 A 卡死态）、`qa/shots/26-cancel-stuck-bug-recognizing.png`（场景 B 正常态）

## 现象

在 OCR 引擎仍在初始化阶段（点击「开始审核」或「生成演示图片并一键体验」后约 0–2 秒内）点击「取消审核」：

1. 队列正确回退：5 张全部变「待审核」，Toast 弹出「已取消审核，已完成 0/5 张」；
2. 但顶栏按钮在约 15–40ms 后从「开始审核」翻回红色「取消审核」；
3. 之后再点「取消审核」无任何反应（无 Toast、无状态变化），页面上没有「开始审核」按钮，无法再次发起审核，只能刷新页面。

## 复现结果（2026-12-17 实测）

| 场景 | 取消时机 | 轮次 | 卡死次数 |
| --- | --- | --- | --- |
| A 引擎加载阶段 | 点开始后 ~350ms | 4 | **4** |
| B 识别进行中 | 首张完成后、第二张识别中 | 3 | 0 |

`qa/verify.mjs` 的 B10.1 / B10.2 用例同样稳定失败（138 PASS / 2 FAIL，失败项均为该缺陷）。

## 状态时间线（页面内 20ms 采样，场景 A，多轮一致）

```
t=0ms    btn=取消审核  toast=已添加 5 张图片  stage=初始化识别引擎 0%
t=20ms   btn=取消审核  toast=已添加 5 张图片  stage=加载语言模型 0%
t=85ms   btn=开始审核  toast=已取消审核，已完成 0/5 张   stage=（空）   ← finally 正常执行
t=122ms  btn=取消审核  toast=已取消审核，已完成 0/5 张   stage=（空）   ← 被迟到的进度回调翻回 active=true
```

## 疑似根因（源码，未修改）

- `src/App.tsx:301`：`createOcrWorker(reportProgress)` 把 `reportProgress` 作为**启动期**进度回调传入 worker；
- `src/lib/ocr.ts:109-121`：`let logger = onBootProgress`，该闭包在 worker 终止后仍指向 `reportProgress`；`terminate()`（`ocr.ts:143-149`）没有清空 logger；
- `src/App.tsx:409-421`：`cancelAudit` 立即 `handle.terminate()`，tesseract.js 在终止过程中仍派发至少一次启动期进度事件（`loading language traineddata` / `initializing api`）；
- `src/App.tsx:285-296`：`reportProgress` 无条件 `setRun({ active: true, ... })`，覆盖了 `startAudit` finally（`App.tsx:394-401`）里设置的 `active: false`；
- `src/App.tsx:410`：`cancelAudit` 在 `runningRef.current === false` 时直接 return，因此残留的「取消审核」按钮点击无响应 → 死路，只能刷新。

## 期望

取消完成后顶栏恢复「开始审核」，可立即再次发起审核；迟到的进度回调不得把运行态重新置为 active。

## 修复建议（供工程师参考）

1. `reportProgress` 增加守卫：`if (!runningRef.current || cancelRef.current) return;`，或引入 run 令牌（每次 `startAudit` 自增 runId，回调里比对 runId）；
2. `ocr.ts`：`terminate()` 中先 `logger = null`；`createWorker` 用可取消标志包裹 logger；`recognize` 的 finally 保持清空；
3. 可选：`cancelAudit` 在 `!runningRef.current` 时不静默 return，而是把 `run.active` 复位（兜底）。

## 回归验证方式

修复后执行（一条命令，含新鲜度守卫 + 单测 + 本缺陷复现 + 端到端全量）：

```bash
npm run build                 # vite preview 每次请求都读磁盘上的 dist，无需重启 4173 进程
node qa/regress.mjs           # 退出码 0 = PASS；结果见 qa/logs/regress.json / regress.log
```

分步等价于：

```bash
npx vitest run --config qa/vitest.qa.config.ts   # 29 例
node qa/repro-cancel-stuck.mjs                    # 期望 A 场景 stuck = 0/4、B 场景 0/3
node qa/verify.mjs                                # 期望 0 FAIL，B10.1/B10.2 通过
```
