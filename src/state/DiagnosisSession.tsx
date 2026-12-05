/**
 * 主动诊断会话状态（独立于画布工作台的 Provider）。
 *
 * 角色隔离：
 * - 仪表端（教师）：可秘密选定一个假设；该身份只存在本 Provider 的 secretId 中，
 *   推荐端派生的任何数据（候选/分组/推荐测点）都不读取它。
 * - 推荐端：输入只有“已经实际测过的测点 + 精确分数读数”，由 diagnosis 核心重算候选。
 *
 * 数据纪律：
 * - 每条实测记录保存读数发生时的电路配置版本；编辑假设元件值会提升版本并重算签名，
 *   旧读数原样保留、按新签名重新评估（可能变成“模型之外”），绝不迁移到新板卡的假设上。
 * - 撤回任意一条测量后，全部结论由剩余测量重新推导，不沿用旧排除名单。
 */
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import {
  prepareExperiment,
  recomputeCandidates,
  chooseGreedyPoint,
  buildDiagnosticTree,
  simulateGreedy,
  simulateTree,
  mountInstrument,
  parseReading,
  ExperimentDefinitionError,
  type DiagnosisExperiment,
  type PreparedExperiment,
  type PreparedTree,
  type ActualMeasurement,
  type CandidateState,
  type GreedyChoice,
  type DiagnosticTree,
} from '../core/diagnosis';
import { buildFourDividerExperiment } from '../core/samples';
import type { Rat } from '../core/rational';
import { fracString } from '../core/rational';

export type RecommendStrategy = 'greedy' | 'tree';

export interface SessionMeasurement extends ActualMeasurement {
  /** 读数发生时的电路配置版本（假设编辑后版本递增，旧读数不迁移）。 */
  configVersion: number;
}

export interface SimulationRow {
  hiddenId: string;
  greedyCount: number;
  treeCount: number;
  greedyLocated: string[] | null;
  treeLeaf: string[];
}

interface DiagnosisContextValue {
  experiment: DiagnosisExperiment;
  configVersion: number;
  prepared: PreparedExperiment | null;
  prepError: ExperimentDefinitionError | null;
  // 仪表端（教师）
  secretId: string;
  setSecretId: (id: string) => void;
  // 推荐端
  strategy: RecommendStrategy;
  setStrategy: (s: RecommendStrategy) => void;
  measurements: SessionMeasurement[];
  candidateState: CandidateState | null;
  greedyChoice: GreedyChoice | null;
  tree: PreparedTree | null;
  /** 当前候选在诊断树中对应的节点（手动测量偏离预建路径时现场补建子树）。 */
  currentTreeNode: DiagnosticTree | null;
  recommendedPointId: string | null;
  // 动作
  readInstrument: () => { ok: boolean; message: string };
  addManualReading: (pointId: string, text: string) => { ok: boolean; message: string };
  undoMeasurement: (seq: number) => void;
  resetMeasurements: () => void;
  editReplacement: (hypothesisId: string, compId: string, value: string) => void;
  resetExperiment: () => void;
  // 统计
  simulation: SimulationRow[] | null;
  runSimulation: () => void;
  realMeasurementCount: number;
  outsideCount: number;
}

const DiagnosisContext = createContext<DiagnosisContextValue | null>(null);

function cloneExperiment(e: DiagnosisExperiment): DiagnosisExperiment {
  return JSON.parse(JSON.stringify(e)) as DiagnosisExperiment;
}

function sortedKey(ids: string[]): string {
  return [...ids].sort().join('|');
}

