# v16 基线 QA 资产（已归档）

本目录是 **v16** 版本的端到端 / QA 脚本与验收产物，整体归档保留，**不随 v17 维护**。

## 为什么归档

v17 彻底移除了本地 OCR（tesseract.js）并把 AI 作为唯一审核引擎，同时调整了判定口径：

- 这些脚本大量依赖已删除的本地 OCR：`public/tessdata`、`public/tesseract`、`public/tesseract-core`、`data-testid` 里的 OCR 词框、详情面板的「OCR 全文」Tab、`ImageItem.ocr / ocrMs`、导出列「OCR全文 / OCR上下文」等；
- 这些用例断言的是 **v16 判定口径**（AI 命中一律「疑似」、不升级为违规），与 v17 的「AI 结论直接定级（红线/高→违规，中/低→疑似）」冲突，即使补上 OCR 资源也必然失败；
- 配置 `vitest.qa.config.ts` 的 `include: ['qa/*.qa.test.ts']` 只匹配 `qa/` 根目录，留在根目录会因为匹配不到任何文件让 `vitest` 以「No test files found」失败。

## 目录内容

| 项 | 说明 |
| --- | --- |
| `*.mjs` | v12–v16 的 Playwright 端到端脚本（`verify.mjs`、`verify-ai.mjs`、`verify-ai-always.mjs`、`verify-rule-sink.mjs`、`verify-paste.mjs`、`regress.mjs`、`repro-cancel-stuck.mjs`、`make-fixtures.mjs`、`capture-legacy-v1.mjs`） |
| `*.qa.test.ts` | v16 QA 用例（`engine` / `ai-fallback` / `ai-always` / `rule-sink` / `paste` / `rules` / `regulatory-v12`） |
| `vitest.qa.config.ts` | v16 的 QA vitest 配置 |
| `fixtures/` `downloads/` `shots/` `logs/` | 历史验收产物与测试夹具（v12–v16 的回归证据） |
| `*-result.json` | 历史脚本输出的结果快照 |

## 如何运行（需要时）

内容一字未改，但路径已经变化，直接运行会失败。需要复现 v16 行为时：

1. 检出 v16 的提交（或 v16 分支）运行，**推荐**；
2. 若必须在当前工作区运行，请先把 `vitest.qa.config.ts` 的 `include` 改为 `qa/legacy-v16/*.qa.test.ts`、`root` 指向仓库根，并注意 OCR 资源与 `ImageItem.ocr` 已不存在，多数用例仍会失败：

```bash
npx vitest run --config qa/legacy-v16/vitest.qa.config.ts
```

> 说明：`playwright-core` devDependency 仍然保留（本目录脚本与未来的 mock 端到端脚本可能需要）。
