/**
 * 电路草稿（Canvas 编辑态）与求解网表（一次求解的快照）的领域类型。
 *
 * 关键原则：
 * - 一切连接身份都是稳定 ID（元件端子 / 显式结点 / 接地符号端口 / 导线端点），
 *   屏幕坐标只用于渲染与命中，绝不参与电气连通判定。
 * - 普通几何交叉不是连接；只有导线端点落在连接点、或显式结点才能接通。
 */

export interface Vec {
  x: number;
  y: number;
}

/** 连接点引用：元件端子 / 显式结点 / 接地符号端口。 */
export type PortRef =
  | { kind: 'terminal'; compId: string; side: 'p' | 'q' }
  | { kind: 'junction'; junctionId: string }
  | { kind: 'ground'; groundId: string };

export type CompKind = 'R' | 'I' | 'V';

/**
 * 元件。x/y 为符号中心（R/I/V）或端口位置（Junction/Ground）。
 * rotation 仅接受 0/90/180/270（度，SVG 顺时针）。
 * value 为用户输入的精确数值字符串：
 *  - R：正有理电阻（欧姆）
 *  - I：沿 p→q 同向的独立电流（安培，可带符号）
 *  - V：Vp - Vq = E 的理想电压源电动势（伏特，可带符号）
 */
export interface CircuitComponent {
  id: string;
  kind: CompKind;
  x: number;
  y: number;
  rotation: 0 | 90 | 180 | 270;
  value: string;
  name?: string;
}

/** 显式结点（连接圆点），单端口。 */
export interface Junction {
  id: string;
  x: number;
  y: number;
  name?: string;
}

/** 接地符号，其顶端端口为连接点；所有接地符号在网表中并入同一参考节点 GND。 */
export interface GroundMark {
  id: string;
  x: number;
  y: number;
}

/**
 * 导线：两个端点必须引用连接点；bends 是仅用于渲染的折线拐点（世界坐标），
 * 拐点本身不是连接点，导线与其他导线在拐点/线段上的几何交叉不接通。
 */
export interface Wire {
  id: string;
  a: PortRef;
  b: PortRef;
  bends?: Vec[];
}

/** 电路草稿：可任意拖动图形而不改变连接身份。 */
export interface CircuitDraft {
  version: 1;
  components: CircuitComponent[];
  junctions: Junction[];
  grounds: GroundMark[];
  wires: Wire[];
}

/** 探针：固定到某个连接身份；目标被删除时解析为 disconnected，绝不按屏幕位置改接。 */
export interface ProbeTarget {
  id: string; // 探针自身 id
  ref: PortRef;
  label?: string;
}

export const EMPTY_DRAFT: CircuitDraft = {
  version: 1,
  components: [],
  junctions: [],
  grounds: [],
  wires: [],
};

export function portKey(ref: PortRef): string {
  switch (ref.kind) {
    case 'terminal':
      return `t:${ref.compId}:${ref.side}`;
    case 'junction':
      return `j:${ref.junctionId}`;
    case 'ground':
      return `g:${ref.groundId}`;
  }
}

export function portLabel(ref: PortRef, draft?: CircuitDraft): string {
  switch (ref.kind) {
    case 'terminal': {
      const c = draft?.components.find((x) => x.id === ref.compId);
      const nm = c?.name ?? ref.compId;
      return `${nm}·${ref.side === 'p' ? 'p(正)' : 'q(负)'}`;
    }
    case 'junction':
      return draft?.junctions.find((j) => j.id === ref.junctionId)?.name ?? `结点 ${ref.junctionId}`;
    case 'ground':
      return `接地 ${ref.groundId}`;
  }
}

/** 生成短 ID（不依赖随机源用于测试稳定性时可传入前缀）。 */
let idCounter = 0;
export function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}${idCounter.toString(36)}_${Date.now().toString(36)}`;
}

/** 测试/样例用确定性 ID 计数器。 */
export function resetIdCounter(): void {
  idCounter = 0;
}
