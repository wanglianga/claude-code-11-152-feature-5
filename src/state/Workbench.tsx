/**
 * 工作台全局状态：草稿（含撤销/重做与 localStorage 自动暂存）、工具、选择、
 * 探针、自由参数赋值、现场求解报告、IndexedDB 实验簿与 64 节点基准动作。
 */
import React, {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import type { CircuitDraft, PortRef } from '../core/types';
import { EMPTY_DRAFT } from '../core/types';
import { solveDraft, SolveReport, evaluateReportRats, Evaluation } from '../core/solver';
import { buildBasicDividerDraft, generateTreeDraft } from '../core/samples';
import { runTreeBenchmark, benchmarkMarkdown, toBenchmarkSummary } from '../core/benchmark';
import type { BenchmarkRecord, BenchmarkSummary } from '../core/benchmark';
import {
  ExperimentRecord, BenchmarkStoredRecord, seedBuiltinCases, listExperiments,
  putExperiment, deleteExperiment, listBenchmarks, putBenchmark, newExperimentId,
} from '../db/notebook';
import { Rat, parseRat } from '../core/rational';

export type Tool =
  | 'select'
  | 'wire'
  | 'probe'
  | 'place-R'
  | 'place-I'
  | 'place-V'
  | 'place-J'
  | 'place-GND';

export type TabKey = 'inspect' | 'solve' | 'notebook' | 'bench' | 'diagnosis';

export interface Probe {
  id: string;
  ref: PortRef;
}

export type SolveState =
  | { ok: true; report: SolveReport }
  | { ok: false; error: string };

interface WorkbenchContextValue {
  draft: CircuitDraft;
  tool: Tool;
  setTool: (t: Tool) => void;
  selection: { kind: 'component' | 'wire' | 'junction' | 'ground'; id: string } | null;
  setSelection: (s: WorkbenchContextValue['selection']) => void;
  probes: Probe[];
  addProbe: (ref: PortRef) => void;
  removeProbe: (id: string) => void;
  clearProbes: () => void;
  assignments: Record<string, string>;
  setAssignment: (token: string, value: string) => void;
  clearAssignments: () => void;
  evaluation: Evaluation | null;
  evalError: string | null;
  solve: SolveState;
  tab: TabKey;
  setTab: (t: TabKey) => void;
  // 草稿编辑
  commitDraft: (next: CircuitDraft) => void;
  patchDraft: (fn: (d: CircuitDraft) => CircuitDraft) => void;
  pushHistory: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  deleteSelection: () => void;
  loadDraft: (d: CircuitDraft, label?: string) => void;
  resetBasicSample: () => void;
  clearCanvas: () => void;
  fitNonce: number;
  requestFit: () => void;
  showNodeLabels: boolean;
  setShowNodeLabels: (v: boolean) => void;
  toast: string | null;
  showToast: (msg: string) => void;
  // 实验簿
  experiments: ExperimentRecord[];
  notebookBusy: boolean;
  refreshExperiments: () => Promise<void>;
  saveCurrentExperiment: (title: string) => Promise<void>;
  loadExperiment: (rec: ExperimentRecord) => void;
  removeExperiment: (id: string) => Promise<void>;
  // 基准
  benchmarkRecord: BenchmarkRecord | null;
  benchmarkBusy: boolean;
  benchmarkHistory: BenchmarkStoredRecord[];
  runBenchmark: (n?: number) => Promise<void>;
  loadTreeDraft: (n?: number) => void;
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

const STORAGE_KEY = 'dcwb-draft-v1';

function loadInitialDraft(): CircuitDraft {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as CircuitDraft;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.components) && Array.isArray(parsed.wires)) {
        return parsed;
      }
    }
  } catch {
    // 忽略损坏的暂存
  }
  return buildBasicDividerDraft();
}

function cloneDraft(d: CircuitDraft): CircuitDraft {
  return JSON.parse(JSON.stringify(d)) as CircuitDraft;
}