export function DiagnosisProvider({ children }: { children: React.ReactNode }) {
  const [experiment, setExperiment] = useState<DiagnosisExperiment>(() => buildFourDividerExperiment());
  const [configVersion, setConfigVersion] = useState(1);
  const [secretId, setSecretId] = useState<string>(() => experiment.hypotheses[0].id);
  const [strategy, setStrategy] = useState<RecommendStrategy>('greedy');
  const [measurements, setMeasurements] = useState<SessionMeasurement[]>([]);
  const [simulation, setSimulation] = useState<SimulationRow[] | null>(null);

  // 实验定义 -> 逐假设求解签名（任何假设不唯一都会整体失败并点名）。
  const { prepared, prepError } = useMemo<{
    prepared: PreparedExperiment | null;
    prepError: ExperimentDefinitionError | null;
  }>(() => {
    try {
      return { prepared: prepareExperiment(experiment), prepError: null };
    } catch (e) {
      if (e instanceof ExperimentDefinitionError) return { prepared: null, prepError: e };
      throw e;
    }
  }, [experiment]);

  // 完整诊断树只依赖当前签名（配置版本变化即重建）。
  const tree: PreparedTree | null = useMemo(() => (prepared ? buildDiagnosticTree(prepared) : null), [prepared]);

  // 候选状态始终由“仍然保留的实际测量”重算。
  const candidateState: CandidateState | null = useMemo(() => {
    if (!prepared) return null;
    return recomputeCandidates(
      prepared,
      measurements.map((m) => ({ seq: m.seq, pointId: m.pointId, value: m.value, valueText: m.valueText })),
    );
  }, [prepared, measurements]);

  const greedyChoice: GreedyChoice | null = useMemo(() => {
    if (!prepared || !candidateState) return null;
    return chooseGreedyPoint(prepared, candidateState.candidates);
  }, [prepared, candidateState]);

  // 诊断树节点索引：候选集合 key -> 树节点，供手动测量偏离预建路径时定位。
  const treeNodeIndex = useMemo(() => {
    const map = new Map<string, DiagnosticTree>();
    if (!tree) return map;
    const walk = (node: DiagnosticTree) => {
      map.set(sortedKey(node.candidates), node);
      node.branches.forEach((b) => walk(b.child));
    };
    walk(tree.tree);
    return map;
  }, [tree]);

  // 当前候选对应的树节点；若手动测量使候选集偏离预建树，则对该子集现场补建一棵最优子树。
  const currentTreeNode: DiagnosticTree | null = useMemo(() => {
    if (!prepared || !tree || !candidateState) return null;
    const key = sortedKey(candidateState.candidates);
    const hit = treeNodeIndex.get(key);
    if (hit) return hit;
    // 偏离预建路径：对当前候选子集单独构造最坏深度最小子树（假设 ≤16，成本可控）。
    const sub = buildDiagnosticTree(prepared);
    const walk = (node: DiagnosticTree): DiagnosticTree | null => {
      if (sortedKey(node.candidates) === key) return node;
      for (const br of node.branches) {
        const r = walk(br.child);
        if (r) return r;
      }
      return null;
    };
    return walk(sub.tree) ?? sub.tree;
  }, [prepared, tree, candidateState, treeNodeIndex]);

  const recommendedPointId: string | null = useMemo(() => {
    if (!candidateState || candidateState.candidates.length <= 1) return null;
    if (strategy === 'greedy') return greedyChoice?.pointId ?? null;
    return currentTreeNode && !currentTreeNode.leaf ? currentTreeNode.pointId : null;
  }, [strategy, greedyChoice, currentTreeNode, candidateState]);

  const pushMeasurement = useCallback(
    (pointId: string, value: Rat, valueText: string) => {
      setMeasurements((ms) => [
        ...ms,
        { seq: ms.length + 1, pointId, value, valueText, configVersion },
      ]);
    },
    [configVersion],
  );

  const readInstrument = useCallback((): { ok: boolean; message: string } => {
    if (!prepared) return { ok: false, message: '实验定义未通过校验，仪表不可用' };
    const pointId = recommendedPointId;
    if (!pointId) return { ok: false, message: '当前候选已定位或无推荐测点，无需再测' };
    // 仪表端持有秘密假设；推荐端只拿到测点 id 与精确分数。
    const instrument = mountInstrument(prepared, secretId);
    const value = instrument.read(pointId);
    pushMeasurement(pointId, value, fracString(value));
    return { ok: true, message: `仪表读数 ${fracString(value)} V` };
  }, [prepared, secretId, recommendedPointId, pushMeasurement]);

  const addManualReading = useCallback(
    (pointId: string, text: string): { ok: boolean; message: string } => {
      if (!prepared) return { ok: false, message: '实验定义未通过校验，不能录入测量' };
      let value: Rat;
      try {
        value = parseReading(text);
      } catch (e) {
        return { ok: false, message: `读数无法解析为精确分数：${(e as Error).message}` };
      }
      pushMeasurement(pointId, value, text.trim());
      // 是否模型之外由候选重算判定，这里只给录入反馈。
      const groups = candidateState
        ? (() => {
            const idx = prepared.experiment.points.findIndex((p) => p.id === pointId);
            return candidateState.candidates.map((id) => prepared.signatures.find((s) => s.hypothesisId === id)!.voltages[idx]);
          })()
        : [];
      const outside = !groups.some((v) => fracString(v) === fracString(value));
      return {
        ok: true,
        message: outside ? `读数 ${fracString(value)} V 不属于任何预测组：模型之外，不排除任何假设` : `已录入实测 ${fracString(value)} V`,
      };
    },
    [prepared, candidateState, pushMeasurement],
  );

  const undoMeasurement = useCallback((seq: number) => {
    // 撤回该条及其后的所有结论：直接移除该记录，再对剩余测量重新编号、整体重算。
    setMeasurements((ms) =>
      ms
        .filter((m) => m.seq !== seq)
        .map((m, i) => ({ ...m, seq: i + 1 })),
    );
  }, []);

  const resetMeasurements = useCallback(() => setMeasurements([]), []);

  const editReplacement = useCallback((hypothesisId: string, compId: string, value: string) => {
    setExperiment((exp) => {
      const next = cloneExperiment(exp);
      const h = next.hypotheses.find((x) => x.id === hypothesisId);
      if (h) h.replacements[compId] = value;
      return next;
    });
    // 新板卡：签名将全部重算；旧测量保留原值与旧版本号，按新签名重新评估。
    setConfigVersion((v) => v + 1);
    setSimulation(null);
  }, []);

  const resetExperiment = useCallback(() => {
    const fresh = buildFourDividerExperiment();
    setExperiment(fresh);
    setConfigVersion(1);
    setSecretId(fresh.hypotheses[0].id);
    setMeasurements([]);
    setSimulation(null);
  }, []);

  const runSimulation = useCallback(() => {
    if (!prepared || !tree) return;
    const rows: SimulationRow[] = prepared.signatures.map((s) => {
      const g = simulateGreedy(prepared, s.hypothesisId);
      const t = simulateTree(prepared, tree.tree, s.hypothesisId);
      return {
        hiddenId: s.hypothesisId,
        greedyCount: g.measurements.length,
        treeCount: t.measurements.length,
        greedyLocated: g.located,
        treeLeaf: t.leaf.candidates,
      };
    });
    setSimulation(rows);
  }, [prepared, tree]);

  const value: DiagnosisContextValue = {
    experiment,
    configVersion,
    prepared,
    prepError,
    secretId,
    setSecretId,
    strategy,
    setStrategy,
    measurements,
    candidateState,
    greedyChoice,
    tree,
    currentTreeNode,
    recommendedPointId,
    readInstrument,
    addManualReading,
    undoMeasurement,
    resetMeasurements,
    editReplacement,
    resetExperiment,
    simulation,
    runSimulation,
    realMeasurementCount: measurements.length,
    outsideCount: candidateState?.evaluations.filter((e) => e.outsideModel).length ?? 0,
  };

  return <DiagnosisContext.Provider value={value}>{children}</DiagnosisContext.Provider>;
}

export function useDiagnosis(): DiagnosisContextValue {
  const ctx = useContext(DiagnosisContext);
  if (!ctx) throw new Error('useDiagnosis 必须在 DiagnosisProvider 内使用');
  return ctx;
}
