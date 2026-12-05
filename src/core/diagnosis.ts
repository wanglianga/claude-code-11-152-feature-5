/**
 * 主动电路诊断核心：基础网表 + 命名故障假设 + 有限电压测点 -> 精确分数签名、
 * 候选分组、贪心测点与最坏深度最小的完整诊断树。
 *
 * 教学原则（题面硬性要求）：
 * - 每个假设都必须能在基础电路上唯一求解；不满足时整体拒绝该实验定义，
 *   不默默删掉“难解”的假设，也不把含自由参数的电位当确定值。
 * - 一切测量值都是 BigInt 精确分数；实测值与预测只做精确相等比较，
 *   不属于任何预测组时报告“模型之外”，绝不四舍五入到最近假设。
 * - 推荐端只拿到“已经实际测过的节点 + 精确分数电压”，不接收隐藏假设身份；
 *   仪表端可以秘密选定一个假设，其身份不进入推荐逻辑的输入。
 * - 所有测点签名完全相同的假设不可区分，保留为观测等价组，不假装定位。
 * - 平局统一按测点声明序（points 的下标顺序），调用方无需手挑算法。
 */
import { Rat, eq, fracString, parseRat, cmp } from './rational';
import { buildNetlist, Netlist } from './netlist';
import { solveNetlist, SolveReport } from './solver';
import type { CircuitDraft } from './types';
import { portKey, PortRef } from './types';

// ---------- 实验定义 ----------

/** 单个假设：命名 + 一组电阻替换值（元件 id -> 精确电阻文本，如 '3000'、'1/2'）。 */
export interface FaultHypothesis {
  id: string;
  name: string;
  /** 仅替换电阻元件；未列出的电阻沿用基础网表值。 */
  replacements: Record<string, string>;
  /** 教学备注，可选。 */
  note?: string;
}

/** 电压测点：命名并固定到连接身份（与探针同一套 PortRef，不按屏幕位置改接）。 */
export interface VoltagePoint {
  id: string;
  label: string;
  ref: PortRef;
}

export interface DiagnosisExperiment {
  name: string;
  /** 基础电路草稿（含全部元件与连接身份）。 */
  baseDraft: CircuitDraft;
  hypotheses: FaultHypothesis[];
  points: VoltagePoint[];
}

export interface HypothesisIssue {
  hypothesisId: string;
  hypothesisName: string;
  reasons: string[];
}

export interface PointIssue {
  pointId: string;
  pointLabel: string;
  reason: string;
}

/** 实验定义校验失败：逐假设/逐测点列出原因，定义不满足条件即整体不可用。 */
export class ExperimentDefinitionError extends Error {
  hypothesisIssues: HypothesisIssue[];
  pointIssues: PointIssue[];
  constructor(hypothesisIssues: HypothesisIssue[], pointIssues: PointIssue[]) {
    const lines: string[] = [];
    for (const h of hypothesisIssues) {
      for (const r of h.reasons) lines.push(`假设「${h.hypothesisName}」(${h.hypothesisId})：${r}`);
    }
    for (const p of pointIssues) lines.push(`测点「${p.pointLabel}」(${p.pointId})：${p.reason}`);
    super(lines.join('\n'));
    this.name = 'ExperimentDefinitionError';
    this.hypothesisIssues = hypothesisIssues;
    this.pointIssues = pointIssues;
  }
}

// ---------- 求解产物 ----------

export interface HypothesisSignature {
  hypothesisId: string;
  hypothesisName: string;
  /** 每个测点的精确预测电压（按 points 声明序）。 */
  voltages: Rat[];
  /** 该假设实际求解时的矩阵规模/消元记录。 */
  matrixInfo: SolveReport['matrixInfo'];
  stats: SolveReport['stats'];
  solveMs: number;
}

export interface PreparedExperiment {
  experiment: DiagnosisExperiment;
  /** 基础网表（未做任何替换），供界面展示元件与节点。 */
  baseNetlist: Netlist;
  signatures: HypothesisSignature[];
  /** 测点 id -> 电气节点 id（基础网表身份，替换电阻不改拓扑）。 */
  pointNodeId: Map<string, string>;
  /** 签名完全相同的假设分组（每组即一个观测等价类）。 */
  equivalenceClasses: string[][];
  /** 统计：逐假设矩阵求解次数与总耗时。 */
  solveCount: number;
  totalSolveMs: number;
}

