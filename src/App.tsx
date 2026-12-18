import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Alert, Snackbar } from '@mui/material';
import { Upload } from 'lucide-react';
import TopBar from './components/TopBar';
import StatsBar from './components/StatsBar';
import ImageQueue from './components/ImageQueue';
import PreviewStage from './components/PreviewStage';
import DetailPanel from './components/DetailPanel';
import EmptyState from './components/EmptyState';
import RulesDialog from './components/RulesDialog';
import ImportRulesDialog from './components/ImportRulesDialog';
import AiSettingsDialog from './components/AiSettingsDialog';
import AiRuleDialog from './components/AiRuleDialog';
import { computeReviewSummary, deriveStatus, matchesFilter, STATUS_LABEL } from './lib/audit';
import { matchAiFindings, matchAiQuotes, mergeAiResults, runAiAssist, shouldTriggerAi } from './lib/ai';
import {
  buildRuleDraftFromFinding,
  buildRuleDraftFromHit,
  findFindingForHit,
  rematchItemWithRules,
  upsertRuleFromDraft,
} from './lib/ruleSuggestion';
import type { RuleDraftFromAi, UpsertRuleFromDraftResult } from './lib/ruleSuggestion';
import {
  isAiReady,
  loadAiSettings,
  normalizeAiSettings,
  saveAiSettings,
} from './lib/aiSettings';
import type { AiSettings } from './lib/aiSettings';
import { generateDemoImages } from './lib/demoImages';
import { collectDroppedFiles, extractClipboardImageFiles, readClipboardImages, renamePastedImageFile, validateImageFile } from './lib/files';
import { matchOcr } from './lib/matcher';
import {
  OcrCancelledError,
  buildOcrResult,
  createOcrWorker,
  isOcrCancelledError,
  loadImageElement,
  preprocessImage,
  translateOcrStatus,
} from './lib/ocr';
import type { OcrProgress, OcrWorkerHandle } from './lib/ocr';
import {
  cloneBuiltinRules,
  downloadRuleTemplateCsv,
  downloadRuleTemplateXlsx,
  parseRuleFile,
} from './lib/rules';
import {
  clearStoredRules,
  loadConcurrency,
  loadStoredRules,
  saveConcurrency,
  saveStoredRules,
} from './lib/storage';
import { runExport } from './lib/export';
import { cn, makeId } from './lib/utils';
import type {
  AiFinding,
  AiTrigger,
  ExportKind,
  HumanReview,
  ImageItem,
  MatchHit,
  OcrResult,
  ParsedRuleFile,
  QueueFilter,
  Rule,
} from './lib/types';

type ToastSeverity = 'success' | 'info' | 'warning' | 'error';

interface ToastState {
  open: boolean;
  message: string;
  severity: ToastSeverity;
}

interface RunState {
  active: boolean;
  total: number;
  done: number;
  /** 0-1 总体进度 */
  progress: number;
  stage: string;
  currentName: string;
}

const IDLE_RUN: RunState = { active: false, total: 0, done: 0, progress: 0, stage: '', currentName: '' };

/** addFiles 选项：粘贴上传时自动选中新图并替换 toast 文案 */
interface AddFilesOptions {
  /** 添加后自动选中新添加的第一张有效图 */
  selectNew?: boolean;
  /** 来源：paste 时 toast 文案为「已粘贴添加 N 张图片」 */
  source?: 'paste';
}

/** 取错误的可读文本（tesseract.js 的 job 失败可能直接抛字符串） */
function rawErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return (raw || '').trim() || '未知错误';
}

/** 把 OCR 异常转成展示给用户的中文原因（已带 OCR 前缀时不重复添加） */
function describeOcrError(error: unknown, prefix = 'OCR 识别失败'): string {
  const text = rawErrorText(error);
  return /^OCR /.test(text) ? text : `${prefix}：${text}`;
}

/**
 * 取消时优雅终止 worker：先等在途识别落定（最多 800ms）再 terminate。
 * 若在识别任务尚未真正投递到 worker 时就销毁 worker，tesseract.js 内部会向已销毁的 worker
 * 发送消息（postMessage of null）；等待落定可避免这类取消期噪声。
 */
async function terminateGracefully(
  handle: OcrWorkerHandle,
  pending: Promise<unknown> | null,
): Promise<void> {
  if (pending) {
    await Promise.race([
      pending.catch(() => undefined),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 800);
      }),
    ]);
  }
  try {
    await handle.terminate();
  } catch {
    /* handle.terminate 内部已吞异常，这里再兜一层 */
  }
}

