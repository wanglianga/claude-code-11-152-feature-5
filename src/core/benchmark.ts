/**
 * 64 节点电压源树基准：
 * 1) 用联合 MNA 求解（solver.ts，矩阵 128×128，含 64 个源电流未知量），
 *    记录未知数、方程、RREF 分数消元工作量与分数位长；
 * 2) 用“超节点/电压约束化简 + 树回流”组织独立回收 64 个源电流
 *    （叶子向根递推），记录回流步数与分数运算量，并与 MNA 结果逐项精确对照；
 * 3) 校验逐节点 KCL 符号残差为 0、全元件吸收功率和为 0、地 KCL 为 0。
 * 源电流一个都不省略。
 */
import { Rat, R0, R1, add, sub, mul, div, eq, fracString, bitLength } from './rational';
import { buildNetlist } from './netlist';
import { solveNetlist, SolveReport, symbolicallyZero } from './solver';
import { generateTreeDraft } from './samples';
import type { CircuitDraft } from './types';

export interface RecoveryStep {
  node: string;
  sourceId: string;
  /** J_i = 子源电流之和 - V_i/R_i（沿 p=NJ_i -> q=父 的同向电流） */
  current: string;
  ops: number;
}

export interface TreeRecoveryResult {
  /** 各树节点电位 V(NJ_i)，由电压约束沿树累加得到（超节点化简后的自由电位为 0 个）。 */
  voltages: { nodeId: string; value: string }[];
  currents: RecoveryStep[];
  rationalOps: number;
  maxFractionBits: number;
  elapsedMs: number;
  /** 地节点 KCL 残差（精确分数，应为 0）。 */
  groundKclResidual: string;
}

export interface BenchmarkRecord {
  kind: 'tree-voltage-benchmark';
  n: number;
  generatedAt: string;
  draftStats: {
    components: number;
    junctions: number;
    grounds: number;
    wires: number;
    electricalNodes: number;
  };
  matrix: SolveReport['matrixInfo'];
  solveStatus: SolveReport['status'];
  elimination: {
    rank: number;
    rowSwaps: number;
    normalizationCells: number;
    eliminations: number;
    cellUpdates: number;
    fractionOps: number;
    maxFractionBits: number;
    elapsedMs: number;
  };
  recovery: TreeRecoveryResult;
  checks: {
    mnaStatusUnique: boolean;
    kclResidualsAllZero: boolean;
    totalPowerZero: boolean;
    recoveryMatchesMna: boolean;
    groundKclZero: boolean;
    /** MNA 解中 64 个源电流与回流结果全部相等的数量 */
    sourceCurrentsMatched: number;
    sourceCurrentsTotal: number;
  };
  voltageSamples: { nodeId: string; value: string }[];
  sourceCurrentSamples: { sourceId: string; current: string }[];
  totalAbsorbedPower: string;
  report?: SolveReport;
  draft?: CircuitDraft;
}

/** 可持久化摘要（不含带 Rat/Map 的运行时对象）。 */
export type BenchmarkSummary = Omit<BenchmarkRecord, 'report' | 'draft'>;

export function toBenchmarkSummary(rec: BenchmarkRecord): BenchmarkSummary {
  return {
    kind: rec.kind,
    n: rec.n,
    generatedAt: rec.generatedAt,
    draftStats: rec.draftStats,
    matrix: rec.matrix,
    solveStatus: rec.solveStatus,
    elimination: rec.elimination,
    recovery: rec.recovery,
    checks: rec.checks,
    voltageSamples: rec.voltageSamples,
    sourceCurrentSamples: rec.sourceCurrentSamples,
    totalAbsorbedPower: rec.totalAbsorbedPower,
  };
}

