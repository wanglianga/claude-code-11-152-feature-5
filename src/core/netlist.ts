/**
 * 电路草稿 -> 求解网表。
 * 连通性完全由 PortRef 身份 + 导线端点并查集决定；坐标交叉不参与。
 * 删除导线后重新调用本函数即得到重建后的实际连通分量。
 */
import { parseRat, Rat, rat } from './rational';
import { detectCrossings, Crossing, portPosition } from './geometry';
import type { CircuitDraft, CircuitComponent, PortRef } from './types';
import { portKey } from './types';

export const GROUND_NODE_ID = 'GND';

export class NetlistBuildError extends Error {
  issues: string[];
  constructor(issues: string[]) {
    super(issues.join('\n'));
    this.name = 'NetlistBuildError';
    this.issues = issues;
  }
}

export interface NetNode {
  id: string;
  label: string;
  isGround: boolean;
  /** 并入该电气节点的全部连接点 key（稳定身份）。 */
  portKeys: string[];
  /** 代表性画布坐标（取成员端口均值），仅用于标签摆放。 */
  representative: { x: number; y: number } | null;
}

export interface NetBranch {
  id: string;
  compId: string;
  kind: CircuitComponent['kind'];
  name: string;
  /** 正方向 p→q 所对应的电气节点。 */
  p: string;
  q: string;
  /** 解析后的精确数值（单位见 kind 语义）。 */
  value: Rat;
  valueText: string;
  rotation: number;
  x: number;
  y: number;
}

export interface Netlist {
  nodes: NetNode[];
  nodeById: Map<string, NetNode>;
  branches: NetBranch[];
  groundNodeId: string | null;
  /** portKey -> 电气节点 id。 */
  portNode: Map<string, string>;
  crossings: Crossing[];
  warnings: string[];
  /** 引用了已删除目标的导线 id。 */
  danglingWires: string[];
  /** 以元件支路为边的连通域（节点 id 列表），用于自由电位参数命名。 */
  islands: string[][];
  draft: CircuitDraft;
}