export default function App() {
  /* ------------------------------- 规则库 ------------------------------- */
  const [rules, setRules] = useState<Rule[]>(() => loadStoredRules());
  const rulesRef = useRef<Rule[]>(rules);

  /* ------------------------------- AI 兜底 ------------------------------- */
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadAiSettings());
  const aiSettingsRef = useRef<AiSettings>(aiSettings);
  const [aiOpen, setAiOpen] = useState(false);
  /** 正在手动 AI 复核的图片 id（null 表示没有手动 AI 任务） */
  const [manualAiId, setManualAiId] = useState<string | null>(null);
  const manualAiAbortRef = useRef<AbortController | null>(null);
  /** 批量审核会话中的 AI 请求中止控制器（取消审核时 abort） */
  const aiRunAbortRef = useRef<AbortController | null>(null);

  /* ------------------------------- 图片队列 ------------------------------ */
  const [items, setItems] = useState<ImageItem[]>([]);
  const itemsRef = useRef<ImageItem[]>(items);

  /* ------------------------------- 界面状态 ------------------------------ */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeHitId, setActiveHitId] = useState<string | null>(null);
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [showBoxes, setShowBoxes] = useState(true);
  const [showWords, setShowWords] = useState(false);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [concurrency, setConcurrency] = useState<number>(() => loadConcurrency());
  const [rulesOpen, setRulesOpen] = useState(false);
  const [importState, setImportState] = useState<ParsedRuleFile | null>(null);
  /** AI 发现 → 沉淀为规则：弹窗草稿（null 表示弹窗关闭） */
  const [ruleDraft, setRuleDraft] = useState<RuleDraftFromAi | null>(null);
  /** 打开沉淀弹窗时选中的图片 id（用于确认后对该图立即复验，避免用户切换选中导致复验错图） */
  const [ruleDraftItemId, setRuleDraftItemId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [run, setRun] = useState<RunState>(IDLE_RUN);
  const [toast, setToast] = useState<ToastState>({ open: false, message: '', severity: 'info' });

  /* ------------------------------- 运行时引用 ---------------------------- */
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const runningRef = useRef(false);
  const cancelRef = useRef(false);
  const handlesRef = useRef<OcrWorkerHandle[]>([]);
  const cancelSignalRef = useRef<{ reject: (error: Error) => void } | null>(null);
  /** 审核会话令牌：每次开始自增，迟到的进度 / 收尾回调比对令牌后丢弃 */
  const runIdRef = useRef(0);
  /** 当前会话的引擎初始化中止控制器（取消时 abort） */
  const bootAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    // tesseract.js 在 worker 被销毁的瞬间仍可能向已销毁的 worker 发送消息（其内部 send() 未 await），
    // 产生「Cannot read properties of null (reading 'postMessage')」的未处理 Promise 拒绝。
    // 这是取消 / 终止时的良性噪声，不影响结果；这里定向吞掉，避免控制台报错。
    const isTeardownNoise = (reason: unknown): boolean => {
      const text = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason ?? '');
      return /postMessage/i.test(text) && /null|undefined/i.test(text);
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
      if (isTeardownNoise(event.reason)) event.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => window.removeEventListener('unhandledrejection', onUnhandledRejection);
  }, []);

  useEffect(() => {
    rulesRef.current = rules;
    saveStoredRules(rules);
  }, [rules]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    aiSettingsRef.current = aiSettings;
  }, [aiSettings]);

  // 卸载时中止仍在进行的 AI 请求，避免迟到回调写状态
  useEffect(() => {
    return () => {
      try {
        manualAiAbortRef.current?.abort();
      } catch {
        /* 忽略 */
      }
      try {
        aiRunAbortRef.current?.abort();
      } catch {
        /* 忽略 */
      }
    };
  }, []);

  useEffect(() => {
    setActiveHitId(null);
    setZoom('fit');
  }, [selectedId]);

  const showToast = useCallback((message: string, severity: ToastSeverity = 'info'): void => {
    setToast({ open: true, message, severity });
  }, []);

  /* ------------------------------- 队列操作 ------------------------------ */
  const updateItem = useCallback((id: string, patch: Partial<ImageItem>): void => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  /** 中止手动 AI 复核（移除图片 / 清空队列时调用，保证不悬挂、不写到已移除项） */
  const abortManualAi = useCallback((): void => {
    try {
      manualAiAbortRef.current?.abort();
    } catch {
      /* 忽略 */
    }
    manualAiAbortRef.current = null;
    setManualAiId(null);
  }, []);

  const addFiles = useCallback(
    async (files: File[], options: AddFilesOptions = {}): Promise<ImageItem[]> => {
      const candidates = files.filter((file) => file && !file.name.startsWith('.'));
      if (!candidates.length) return [];
      const created: ImageItem[] = [];
      const addedAt = Date.now();
      for (const file of candidates) {
        const id = makeId('img');
        const base: ImageItem = {
          id,
          name: file.name,
          size: file.size,
          type: file.type,
          url: '',
          width: 0,
          height: 0,
          status: 'failed',
          matches: [],
          humanReview: 'none',
          addedAt,
        };
        const validationError = validateImageFile(file);
        if (validationError) {
          created.push({ ...base, status: 'failed', error: validationError });
          continue;
        }
        const url = URL.createObjectURL(file);
        try {
          const image = await loadImageElement(url);
          const width = image.naturalWidth || image.width;
          const height = image.naturalHeight || image.height;
          if (!width || !height) throw new Error('invalid size');
          created.push({ ...base, url, width, height, status: 'pending' });
        } catch {
          URL.revokeObjectURL(url);
          created.push({ ...base, status: 'failed', error: '图片解码失败，文件可能已损坏' });
        }
      }
      setItems((prev) => [...prev, ...created]);
      setSelectedId((prev) => {
        if (options.selectNew === true) {
          // 粘贴上传：自动选中新添加的第一张有效图（无有效图则第一张）
          const fresh = created.find((item) => item.url) ?? created[0];
          return fresh ? fresh.id : prev;
        }
        if (prev) return prev;
        const first = created.find((item) => item.url);
        return first ? first.id : null;
      });
      const okCount = created.filter((item) => item.url).length;
      const failCount = created.length - okCount;
      const verb = options.source === 'paste' ? '已粘贴添加' : '已添加';
      if (failCount > 0) {
        showToast(
          `${verb} ${okCount} 张图片，${failCount} 个文件校验未通过（已标记为识别失败，可查看原因）`,
          'warning',
        );
      } else {
        showToast(`${verb} ${okCount} 张图片`, 'success');
      }
      return created;
    },
    [showToast],
  );

  const removeItem = useCallback(
    (id: string): void => {
      // 审核进行中不移除：避免「已计数条目」与队列实际条目不一致、或对象 URL 在识别中被 revoke
      if (runningRef.current) {
        showToast('正在审核中，请先取消审核或等待完成后再移除图片', 'warning');
        return;
      }
      if (manualAiAbortRef.current) abortManualAi();
      const target = itemsRef.current.find((item) => item.id === id);
      if (target?.url) URL.revokeObjectURL(target.url);
      setItems((prev) => prev.filter((item) => item.id !== id));
      setSelectedId((prev) => {
        if (prev !== id) return prev;
        const rest = itemsRef.current.filter((item) => item.id !== id);
        return rest.length ? rest[0].id : null;
      });
    },
    [abortManualAi, showToast],
  );

  const clearAll = useCallback((): void => {
    if (runningRef.current) {
      showToast('正在审核中，请先取消审核再清空队列', 'warning');
      return;
    }
    if (manualAiAbortRef.current) abortManualAi();
    itemsRef.current.forEach((item) => {
      if (item.url) URL.revokeObjectURL(item.url);
    });
    setItems([]);
    setSelectedId(null);
    setActiveHitId(null);
    setFilter('all');
    setQuery('');
  }, [abortManualAi, showToast]);

  /* ------------------------------- OCR 审核流程 --------------------------- */
  const startAudit = useCallback(
    async (explicit?: ImageItem[]): Promise<void> => {
      if (runningRef.current) return;
      if (manualAiAbortRef.current) {
        showToast('AI 复核进行中，请稍候', 'warning');
        return;
      }
      const source = explicit ?? itemsRef.current;
      const targets = source.filter((item) => item.url && item.width > 0);
      if (!targets.length) {
        showToast('队列中没有可识别的图片', 'info');
        return;
      }
      if (!rulesRef.current.some((rule) => rule.enabled)) {
        showToast('当前没有启用的规则，所有图片将直接判为通过，可在规则库中启用规则', 'warning');
      }
      const aiCfg = aiSettingsRef.current;
      if (aiCfg.enabled && !isAiReady(aiCfg)) {
        showToast('已开启 AI 兜底但未配置 API Key，本次将跳过 AI 识图', 'warning');
      }

      // 会话令牌：每次开始自增；迟到的进度 / 收尾回调必须比对令牌，过期一律丢弃
      runIdRef.current += 1;
      const runId = runIdRef.current;
      const isCurrentRun = (): boolean => runIdRef.current === runId;

      runningRef.current = true;
      cancelRef.current = false;
      const bootAbort = new AbortController();
      bootAbortRef.current = bootAbort;
      const aiAbort = new AbortController();
      aiRunAbortRef.current = aiAbort;
      const total = targets.length;
      const laneCount = Math.max(1, Math.min(concurrency, total));
      const laneProgress: number[] = new Array<number>(laneCount).fill(0);
      let completed = 0;

      const targetIds = new Set(targets.map((item) => item.id));
      setItems((prev) =>
        prev.map((item) =>
          targetIds.has(item.id)
            ? {
                ...item,
                status: 'pending',
                error: undefined,
                matches: [],
                ocr: undefined,
                ocrMs: undefined,
                ai: undefined,
                humanReview: 'none',
              }
            : item,
        ),
      );
      setRun({
        active: true,
        total,
        done: 0,
        progress: 0,
        stage: '准备识别引擎',
        currentName: targets[0].name,
      });

      let rejectCancel: (error: Error) => void = () => undefined;
      const cancelSignal = new Promise<never>((_, reject) => {
        rejectCancel = reject;
      });
      cancelSignal.catch(() => undefined);
      cancelSignalRef.current = { reject: rejectCancel };

      const queue = [...targets];
      const sumLaneProgress = (): number => laneProgress.reduce((sum, value) => sum + value, 0);

      /**
       * 仅当「仍处于运行态 + 仍属于当前会话」时才更新运行进度。
       * 取消 / 结束之后迟到的进度回调一律丢弃，绝不把 active 重新置回 true。
       */
      const pushRun = (patch: Partial<RunState>): void => {
        if (!runningRef.current || !isCurrentRun()) return;
        setRun((prev) => ({ ...prev, active: true, ...patch }));
      };

      const lane = async (laneIndex: number): Promise<void> => {
        let handle: OcrWorkerHandle | null = null;
        let pendingRecognize: Promise<unknown> | null = null;
        try {
          while (!cancelRef.current) {
            const target = queue.shift();
            if (!target) break;
            updateItem(target.id, {
              status: 'processing',
              error: undefined,
              matches: [],
              ocr: undefined,
              ocrMs: undefined,
              ai: undefined,
              humanReview: 'none',
            });
            const startedAt = performance.now();
            let counted = false;
            /** OCR 成功时的结果（供 AI 兜底复用） */
            let ocrResult: OcrResult | null = null;
            let ocrHits: MatchHit[] = [];
            let ocrSucceeded = false;
            /** OCR 失败时的中文原因（供 AI 兜底拼接错误消息） */
            let ocrFailureMessage = '';

            const reportProgress = (progress: OcrProgress): void => {
              if (cancelRef.current || !isCurrentRun()) return;
              laneProgress[laneIndex] = Math.min(0.99, Math.max(0, progress.progress || 0));
              const overall = Math.min(0.99, (completed + sumLaneProgress()) / total);
              pushRun({
                total,
                done: completed,
                progress: overall,
                stage: translateOcrStatus(progress.status),
                currentName: target.name,
              });
            };

            try {
              let active: OcrWorkerHandle | null = handle;
              if (!active) {
                const bootPromise = createOcrWorker({
                  onBootProgress: reportProgress,
                  signal: bootAbort.signal,
                });
                // 若取消竞速先结束，稍后 createOcrWorker 的拒绝不应成为未处理拒绝
                bootPromise.catch(() => undefined);
                const created: OcrWorkerHandle = await Promise.race([bootPromise, cancelSignal]);
                active = created;
                handle = created;
                handlesRef.current.push(created);
              }
              const worker: OcrWorkerHandle = active;
              if (cancelRef.current) throw new OcrCancelledError();

              const pre = await preprocessImage(target.url);
              if (cancelRef.current) throw new OcrCancelledError();

              const recog = worker.recognize(pre.canvas, reportProgress);
              // 取消后该任务可能迟到地拒绝 / 不落定：提前挂处理器，避免未处理拒绝
              recog.catch(() => undefined);
              pendingRecognize = recog;
              const page = await Promise.race([recog, cancelSignal]);
              pendingRecognize = null;
              if (cancelRef.current) throw new OcrCancelledError();

              const ocr = buildOcrResult(page, pre);
              const hits = matchOcr(ocr, rulesRef.current);
              const status = deriveStatus(hits);
              const elapsed = Math.round(performance.now() - startedAt);
              updateItem(target.id, { status, ocr, matches: hits, ocrMs: elapsed, error: undefined });
              counted = true;
              ocrSucceeded = true;
              ocrResult = ocr;
              ocrHits = hits;
            } catch (error) {
              if (cancelRef.current || isOcrCancelledError(error)) {
                updateItem(target.id, { status: 'pending', matches: [], ocr: undefined, error: undefined });
              } else {
                ocrFailureMessage = describeOcrError(error);
                updateItem(target.id, {
                  status: 'failed',
                  error: ocrFailureMessage,
                  matches: [],
                });
                // 若 AI 兜底会接管（已开启且已配置 Key），失败计数推迟到 AI 结束后再记，避免取消时提前/重复计数
                const failureAiCfg = aiSettingsRef.current;
                counted = !(failureAiCfg.enabled && isAiReady(failureAiCfg));
              }
            } finally {
              laneProgress[laneIndex] = 0;
              if (counted) completed += 1;
              const overall = Math.min(0.99, (completed + sumLaneProgress()) / total);
              pushRun({
                total,
                done: completed,
                progress: overall,
                stage: cancelRef.current ? '正在取消…' : '整理审核结果',
                currentName: target.name,
              });
            }

            /* ---------------------- AI 兜底：OCR 成功路径 ---------------------- */
            if (ocrSucceeded && !cancelRef.current) {
              const cfg = aiSettingsRef.current;
              const trigger: AiTrigger | null = cfg.enabled
                ? shouldTriggerAi({
                    ocr: ocrResult ?? undefined,
                    ocrFailed: false,
                    hits: ocrHits,
                    always: cfg.always,
                  })
                : null;
              if (trigger) {
                if (!isAiReady(cfg)) {
                  updateItem(target.id, { ai: { status: 'skipped', trigger, reason: '未配置 API Key' } });
                } else {
                  updateItem(target.id, { ai: { status: 'running', trigger, model: cfg.model } });
                  pushRun({ stage: 'AI 识图中', currentName: target.name });
                  const ai = await runAiAssist({
                    url: target.url,
                    width: target.width,
                    height: target.height,
                    trigger,
                    settings: cfg,
                    rules: rulesRef.current,
                    signal: aiAbort.signal,
                  });
                  if (ai.status === 'ok') {
                    const aiQuotes = matchAiQuotes(ai, target.width, target.height, rulesRef.current);
                    const direct = matchAiFindings(ai.findings, rulesRef.current, target.width, target.height);
                    const merged = mergeAiResults(ocrHits, aiQuotes, direct);
                    if (!cancelRef.current && isCurrentRun()) {
                      // 保留已写入的本地 OCR 结果，仅补充 AI 识图与合并后的命中（AI 命中一律按疑似）
                      updateItem(target.id, { ai, matches: merged, status: deriveStatus(merged) });
                    } else {
                      updateItem(target.id, { ai: { status: 'cancelled', trigger, model: ai.model } });
                    }
                  } else if (ai.status === 'cancelled') {
                    updateItem(target.id, { ai });
                  } else {
                    // AI 失败不影响已完成的本地 OCR 结果
                    updateItem(target.id, { ai });
                  }
                }
              }
            }

            /* ---------------------- AI 兜底：OCR 失败路径 ---------------------- */
            if (!ocrSucceeded && ocrFailureMessage && !cancelRef.current) {
              const cfg = aiSettingsRef.current;
              if (cfg.enabled) {
                const trigger: AiTrigger = 'ocr-failed';
                if (!isAiReady(cfg)) {
                  updateItem(target.id, { ai: { status: 'skipped', trigger, reason: '未配置 API Key' } });
                } else {
                  updateItem(target.id, { ai: { status: 'running', trigger, model: cfg.model } });
                  pushRun({ stage: 'AI 识图中', currentName: target.name });
                  const ai = await runAiAssist({
                    url: target.url,
                    width: target.width,
                    height: target.height,
                    trigger,
                    settings: cfg,
                    rules: rulesRef.current,
                    signal: aiAbort.signal,
                  });
                  if (ai.status === 'ok') {
                    const aiQuotes = matchAiQuotes(ai, target.width, target.height, rulesRef.current);
                    const direct = matchAiFindings(ai.findings, rulesRef.current, target.width, target.height);
                    // 必须经过 mergeAiResults：转写命中标 origin: 'ai'、直接识别标 origin: 'ai-direct'，并重编 hit-1..n
                    //（AI 命中一律按疑似，绝不升级为违规）
                    const merged = mergeAiResults([], aiQuotes, direct);
                    if (!cancelRef.current && isCurrentRun()) {
                      // AI 明确表示「图片文字不可读」且没有任何命中：不能当作「通过」，保留 OCR 失败说明并交人工复核
                      const aiUnreadable = ai.readable === 'unreadable' && merged.length === 0;
                      updateItem(target.id, {
                        ai,
                        matches: merged,
                        status: aiUnreadable ? 'failed' : deriveStatus(merged),
                        ocr: undefined,
                        error: aiUnreadable
                          ? `${ocrFailureMessage}；AI 识图未能读出图片文字，请人工复核`
                          : undefined,
                      });
                    } else {
                      updateItem(target.id, { ai: { status: 'cancelled', trigger, model: ai.model } });
                    }
                  } else if (ai.status === 'cancelled') {
                    if (cancelRef.current || aiAbort.signal.aborted) {
                      // 取消：回退为待审核，保留已取消标记，不计入失败
                      updateItem(target.id, {
                        status: 'pending',
                        matches: [],
                        ocr: undefined,
                        error: undefined,
                        ai: { status: 'cancelled', trigger, model: ai.model },
                      });
                    } else {
                      updateItem(target.id, { ai });
                    }
                  } else {
                    updateItem(target.id, {
                      ai,
                      status: 'failed',
                      matches: [],
                      error: `${ocrFailureMessage}；AI 识图失败：${ai.error ?? '未知错误'}`,
                    });
                  }
                  // AI 接管后补记本张的完成计数（原先推迟，见 catch 分支）
                  if (!counted) {
                    counted = true;
                    if (!cancelRef.current && ai.status !== 'cancelled') {
                      completed += 1;
                      pushRun({
                        total,
                        done: completed,
                        progress: Math.min(0.99, (completed + sumLaneProgress()) / total),
                        stage: '整理审核结果',
                        currentName: target.name,
                      });
                    }
                  }
                }
              }
            }

            if (cancelRef.current) break;
          }
        } catch (error) {
          // 通道级异常（如引擎初始化失败）：把队列中剩余任务标记为失败，避免悬挂
          if (!cancelRef.current && !isOcrCancelledError(error)) {
            const message = describeOcrError(error, 'OCR 引擎初始化失败');
            console.warn('[ocr] 通道异常', error);
            let rest = queue.shift();
            while (rest) {
              updateItem(rest.id, {
                status: 'failed',
                error: message,
                matches: [],
              });
              completed += 1;
              rest = queue.shift();
            }
          }
        } finally {
          if (handle) {
            handlesRef.current = handlesRef.current.filter((worker) => worker !== handle);
            await terminateGracefully(handle, pendingRecognize);
          }
        }
      };

      try {
        await Promise.all(Array.from({ length: laneCount }, (_, index) => lane(index)));
      } finally {
        const cancelled = cancelRef.current;
        setItems((prev) =>
          prev.map((item) =>
            item.status === 'processing' ? { ...item, status: 'pending' as const } : item,
          ),
        );
        runningRef.current = false;
        cancelRef.current = false;
        cancelSignalRef.current = null;
        bootAbortRef.current = null;
        aiRunAbortRef.current = null;
        handlesRef.current = [];
        if (isCurrentRun()) {
          setRun({
            active: false,
            total,
            done: completed,
            progress: 1,
            stage: cancelled ? '已取消' : '审核完成',
            currentName: '',
          });
          if (cancelled) showToast(`已取消审核，已完成 ${completed}/${total} 张`, 'info');
          else showToast(`审核完成：共 ${completed}/${total} 张`, 'success');
        }
      }
    },
    [concurrency, showToast, updateItem],
  );

  const cancelAudit = useCallback((): void => {
    if (!runningRef.current) {
      // 兜底复位：即使运行态已结束（例如迟到的收尾），也确保顶栏回到「开始审核」，不会卡死
      setRun((prev) =>
        prev.active ? { ...prev, active: false, currentName: '', stage: prev.stage || '已取消' } : prev,
      );
      return;
    }
    cancelRef.current = true;
    try {
      // 中止仍在初始化中的引擎（createOcrWorker 会立即以 OcrCancelledError 拒绝，迟到的 worker 会被终止）
      bootAbortRef.current?.abort();
    } catch {
      /* 忽略 */
    }
    try {
      // 中止在途的 AI 识图请求（runAiAssist 会以 cancelled 结果返回，不抛出）
      aiRunAbortRef.current?.abort();
    } catch {
      /* 忽略 */
    }
    try {
      cancelSignalRef.current?.reject(new OcrCancelledError());
    } catch {
      /* 忽略 */
    }
    // 不在此处直接 terminate worker：各通道会在在途识别落定（或 800ms 宽限）后自行终止，
    // 避免 tesseract.js 向已销毁的 worker 发送消息（postMessage of null）。
    setRun((prev) => (prev.active ? { ...prev, stage: '正在取消…' } : prev));
  }, []);

  const startAll = useCallback((): void => {
    if (runningRef.current) return;
    const all = itemsRef.current;
    const pending = all.filter(
      (item) => item.url && item.width > 0 && (item.status === 'pending' || item.status === 'failed'),
    );
    if (pending.length) {
      void startAudit(pending);
      return;
    }
    const valid = all.filter((item) => item.url && item.width > 0);
    if (valid.length) {
      void startAudit(valid);
      return;
    }
    showToast('请先添加可识别的图片', 'info');
  }, [showToast, startAudit]);

  const startSingle = useCallback(
    (id: string): void => {
      if (runningRef.current) {
        showToast('正在审核中，请等待当前批次结束或取消审核', 'warning');
        return;
      }
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item) return;
      if (!item.url || item.width <= 0) {
        showToast('该文件未通过校验，无法识别；请移除后重新添加', 'warning');
        return;
      }
      void startAudit([item]);
    },
    [showToast, startAudit],
  );

  const handleDemo = useCallback(async (): Promise<void> => {
    if (runningRef.current) {
      showToast('正在审核中，请稍候', 'warning');
      return;
    }
    try {
      setGenerating(true);
      const files = await generateDemoImages();
      const created = await addFiles(files);
      const targets = created.filter((item) => item.url);
      if (targets.length) {
        setFilter('all');
        setQuery('');
        setSelectedId(targets[0].id);
        setActiveHitId(null);
        void startAudit(targets);
      }
    } catch (error) {
      showToast(`演示图片生成失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setGenerating(false);
    }
  }, [addFiles, showToast, startAudit]);

  /* ------------------------------- 文件选择与拖拽 ------------------------- */
  const handleInputChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      event.target.value = '';
      if (files.length) await addFiles(files);
    },
    [addFiles],
  );

  const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }, []);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }, []);

  const handleDrop = useCallback(
    async (event: DragEvent<HTMLDivElement>): Promise<void> => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
      if (!event.dataTransfer) return;
      try {
        const files = await collectDroppedFiles(event.dataTransfer);
        if (files.length) await addFiles(files);
        else showToast('未检测到可导入的文件', 'info');
      } catch (error) {
        showToast(`读取拖拽文件失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [addFiles, showToast],
  );

  /* ------------------------------- 粘贴上传（Ctrl+V） --------------------- */
  /** 把粘贴得到的图片文件加入队列：自动选中新图并重置筛选 / 搜索 / 选中命中 */
  const handlePastedFiles = useCallback(
    async (files: File[]): Promise<void> => {
      if (runningRef.current) {
        showToast('正在审核中，请等待完成或取消审核后再粘贴添加', 'warning');
        return;
      }
      if (!files.length) return;
      const now = new Date();
      const renamed = files.map((file, index) => renamePastedImageFile(file, index, now));
      const created = await addFiles(renamed, { selectNew: true, source: 'paste' });
      if (!created.length) return;
      setFilter('all');
      setQuery('');
      setActiveHitId(null);
    },
    [addFiles, showToast],
  );

  /** 「粘贴图片」按钮：通过异步剪贴板 API 读取图片（不支持 / 无权限时提示用 Ctrl+V） */
  const handlePasteClick = useCallback(async (): Promise<void> => {
    if (runningRef.current) {
      showToast('正在审核中，请等待完成或取消审核后再粘贴添加', 'warning');
      return;
    }
    const files = await readClipboardImages();
    if (!files.length) {
      showToast('剪贴板中没有图片：请先截图或复制图片，再按 Ctrl+V 粘贴', 'info');
      return;
    }
    await handlePastedFiles(files);
  }, [handlePastedFiles, showToast]);

  // 全局 Ctrl+V 粘贴图片：弹窗打开时不劫持；可编辑控件里有文本时让用户正常粘贴文本
  useEffect(() => {
    const handler = (event: ClipboardEvent): void => {
      if (rulesOpen || importState || aiOpen || ruleDraft) return;
      const clipboard = event.clipboardData ?? null;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        const editable =
          tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
        if (editable) {
          const text = clipboard?.getData('text/plain') ?? '';
          if (text.trim() !== '') return; // 让用户正常粘贴文本到搜索框 / 输入框
        }
      }
      const files = extractClipboardImageFiles(clipboard);
      if (!files.length) return;
      event.preventDefault();
      void handlePastedFiles(files);
    };
    window.addEventListener('paste', handler);
    return () => window.removeEventListener('paste', handler);
  }, [aiOpen, handlePastedFiles, importState, ruleDraft, rulesOpen]);

  /* ------------------------------- 人工复核 / 导出 ------------------------ */
  const handleReview = useCallback(
    (review: HumanReview): void => {
      if (!selectedId) return;
      setItems((prev) =>
        prev.map((item) => (item.id === selectedId ? { ...item, humanReview: review } : item)),
      );
    },
    [selectedId],
  );

  const handleExport = useCallback(
    (kind: ExportKind): void => {
      if (!itemsRef.current.length) {
        showToast('暂无可导出的审核结果', 'info');
        return;
      }
      try {
        runExport(kind, itemsRef.current, rulesRef.current);
        showToast('报告已生成，开始下载', 'success');
      } catch (error) {
        showToast(`导出失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [showToast],
  );

  /* ------------------------------- AI 兜底操作 --------------------------- */
  /** 保存 AI 设置（弹窗回调）：写入本机存储、同步引用、关闭弹窗并提示 */
  const handleSaveAiSettings = useCallback(
    (next: AiSettings): void => {
      const normalized = normalizeAiSettings(next);
      aiSettingsRef.current = normalized;
      setAiSettings(normalized);
      saveAiSettings(normalized);
      setAiOpen(false);
      showToast(normalized.enabled ? 'AI 兜底已开启（DeepSeek）' : 'AI 设置已保存', 'success');
    },
    [showToast],
  );

  /** 手动对当前选中的图片执行 AI 复核：AI 只转写文字，命中一律按疑似处理 */
  const handleAiReview = useCallback(async (): Promise<void> => {
    const id = selectedId;
    if (!id) return;
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target) return;
    if (!target.url || target.width <= 0 || target.height <= 0) {
      showToast('该图片未通过校验，无法调用 AI 复核', 'warning');
      return;
    }
    if (runningRef.current || manualAiAbortRef.current) {
      showToast('AI 复核进行中，请稍候', 'warning');
      return;
    }
    const cfg = aiSettingsRef.current;
    if (!isAiReady(cfg)) {
      setAiOpen(true);
      showToast('请先启用 AI 兜底并填写 DeepSeek API Key', 'warning');
      return;
    }
    const controller = new AbortController();
    manualAiAbortRef.current = controller;
    setManualAiId(id);
    updateItem(id, { ai: { status: 'running', trigger: 'manual', model: cfg.model } });
    try {
      const ai = await runAiAssist({
        url: target.url,
        width: target.width,
        height: target.height,
        trigger: 'manual',
        settings: cfg,
        rules: rulesRef.current,
        signal: controller.signal,
      });
      const latest = itemsRef.current.find((item) => item.id === id);
      // 图片已被移除 / 清空：丢弃结果，不写到已移除项
      if (!latest) return;
      if (ai.status === 'ok') {
        const ocrHits = latest.ocr ? matchOcr(latest.ocr, rulesRef.current) : [];
        const aiQuotes = matchAiQuotes(ai, latest.width, latest.height, rulesRef.current);
        const direct = matchAiFindings(ai.findings, rulesRef.current, latest.width, latest.height);
        const merged = mergeAiResults(ocrHits, aiQuotes, direct);
        updateItem(id, { ai, matches: merged, status: deriveStatus(merged), error: undefined });
        showToast(
          direct.length > 0
            ? `AI 识图完成：直接识别 ${direct.length} 处疑似，转写 ${aiQuotes.length} 行`
            : `AI 识图完成：未发现疑似违规（转写 ${aiQuotes.length} 行）`,
          'success',
        );
      } else if (ai.status === 'cancelled') {
        updateItem(id, { ai: { status: 'cancelled', trigger: 'manual', model: ai.model } });
      } else {
        updateItem(id, { ai });
        showToast(ai.error ?? 'AI 识图失败', 'error');
      }
    } finally {
      if (manualAiAbortRef.current === controller) manualAiAbortRef.current = null;
      setManualAiId((prev) => (prev === id ? null : prev));
    }
  }, [selectedId, showToast, updateItem]);

  /* ------------------------ AI 发现 → 沉淀为规则（自优化） ---------------- */
  /** 点击「问题清单」某条 finding 的「沉淀为规则」：组装草稿并打开确认弹窗 */
  const handleSinkFinding = useCallback(
    (finding: AiFinding, index: number): void => {
      const id = selectedId;
      if (!id) return;
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item || !item.ai) return;
      setRuleDraftItemId(id);
      setRuleDraft(buildRuleDraftFromFinding(finding, index, rulesRef.current));
    },
    [selectedId],
  );

  /** 点击 AI 直接识别命中卡片上的「沉淀为规则 / 完善规则（加别名）」 */
  const handleSinkHit = useCallback(
    (hit: MatchHit): void => {
      const id = selectedId;
      if (!id) return;
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item) return;
      const found = findFindingForHit(item.ai, hit);
      setRuleDraftItemId(id);
      setRuleDraft(
        buildRuleDraftFromHit(hit, found ? found.finding : undefined, found ? found.index : -1, rulesRef.current),
      );
    },
    [selectedId],
  );

  /**
   * 弹窗确认：写入规则库（去重合并 / 启用 / 追加 AI 说明）→ 立即用当前图片已有 OCR 文本复验 →
   * 组合 toast 说明命中变化。不改变其他图片、不改 AI 结果、不改人工复核。
   */
  const handleConfirmRuleDraft = useCallback(
    (draft: RuleDraftFromAi): void => {
      let result: UpsertRuleFromDraftResult;
      try {
        result = upsertRuleFromDraft(rulesRef.current, draft);
      } catch (error) {
        showToast(error instanceof Error ? error.message : '规则写入失败', 'error');
        return;
      }
      const sourceItemId = ruleDraftItemId ?? selectedId;
      setRuleDraft(null);
      setRuleDraftItemId(null);

      if (result.action === 'unchanged') {
        showToast(`规则库已包含该表述（「${result.rule.term}」），无需重复添加`, 'info');
        return;
      }

      // 立即更新 ref 让后续审核用新规则；现有 useEffect 会把 rules 持久化到 localStorage
      rulesRef.current = result.rules;
      setRules(result.rules);

      const baseMessage = result.message;
      const target = sourceItemId ? itemsRef.current.find((item) => item.id === sourceItemId) : undefined;
      if (!target) {
        showToast(baseMessage, 'success');
        return;
      }
      if (!target.ocr) {
        showToast(`${baseMessage}；该图片无 OCR 文本可复验，后续审核将使用新规则`, 'success');
        return;
      }

      const rematched = rematchItemWithRules(target, result.rules);
      if (rematched.changed) {
        const nextItem = rematched.item;
        itemsRef.current = itemsRef.current.map((item) => (item.id === nextItem.id ? nextItem : item));
        setItems((prev) => prev.map((item) => (item.id === nextItem.id ? nextItem : item)));
        setActiveHitId(null);
      }
      const delta = rematched.ocrHitsAfter - rematched.ocrHitsBefore;
      if (delta > 0) {
        showToast(
          `${baseMessage}；当前图片 OCR 文本已命中 +${delta} 处，判定更新为「${STATUS_LABEL[rematched.item.status]}」`,
          'success',
        );
      } else {
        showToast(
          `${baseMessage}；当前图片 OCR 文本未命中该表述（可能未读出或读法不同），后续 OCR 读到相同表述时会自动命中`,
          'success',
        );
      }
    },
    [ruleDraftItemId, selectedId, showToast],
  );

  /* ------------------------------- 规则库操作 ---------------------------- */
  const handleToggleRule = useCallback((id: string): void => {
    setRules((prev) => prev.map((rule) => (rule.id === id ? { ...rule, enabled: !rule.enabled } : rule)));
  }, []);

  const handleDeleteRule = useCallback((id: string): void => {
    setRules((prev) => prev.filter((rule) => rule.id !== id));
  }, []);

  const handleAddRule = useCallback(
    (draft: Omit<Rule, 'id' | 'source' | 'enabled'>): void => {
      setRules((prev) => [
        ...prev,
        {
          ...draft,
          exceptions: draft.exceptions ?? [],
          id: makeId('rule'),
          enabled: true,
          source: 'custom',
        },
      ]);
      showToast('已新增自定义规则', 'success');
    },
    [showToast],
  );

  const handleResetRules = useCallback((): void => {
    clearStoredRules();
    setRules(cloneBuiltinRules());
    showToast('已恢复内置默认规则库', 'success');
  }, [showToast]);

  const handleRuleFile = useCallback(
    async (file: File): Promise<void> => {
      try {
        const buffer = await file.arrayBuffer();
        const parsed = parseRuleFile(file.name, buffer);
        setImportState(parsed);
      } catch (error) {
        showToast(error instanceof Error ? error.message : '规则文件解析失败', 'error');
      }
    },
    [showToast],
  );

  const applyImport = useCallback(
    (parsed: ParsedRuleFile, mode: 'append' | 'replace'): void => {
      setRules((prev) => (mode === 'replace' ? parsed.rules : [...prev, ...parsed.rules]));
      setImportState(null);
      showToast(
        mode === 'replace'
          ? `已覆盖导入 ${parsed.rules.length} 条规则`
          : `已追加 ${parsed.rules.length} 条规则`,
        'success',
      );
    },
    [showToast],
  );

  /* ------------------------------- 派生数据 ------------------------------ */
  const summary = useMemo(() => computeReviewSummary(items), [items]);

  const filterCounts = useMemo<Record<QueueFilter, number>>(
    () => ({
      all: items.length,
      violation: summary.violation,
      suspected: summary.suspected,
      passed: summary.passed,
      failed: summary.failed,
      pending: summary.pending + summary.processing,
      unreviewed: summary.unreviewed,
    }),
    [items.length, summary],
  );

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return items.filter(
      (item) => matchesFilter(item, filter) && (keyword === '' || item.name.toLowerCase().includes(keyword)),
    );
  }, [items, filter, query]);

  const orderMap = useMemo(() => {
    const map: Record<string, number> = {};
    items.forEach((item, index) => {
      map[item.id] = index + 1;
    });
    return map;
  }, [items]);

  const selected = useMemo(() => items.find((item) => item.id === selectedId) ?? null, [items, selectedId]);

  const goRelative = useCallback(
    (delta: number): void => {
      if (!filtered.length) return;
      const currentIndex = filtered.findIndex((item) => item.id === selectedId);
      let nextIndex: number;
      if (currentIndex < 0) nextIndex = delta > 0 ? 0 : filtered.length - 1;
      else nextIndex = (currentIndex + delta + filtered.length) % filtered.length;
      setSelectedId(filtered[nextIndex].id);
    },
    [filtered, selectedId],
  );

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (rulesOpen || importState || aiOpen || ruleDraft) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        goRelative(-1);
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        goRelative(1);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [goRelative, rulesOpen, importState, aiOpen, ruleDraft]);

  const ruleEnabledCount = useMemo(() => rules.filter((rule) => rule.enabled).length, [rules]);
  const validCount = useMemo(() => items.filter((item) => item.url && item.width > 0).length, [items]);
  const aiReady = useMemo(() => isAiReady(aiSettings), [aiSettings]);
  const aiBusy = run.active || manualAiId !== null;

  let positionLabel = '';
  if (selected) {
    const indexInFiltered = filtered.findIndex((item) => item.id === selected.id);
    positionLabel =
      indexInFiltered >= 0
        ? `${indexInFiltered + 1} / ${filtered.length}`
        : `${orderMap[selected.id] ?? '-'} / ${items.length}`;
  }

  const selectedProgress =
    selected && selected.status === 'processing'
      ? { percent: run.progress, stage: run.stage || '识别图片文字' }
      : null;

  const handleConcurrencyChange = (value: number): void => {
    const next = value === 2 ? 2 : 1;
    setConcurrency(next);
    saveConcurrency(next);
  };

  /* --------------------------------- 渲染 -------------------------------- */
  return (
    <div
      className="app"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      <TopBar
        ruleTotal={rules.length}
        ruleEnabled={ruleEnabledCount}
        running={run.active}
        canStart={validCount > 0 && !run.active}
        hasItems={items.length > 0}
        queueCollapsed={queueCollapsed}
        concurrency={concurrency}
        aiEnabled={aiSettings.enabled}
        aiAlways={aiSettings.always}
        aiReady={aiReady}
        onStart={startAll}
        onCancel={cancelAudit}
        onOpenRules={() => setRulesOpen(true)}
        onOpenAi={() => setAiOpen(true)}
        onExport={handleExport}
        onConcurrencyChange={handleConcurrencyChange}
        onToggleQueue={() => setQueueCollapsed((prev) => !prev)}
      />

      {items.length > 0 && (
        <StatsBar summary={summary} filter={filter} onFilter={setFilter} />
      )}

      {items.length === 0 ? (
        <div className="main main-empty">
          <EmptyState
            ruleTotal={rules.length}
            ruleEnabled={ruleEnabledCount}
            generating={generating}
            onPickFiles={() => fileInputRef.current?.click()}
            onPickFolder={() => folderInputRef.current?.click()}
            onPaste={() => void handlePasteClick()}
            onDemo={() => void handleDemo()}
            onDownloadTemplateCsv={downloadRuleTemplateCsv}
            onDownloadTemplateXlsx={downloadRuleTemplateXlsx}
            onOpenRules={() => setRulesOpen(true)}
          />
        </div>
      ) : (
        <div className={cn('main', queueCollapsed && 'queue-collapsed')}>
          {!queueCollapsed && (
            <ImageQueue
              items={filtered}
              totalCount={items.length}
              orderMap={orderMap}
              filter={filter}
              filterCounts={filterCounts}
              onFilterChange={setFilter}
              query={query}
              onQueryChange={setQuery}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onRemove={removeItem}
              onAdd={() => fileInputRef.current?.click()}
              onAddFolder={() => folderInputRef.current?.click()}
              onPaste={() => void handlePasteClick()}
              onClear={clearAll}
              onCollapse={() => setQueueCollapsed(true)}
              busy={run.active}
            />
          )}

          <section className="panel preview-panel">
            {selected ? (
              <PreviewStage
                item={selected}
                positionLabel={positionLabel}
                activeHitId={activeHitId}
                onSelectHit={(id) => setActiveHitId(id)}
                onPrev={() => goRelative(-1)}
                onNext={() => goRelative(1)}
                onRetry={() => startSingle(selected.id)}
                onStart={() => startSingle(selected.id)}
                running={run.active}
                progress={selectedProgress}
                zoom={zoom}
                onZoomChange={setZoom}
                showBoxes={showBoxes}
                onToggleBoxes={() => setShowBoxes((prev) => !prev)}
                showWords={showWords}
                onToggleWords={() => setShowWords((prev) => !prev)}
              />
            ) : (
              <div className="preview-placeholder">
                <div className="preview-placeholder-title">请选择一张图片</div>
                <div className="preview-placeholder-text">
                  从左侧队列点击任意图片查看预览、违规框与命中详情。
                </div>
              </div>
            )}
          </section>

          <DetailPanel
            item={selected}
            activeHitId={activeHitId}
            onSelectHit={(id) => setActiveHitId(id)}
            onReview={handleReview}
            onRetry={() => selected && startSingle(selected.id)}
            onStart={() => selected && startSingle(selected.id)}
            running={run.active}
            aiSettings={aiSettings}
            onOpenAi={() => setAiOpen(true)}
            onAiReview={() => void handleAiReview()}
            aiBusy={aiBusy}
            onSinkFinding={handleSinkFinding}
            onSinkHit={handleSinkHit}
          />
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,.bmp,.gif,image/jpeg,image/png,image/webp,image/bmp,image/gif"
        multiple
        hidden
        onChange={(event) => void handleInputChange(event)}
      />
      <input
        ref={(element) => {
          folderInputRef.current = element;
          if (element) {
            element.setAttribute('webkitdirectory', '');
            element.setAttribute('directory', '');
          }
        }}
        type="file"
        multiple
        hidden
        onChange={(event) => void handleInputChange(event)}
      />

      <RulesDialog
        open={rulesOpen}
        onClose={() => setRulesOpen(false)}
        rules={rules}
        onToggle={handleToggleRule}
        onDelete={handleDeleteRule}
        onAdd={handleAddRule}
        onReset={handleResetRules}
        onUploadFile={(file) => void handleRuleFile(file)}
        onDownloadTemplateCsv={downloadRuleTemplateCsv}
        onDownloadTemplateXlsx={downloadRuleTemplateXlsx}
      />

      <ImportRulesDialog
        parsed={importState}
        existingCount={rules.length}
        onCancel={() => setImportState(null)}
        onApply={applyImport}
      />

      <AiSettingsDialog
        open={aiOpen}
        settings={aiSettings}
        onClose={() => setAiOpen(false)}
        onSave={handleSaveAiSettings}
      />

      <AiRuleDialog
        open={Boolean(ruleDraft)}
        draft={ruleDraft}
        existingRule={
          ruleDraft?.targetRuleId ? rules.find((rule) => rule.id === ruleDraft.targetRuleId) ?? null : null
        }
        rules={rules}
        onClose={() => {
          setRuleDraft(null);
          setRuleDraftItemId(null);
        }}
        onConfirm={handleConfirmRuleDraft}
      />

      {dragActive && (
        <div className="drop-overlay">
          <div className="drop-overlay-card">
            <Upload size={30} />
            <div className="drop-overlay-title">松开鼠标，导入图片</div>
            <div className="drop-overlay-text">
              支持多文件与文件夹 · JPG / JPEG / PNG / WEBP / BMP / GIF · 单张 ≤ 20MB · 也可直接 Ctrl+V 粘贴截图
            </div>
          </div>
        </div>
      )}

      <Snackbar
        open={toast.open}
        autoHideDuration={3800}
        onClose={() => setToast((prev) => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity={toast.severity}
          variant="filled"
          onClose={() => setToast((prev) => ({ ...prev, open: false }))}
          className="app-toast"
        >
          {toast.message}
        </Alert>
      </Snackbar>
    </div>
  );
}