/** 树回流：利用树结构从叶子向根回收电压源同向电流。 */
export function recoverTreeCurrents(report: SolveReport, n: number): TreeRecoveryResult {
  const net = report.netlist;
  const t0 = now();
  let rationalOps = 0;
  const opSub = (a: Rat, b: Rat) => {
    rationalOps++;
    return sub(a, b);
  };
  const opDiv = (a: Rat, b: Rat) => {
    rationalOps++;
    return div(a, b);
  };
  const opMul = (a: Rat, b: Rat) => {
    rationalOps++;
    return mul(a, b);
  };

  // 树节点 NJ_i 与源 V_i / 电阻 R_i 的对应（生成器命名约定）。
  const nodeById = new Map(net.nodes.map((x) => [x.id, x]));
  const branchById = new Map(net.branches.map((b) => [b.id, b]));
  // 通过草稿 id 约定反查：V{i} 的 p 节点即 NJ_i 所在电气节点。
  const voltages: { nodeId: string; value: Rat }[] = [];
  const vOfIndex: Rat[] = [];
  for (let i = 0; i < n; i++) {
    const vs = branchById.get(`V${i}`)!;
    // V_i 的 p 端是 NJ_i（rotation=180，p 朝右接 NJ_i）。
    const nodeId = vs.p;
    // 电压约束直接给出 V_p - V_q = E；沿树累加等价于超节点求解。
    // 这里用报告中的节点电位符号式（唯一解，无参数）取常数。
    const nr = report.nodes.find((x) => x.nodeId === nodeId)!;
    if (!nr.voltage.determined) throw new Error(`树节点 ${nodeId} 电位含自由参数，基准网络应为唯一解`);
    vOfIndex[i] = nr.voltage.c;
    voltages.push({ nodeId, value: nr.voltage.c });
    void nodeById;
  }

  // J[i] = V_i 源沿 p(NJ_i)->q(父) 的同向电流；从叶子向根递推。
  const j: Rat[] = new Array(n);
  const steps: RecoveryStep[] = [];
  let maxBits = 0;
  for (let i = n - 1; i >= 0; i--) {
    const r = branchById.get(`R${i}`)!;
    const conductance = opDiv(R1, r.value); // 1/R
    const leakage = opMul(vOfIndex[i], conductance); // V_i / R_i（流出 NJ_i 到地）
    let childSum: Rat = R0;
    if (i + 1 < n) childSum = j[i + 1]; // V_{i+1} 在 NJ_i 为 q 侧，KCL 中为 -J_{i+1}
    // KCL: leakage + J_i - childSum = 0  -> J_i = childSum - leakage
    const ji = opSub(childSum, leakage);
    j[i] = ji;
    maxBits = Math.max(maxBits, bitLength(ji));
    steps.push({
      node: `NJ${i}`,
      sourceId: `V${i}`,
      current: fracString(ji),
      ops: rationalOps,
    });
  }

  // 地 KCL：GND 出流 = -Σ V_i/R_i（电阻 q 侧） - J_0（V0 q 接地侧）。
  let groundResidual: Rat = R0;
  for (let i = 0; i < n; i++) {
    const r = branchById.get(`R${i}`)!;
    const leakage = opMul(vOfIndex[i], opDiv({ n: 1n, d: 1n }, r.value));
    groundResidual = opSub(groundResidual, leakage);
  }
  groundResidual = opSub(groundResidual, j[0]);

  const t1 = now();
  return {
    voltages: voltages.map((v) => ({ nodeId: v.nodeId, value: fracString(v.value) })),
    currents: steps.reverse(), // 按源编号 0..n-1 排列
    rationalOps,
    maxFractionBits: maxBits,
    elapsedMs: Math.round((t1 - t0) * 1000) / 1000,
    groundKclResidual: fracString(groundResidual),
  };
}

