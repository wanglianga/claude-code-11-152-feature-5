/**
 * 电路求解编排：网表 -> 改进节点法（MNA）线性方程组 -> 精确 RREF ->
 * 带自由参数的电位/电流/功率结果、逐节点 KCL、电压源冲突诊断。
 *
 * 求解组织（开发者选型）：采用“联合修改节点方程”——
 * 未知量 = 全部非参考节点电位 + 每个理想电压源的同向电流；
 * 方程 = 每个非地节点 KCL（出流和为 0）+ 每条电压源约束 Vp-Vq=E。
 * 优点：三种解类（唯一/相容多解/不相容）由同一套 RREF 统一给出，
 * 并联同压源的电流分配自由度、浮动域公共电位都显式成为参数，
 * 不会偷偷给浮动网络加接地电阻。
 * 备选组织（超节点化简）在 benchmark.ts 中对 64 节点树单独实现并对照。
 */
import {
  Rat, R0, R1, add, sub, mul, div, neg, isZero, eq, fracString, parseRat,
} from './rational';
import { solveLinearSystem, LinSolveResult, RawExpr, ElimStats } from './linsolve';
import { Netlist, NetBranch, buildNetlist } from './netlist';
import type { CircuitDraft } from './types';

export interface AffineTerm {
  param: string;
  coeff: Rat;
}

export interface AffineExpr {
  c: Rat;
  terms: AffineTerm[];
  determined: boolean;
  /** 精确符号文本，例如 `5`、`6 + t0`、`-1/200 - t1` */
  text: string;
}

/** 多项式（功率 = 电压 × 电流，至多二次）；key 为排序后的单项式，'' 为常数项。 */
export type PolyExpr = Map<string, Rat>;

export interface ParamDef {
  token: string;
  col: number;
  kind: 'node-potential' | 'source-current';
  label: string;
  description: string;
  nodeId?: string;
  branchId?: string;
}

export interface NodeResult {
  nodeId: string;
  label: string;
  isGround: boolean;
  voltage: AffineExpr;
}

export interface BranchResult {
  branch: NetBranch;
  voltage: AffineExpr;
  current: AffineExpr;
  power: PolyExpr;
}

export interface KclItem {
  branchId: string;
  name: string;
  kind: string;
  /** 相对该节点“流出”方向的符号：+1 表示支路正方向即流出，-1 反之 */
  sign: 1 | -1;
  current: AffineExpr;
}

export interface KclRow {
  nodeId: string;
  label: string;
  items: KclItem[];
  /** 流出电流之和（多项式形式的仿射式），相容解下恒为零多项式 */
  residual: PolyExpr;
  equationText: string;
}

export interface ConflictInfo {
  kind: 'voltage-loop' | 'parallel-mismatch' | 'shorted-source' | 'system';
  title: string;
  detail: string;
  sourceIds: string[];
  sourceNames: string[];
  discrepancy?: Rat;
}

export interface MatrixInfo {
  voltageUnknowns: number;
  sourceCurrentUnknowns: number;
  totalUnknowns: number;
  kclRows: number;
  constraintRows: number;
  totalRows: number;
}

export interface Evaluation {
  assignment: Record<string, string>;
  nodeVoltages: Record<string, Rat>;
  branchVoltages: Record<string, Rat>;
  branchCurrents: Record<string, Rat>;
  branchPowers: Record<string, Rat>;
  totalPower: Rat;
  kclResidual: Record<string, Rat>;
}

export interface SolveReport {
  status: 'unique' | 'multiple' | 'inconsistent';
  netlist: Netlist;
  params: ParamDef[];
  nodes: NodeResult[];
  branches: BranchResult[];
  kcl: KclRow[];
  conflicts: ConflictInfo[];
  warnings: string[];
  stats: ElimStats;
  matrixInfo: MatrixInfo;
  totalPower: PolyExpr;
  solveMs: number;
  organizationNote: string;
}

export const ORGANIZATION_NOTE =
  '当前求解采用联合 MNA：节点电位与理想电压源同向电流同为未知量，' +
  'KCL 方程与电压约束联立，一次 RREF 同时给出唯一解/自由参数/矛盾。' +
  '另一种组织是先用电压约束把电压源树化简为超节点、只解剩余电位，' +
  '再沿树回流回收各源电流；64 节点基准同时记录了该回流过程的工作量。';

// ---------- 表达式工具 ----------