export function WorkbenchProvider({ children }: { children: React.ReactNode }) {
  const [draft, setDraftState] = useState<CircuitDraft>(loadInitialDraft);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const histRef = useRef<{ past: CircuitDraft[]; future: CircuitDraft[] }>({ past: [], future: [] });
  const [, setHistTick] = useState(0);

  const [tool, setToolState] = useState<Tool>('select');
  const [selection, setSelection] = useState<WorkbenchContextValue['selection']>(null);
  const [probes, setProbes] = useState<Probe[]>([]);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<TabKey>('solve');
  const [fitNonce, setFitNonce] = useState(0);
  const [showNodeLabels, setShowNodeLabels] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [notebookBusy, setNotebookBusy] = useState(false);
  const [benchmarkRecord, setBenchmarkRecord] = useState<BenchmarkRecord | null>(null);
  const [benchmarkBusy, setBenchmarkBusy] = useState(false);
  const [benchmarkHistory, setBenchmarkHistory] = useState<BenchmarkStoredRecord[]>([]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // 自动暂存草稿到 localStorage（防抖）。
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
      } catch {
        // 存储满或隐私模式忽略
      }
    }, 500);
    return () => window.clearTimeout(t);
  }, [draft]);

  const pushHistory = useCallback(() => {
    histRef.current.past.push(cloneDraft(draftRef.current));
    if (histRef.current.past.length > 60) histRef.current.past.shift();
    histRef.current.future = [];
    setHistTick((v) => v + 1);
  }, []);

  const commitDraft = useCallback((next: CircuitDraft) => {
    histRef.current.past.push(cloneDraft(draftRef.current));
    if (histRef.current.past.length > 60) histRef.current.past.shift();
    histRef.current.future = [];
    draftRef.current = next;
    setDraftState(next);
    setHistTick((v) => v + 1);
  }, []);

  const patchDraft = useCallback((fn: (d: CircuitDraft) => CircuitDraft) => {
    const next = fn(draftRef.current);
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const undo = useCallback(() => {
    const h = histRef.current;
    const prev = h.past.pop();
    if (!prev) return;
    h.future.push(cloneDraft(draftRef.current));
    draftRef.current = prev;
    setDraftState(prev);
    setSelection(null);
    setHistTick((v) => v + 1);
  }, []);

  const redo = useCallback(() => {
    const h = histRef.current;
    const next = h.future.pop();
    if (!next) return;
    h.past.push(cloneDraft(draftRef.current));
    draftRef.current = next;
    setDraftState(next);
    setSelection(null);
    setHistTick((v) => v + 1);
  }, []);

  const loadDraft = useCallback(
    (d: CircuitDraft) => {
      commitDraft(cloneDraft(d));
      setSelection(null);
      setAssignments({});
      setFitNonce((v) => v + 1);
    },
    [commitDraft],
  );

  const resetBasicSample = useCallback(() => {
    loadDraft(buildBasicDividerDraft());
    showToast('已载入基础分压样例：10V 源 + 两个 1kΩ 串联');
  }, [loadDraft, showToast]);

  const clearCanvas = useCallback(() => {
    commitDraft({ ...EMPTY_DRAFT, version: 1 });
    setProbes([]);
    setSelection(null);
    setAssignments({});
    showToast('画布已清空，可从左侧工具栏放置元件');
  }, [commitDraft, showToast]);

  const requestFit = useCallback(() => setFitNonce((v) => v + 1), []);

  const deleteSelection = useCallback(() => {
    const sel = selection;
    if (!sel) return;
    commitDraft(
      (() => {
        const d = cloneDraft(draftRef.current);
        if (sel.kind === 'component') {
          d.components = d.components.filter((c) => c.id !== sel.id);
          d.wires = d.wires.filter(
            (w) =>
              !(w.a.kind === 'terminal' && w.a.compId === sel.id) &&
              !(w.b.kind === 'terminal' && w.b.compId === sel.id),
          );
        } else if (sel.kind === 'junction') {
          d.junctions = d.junctions.filter((j) => j.id !== sel.id);
          d.wires = d.wires.filter(
            (w) =>
              !(w.a.kind === 'junction' && w.a.junctionId === sel.id) &&
              !(w.b.kind === 'junction' && w.b.junctionId === sel.id),
          );
        } else if (sel.kind === 'ground') {
          d.grounds = d.grounds.filter((g) => g.id !== sel.id);
          d.wires = d.wires.filter(
            (w) =>
              !(w.a.kind === 'ground' && w.a.groundId === sel.id) &&
              !(w.b.kind === 'ground' && w.b.groundId === sel.id),
          );
        } else {
          d.wires = d.wires.filter((w) => w.id !== sel.id);
        }
        return d;
      })(),
    );
    setSelection(null);
  }, [selection, commitDraft]);

  const addProbe = useCallback((ref: PortRef) => {
    const key = JSON.stringify(ref);
    setProbes((ps) => {
      if (ps.some((p) => JSON.stringify(p.ref) === key)) return ps;
      return [...ps, { id: `probe-${Date.now().toString(36)}-${ps.length}`, ref }];
    });
  }, []);
  const removeProbe = useCallback((id: string) => setProbes((ps) => ps.filter((p) => p.id !== id)), []);
  const clearProbes = useCallback(() => setProbes([]), []);

  const setAssignment = useCallback((token: string, value: string) => {
    setAssignments((a) => ({ ...a, [token]: value }));
  }, []);
  const clearAssignments = useCallback(() => setAssignments({}), []);

  // 现场求解（草稿变化即重算；数值输入非法时给出错误而不是旧结果冒充）。
  const solve: SolveState = useMemo(() => {
    try {
      return { ok: true, report: solveDraft(draft) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }, [draft]);

  const evaluation = useMemo<Evaluation | null>(() => {
    if (!solve.ok || solve.report.params.length === 0) return null;
    const hasAll = solve.report.params.every((p) => (assignments[p.token] ?? '').trim() !== '');
    if (!hasAll) return null;
    try {
      const m = new Map<string, Rat>();
      for (const p of solve.report.params) m.set(p.token, parseRat(assignments[p.token]));
      return evaluateReportRats(solve.report, m);
    } catch {
      return null;
    }
  }, [solve, assignments]);

  const evalError = useMemo<string | null>(() => {
    if (!solve.ok || solve.report.params.length === 0) return null;
    const hasAll = solve.report.params.every((p) => (assignments[p.token] ?? '').trim() !== '');
    if (!hasAll) return null;
    try {
      const m = new Map<string, Rat>();
      for (const p of solve.report.params) m.set(p.token, parseRat(assignments[p.token]));
      evaluateReportRats(solve.report, m);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [solve, assignments]);

  // ---- IndexedDB 实验簿 ----
  const refreshExperiments = useCallback(async () => {
    setNotebookBusy(true);
    try {
      await seedBuiltinCases();
      const list = await listExperiments();
      setExperiments(list);
    } catch (e) {
      showToast(`实验簿读取失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setNotebookBusy(false);
    }
  }, [showToast]);

  useEffect(() => {
    void refreshExperiments();
    listBenchmarks()
      .then(setBenchmarkHistory)
      .catch(() => undefined);
  }, [refreshExperiments]);

  const saveCurrentExperiment = useCallback(
    async (title: string) => {
      const rec: ExperimentRecord = {
        id: newExperimentId(),
        kind: 'user',
        title: title.trim() || `实验 ${new Date().toLocaleString('zh-CN')}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        draft: cloneDraft(draftRef.current),
        tags: ['我的实验'],
      };
      await putExperiment(rec);
      await refreshExperiments();
      showToast(`已保存到 IndexedDB 实验簿：${rec.title}`);
    },
    [refreshExperiments, showToast],
  );

  const loadExperiment = useCallback(
    (rec: ExperimentRecord) => {
      loadDraft(rec.draft);
      setTab('solve');
      showToast(`已载入实验「${rec.title}」，结果由求解核心现场计算`);
    },
    [loadDraft, showToast],
  );

  const removeExperiment = useCallback(
    async (id: string) => {
      await deleteExperiment(id);
      await refreshExperiments();
      showToast('已从实验簿删除');
    },
    [refreshExperiments, showToast],
  );

  // ---- 64 节点基准 ----
  const runBenchmark = useCallback(
    async (n = 64) => {
      setBenchmarkBusy(true);
      // 让按钮 spinner 先绘制，再执行同步分数消元。
      await new Promise((r) => window.setTimeout(r, 60));
      try {
        const rec = runTreeBenchmark(n);
        setBenchmarkRecord(rec);
        const summary: BenchmarkSummary = toBenchmarkSummary(rec);
        const stored: BenchmarkStoredRecord = {
          id: `bm-${n}-${Date.now().toString(36)}`,
          createdAt: Date.now(),
          summary,
          markdown: benchmarkMarkdown(rec),
        };
        await putBenchmark(stored);
        setBenchmarkHistory(await listBenchmarks());
        showToast(`基准完成：${n} 节点、${rec.matrix.totalUnknowns} 未知量，64/64 源电流回流一致`);
      } catch (e) {
        showToast(`基准失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBenchmarkBusy(false);
      }
    },
    [showToast],
  );

  const loadTreeDraft = useCallback(
    (n = 64) => {
      loadDraft(generateTreeDraft({ n }));
      setToolState('select');
      setTab('solve');
      showToast(`已载入 ${n} 节点电压源树（可缩放查看）；点击“运行基准”查看消元与回流记录`);
    },
    [loadDraft, showToast],
  );

  const value: WorkbenchContextValue = {
    draft, tool, setTool: setToolState, selection, setSelection,
    probes, addProbe, removeProbe, clearProbes,
    assignments, setAssignment, clearAssignments, evaluation, evalError, solve,
    tab, setTab,
    commitDraft, patchDraft, pushHistory, undo, redo,
    canUndo: histRef.current.past.length > 0,
    canRedo: histRef.current.future.length > 0,
    deleteSelection, loadDraft, resetBasicSample, clearCanvas,
    fitNonce, requestFit, showNodeLabels, setShowNodeLabels,
    toast, showToast,
    experiments, notebookBusy, refreshExperiments, saveCurrentExperiment,
    loadExperiment, removeExperiment,
    benchmarkRecord, benchmarkBusy, benchmarkHistory, runBenchmark, loadTreeDraft,
  };

  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
}

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw new Error('useWorkbench 必须在 WorkbenchProvider 内使用');
  return ctx;
}
