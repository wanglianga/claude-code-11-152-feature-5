/**
 * 画布几何：端口世界坐标、折线采样、线段相交与几何交叉检测。
 * 几何只服务渲染/提示；交叉检测结果永远不回写连接关系。
 */
import type { CircuitDraft, PortRef, Vec, Wire } from './types';

/** 元件端子相对符号中心的距离（SVG 用户单位）。 */
export const TERMINAL_OFFSET = 42;
/** 结点/接地命中半径。 */
export const HIT_RADIUS = 12;

export function rotateOffset(dx: number, dy: number, deg: number): Vec {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // SVG 坐标系 y 向下，rotate(deg) 的变换矩阵即此式（正角顺时针）。
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

/** 计算某个连接点在草稿坐标系中的世界位置；引用已失效时返回 null。 */
export function portPosition(draft: CircuitDraft, ref: PortRef): Vec | null {
  switch (ref.kind) {
    case 'terminal': {
      const c = draft.components.find((x) => x.id === ref.compId);
      if (!c) return null;
      const local = ref.side === 'p' ? { x: -TERMINAL_OFFSET, y: 0 } : { x: TERMINAL_OFFSET, y: 0 };
      const off = rotateOffset(local.x, local.y, c.rotation);
      return { x: c.x + off.x, y: c.y + off.y };
    }
    case 'junction': {
      const j = draft.junctions.find((x) => x.id === ref.junctionId);
      return j ? { x: j.x, y: j.y } : null;
    }
    case 'ground': {
      const g = draft.grounds.find((x) => x.id === ref.groundId);
      return g ? { x: g.x, y: g.y } : null;
    }
  }
}

/** 一条导线的全部折线段端点序列（含两端端口位置与拐点）。 */
export function wirePolyline(draft: CircuitDraft, wire: Wire): Vec[] | null {
  const a = portPosition(draft, wire.a);
  const b = portPosition(draft, wire.b);
  if (!a || !b) return null;
  return [a, ...(wire.bends ?? []), b];
}

export interface Segment {
  a: Vec;
  b: Vec;
  wireId: string;
  segIndex: number;
}

export function wireSegments(draft: CircuitDraft, wire: Wire): Segment[] {
  const pts = wirePolyline(draft, wire);
  if (!pts) return [];
  const segs: Segment[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    segs.push({ a: pts[i], b: pts[i + 1], wireId: wire.id, segIndex: i });
  }
  return segs;
}

function cross(o: Vec, a: Vec, b: Vec): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function onSegment(p: Vec, a: Vec, b: Vec, eps = 1e-9): boolean {
  return (
    Math.abs(cross(a, b, p)) <= eps * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)) &&
    p.x >= Math.min(a.x, b.x) - eps &&
    p.x <= Math.max(a.x, b.x) + eps &&
    p.y >= Math.min(a.y, b.y) - eps &&
    p.y <= Math.max(a.y, b.y) + eps
  );
}

/** 两线段交点；平行/不相交返回 null。端点相接也算交点（用于区分共享端点）。 */
export function segmentIntersection(a: Vec, b: Vec, c: Vec, d: Vec): Vec | null {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: d.x - c.x, y: d.y - c.y };
  const denom = r.x * s.y - r.y * s.x;
  const qp = { x: c.x - a.x, y: c.y - a.y };
  if (Math.abs(denom) < 1e-12) {
    // 共线重叠或平行
    if (Math.abs(cross(a, b, c)) > 1e-9) return null;
    // 共线：返回重叠区间的一个代表点
    if (onSegment(a, c, d)) return a;
    if (onSegment(b, c, d)) return b;
    if (onSegment(c, a, b)) return c;
    if (onSegment(d, a, b)) return d;
    return null;
  }
  const t = (qp.x * s.y - qp.y * s.x) / denom;
  const u = (qp.x * r.y - qp.y * r.x) / denom;
  const eps = 1e-9;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  return { x: a.x + t * r.x, y: a.y + t * r.y };
}

export interface Crossing {
  /** 相交的两条导线 id（导线内不同段之间也记录）。 */
  wireA: string;
  wireB: string;
  point: Vec;
  /** 该交点是否恰好落在某条导线的端点连接点上（此时可能是真连接，交由网表身份判定）。 */
  atPort: boolean;
  /** 网表判定：交点处的端点连接身份是否属于同一电气节点（真实结点/端点连接）。 */
  connected?: boolean;
}