/** 应用一个假设的电阻替换，得到新的草稿（深拷贝，不修改基础草稿）。 */
export function applyHypothesis(draft: CircuitDraft, h: FaultHypothesis): CircuitDraft {
  const next: CircuitDraft = JSON.parse(JSON.stringify(draft)) as CircuitDraft;
  for (const comp of next.components) {
    const rep = h.replacements[comp.id];
    if (rep !== undefined) {
      if (comp.kind !== 'R') {
        throw new Error(`假设「${h.name}」只能替换电阻，元件 ${comp.id} 是 ${comp.kind} 类元件`);
      }
      comp.value = rep;
    }
  }
  return next;
}

/**
 * 校验实验定义并逐假设求解签名。
 * 任何一个假设不唯一（含不相容/相容多解/测点电位含自由参数/替换目标缺失或非法）
 * 都会收集进 ExperimentDefinitionError 整体抛出，绝不悄悄丢弃该假设。
 */
export function prepareExperiment(experiment: DiagnosisExperiment): PreparedExperiment {
  const hypIssues: HypothesisIssue[] = [];
  const pointIssues: PointIssue[] = [];

  if (experiment.hypotheses.length === 0) {
    hypIssues.push({ hypothesisId: '-', hypothesisName: '-', reasons: ['至少需要 1 个假设'] });
  }
  if (experiment.hypotheses.length > 16) {
    hypIssues.push({
      hypothesisId: '-',
      hypothesisName: '-',
      reasons: [`假设数量上限为 16，当前 ${experiment.hypotheses.length} 个`],
    });
  }
  const hypIds = new Set<string>();
  for (const h of experiment.hypotheses) {
    if (hypIds.has(h.id)) {
      hypIssues.push({ hypothesisId: h.id, hypothesisName: h.name, reasons: ['假设 id 重复'] });
    }
    hypIds.add(h.id);
  }
  const pointIds = new Set<string>();
  for (const p of experiment.points) {
    if (pointIds.has(p.id)) pointIssues.push({ pointId: p.id, pointLabel: p.label, reason: '测点 id 重复' });
    pointIds.add(p.id);
  }

  // 基础网表先构建一次：校验测点身份可解析、替换目标准确存在且为电阻。
  let baseNetlist: Netlist;
  try {
    baseNetlist = buildNetlist(experiment.baseDraft);
  } catch (e) {
    throw new ExperimentDefinitionError(
      [{ hypothesisId: '-', hypothesisName: '-', reasons: [`基础网表构建失败：${(e as Error).message}`] }],
      pointIssues,
    );
  }
  const resistorIds = new Set(baseNetlist.branches.filter((b) => b.kind === 'R').map((b) => b.id));

  const pointNodeId = new Map<string, string>();
  for (const p of experiment.points) {
    const nid = baseNetlist.portNode.get(portKey(p.ref));
    if (!nid) {
      pointIssues.push({ pointId: p.id, pointLabel: p.label, reason: '测点连接身份无法解析到电气节点（目标可能已删除）' });
      continue;
    }
    pointNodeId.set(p.id, nid);
  }

  for (const h of experiment.hypotheses) {
    const reasons: string[] = [];
    for (const [compId, text] of Object.entries(h.replacements)) {
      if (!resistorIds.has(compId)) {
        reasons.push(`替换目标 ${compId} 不存在或不是电阻元件`);
        continue;
      }
      try {
        const v = parseRat(text);
        if (v.n <= 0n) reasons.push(`电阻 ${compId} 替换值必须为正有理数，当前为 ${text}`);
      } catch (e) {
        reasons.push(`电阻 ${compId} 替换值 "${text}" 无法解析：${(e as Error).message}`);
      }
    }
    if (reasons.length > 0) {
      hypIssues.push({ hypothesisId: h.id, hypothesisName: h.name, reasons });
    }
  }

  if (hypIssues.length > 0 || pointIssues.length > 0) {
    throw new ExperimentDefinitionError(hypIssues, pointIssues);
  }

  // 逐假设独立求解：每个假设都必须唯一，且每个测点电位是确定的精确分数。
  const signatures: HypothesisSignature[] = [];
  let totalSolveMs = 0;
  for (const h of experiment.hypotheses) {
    const reasons: string[] = [];
    let report: SolveReport | null = null;
    let draft: CircuitDraft;
    try {
      draft = applyHypothesis(experiment.baseDraft, h);
    } catch (e) {
      hypIssues.push({ hypothesisId: h.id, hypothesisName: h.name, reasons: [(e as Error).message] });
      continue;
    }
    try {
      report = solveNetlist(buildNetlist(draft));
    } catch (e) {
      reasons.push(`替换后网表构建失败：${(e as Error).message}`);
    }
    if (report) {
      totalSolveMs += report.solveMs;
      if (report.status !== 'unique') {
        reasons.push(
          report.status === 'inconsistent'
            ? '替换后电路方程组不相容（无合法解），该假设不可用于诊断实验'
            : '替换后电路存在自由参数、解不唯一；诊断要求每个假设的测点电位都被唯一确定',
        );
      }
      const voltages: Rat[] = [];
      for (const p of experiment.points) {
        const nid = pointNodeId.get(p.id)!;
        const node = report.nodes.find((n) => n.nodeId === nid);
        if (!node) {
          reasons.push(`测点 ${p.label} 在替换后网表中丢失`);
          continue;
        }
        if (!node.voltage.determined) {
          reasons.push(`测点 ${p.label} 电位含自由参数（${node.voltage.text}），不是确定值`);
          continue;
        }
        voltages.push(node.voltage.c);
      }
      if (reasons.length === 0) {
        signatures.push({
          hypothesisId: h.id,
          hypothesisName: h.name,
          voltages,
          matrixInfo: report.matrixInfo,
          stats: report.stats,
          solveMs: report.solveMs,
        });
      }
    }
    if (reasons.length > 0) hypIssues.push({ hypothesisId: h.id, hypothesisName: h.name, reasons });
  }

  if (hypIssues.length > 0) {
    throw new ExperimentDefinitionError(hypIssues, pointIssues);
  }

  const equivalenceClasses = computeEquivalenceClasses(signatures);
  return {
    experiment,
    baseNetlist,
    signatures,
    pointNodeId,
    equivalenceClasses,
    solveCount: signatures.length,
    totalSolveMs,
  };
}