function formatAffine(c: Rat, terms: AffineTerm[]): string {
  const parts: string[] = [];
  if (!isZero(c)) parts.push(fracString(c));
  for (const t of terms) {
    const coef = t.coeff;
    let coefText: string;
    if (eq(coef, R1)) coefText = '';
    else if (eq(coef, { n: -1n, d: 1n })) coefText = '-';
    else coefText = `${fracString(coef)}*`;
    const tokenText = `${coefText}${t.param}`;
    if (parts.length === 0) {
      parts.push(coef.n < 0n ? `-${tokenText.replace(/^-/, '')}` : tokenText);
    } else if (coef.n < 0n) {
      parts.push(`- ${tokenText.replace(/^-/, '')}`);
    } else {
      parts.push(`+ ${tokenText}`);
    }
  }
  return parts.length === 0 ? '0' : parts.join(' ');
}

function toAffine(c: Rat, terms: AffineTerm[]): AffineExpr {
  const filtered = terms
    .filter((t) => !isZero(t.coeff))
    .sort((a, b) => (a.param < b.param ? -1 : a.param > b.param ? 1 : 0));
  return { c, terms: filtered, determined: filtered.length === 0, text: formatAffine(c, filtered) };
}

function negateAffine(a: AffineExpr): AffineExpr {
  return toAffine(neg(a.c), a.terms.map((t) => ({ param: t.param, coeff: neg(t.coeff) })));
}

function addAffine(a: AffineExpr, b: AffineExpr): AffineExpr {
  const m = new Map<string, Rat>();
  for (const t of a.terms) m.set(t.param, t.coeff);
  for (const t of b.terms) m.set(t.param, add(m.get(t.param) ?? R0, t.coeff));
  const terms: AffineTerm[] = [...m.entries()].map(([param, coeff]) => ({ param, coeff }));
  return toAffine(add(a.c, b.c), terms);
}

function scaleAffine(a: AffineExpr, k: Rat): AffineExpr {
  if (isZero(k)) return toAffine(R0, []);
  return toAffine(mul(k, a.c), a.terms.map((t) => ({ param: t.param, coeff: mul(k, t.coeff) })));
}

/** 仿射式转一次多项式（键同 PolyExpr 约定）。 */
function affineToPoly(a: AffineExpr): PolyExpr {
  const p: PolyExpr = new Map();
  if (!isZero(a.c)) p.set('', a.c);
  for (const t of a.terms) p.set(t.param, t.coeff);
  return p;
}

function monomialKey(keys: string[]): string {
  const exps = new Map<string, number>();
  for (const k of keys) {
    if (k === '') continue;
    const [tok, expStr] = k.split('^');
    exps.set(tok, (exps.get(tok) ?? 0) + (expStr ? Number(expStr) : 1));
  }
  return [...exps.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([tok, e]) => (e === 1 ? tok : `${tok}^${e}`))
    .join('*');
}

function mulAffine(a: AffineExpr, b: AffineExpr): PolyExpr {
  const monoA: { key: string; coef: Rat }[] = [{ key: '', coef: a.c }, ...a.terms.map((t) => ({ key: t.param, coef: t.coeff }))];
  const monoB: { key: string; coef: Rat }[] = [{ key: '', coef: b.c }, ...b.terms.map((t) => ({ key: t.param, coef: t.coeff }))];
  const out: PolyExpr = new Map();
  for (const x of monoA) {
    for (const y of monoB) {
      const key = monomialKey([x.key, y.key]);
      const coef = mul(x.coef, y.coef);
      out.set(key, add(out.get(key) ?? R0, coef));
    }
  }
  for (const [k, v] of [...out.entries()]) if (isZero(v)) out.delete(k);
  return out;
}

function addPoly(a: PolyExpr, b: PolyExpr, sign: 1 | -1 = 1): PolyExpr {
  const out: PolyExpr = new Map(a);
  for (const [k, v] of b) {
    const nv = sign === 1 ? add(out.get(k) ?? R0, v) : sub(out.get(k) ?? R0, v);
    if (isZero(nv)) out.delete(k);
    else out.set(k, nv);
  }
  return out;
}