/**
 * 检测所有导线之间的几何交叉。
 * 同一根导线自身的折线自交也会记录（提示用），但重点是不同导线的交叉。
 * atPort=true 表示交点与某端口坐标重合；是否接通仍以网表 PortRef 并查集为准。
 */
export function detectCrossings(draft: CircuitDraft): Crossing[] {
  const allSegs: Segment[] = [];
  for (const w of draft.wires) allSegs.push(...wireSegments(draft, w));
  const portPts: Vec[] = [];
  const portKeys = new Set<string>();
  for (const w of draft.wires) {
    for (const ref of [w.a, w.b]) {
      const p = portPosition(draft, ref);
      if (p) {
        portPts.push(p);
        portKeys.add(`${Math.round(p.x * 10)}:${Math.round(p.y * 10)}`);
      }
    }
  }
  const crossings: Crossing[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < allSegs.length; i++) {
    for (let j = i + 1; j < allSegs.length; j++) {
      const s1 = allSegs[i];
      const s2 = allSegs[j];
      // 共享导线且相邻段（在拐点相连）不算交叉
      if (s1.wireId === s2.wireId && Math.abs(s1.segIndex - s2.segIndex) === 1) continue;
      const pt = segmentIntersection(s1.a, s1.b, s2.a, s2.b);
      if (!pt) continue;
      const key = `${s1.wireId}|${s2.wireId}|${Math.round(pt.x)}|${Math.round(pt.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pk = `${Math.round(pt.x * 10)}:${Math.round(pt.y * 10)}`;
      const atPort = portKeys.has(pk) || portPts.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 2);
      crossings.push({ wireA: s1.wireId, wireB: s2.wireId, point: pt, atPort });
    }
  }
  return crossings;
}

/** 点到线段距离（命中测试用）。 */
export function distanceToSegment(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** 命中导线：返回导线 id 与最近距离。 */
export function hitWire(draft: CircuitDraft, p: Vec, tolerance = 7): { wireId: string; distance: number } | null {
  let best: { wireId: string; distance: number } | null = null;
  for (const w of draft.wires) {
    for (const seg of wireSegments(draft, w)) {
      const d = distanceToSegment(p, seg.a, seg.b);
      if (d <= tolerance && (!best || d < best.distance)) best = { wireId: w.id, distance: d };
    }
  }
  return best;
}

/** 命中任意连接点（端子/结点/接地端口），返回 PortRef 与距离。 */
export function hitPort(draft: CircuitDraft, p: Vec, tolerance = HIT_RADIUS): { ref: PortRef; distance: number } | null {
  let best: { ref: PortRef; distance: number } | null = null;
  const consider = (ref: PortRef, pos: Vec | null) => {
    if (!pos) return;
    const d = Math.hypot(p.x - pos.x, p.y - pos.y);
    if (d <= tolerance && (!best || d < best.distance)) best = { ref, distance: d };
  };
  for (const c of draft.components) {
    consider({ kind: 'terminal', compId: c.id, side: 'p' }, portPosition(draft, { kind: 'terminal', compId: c.id, side: 'p' }));
    consider({ kind: 'terminal', compId: c.id, side: 'q' }, portPosition(draft, { kind: 'terminal', compId: c.id, side: 'q' }));
  }
  for (const j of draft.junctions) consider({ kind: 'junction', junctionId: j.id }, { x: j.x, y: j.y });
  for (const g of draft.grounds) consider({ kind: 'ground', groundId: g.id }, { x: g.x, y: g.y });
  return best;
}

export function draftBounds(draft: CircuitDraft): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const eat = (p: Vec | null, pad = 0) => {
    if (!p) return;
    minX = Math.min(minX, p.x - pad);
    minY = Math.min(minY, p.y - pad);
    maxX = Math.max(maxX, p.x + pad);
    maxY = Math.max(maxY, p.y + pad);
  };
  for (const c of draft.components) {
    eat({ x: c.x, y: c.y }, 60);
  }
  for (const j of draft.junctions) eat(j, 20);
  for (const g of draft.grounds) eat({ x: g.x, y: g.y + 24 }, 20);
  for (const w of draft.wires) {
    for (const seg of wireSegments(draft, w)) {
      eat(seg.a, 4);
      eat(seg.b, 4);
    }
  }
  if (!isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}