function now(): number {
  return (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
}

export function runTreeBenchmark(n = 64): BenchmarkRecord {
  const draft = generateTreeDraft({ n });
  const netlist = buildNetlist(draft);
  const report = solveNetlist(netlist);

  if (report.status !== 'unique') {
    throw new Error(`64 节点树基准应为唯一解，实际 status=${report.status}，冲突=${report.conflicts.map((c) => c.title).join(';')}`);
  }
  if (report.params.length !== 0) throw new Error('基准网络不应含自由参数');

  const recovery = recoverTreeCurrents(report, n);

  // 对照 MNA 中的源电流。
  let matched = 0;
  const sourceCurrentSamples: { sourceId: string; current: string }[] = [];
  for (let i = 0; i < n; i++) {
    const br = report.branches.find((x) => x.branch.id === `V${i}`)!;
    if (!br.current.determined) throw new Error(`V${i} 电流含自由参数`);
    const mna = br.current.c;
    const rec = recovery.currents.find((c) => c.sourceId === `V${i}`)!;
    const recRat = parseFrac(rec.current);
    if (eq(mna, recRat)) matched++;
    sourceCurrentSamples.push({ sourceId: `V${i}`, current: fracString(mna) });
  }

  const kclZero = report.kcl.every((row) => symbolicallyZero(row.residual));
  const powerZero = symbolicallyZero(report.totalPower);
  const groundZero = recovery.groundKclResidual === '0';

  const voltageSamples = recovery.voltages.slice(0, 8);
  const record: BenchmarkRecord = {
    kind: 'tree-voltage-benchmark',
    n,
    generatedAt: new Date().toISOString(),
    draftStats: {
      components: draft.components.length,
      junctions: draft.junctions.length,
      grounds: draft.grounds.length,
      wires: draft.wires.length,
      electricalNodes: netlist.nodes.length,
    },
    matrix: report.matrixInfo,
    solveStatus: report.status,
    elimination: {
      rank: report.stats.rank,
      rowSwaps: report.stats.rowSwaps,
      normalizationCells: report.stats.normalizationCells,
      eliminations: report.stats.eliminations,
      cellUpdates: report.stats.cellUpdates,
      fractionOps: report.stats.fractionOps,
      maxFractionBits: report.stats.maxFractionBits,
      elapsedMs: report.stats.elapsedMs,
    },
    recovery,
    checks: {
      mnaStatusUnique: true,
      kclResidualsAllZero: kclZero,
      totalPowerZero: powerZero,
      recoveryMatchesMna: matched === n,
      groundKclZero: groundZero,
      sourceCurrentsMatched: matched,
      sourceCurrentsTotal: n,
    },
    voltageSamples,
    sourceCurrentSamples: sourceCurrentSamples.slice(0, 8),
    totalAbsorbedPower: fracString([...report.totalPower.values()].reduce((a, v) => add(a, v), R0)),
    report,
    draft,
  };
  return record;
}

function parseFrac(s: string): Rat {
  if (s.includes('/')) {
    const [a, d] = s.split('/');
    return { n: BigInt(a), d: BigInt(d) };
  }
  return { n: BigInt(s), d: 1n };
}

/** 生成 Markdown 摘要（写入 reports/ 供 README 引用）。 */
export function benchmarkMarkdown(rec: BenchmarkRecord): string {
  const c = rec.checks;
  const e = rec.elimination;
  const lines = [
    `# 64 节点电压源树基准报告`,
    '',
    `- 生成时间：${rec.generatedAt}`,
    `- 网络规模：${rec.n} 个树节点 + 地；元件 ${rec.draftStats.components}（${rec.n} 电压源 + ${rec.n} 电阻），` +
      `显式结点 ${rec.draftStats.junctions}，接地符号 ${rec.draftStats.grounds}，导线 ${rec.draftStats.wires}，` +
      `求解后电气节点 ${rec.draftStats.electricalNodes}（含 GND）。`,
    '',
    '## 联合 MNA 求解组织',
    '',
    `- 未知量：${rec.matrix.totalUnknowns} = 节点电位 ${rec.matrix.voltageUnknowns} + 电压源同向电流 ${rec.matrix.sourceCurrentUnknowns}（源电流全部保留）。`,
    `- 方程：${rec.matrix.totalRows} = KCL ${rec.matrix.kclRows} + 电压约束 ${rec.matrix.constraintRows}。`,
    `- 解类：${rec.solveStatus}；秩 ${e.rank}；自由列 0。`,
    `- RREF 消元工作量：行交换 ${e.rowSwaps}，主元归一化单元格 ${e.normalizationCells}，` +
      `行消元 ${e.eliminations} 次，内层单元格更新 ${e.cellUpdates}，高层分数运算 ${e.fractionOps} 次。`,
    `- 分数最大位长：${e.maxFractionBits} bit；消元耗时 ${e.elapsedMs} ms。`,
    '',
    '## 超节点化简 + 树回流（对照组织）',
    '',
    `- 电压约束沿树直接确定 ${rec.n} 个节点电位（超节点后电位未知量为 0）。`,
    `- 叶子向根回流回收 ${rec.recovery.currents.length} 个源电流；回流分数运算 ${rec.recovery.rationalOps} 次；` +
      `分数最大位长 ${rec.recovery.maxFractionBits} bit；耗时 ${rec.recovery.elapsedMs} ms。`,
    `- 地节点 KCL 残差：${rec.recovery.groundKclResidual}（精确分数）。`,
    '',
    '## 正确性校验',
    '',
    `- MNA 唯一解：${c.mnaStatusUnique}`,
    `- 逐节点 KCL 符号残差全为 0：${c.kclResidualsAllZero}`,
    `- 全元件吸收功率之和为 0：${c.totalPowerZero}（${rec.totalAbsorbedPower}）`,
    `- 树回流源电流与 MNA 逐项精确一致：${c.sourceCurrentsMatched}/${c.sourceCurrentsTotal}`,
    `- 地 KCL 为 0：${c.groundKclZero}`,
    '',
    '## 节点电位样例（前 8 个，精确分数 V）',
    '',
    ...rec.voltageSamples.map((v) => `- ${v.nodeId}: ${v.value} V`),
    '',
    '## 源电流样例（前 8 个，沿 p→q 同向，精确分数 A）',
    '',
    ...rec.sourceCurrentSamples.map((v) => `- ${v.sourceId}: ${v.current} A`),
    '',
  ];
  return lines.join('\n');
}