export function polyText(p: PolyExpr): string {
  if (p.size === 0) return '0';
  const entries = [...p.entries()].sort(([k1], [k2]) => (k1 < k2 ? -1 : 1));
  const parts: string[] = [];
  for (const [key, coef] of entries) {
    const keyText = key === '' ? '' : key;
    if (eq(coef, R1) && keyText) parts.push(keyText);
    else if (eq(coef, { n: -1n, d: 1n }) && keyText) parts.push(`-${keyText}`);
    else parts.push(`${fracString(coef)}${keyText ? `*${keyText}` : ''}`);
  }
  // 统一加加号/减号排版（首项负号保留）
  return parts
    .map((s, i) => {
      if (i === 0) return s.startsWith('-') ? `-${s.slice(1)}` : s;
      return s.startsWith('-') ? `- ${s.slice(1)}` : `+ ${s}`;
    })
    .join(' ');
}

// ---------- 电压源冲突诊断（命名到具体源与环） ----------

interface VEdgeAdj {
  to: string;
  branch: NetBranch;
}

export function diagnoseVoltageConflicts(netlist: Netlist): ConflictInfo[] {
  const conflicts: ConflictInfo[] = [];
  const vbs = netlist.branches.filter((b) => b.kind === 'V');
  const nameOf = (id: string) => netlist.branches.find((b) => b.id === id)?.name ?? id;

  for (const b of vbs) {
    if (b.p === b.q && !isZero(b.value)) {
      conflicts.push({
        kind: 'shorted-source',
        title: `电压源 ${b.name} 两端被同一节点短接`,
        detail: `该电压源约束 Vp - Vq = ${fracString(b.value)} V，但 p、q 经导线/结点属于同一电气节点，` +
          `实际 Vp - Vq = 0，构成 0 = ${fracString(b.value)} 的矛盾。`,
        sourceIds: [b.id],
        sourceNames: [b.name],
        discrepancy: b.value,
      });
    }
  }

  // 电压源图（多重图，允许并联边）。
  const adj = new Map<string, VEdgeAdj[]>();
  const ensure = (n: string) => {
    if (!adj.has(n)) adj.set(n, []);
  };
  for (const b of vbs) {
    ensure(b.p);
    ensure(b.q);
    adj.get(b.p)!.push({ to: b.q, branch: b });
    adj.get(b.q)!.push({ to: b.p, branch: b });
  }

  // BFS 生成树并赋值 rel：V_node = R_component + rel[node]，且 rel[p]-rel[q] = E。
  const rel = new Map<string, Rat>();
  const parent = new Map<string, string | null>();
  const parentEdge = new Map<string, string | null>();
  const depth = new Map<string, number>();
  for (const start of adj.keys()) {
    if (rel.has(start)) continue;
    rel.set(start, R0);
    parent.set(start, null);
    parentEdge.set(start, null);
    depth.set(start, 0);
    const queue = [start];
    while (queue.length) {
      const u = queue.shift()!;
      for (const e of adj.get(u)!) {
        const b = e.branch;
        if (!rel.has(e.to)) {
          // 用树边传播关系。
          let r: Rat;
          if (u === b.p) r = sub(rel.get(u)!, b.value); // rel[q] = rel[p] - E
          else r = add(rel.get(u)!, b.value); // u===b.q: rel[p] = rel[q] + E
          rel.set(e.to, r);
          parent.set(e.to, u);
          parentEdge.set(e.to, b.id);
          depth.set(e.to, (depth.get(u) ?? 0) + 1);
          queue.push(e.to);
        }
      }
    }
  }

  const treePathEdges = (u: string, v: string): string[] => {
    const edges: string[] = [];
    let a = u;
    let b = v;
    let da = depth.get(a) ?? 0;
    let db = depth.get(b) ?? 0;
    while (da > db) {
      const e = parentEdge.get(a);
      if (e) edges.push(e);
      a = parent.get(a) ?? a;
      da--;
    }
    while (db > da) {
      const e = parentEdge.get(b);
      if (e) edges.push(e);
      b = parent.get(b) ?? b;
      db--;
    }
    while (a !== b) {
      const ea = parentEdge.get(a);
      const eb = parentEdge.get(b);
      if (ea) edges.push(ea);
      if (eb) edges.push(eb);
      a = parent.get(a) ?? a;
      b = parent.get(b) ?? b;
    }
    return [...new Set(edges)];
  };

  const reported = new Set<string>();
  for (const b of vbs) {
    if (b.p === b.q) continue;
    const rp = rel.get(b.p);
    const rq = rel.get(b.q);
    if (!rp || !rq) continue;
    const delta = sub(sub(rp, rq), b.value); // 约束残差，非 0 即环矛盾
    if (isZero(delta)) continue;
    const pathEdges = treePathEdges(b.p, b.q);
    const cycleIds = [...new Set([b.id, ...pathEdges])];
    const key = [...cycleIds].sort().join('|');
    if (reported.has(key)) continue;
    reported.add(key);

    // 并联不同压源：树路径上只有一条连接同一对节点的源边。
    const parallelOther = pathEdges
      .map((id) => netlist.branches.find((x) => x.id === id)!)
      .find((x) => x.kind === 'V' && ((x.p === b.p && x.q === b.q) || (x.p === b.q && x.q === b.p)));
    const names = cycleIds.map(nameOf);
    if (parallelOther) {
      conflicts.push({
        kind: 'parallel-mismatch',
        title: `并联电压源 ${b.name} 与 ${parallelOther.name} 电动势不一致`,
        detail:
          `${b.name} 规定 ${b.p}−${b.q} = ${fracString(b.value)} V，` +
          `${parallelOther.name} 规定同一对节点满足 ${fracString(parallelOther.value)} V，` +
          `两者相差 ${fracString(delta)} V。理想电压源并联要求约束相容，` +
          `该矛盾无法通过任何源电流分配消除。`,
        sourceIds: [b.id, parallelOther.id],
        sourceNames: [b.name, parallelOther.name],
        discrepancy: delta,
      });
    } else {
      const loopDesc = cycleIds.map(nameOf).join(' → ');
      conflicts.push({
        kind: 'voltage-loop',
        title: `电压源回路 ${cycleIds.length} 个源的电动势代数和不相容`,
        detail:
          `沿回路 [${loopDesc}] 的电压约束代数和残差为 ${fracString(delta)} V（应为 0）。` +
          `即 KVL 与各源给定 E 冲突，方程组不相容；请检查源极性/数值或多余的电压源回路。`,
        sourceIds: cycleIds,
        sourceNames: names,
        discrepancy: delta,
      });
    }
  }
  return conflicts;
}

