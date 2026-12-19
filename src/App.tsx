import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Alert, Dialog, Snackbar } from '@mui/material';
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
import { aiStatusError, computeReviewSummary, deriveStatusFromAi, matchesFilter, STATUS_LABEL } from './lib/audit';
import { planImageTiles, AI_BATCH_CONFIRM_THRESHOLD, matchAiFindings, matchAiQuotes, mergeAiResults, runAiAssist } from './lib/ai';
import { computeImageHash } from './lib/aiCache';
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
import {
  collectDroppedFiles,
  extractClipboardImageFiles,
  loadImageElement,
  readClipboardImages,
  renamePastedImageFile,
  validateImageFile,
} from './lib/files';
import { cloneBuiltinRules, downloadRuleTemplateCsv } from './lib/rules';
import {
  clearStoredRules,
  loadConcurrency,
  loadStoredRules,
  normalizeConcurrency,
  saveConcurrency,
  saveStoredRules,
} from './lib/storage';
import { cn, makeId } from './lib/utils';
import type {
  AiFinding,
  ExportKind,
  HumanReview,
  ImageItem,
  MatchHit,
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
  /** 0-1 总体进度（按张数推进） */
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

/** 批量确认框状态（待审图片数 ≥ AI_BATCH_CONFIRM_THRESHOLD 时弹出） */
interface BatchConfirmState {
  tiles: number;
  count: number;
}

export default function App() {
  /* ------------------------------- 规则库 ------------------------------- */
  const [rules, setRules] = useState<Rule[]>(() => loadStoredRules());
  const rulesRef = useRef<Rule[]>(rules);

  /* ------------------------------- AI 设置 ------------------------------ */
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadAiSettings());
  const aiSettingsRef = useRef<AiSettings>(aiSettings);
  const [aiOpen, setAiOpen] = useState(false);
  /** 正在手动 AI 审核的图片 id（null 表示没有手动 AI 任务） */
  const [manualAiId, setManualAiId] = useState<string | null>(null);
  const manualAiAbortRef = useRef<AbortController | null>(null);
  /** 批量审核会话中的 AI 请求中止控制器（取消审核时 abort） */
  const aiRunAbortRef = useRef<AbortController | null>(null);
  /** 数据出境 / 费用二次确认：本会话已确认过就不再询问（不落盘） */
  const aiBatchConfirmedRef = useRef(false);
  const batchConfirmResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const [batchConfirm, setBatchConfirm] = useState<BatchConfirmState | null>(null);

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
  /** 审核会话令牌：每次开始自增，迟到的进度 / 收尾回调比对令牌后丢弃 */
  const runIdRef = useRef(0);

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

  /**
   * 所有审核入口的统一前置校验：未配置 API Key → toast + 打开 AI 设置弹窗 + 返回 false。
   * v17 起没有离线 / 纯本地审核路径，未配 Key 一律不进入审核。
   */
  const ensureAiReady = useCallback((): boolean => {
    if (isAiReady(aiSettingsRef.current)) return true;
    showToast('请先在 AI 设置中配置 DeepSeek API Key', 'warning');
    setAiOpen(true);
    return false;
  }, [showToast]);

  /** 批量确认框：待审数 ≥ 阈值且本会话未确认过时弹一次（promise 化） */
  const confirmBatch = useCallback((targets: ImageItem[]): Promise<boolean> => {
    const count = targets.length;
    const tiles = targets.reduce((sum, t) => sum + planImageTiles(t.width, t.height).length, 0);
    if (tiles === count && (count < AI_BATCH_CONFIRM_THRESHOLD || aiBatchConfirmedRef.current)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      batchConfirmResolverRef.current = resolve;
      setBatchConfirm({ count, tiles });
    });
  }, []);

  /** 关闭批量确认框：confirmed=true 表示继续审核（本会话不再询问） */
  const resolveBatchConfirm = useCallback((confirmed: boolean): void => {
    const resolve = batchConfirmResolverRef.current;
    batchConfirmResolverRef.current = null;
    if (confirmed && (batchConfirm?.count ?? 0) >= AI_BATCH_CONFIRM_THRESHOLD) aiBatchConfirmedRef.current = true;
    setBatchConfirm(null);
    resolve?.(confirmed);
  }, [batchConfirm]);

  /* ------------------------------- 队列操作 ------------------------------ */
  const updateItem = useCallback((id: string, patch: Partial<ImageItem>): void => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  /** 中止手动 AI 审核（移除图片 / 清空队列时调用，保证不悬挂、不写到已移除项） */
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
          // 图片内容 hash：同图结果缓存键（读取失败不阻断添加，仅该图不启用缓存）
          const hash = await computeImageHash(file);
          created.push({ ...base, url, width, height, ...(hash ? { hash } : {}), status: 'pending' });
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
          `${verb} ${okCount} 张图片，${failCount} 个文件校验未通过（已标记为审核失败，可查看原因）`,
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
      // 审核进行中不移除：避免「已计数条目」与队列实际条目不一致、或对象 URL 在审核中被 revoke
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

  /* ------------------------------- AI 审核流程 ---------------------------- */
  /**
   * 批量 / 单张审核统一入口（AI 唯一链路）：
   * 校验 → 清空目标项 → 并发通道逐张 `runAiAssist` → `matchAiQuotes` + `matchAiFindings`
   * → `mergeAiResults([], …)` → `deriveStatusFromAi`（全仓唯一状态推导入口）。
   */
  const startAudit = useCallback(
    async (explicit?: ImageItem[]): Promise<void> => {
      if (runningRef.current) {
        showToast('正在审核中，请等待当前批次结束或取消审核', 'warning');
        return;
      }
      if (manualAiAbortRef.current) {
        showToast('AI 审核进行中，请稍候', 'warning');
        return;
      }
      const source = explicit ?? itemsRef.current;
      const targets = source.filter((item) => item.url && item.width > 0);
      if (!targets.length) {
        showToast('队列中没有可审核的图片', 'info');
        return;
      }
      if (!ensureAiReady()) return;
      if (!rulesRef.current.some((rule) => rule.enabled)) {
        showToast('当前没有启用的规则，AI 仍会按 A–H 判定口径判断，ruleIds 返回 []', 'warning');
      }

      // 待审数 ≥ 阈值时二次确认（数据出境 / token 费用，会话内只确认一次）
      runningRef.current = true;
      const confirmed = await confirmBatch(targets);
      if (!confirmed) {
        runningRef.current = false;
        return;
      }

      // 会话令牌：每次开始自增；迟到的进度 / 收尾回调必须比对令牌，过期一律丢弃
      runIdRef.current += 1;
      const runId = runIdRef.current;
      const isCurrentRun = (): boolean => runIdRef.current === runId;

      cancelRef.current = false;
      const aiAbort = new AbortController();
      aiRunAbortRef.current = aiAbort;
      const total = targets.length;
      const laneCount = Math.max(1, Math.min(concurrency, total));
      let completed = 0;
      /** 本次批次中命中同图结果缓存（零请求）的张数 */
      let cachedCount = 0;

      const targetIds = new Set(targets.map((item) => item.id));
      setItems((prev) =>
        prev.map((item) =>
          targetIds.has(item.id)
            ? {
                ...item,
                status: 'pending',
                error: undefined,
                matches: [],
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
        stage: 'AI 审核中',
        currentName: targets[0].name,
      });

      const queue = [...targets];
      const batchRules = rulesRef.current;
      const cfg = aiSettingsRef.current;

      /**
       * 仅当「仍处于运行态 + 未被取消 + 仍属于当前会话」时才更新运行进度。
       * 取消 / 结束之后迟到的进度回调一律丢弃，绝不把 active 重新置回 true。
       */
      const pushRun = (patch: Partial<RunState>): void => {
        if (!runningRef.current || cancelRef.current || !isCurrentRun()) return;
        setRun((prev) => ({ ...prev, active: true, ...patch }));
      };

      const lane = async (): Promise<void> => {
        while (!cancelRef.current) {
          const target = queue.shift();
          if (!target) break;
          updateItem(target.id, {
            status: 'processing',
            error: undefined,
            matches: [],
            ai: { status: 'running', model: cfg.model },
            humanReview: 'none',
          });
          pushRun({
            total,
            done: completed,
            progress: Math.min(0.99, completed / total),
            stage: 'AI 审核中',
            currentName: target.name,
          });

          let counted = false;
          try {
            const ai = await runAiAssist({
              url: target.url,
              width: target.width,
              height: target.height,
              settings: cfg,
              rules: batchRules,
              imageHash: target.hash,
              signal: aiAbort.signal,
              onTile: (index, count) => {
                if (count > 1) updateItem(target.id, { ai: {
                  status: 'running', model: cfg.model, note: '长图审核 · 第 ' + index + ' / ' + count + ' 段',
                } });
              },
            });
            if (ai.status === 'ok') {
              const aiQuotes = matchAiQuotes(ai, target.width, target.height, batchRules);
              const direct = matchAiFindings(ai.findings, batchRules, target.width, target.height);
              const merged = mergeAiResults([], aiQuotes, direct);
              if (cancelRef.current || !isCurrentRun()) {
                // 取消 / 会话过期：回退待审核，保留「已取消」标记，不计入失败
                updateItem(target.id, {
                  status: 'pending',
                  matches: [],
                  error: undefined,
                  ai: { status: 'cancelled', model: ai.model ?? cfg.model },
                });
              } else {
                const status = deriveStatusFromAi(ai, merged);
                const same = status === target.status && JSON.stringify(merged) === JSON.stringify(target.matches);
                updateItem(target.id, { ai, matches: merged, status, error: aiStatusError(ai, status),
                  humanReview: same ? target.humanReview : 'none' });
                if (ai.cached) cachedCount += 1;
                counted = true;
              }
            } else if (ai.status === 'cancelled') {
              // 取消：回退为待审核，保留已取消标记，不计入失败
              updateItem(target.id, {
                status: 'pending',
                matches: [],
                error: undefined,
                ai: { status: 'cancelled', model: ai.model ?? cfg.model },
              });
            } else {
              updateItem(target.id, {
                ai,
                status: 'failed',
                matches: [],
                error: ai.error ?? 'AI 审核失败',
              });
              counted = true;
            }
          } catch (error) {
            // runAiAssist 内部已把异常转成 status='error'，这里只兜未预期的异常
            const message = error instanceof Error && error.message ? error.message : 'AI 审核失败';
            updateItem(target.id, { status: 'failed', matches: [], error: message });
            counted = true;
          } finally {
            if (counted) completed += 1;
            pushRun({
              total,
              done: completed,
              progress: Math.min(0.99, completed / total),
              stage: cancelRef.current ? '正在取消…' : 'AI 审核中',
              currentName: target.name,
            });
          }

          if (cancelRef.current) break;
        }
      };

      try {
        await Promise.all(Array.from({ length: laneCount }, () => lane()));
      } finally {
        const cancelled = cancelRef.current;
        const originals = new Map(targets.map(item => [item.id, item]));
        setItems(prev => prev.map(item => {
          const old = originals.get(item.id);
          if (cancelled && old && old.status !== 'pending' &&
              (item.status === 'pending' || item.status === 'processing')) return old;
          return item.status === 'processing' ? { ...item, status: 'pending' as const } : item;
        }));
        runningRef.current = false;
        cancelRef.current = false;
        aiRunAbortRef.current = null;
        if (isCurrentRun()) {
          setRun({
            active: false,
            total,
            done: completed,
            progress: 1,
            stage: cancelled ? '已取消' : '审核完成',
            currentName: '',
          });
          const cacheNote = cachedCount > 0 ? `（其中 ${cachedCount} 张命中同图缓存，未发起请求）` : '';
          if (cancelled) showToast(`已取消审核，已完成 ${completed}/${total} 张${cacheNote}`, 'info');
          else showToast(`审核完成：共 ${completed}/${total} 张${cacheNote}`, 'success');
        }
      }
    },
    [concurrency, confirmBatch, ensureAiReady, showToast, updateItem],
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
      // 中止在途的 AI 请求（runAiAssist 会以 cancelled 结果返回，不抛出）
      aiRunAbortRef.current?.abort();
    } catch {
      /* 忽略 */
    }
    // 顶栏立即复位为「开始审核」；在途项由各通道回退为待审核，已完成结果保留
    setRun((prev) => ({ ...prev, active: false, currentName: '', stage: '已取消' }));
  }, []);

  const startAll = useCallback((): void => {
    if (runningRef.current) {
      showToast('正在审核中，请等待当前批次结束或取消审核', 'warning');
      return;
    }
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
    showToast('队列中没有可审核的图片', 'info');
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
        showToast('该图片未通过校验，无法审核；请移除后重新添加', 'warning');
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
    // 未配置 API Key 时不生成演示图片（生成后也无法审核）
    if (!ensureAiReady()) return;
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
  }, [addFiles, ensureAiReady, showToast, startAudit]);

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
      if (rulesOpen || importState || aiOpen || ruleDraft || batchConfirm) return;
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
  }, [aiOpen, batchConfirm, handlePastedFiles, importState, ruleDraft, rulesOpen]);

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
    async (kind: ExportKind): Promise<void> => {
      if (!itemsRef.current.length) {
        showToast('暂无可导出的审核结果', 'info');
        return;
      }
      try {
        // 导出模块（含 xlsx）按需懒加载：首屏不必下载体积较大的表格库
        const { runExport } = await import('./lib/export');
        runExport(kind, itemsRef.current, rulesRef.current);
        showToast('报告已生成，开始下载', 'success');
      } catch (error) {
        showToast(`导出失败：${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [showToast],
  );

  /* ------------------------------- AI 设置与手动审核 ---------------------- */
  /** 保存 AI 设置（弹窗回调）：写入本机存储、同步引用、关闭弹窗并提示 */
  const handleSaveAiSettings = useCallback(
    (next: AiSettings): void => {
      const normalized = normalizeAiSettings(next);
      aiSettingsRef.current = normalized;
      setAiSettings(normalized);
      saveAiSettings(normalized);
      setAiOpen(false);
      showToast('AI 设置已保存', 'success');
    },
    [showToast],
  );

  /** 手动对当前选中的图片重跑一次 AI 审核（详情面板「重新 AI 审核此图」） */
  const handleAiReview = useCallback(async (): Promise<void> => {
    const id = selectedId;
    if (!id) return;
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target) return;
    if (!target.url || target.width <= 0 || target.height <= 0) {
      showToast('该图片未通过校验，无法审核；请移除后重新添加', 'warning');
      return;
    }
    if (runningRef.current || manualAiAbortRef.current) {
      showToast('AI 审核进行中，请稍候', 'warning');
      return;
    }
    if (!ensureAiReady()) return;
    if (!(await confirmBatch([target]))) return;
    const cfg = aiSettingsRef.current;
    const controller = new AbortController();
    manualAiAbortRef.current = controller;
    setManualAiId(id);
    updateItem(id, { status: 'processing', ai: { status: 'running', model: cfg.model } });
    try {
      const ai = await runAiAssist({
        url: target.url,
        width: target.width,
        height: target.height,
        settings: cfg,
        rules: rulesRef.current,
        imageHash: target.hash,
        refresh: true,
        onTile: (index, count) => {
          if (count > 1) updateItem(id, { ai: {
            status: 'running', model: cfg.model, note: '长图审核 · 第 ' + index + ' / ' + count + ' 段',
          } });
        },
        signal: controller.signal,
      });
      const latest = itemsRef.current.find((item) => item.id === id);
      // 图片已被移除 / 清空：丢弃结果，不写到已移除项
      if (!latest || (manualAiAbortRef.current && manualAiAbortRef.current !== controller)) return;
      if (ai.status === 'ok') {
        const aiQuotes = matchAiQuotes(ai, latest.width, latest.height, rulesRef.current);
        const direct = matchAiFindings(ai.findings, rulesRef.current, latest.width, latest.height);
        const merged = mergeAiResults([], aiQuotes, direct);
        const status = deriveStatusFromAi(ai, merged);
        const same = status === target.status && JSON.stringify(merged) === JSON.stringify(target.matches);
        updateItem(id, { ai, matches: merged, status, humanReview: same ? target.humanReview : 'none', error: aiStatusError(ai, status) });
        if (status === 'failed') {
          showToast(aiStatusError(ai, status) ?? '识别失败', 'error');
          return;
        }
        if (ai.truncated || ai.readable === 'partial') {
          showToast('识别不完整，请人工复核', 'warning');
          return;
        }
        const prefix = ai.cached ? 'AI 审核完成（命中同图缓存，未发起请求）：' : 'AI 审核完成：';
        showToast(
          direct.length > 0
            ? `${prefix}直接识别 ${direct.length} 处，转写 ${aiQuotes.length} 行`
            : `${prefix}未发现直接识别问题（转写 ${aiQuotes.length} 行）`,
          'success',
        );
      } else if (ai.status === 'cancelled') {
        updateItem(id, { ai: target.ai, status: target.status });
      } else {
        updateItem(id, { ai, status: 'failed', matches: [], error: ai.error ?? 'AI 审核失败' });
        showToast(ai.error ?? 'AI 审核失败', 'error');
      }
    } finally {
      if (manualAiAbortRef.current === controller) manualAiAbortRef.current = null;
      setManualAiId((prev) => (prev === id ? null : prev));
    }
  }, [confirmBatch, ensureAiReady, selectedId, showToast, updateItem]);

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
   * 弹窗确认：写入规则库（去重合并 / 启用 / 追加 AI 说明）→ 立即用当前图片已有 AI 转写文本复验
   * （不重新请求 AI、不产生费用）→ 组合 toast 说明命中变化。不改其他图片、不改 AI 结果、不改人工复核。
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
      if (!target.ai || !(target.ai.quotes ?? []).length) {
        showToast(`${baseMessage}；该图片无 AI 转写文本可复验，后续审核将使用新规则`, 'success');
        return;
      }

      const rematched = rematchItemWithRules(target, result.rules);
      if (rematched.changed) {
        const nextItem = rematched.item;
        itemsRef.current = itemsRef.current.map((item) => (item.id === nextItem.id ? nextItem : item));
        setItems((prev) => prev.map((item) => (item.id === nextItem.id ? nextItem : item)));
        setActiveHitId(null);
      }
      const delta = rematched.transcriptHitsAfter - rematched.transcriptHitsBefore;
      if (delta > 0) {
        showToast(
          `${baseMessage}；当前图片 AI 转写文本已命中 +${delta} 处，判定更新为「${STATUS_LABEL[rematched.item.status]}」`,
          'success',
        );
      } else {
        showToast(`${baseMessage}；当前图片 AI 转写文本未命中该表述，后续审核会使用新规则`, 'success');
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
        // 规则解析（含 xlsx）按需懒加载：首屏不下载体积较大的表格库
        const { parseRuleFile } = await import('./lib/ruleFiles');
        const parsed = parseRuleFile(file.name, buffer);
        setImportState(parsed);
      } catch (error) {
        showToast(error instanceof Error ? error.message : '规则文件解析失败', 'error');
      }
    },
    [showToast],
  );

  /** 下载 XLSX 规则模板（按需懒加载 xlsx） */
  const handleDownloadTemplateXlsx = useCallback((): void => {
    void import('./lib/ruleFiles')
      .then(({ downloadRuleTemplateXlsx }) => downloadRuleTemplateXlsx())
      .catch(() => showToast('XLSX 模板生成失败，可改用 CSV 模板', 'error'));
  }, [showToast]);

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
      if (rulesOpen || importState || aiOpen || ruleDraft || batchConfirm) return;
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
  }, [goRelative, rulesOpen, importState, aiOpen, ruleDraft, batchConfirm]);

  const ruleEnabledCount = useMemo(() => rules.filter((rule) => rule.enabled).length, [rules]);
  const validCount = useMemo(() => items.filter((item) => item.url && item.width > 0).length, [items]);
  const aiReady = useMemo(() => isAiReady(aiSettings), [aiSettings]);
  const aiBusy = run.active || manualAiId !== null;
  /** 队列内所有有效图片都已出结论（此时「开始审核」会重新发送 AI 请求并计费） */
  const allDone = useMemo(() => {
    const valid = items.filter((item) => item.url && item.width > 0);
    if (!valid.length) return false;
    return valid.every(
      (item) =>
        item.status === 'violation' ||
        item.status === 'suspected' ||
        item.status === 'passed' ||
        item.status === 'failed',
    );
  }, [items]);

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
      ? { percent: run.active ? run.progress : 0, stage: selected.ai?.note || (run.active ? run.stage : 'AI 审核中') }
      : null;

  const handleConcurrencyChange = (value: number): void => {
    const next = normalizeConcurrency(value);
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
        running={aiBusy}
        canStart={validCount > 0 && !aiBusy}
        hasItems={items.length > 0}
        queueCollapsed={queueCollapsed}
        concurrency={concurrency}
        aiReady={aiReady}
        allDone={allDone}
        onStart={startAll}
        onCancel={manualAiId ? abortManualAi : cancelAudit}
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
            concurrency={concurrency}
            onConcurrencyChange={handleConcurrencyChange}
            ruleTotal={rules.length}
            ruleEnabled={ruleEnabledCount}
            generating={generating}
            onPickFiles={() => fileInputRef.current?.click()}
            onPickFolder={() => folderInputRef.current?.click()}
            onPaste={() => void handlePasteClick()}
            onDemo={() => void handleDemo()}
            onDownloadTemplateCsv={downloadRuleTemplateCsv}
            onDownloadTemplateXlsx={handleDownloadTemplateXlsx}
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
            running={aiBusy}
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
        onDownloadTemplateXlsx={handleDownloadTemplateXlsx}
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

      <Dialog
        open={Boolean(batchConfirm)}
        onClose={() => resolveBatchConfirm(false)}
        maxWidth="xs"
        fullWidth
        data-testid="ai-batch-confirm-dialog"
      >
        <div className="dialog-head">
          <div>
            <h2>确认发送图片至 AI</h2>
          </div>
        </div>
        <div className="ai-body">
          <p className="ai-notice-text" style={{ margin: 0, fontSize: 13, lineHeight: 1.7 }}>
            本次共 {batchConfirm?.count} 张图片，长图将分段审核。预计发送 {batchConfirm?.tiles} 个图块，缓存命中可减少请求，失败重试可能增加请求。图片和已启用的规则将发送至所配置的 AI 服务，可能涉及数据出境和额外费用。是否继续？
          </p>
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            className="btn btn-soft btn-sm"
            onClick={() => resolveBatchConfirm(false)}
            data-testid="ai-batch-confirm-cancel"
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => resolveBatchConfirm(true)}
            data-testid="ai-batch-confirm-ok"
          >
            继续
          </button>
        </div>
      </Dialog>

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