class UnionFind {
  private parent = new Map<string, string>();
  add(k: string): void {
    if (!this.parent.has(k)) this.parent.set(k, k);
  }
  find(k: string): string {
    this.add(k);
    let root = k;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    let cur = k;
    while (this.parent.get(cur) !== cur) {
      const next = this.parent.get(cur)!;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
  keys(): string[] {
    return [...this.parent.keys()];
  }
}

function refExists(draft: CircuitDraft, ref: PortRef): boolean {
  switch (ref.kind) {
    case 'terminal':
      return draft.components.some((c) => c.id === ref.compId);
    case 'junction':
      return draft.junctions.some((j) => j.id === ref.junctionId);
    case 'ground':
      return draft.grounds.some((g) => g.id === ref.groundId);
  }
}

export function buildNetlist(draft: CircuitDraft): Netlist {
  const issues: string[] = [];
  const warnings: string[] = [];
  const danglingWires: string[] = [];
  const uf = new UnionFind();

  // 登记全部连接点身份。
  for (const c of draft.components) {
    uf.add(portKey({ kind: 'terminal', compId: c.id, side: 'p' }));
    uf.add(portKey({ kind: 'terminal', compId: c.id, side: 'q' }));
  }
  for (const j of draft.junctions) uf.add(portKey({ kind: 'junction', junctionId: j.id }));
  for (const g of draft.grounds) uf.add(portKey({ kind: 'ground', groundId: g.id }));

  // 导线：只在端点引用的连接点之间建立身份连接。
  for (const w of draft.wires) {
    if (!refExists(draft, w.a) || !refExists(draft, w.b)) {
      danglingWires.push(w.id);
      warnings.push(`导线 ${w.id} 的端点引用已失效（目标被删除），该导线已忽略。`);
      continue;
    }
    uf.union(portKey(w.a), portKey(w.b));
  }

  // 所有接地符号并入同一个参考节点 GND（地是全局 0V）。
  const hasGround = draft.grounds.length > 0;
  if (hasGround) {
    uf.add(GROUND_NODE_ID);
    for (const g of draft.grounds) uf.union(portKey({ kind: 'ground', groundId: g.id }), GROUND_NODE_ID);
  }

  // 按并查集根分组。
  const groups = new Map<string, string[]>();
  for (const k of uf.keys()) {
    const root = uf.find(k);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(k);
  }

  // 接地类固定 id；其余按组内最小 key 排序获得确定性编号。
  let groundRoot: string | null = null;
  if (hasGround) groundRoot = uf.find(GROUND_NODE_ID);
  const nonGroundRoots = [...groups.keys()]
    .filter((r) => r !== groundRoot)
    .sort((r1, r2) => {
      const m1 = groups.get(r1)!.reduce((a, k) => (k < a ? k : a), groups.get(r1)![0]);
      const m2 = groups.get(r2)!.reduce((a, k) => (k < a ? k : a), groups.get(r2)![0]);
      return m1 < m2 ? -1 : m1 > m2 ? 1 : 0;
    });

  const rootToNodeId = new Map<string, string>();
  const nodes: NetNode[] = [];
  const portNode = new Map<string, string>();

  if (groundRoot !== null) {
    rootToNodeId.set(groundRoot, GROUND_NODE_ID);
    const keys = groups.get(groundRoot)!;
    const pos = averagePositions(draft, keys);
    nodes.push({ id: GROUND_NODE_ID, label: '地 GND（0 V）', isGround: true, portKeys: keys, representative: pos });
    for (const k of keys) portNode.set(k, GROUND_NODE_ID);
  }
  nonGroundRoots.forEach((root, i) => {
    const id = `N${i + 1}`;
    rootToNodeId.set(root, id);
    const keys = groups.get(root)!;
    const pos = averagePositions(draft, keys);
    nodes.push({ id, label: `节点 ${i + 1}`, isGround: false, portKeys: keys, representative: pos });
    for (const k of keys) portNode.set(k, id);
  });

  // 元件支路。
  const branches: NetBranch[] = [];
  for (const c of draft.components) {
    const pkP = portKey({ kind: 'terminal', compId: c.id, side: 'p' });
    const pkQ = portKey({ kind: 'terminal', compId: c.id, side: 'q' });
    const p = portNode.get(pkP);
    const q = portNode.get(pkQ);
    if (!p || !q) {
      issues.push(`元件 ${c.name ?? c.id} 的端子未能解析到电气节点。`);
      continue;
    }
    let value: Rat;
    try {
      value = parseRat(c.value);
    } catch (e) {
      issues.push(`元件 ${c.name ?? c.id}（${kindName(c.kind)}）数值 "${c.value}" 无法解析为精确有理数：${(e as Error).message}`);
      continue;
    }
    if (c.kind === 'R' && value.n <= 0n) {
      issues.push(`电阻 ${c.name ?? c.id} 的阻值必须为正有理电阻，当前为 ${c.value}。`);
      continue;
    }
    branches.push({
      id: c.id,
      compId: c.id,
      kind: c.kind,
      name: c.name ?? defaultName(c),
      p,
      q,
      value,
      valueText: c.value.trim(),
      rotation: c.rotation,
      x: c.x,
      y: c.y,
    });
  }

  if (issues.length > 0) throw new NetlistBuildError(issues);

  const crossings = detectCrossings(draft);
  // 用身份并查集给每个几何交叉打上“是否实为连接”标记：
  // 若交点附近两条导线的端点连接身份已并入同一电气节点，则是真实结点/端点连接，
  // 不作为“误交叉”警告，也不在画布上画未接通标记。
  const endpointKeysAt = (wireId: string, pt: { x: number; y: number }): string[] => {
    const w = draft.wires.find((x) => x.id === wireId);
    if (!w) return [];
    const keys: string[] = [];
    for (const ref of [w.a, w.b]) {
      const pos = portPosition(draft, ref);
      if (pos && Math.hypot(pos.x - pt.x, pos.y - pt.y) < 3) keys.push(portKey(ref));
    }
    return keys;
  };
  for (const cr of crossings) {
    const ka = endpointKeysAt(cr.wireA, cr.point);
    const kb = endpointKeysAt(cr.wireB, cr.point);
    cr.connected = ka.some((k1) => kb.some((k2) => portNode.get(k1) !== undefined && portNode.get(k1) === portNode.get(k2)));
  }
  const falseCrossings = crossings.filter((cr) => cr.wireA !== cr.wireB && !cr.connected);
  for (const cr of falseCrossings) {
    // 仅提示不同导线之间、且身份上未接通的几何交叉。
    warnings.push(
      `导线 ${cr.wireA} 与 ${cr.wireB} 在画布 (${Math.round(cr.point.x)}, ${Math.round(cr.point.y)}) 几何交叉；` +
        `该处没有连接身份，按规则不接通。`,
    );
  }

  const islands = computeIslands(nodes.map((n) => n.id), branches);

  return {
    nodes,
    nodeById: new Map(nodes.map((n) => [n.id, n])),
    branches,
    groundNodeId: hasGround ? GROUND_NODE_ID : null,
    portNode,
    crossings,
    warnings,
    danglingWires,
    islands,
    draft,
  };
}

function averagePositions(draft: CircuitDraft, portKeys: string[]): { x: number; y: number } | null {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const k of portKeys) {
    const ref = keyToRef(k);
    if (!ref) continue;
    const p = portPosition(draft, ref);
    if (p) {
      sx += p.x;
      sy += p.y;
      n++;
    }
  }
  return n > 0 ? { x: sx / n, y: sy / n } : null;
}

function keyToRef(k: string): PortRef | null {
  if (k.startsWith('t:')) {
    const rest = k.slice(2);
    const idx = rest.lastIndexOf(':');
    if (idx < 0) return null;
    return { kind: 'terminal', compId: rest.slice(0, idx), side: rest.slice(idx + 1) === 'p' ? 'p' : 'q' };
  }
  if (k.startsWith('j:')) return { kind: 'junction', junctionId: k.slice(2) };
  if (k.startsWith('g:')) return { kind: 'ground', groundId: k.slice(2) };
  return null;
}

function kindName(k: CircuitComponent['kind']): string {
  return k === 'R' ? '电阻' : k === 'I' ? '电流源' : '电压源';
}

function defaultName(c: CircuitComponent): string {
  return `${kindName(c.kind)} ${c.id}`;
}

/** 以元件支路为边的连通域（与导线身份合并后的电气节点图）。 */
function computeIslands(nodeIds: string[], branches: NetBranch[]): string[][] {
  const parent = new Map<string, string>();
  for (const id of nodeIds) parent.set(id, id);
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = x;
    while (parent.get(cur) !== cur) {
      const nx = parent.get(cur)!;
      parent.set(cur, r);
      cur = nx;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const b of branches) union(b.p, b.q);
  const map = new Map<string, string[]>();
  for (const id of nodeIds) {
    const r = find(id);
    if (!map.has(r)) map.set(r, []);
    map.get(r)!.push(id);
  }
  return [...map.values()];
}

/** 供基准/测试直接构造网表时使用的空值。 */
export function ratZero(): Rat {
  return rat(0);
}