// ---------- 主求解 ----------

export function solveNetlist(netlist: Netlist): SolveReport {
  const t0 = (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
  const conflicts = diagnoseVoltageConflicts(netlist);

  const groundId = netlist.groundNodeId;
  // 电压未知节点：有地时排除 GND（固定 0）；无地时全部节点都是未知。
  const voltageNodes = netlist.nodes.filter((n) => n.id !== groundId);
  const vcolOf = new Map<string, number>();
  voltageNodes.forEach((n, i) => vcolOf.set(n.id, i));
  const vBranches = netlist.branches.filter((b) => b.kind === 'V');
  const jcolOf = new Map<string, number>();
  vBranches.forEach((b, i) => jcolOf.set(b.id, voltageNodes.length + i));

  const nv = voltageNodes.length;
  const nUnknown = nv + vBranches.length;
  const kclCount = voltageNodes.length; // 每个非参考节点一条 KCL
  const constraintCount = vBranches.length;
  const nRows = kclCount + constraintCount;

  const A: Rat[][] = Array.from({ length: nRows }, () => Array.from({ length: nUnknown }, () => R0));
  const b: Rat[] = Array.from({ length: nRows }, () => R0);

  const vcol = (nodeId: string): number | null => {
    if (nodeId === groundId) return null;
    const c = vcolOf.get(nodeId);
    return c === undefined ? null : c;
  };

  // KCL 行（行号 = voltageNodes 下标）。
  voltageNodes.forEach((node, row) => {
    for (const br of netlist.branches) {
      const atP = br.p === node.id;
      const atQ = br.q === node.id;
      if (!atP && !atQ) continue;
      if (br.kind === 'R') {
        const g = div(R1, br.value); // 1/R
        const cp = vcol(br.p);
        const cq = vcol(br.q);
        // i_R = g(Vp - Vq)，p→q。
        if (atP) {
          if (cp !== null) A[row][cp] = add(A[row][cp], g);
          if (cq !== null) A[row][cq] = sub(A[row][cq], g);
        } else {
          // 该节点是 q：流出为 -i_R。
          if (cp !== null) A[row][cp] = sub(A[row][cp], g);
          if (cq !== null) A[row][cq] = add(A[row][cq], g);
        }
      } else if (br.kind === 'I') {
        // 固定同向电流 I：p 点流出 +I，q 点流出 -I；移到右端。
        if (atP) b[row] = sub(b[row], br.value);
        if (atQ) b[row] = add(b[row], br.value);
      } else {
        const jc = jcolOf.get(br.id)!;
        if (atP) A[row][jc] = add(A[row][jc], R1);
        if (atQ) A[row][jc] = sub(A[row][jc], R1);
      }
    }
  });

  // 电压约束行。
  vBranches.forEach((br, i) => {
    const row = kclCount + i;
    const cp = vcol(br.p);
    const cq = vcol(br.q);
    if (cp !== null) A[row][cp] = add(A[row][cp], R1);
    if (cq !== null) A[row][cq] = sub(A[row][cq], R1);
    b[row] = br.value;
  });

  const raw: LinSolveResult = solveLinearSystem(A, b);

  // 自由列 -> 参数 token 与定义。
  const tokenOfCol = new Map<number, string>();
  const params: ParamDef[] = [];
  raw.freeCols.forEach((col, i) => {
    const token = `t${i}`;
    tokenOfCol.set(col, token);
    if (col < nv) {
      const node = voltageNodes[col];
      const inGroundIsland = netlist.islands.some(
        (isl) => isl.includes(node.id) && groundId !== null && isl.includes(groundId),
      );
      params.push({
        token,
        col,
        kind: 'node-potential',
        nodeId: node.id,
        label: `自由电位 · ${node.label}`,
        description: inGroundIsland
          ? '该节点电位未被方程唯一确定（含无支路导体段或欠约束）；参数为任意实数，探针会保留该项而非置 0。'
          : '该节点属于不含地的浮动连通域，整体电位存在一个公共平移自由度；' +
            '所有支路电压/电流不受该参数影响，仅节点绝对电位含此参数。',
      });
    } else {
      const br = vBranches[col - nv];
      params.push({
        token,
        col,
        kind: 'source-current',
        branchId: br.id,
        label: `源电流自由度 · ${br.name}`,
        description:
          '理想电压源构成的约束中存在电流分配自由度（典型：并联同压源或电压源环）。' +
          '该参数表示某个源的同向电流可在满足 KCL 下取任意值，其余源电流随之确定；不能擅自令其为 0。',
      });
    }
  });

  const convert = (re: RawExpr): AffineExpr => {
    const terms: AffineTerm[] = [];
    for (const [col, coef] of re.k) {
      const token = tokenOfCol.get(col);
      if (token) terms.push({ param: token, coeff: coef });
    }
    return toAffine(re.c, terms);
  };

  // 节点电位结果（含地 = 0）。
  const nodes: NodeResult[] = netlist.nodes.map((n) => {
    if (n.isGround || n.id === groundId) {
      return { nodeId: n.id, label: n.label, isGround: true, voltage: toAffine(R0, []) };
    }
    const col = vcolOf.get(n.id)!;
    return { nodeId: n.id, label: n.label, isGround: false, voltage: convert(raw.expr[col]) };
  });
  const nodeVoltageExpr = new Map(nodes.map((n) => [n.nodeId, n.voltage]));

  // 支路电压/电流/功率。
  const branches: BranchResult[] = netlist.branches.map((br) => {
    const vp = nodeVoltageExpr.get(br.p)!;
    const vq = nodeVoltageExpr.get(br.q)!;
    const u = addAffine(vp, negateAffine(vq));
    let current: AffineExpr;
    if (br.kind === 'R') {
      current = scaleAffine(u, div(R1, br.value));
    } else if (br.kind === 'I') {
      current = toAffine(br.value, []);
    } else {
      const jc = jcolOf.get(br.id)!;
      current = convert(raw.expr[jc]);
    }
    const power = mulAffine(u, current);
    return { branch: br, voltage: u, current, power };
  });
  const branchByid = new Map(branches.map((x) => [x.branch.id, x]));

  // 逐节点 KCL（按 KCL 行顺序）。
  const kcl: KclRow[] = voltageNodes.map((node) => {
    const items: KclItem[] = [];
    let residual: PolyExpr = new Map();
    for (const br of netlist.branches) {
      const atP = br.p === node.id;
      const atQ = br.q === node.id;
      if (!atP && !atQ) continue;
      const brRes = branchByid.get(br.id)!;
      const sign: 1 | -1 = atP ? 1 : -1;
      const outCurrent = sign === 1 ? brRes.current : negateAffine(brRes.current);
      items.push({ branchId: br.id, name: br.name, kind: br.kind, sign, current: outCurrent });
      residual = addPoly(residual, affineToPoly(outCurrent));
    }
    const eqParts = items.map((it) => {
      const txt = it.current.text;
      return it.sign === 1 ? txt : `-( ${branchByid.get(it.branchId)!.current.text} )`;
    });
    return {
      nodeId: node.id,
      label: node.label,
      items,
      residual,
      equationText: `${eqParts.length ? eqParts.join(' + ') : '（无支路连接）'} = 0`,
    };
  });

  let totalPower: PolyExpr = new Map();
  for (const br of branches) totalPower = addPoly(totalPower, br.power);

  const status: SolveReport['status'] =
    conflicts.length > 0 || raw.status === 'inconsistent' ? 'inconsistent' : raw.status;

  const t1 = (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();

  return {
    status,
    netlist,
    params,
    nodes,
    branches,
    kcl,
    conflicts,
    warnings: [...netlist.warnings],
    stats: raw.stats,
    matrixInfo: {
      voltageUnknowns: nv,
      sourceCurrentUnknowns: vBranches.length,
      totalUnknowns: nUnknown,
      kclRows: kclCount,
      constraintRows: constraintCount,
      totalRows: nRows,
    },
    totalPower,
    solveMs: Math.round((t1 - t0) * 1000) / 1000,
    organizationNote: ORGANIZATION_NOTE,
  };
}

export function solveDraft(draft: CircuitDraft): SolveReport {
  return solveNetlist(buildNetlist(draft));
}

// ---------- 参数赋值后的数值评估 ----------

function evalAffine(a: AffineExpr, assign: Map<string, Rat>): Rat {
  let acc = a.c;
  for (const t of a.terms) {
    const v = assign.get(t.param);
    if (!v) throw new Error(`参数 ${t.param} 未赋值`);
    acc = add(acc, mul(t.coeff, v));
  }
  return acc;
}

function evalPoly(p: PolyExpr, assign: Map<string, Rat>): Rat {
  let acc = R0;
  for (const [key, coef] of p) {
    let v = R1;
    if (key !== '') {
      for (const factor of key.split('*')) {
        const [tok, expStr] = factor.split('^');
        const e = expStr ? Number(expStr) : 1;
        const pv = assign.get(tok);
        if (!pv) throw new Error(`参数 ${tok} 未赋值`);
        let power = R1;
        for (let i = 0; i < e; i++) power = mul(power, pv);
        v = mul(v, power);
      }
    }
    acc = add(acc, mul(coef, v));
  }
  return acc;
}

export function evaluateReportRats(report: SolveReport, assignment: Map<string, Rat>): Evaluation {
  const assignmentStrings: Record<string, string> = {};
  for (const [k, v] of assignment) assignmentStrings[k] = fracString(v);
  const nodeVoltages: Record<string, Rat> = {};
  for (const n of report.nodes) nodeVoltages[n.nodeId] = evalAffine(n.voltage, assignment);
  const branchVoltages: Record<string, Rat> = {};
  const branchCurrents: Record<string, Rat> = {};
  const branchPowers: Record<string, Rat> = {};
  for (const b of report.branches) {
    branchVoltages[b.branch.id] = evalAffine(b.voltage, assignment);
    branchCurrents[b.branch.id] = evalAffine(b.current, assignment);
    branchPowers[b.branch.id] = evalPoly(b.power, assignment);
  }
  const kclResidual: Record<string, Rat> = {};
  for (const k of report.kcl) kclResidual[k.nodeId] = evalPoly(k.residual, assignment);
  return {
    assignment: assignmentStrings,
    nodeVoltages,
    branchVoltages,
    branchCurrents,
    branchPowers,
    totalPower: evalPoly(report.totalPower, assignment),
    kclResidual,
  };
}

export function evaluateReport(report: SolveReport, assignmentText: Record<string, string>): Evaluation {
  const m = new Map<string, Rat>();
  for (const p of report.params) {
    const raw = assignmentText[p.token]?.trim();
    if (raw === undefined || raw === '') throw new Error(`参数 ${p.token}（${p.label}）需要填写精确赋值后才能数值预览`);
    m.set(p.token, parseRat(raw));
  }
  return evaluateReportRats(report, m);
}

/** 报告中所有仿射/多项式是否为严格零（符号自检）。 */
export function symbolicallyZero(p: PolyExpr): boolean {
  return p.size === 0 || [...p.values()].every((v) => isZero(v));
}

export { eq };