function signatureKey(s: HypothesisSignature): string {
  return s.voltages.map((v) => fracString(v)).join('|');
}

/** 签名完全相同（所有测点精确分数逐一相等）的假设归入同一观测等价类。 */
export function computeEquivalenceClasses(signatures: HypothesisSignature[]): string[][] {
  const map = new Map<string, string[]>();
  for (const s of signatures) {
    const k = signatureKey(s);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(s.hypothesisId);
  }
  // 稳定顺序：按类内最早出现的假设下标。
  const order = new Map<string, number>();
  signatures.forEach((s, i) => {
    const k = signatureKey(s);
    if (!order.has(k)) order.set(k, i);
  });
  return [...map.entries()]
    .sort((a, b) => (order.get(a[0])! < order.get(b[0])! ? -1 : 1))
    .map(([, ids]) => ids);
}

// ---------- 测量与候选过滤 ----------

export interface ActualMeasurement {
  /** 测量序号（1 起），仅用于展示。 */
  seq: number;
  pointId: string;
  /** 仪表读数：精确分数电压。 */
  value: Rat;
  /** 录入文本，保留展示。 */
  valueText: string;
}

export interface PredictionGroup {
  /** 预测电压（精确分数）。 */
  value: Rat;
  /** 落入该预测组的候选假设 id（保持假设声明序）。 */
  members: string[];
}

export interface MeasurementEvaluation {
  pointId: string;
  pointLabel: string;
  /** 依据当前候选算出的预测分组。 */
  groups: PredictionGroup[];
  /** 实测值命中的组（精确相等）；未命中任何组即为模型之外。 */
  matched: PredictionGroup | null;
  outsideModel: boolean;
}

export interface CandidateState {
  /** 当前仍保留的候选假设 id（假设声明序）。 */
  candidates: string[];
  /** 被排除的假设 id 及首次排除它的测量序号。 */
  excluded: { hypothesisId: string; atSeq: number }[];
  /** 是否出现过模型之外的读数。 */
  outside: boolean;
  /** 每次测量的评估记录（含预测分组与命中情况）。 */
  evaluations: MeasurementEvaluation[];
}

export function signatureOf(prepared: PreparedExperiment, hypothesisId: string): HypothesisSignature {
  const s = prepared.signatures.find((x) => x.hypothesisId === hypothesisId);
  if (!s) throw new Error(`未知假设 ${hypothesisId}`);
  return s;
}

/**
 * 在给定候选集上按测点声明序计算预测分组（精确分数，组间天然有序）。
 */
export function predictionGroups(prepared: PreparedExperiment, candidates: string[], pointIndex: number): PredictionGroup[] {
  const map = new Map<string, PredictionGroup>();
  const order: string[] = [];
  for (const id of candidates) {
    const v = signatureOf(prepared, id).voltages[pointIndex];
    const key = fracString(v);
    let g = map.get(key);
    if (!g) {
      g = { value: v, members: [] };
      map.set(key, g);
      order.push(key);
    }
    g.members.push(id);
  }
  // 组按电压数值排序，便于阅读；成员保持候选声明序。
  return order
    .map((k) => map.get(k)!)
    .sort((a, b) => cmp(a.value, b.value));
}

/**
 * 从一个候选集出发，应用一条实测读数：精确匹配预测组，不匹配即模型之外。
 * 不做任何近似/四舍五入。
 */
export function applyMeasurement(
  prepared: PreparedExperiment,
  candidates: string[],
  pointId: string,
  value: Rat,
): { groups: PredictionGroup[]; matched: PredictionGroup | null; outsideModel: boolean; nextCandidates: string[] } {
  const pointIndex = prepared.experiment.points.findIndex((p) => p.id === pointId);
  if (pointIndex < 0) throw new Error(`未知测点 ${pointId}`);
  const groups = predictionGroups(prepared, candidates, pointIndex);
  const matched = groups.find((g) => eq(g.value, value)) ?? null;
  const outsideModel = matched === null;
  return {
    groups,
    matched,
    outsideModel,
    nextCandidates: matched ? matched.members : candidates,
  };
}

/**
 * 由“仍然保留的实际测量”序列重算候选状态。
 * 撤回测量后必须调用本函数：早先的排除名单不会被当作事实，
 * 一切结论只从当前保留的测量重新推导。
 */
export function recomputeCandidates(prepared: PreparedExperiment, measurements: ActualMeasurement[]): CandidateState {
  let candidates = prepared.signatures.map((s) => s.hypothesisId);
  const excluded: CandidateState['excluded'] = [];
  const evaluations: MeasurementEvaluation[] = [];
  let outside = false;

  for (const m of measurements) {
    const point = prepared.experiment.points.find((p) => p.id === m.pointId)!;
    const before = new Set(candidates);
    const res = applyMeasurement(prepared, candidates, m.pointId, m.value);
    evaluations.push({
      pointId: m.pointId,
      pointLabel: point.label,
      groups: res.groups,
      matched: res.matched,
      outsideModel: res.outsideModel,
    });
    if (res.outsideModel) {
      outside = true;
      continue;
    }
    candidates = res.nextCandidates;
    for (const id of [...before]) {
      if (!candidates.includes(id)) excluded.push({ hypothesisId: id, atSeq: m.seq });
    }
  }
  return { candidates, excluded, outside, evaluations };
}

// ---------- 贪心测点：最小化最大剩余组 ----------

export interface GreedyChoice {
  pointId: string;
  pointLabel: string;
  pointIndex: number;
  /** 选点后最大剩余候选组的大小。 */
  worstRemaining: number;
  /** 该点在当前候选上的分组预览（供界面展示“测后分支”）。 */
  groups: PredictionGroup[];
  /** 该点是否完全没有区分度（所有候选同值）。 */
  uninformative: boolean;
}

/**
 * 贪心法：在当前候选上挑选使“最大剩余组”最小的测点；
 * 平局严格按测点声明序（points 下标），选择确定、无需用户介入。
 * 起步快、不需要预先展开子集；代价是最坏路径可能比最优树多测。
 */
export function chooseGreedyPoint(prepared: PreparedExperiment, candidates: string[]): GreedyChoice | null {
  if (candidates.length <= 1) return null;
  let best: GreedyChoice | null = null;
  prepared.experiment.points.forEach((p, pointIndex) => {
    const groups = predictionGroups(prepared, candidates, pointIndex);
    const worstRemaining = groups.reduce((m, g) => Math.max(m, g.members.length), 0);
    const choice: GreedyChoice = {
      pointId: p.id,
      pointLabel: p.label,
      pointIndex,
      worstRemaining,
      groups,
      uninformative: groups.length <= 1,
    };
    if (best === null || choice.worstRemaining < best.worstRemaining) best = choice;
    // 平局：保留先声明的测点（forEach 按声明序，后出现的不替换）。
  });
  return best;
}

/**
 * 按贪心策略模拟一整条路径（用于统计与“一键模拟”）。
 * hiddenId 为仪表端秘密选定的假设：推荐逻辑只通过它给出的精确读数前进，
 * 函数内部不把 hiddenId 当作剪枝条件。
 */
export function simulateGreedy(
  prepared: PreparedExperiment,
  hiddenId: string,
): { measurements: { pointId: string; value: Rat }[]; located: string[] | null; outside: boolean } {
  const hidden = signatureOf(prepared, hiddenId);
  let candidates = prepared.signatures.map((s) => s.hypothesisId);
  const measurements: { pointId: string; value: Rat }[] = [];
  const used = new Set<string>();
  // 防御性上界：测点有限，避免异常定义造成死循环。
  while (candidates.length > 1 && measurements.length < prepared.experiment.points.length) {
    const choice = chooseGreedyPoint(prepared, candidates);
    if (!choice || choice.uninformative || used.has(choice.pointId)) break;
    used.add(choice.pointId);
    const value = hidden.voltages[choice.pointIndex];
    measurements.push({ pointId: choice.pointId, value });
    const res = applyMeasurement(prepared, candidates, choice.pointId, value);
    if (res.outsideModel) return { measurements, located: null, outside: true };
    candidates = res.nextCandidates;
  }
  return { measurements, located: candidates, outside: false };
}

// ---------- 最优诊断树：最坏测量深度最小 ----------

export interface DiagnosticTree {
  /** 当前节点覆盖的候选假设 id（声明序）。 */
  candidates: string[];
  /** 叶子：不可再分（单假设或观测等价组）。 */
  leaf: boolean;
  pointId: string | null;
  pointLabel: string | null;
  pointIndex: number | null;
  /** 分支：精确预测电压 -> 子树。 */
  branches: { value: Rat; child: DiagnosticTree }[];
  /** 本子树需要的最坏测量深度（叶子为 0）。 */
  depth: number;
  /** 本子树包含的内部节点数（树准备工作量统计）。 */
  internalNodes: number;
}

export interface TreeBuildStats {
  /** 展开的候选子集数（含叶子）。 */
  subsetsVisited: number;
  /** 真正求解过最优测点的内部子集数。 */
  internalSubsets: number;
  elapsedMs: number;
}

export interface PreparedTree {
  tree: DiagnosticTree;
  stats: TreeBuildStats;
  /** 每个假设沿树落到的叶子候选组与深度。 */
  leafOf: Map<string, { leaf: DiagnosticTree; depth: number }>;
  /** 整棵树的最坏测量深度。 */
  worstDepth: number;
}

/**
 * 按候选子集构造最坏测量深度最小的诊断树（动态规划 + 记忆化）。
 * 每个子集枚举全部测点，取“最大子树深度”最小者；平局按测点声明序。
 * 消耗随子集数增长（准备成本），换来现场操作次数最少。
 */
export function buildDiagnosticTree(prepared: PreparedExperiment): PreparedTree {
  const t0 = (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
  const all = prepared.signatures.map((s) => s.hypothesisId);
  const memo = new Map<string, DiagnosticTree>();
  let subsetsVisited = 0;
  let internalSubsets = 0;

  const keyOf = (ids: string[]): string => ids.join(',');

  const build = (ids: string[]): DiagnosticTree => {
    const key = keyOf(ids);
    const cached = memo.get(key);
    if (cached) return cached;
    subsetsVisited++;

    // 叶子：单候选，或剩余候选在所有测点上签名相同（观测等价组）。
    if (ids.length <= 1 || allPointsUninformative(prepared, ids)) {
      const leaf: DiagnosticTree = {
        candidates: [...ids],
        leaf: true,
        pointId: null,
        pointLabel: null,
        pointIndex: null,
        branches: [],
        depth: 0,
        internalNodes: 0,
      };
      memo.set(key, leaf);
      return leaf;
    }
    internalSubsets++;

    let bestTree: DiagnosticTree | null = null;
    prepared.experiment.points.forEach((p, pointIndex) => {
      const groups = predictionGroups(prepared, ids, pointIndex);
      if (groups.length <= 1) return; // 该点在此子集上无区分度，跳过（声明序平局自然由 forEach 保证）
      const children = groups.map((g) => ({ value: g.value, child: build(g.members) }));
      const depth = 1 + children.reduce((m, c) => Math.max(m, c.child.depth), 0);
      const internalNodes = 1 + children.reduce((s, c) => s + c.child.internalNodes, 0);
      const tree: DiagnosticTree = {
        candidates: [...ids],
        leaf: false,
        pointId: p.id,
        pointLabel: p.label,
        pointIndex,
        branches: children.sort((a, b) => cmp(a.value, b.value)),
        depth,
        internalNodes,
      };
      // 严格小于才替换：平局保留声明序更早的测点。
      if (bestTree === null || tree.depth < bestTree.depth) bestTree = tree;
    });

    if (!bestTree) {
      // 理论上不可达（allPointsUninformative 已兜底），防御性返回叶子。
      const leaf: DiagnosticTree = {
        candidates: [...ids],
        leaf: true,
        pointId: null,
        pointLabel: null,
        pointIndex: null,
        branches: [],
        depth: 0,
        internalNodes: 0,
      };
      memo.set(key, leaf);
      return leaf;
    }
    memo.set(key, bestTree);
    return bestTree;
  };

  const tree = build(all);

  const leafOf = new Map<string, { leaf: DiagnosticTree; depth: number }>();
  const walk = (node: DiagnosticTree, depth: number) => {
    if (node.leaf) {
      for (const id of node.candidates) leafOf.set(id, { leaf: node, depth });
      return;
    }
    for (const br of node.branches) walk(br.child, depth + 1);
  };
  walk(tree, 0);

  const t1 = (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
  return {
    tree,
    stats: {
      subsetsVisited,
      internalSubsets,
      elapsedMs: Math.round((t1 - t0) * 1000) / 1000,
    },
    leafOf,
    worstDepth: tree.depth,
  };
}

function allPointsUninformative(prepared: PreparedExperiment, ids: string[]): boolean {
  for (let i = 0; i < prepared.experiment.points.length; i++) {
    if (predictionGroups(prepared, ids, i).length > 1) return false;
  }
  return true;
}

/**
 * 沿诊断树用仪表读数下行：读数不属于当前节点的任何分支即模型之外。
 * 支持逐步教学：每一步只返回当前节点推荐测点与各分支预测。
 */
export function treeStep(
  node: DiagnosticTree,
  value: Rat,
): { branch: { value: Rat; child: DiagnosticTree } | null; outsideModel: boolean } {
  if (node.leaf) return { branch: null, outsideModel: false };
  const branch = node.branches.find((b) => eq(b.value, value)) ?? null;
  return { branch, outsideModel: branch === null };
}

/** 一键模拟整棵树：对一个隐藏假设逐点下行，返回实际测量序列与落点。 */
export function simulateTree(
  prepared: PreparedExperiment,
  tree: DiagnosticTree,
  hiddenId: string,
): { measurements: { pointId: string; value: Rat }[]; leaf: DiagnosticTree; outside: boolean } {
  const hidden = signatureOf(prepared, hiddenId);
  let node = tree;
  const measurements: { pointId: string; value: Rat }[] = [];
  while (!node.leaf && node.pointIndex !== null) {
    const value = hidden.voltages[node.pointIndex];
    measurements.push({ pointId: node.pointId!, value });
    const step = treeStep(node, value);
    if (step.outsideModel) return { measurements, leaf: node, outside: true };
    node = step.branch!.child;
  }
  return { measurements, leaf: node, outside: false };
}

// ---------- 仪表端：秘密选择假设（推荐端不可见身份） ----------

/**
 * 仪表端读数接口：内部持有秘密假设，只暴露“在某测点读到的精确分数电压”。
 * 推荐器拿到的只有测点 id 与分数，不含假设身份。
 */
export interface Instrument {
  read(pointId: string): Rat;
  /** 仅供仪表端/教师界面使用；推荐逻辑禁止读取。 */
  readonly secretHypothesisId: string;
}

export function mountInstrument(prepared: PreparedExperiment, secretHypothesisId: string): Instrument {
  const sig = signatureOf(prepared, secretHypothesisId);
  const pointIndex = new Map(prepared.experiment.points.map((p, i) => [p.id, i]));
  return {
    read(pointId: string): Rat {
      const i = pointIndex.get(pointId);
      if (i === undefined) throw new Error(`仪表上没有测点 ${pointId}`);
      return sig.voltages[i];
    },
    secretHypothesisId,
  };
}

/** 解析手输读数：非法文本抛错；合法则得到精确分数（绝不转浮点近似）。 */
export function parseReading(text: string): Rat {
  return parseRat(text);
}
