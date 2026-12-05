/**
 * 内置电路草稿：基础分压样例、实验簿对照四案（交叉无结点 / 浮支路 /
 * 并联同压源 / 矛盾源）、交叉加结点对照案、64 节点电压源树生成器，
 * 以及主动诊断教学用的四支路互不耦合分压网络与八个命名假设。
 * 所有样例只提供“草稿 + 精确数值”，测量结果一律由 solver 现场求解得到。
 */
import type { CircuitDraft, CircuitComponent, GroundMark, Junction, PortRef, Vec, Wire } from './types';
import type { DiagnosisExperiment, FaultHypothesis, VoltagePoint } from './diagnosis';

export class DraftBuilder {
  draft: CircuitDraft = { version: 1, components: [], junctions: [], grounds: [], wires: [] };
  private seq = 0;

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }

  comp(
    kind: CircuitComponent['kind'],
    x: number,
    y: number,
    value: string,
    opts: { id?: string; rotation?: CircuitComponent['rotation']; name?: string } = {},
  ): CircuitComponent {
    const c: CircuitComponent = {
      id: opts.id ?? this.id(kind),
      kind,
      x,
      y,
      rotation: opts.rotation ?? 0,
      value,
      name: opts.name,
    };
    this.draft.components.push(c);
    return c;
  }

  junction(x: number, y: number, opts: { id?: string; name?: string } = {}): Junction {
    const j: Junction = { id: opts.id ?? this.id('J'), x, y, name: opts.name };
    this.draft.junctions.push(j);
    return j;
  }

  ground(x: number, y: number, opts: { id?: string } = {}): GroundMark {
    const g: GroundMark = { id: opts.id ?? this.id('G'), x, y };
    this.draft.grounds.push(g);
    return g;
  }

  wire(a: PortRef, b: PortRef, bends: Vec[] = [], opts: { id?: string } = {}): Wire {
    const w: Wire = { id: opts.id ?? this.id('W'), a, b, bends: bends.length ? bends : undefined };
    this.draft.wires.push(w);
    return w;
  }

  static tp(c: CircuitComponent, side: 'p' | 'q'): PortRef {
    return { kind: 'terminal', compId: c.id, side };
  }
  static jp(j: Junction): PortRef {
    return { kind: 'junction', junctionId: j.id };
  }
  static gp(g: GroundMark): PortRef {
    return { kind: 'ground', groundId: g.id };
  }
}

/** 基本样例：地→电源正端 10V，两个 1kΩ 串联分压，中点 5V。 */
export function buildBasicDividerDraft(): CircuitDraft {
  const b = new DraftBuilder();
  const g1 = b.ground(120, 430, { id: 'G1' });
  const g2 = b.ground(430, 430, { id: 'G2' });
  const jTop = b.junction(120, 120, { id: 'JTop', name: '电源正端 A' });
  const jMid = b.junction(430, 120, { id: 'JMid', name: '分压中点 M' });

  const v1 = b.comp('V', 120, 250, '10', { id: 'V1', rotation: 90, name: 'V1 10V' });
  const r1 = b.comp('R', 275, 120, '1000', { id: 'R1', rotation: 0, name: 'R1 1kΩ' });
  const r2 = b.comp('R', 430, 300, '1000', { id: 'R2', rotation: 90, name: 'R2 1kΩ' });

  // 电源：p 上端 -> JTop(A,10V)；q 下端 -> G1(地)。
  b.wire(DraftBuilder.tp(v1, 'p'), DraftBuilder.jp(jTop), [], { id: 'W_V1p' });
  b.wire(DraftBuilder.tp(v1, 'q'), DraftBuilder.gp(g1), [], { id: 'W_V1q' });
  // R1 横在 A 与 M 之间。
  b.wire(DraftBuilder.jp(jTop), DraftBuilder.tp(r1, 'p'), [], { id: 'W_R1p' });
  b.wire(DraftBuilder.tp(r1, 'q'), DraftBuilder.jp(jMid), [], { id: 'W_R1q' });
  // R2 竖在 M 与地之间。
  b.wire(DraftBuilder.jp(jMid), DraftBuilder.tp(r2, 'p'), [], { id: 'W_R2p' });
  b.wire(DraftBuilder.tp(r2, 'q'), DraftBuilder.gp(g2), [], { id: 'W_R2q' });
  return b.draft;
}

/**
 * 对照案 1：交叉无结点。
 * 两个各自接地的分压电路，其中点跳线在画布 (500,250) 几何交叉，
 * 另有一根 B 电路的下地竖线在 (682,250) 穿过 A 的中点跳线；
 * 全部交叉均无连接身份，求解时两中点分别为 5V 与 10V。
 */
export function buildCrossNoJunctionDraft(): CircuitDraft {
  const b = new DraftBuilder();

  // ---- 电路 A：10V + 两个 1k，中点跳线 WA 为长水平线 y=250, x 250..750 ----
  const gA1 = b.ground(166, 510, { id: 'GA1' });
  const gA2 = b.ground(834, 430, { id: 'GA2' });
  const va = b.comp('V', 166, 390, '10', { id: 'VA', rotation: 90, name: 'VA 10V' });
  const ra1 = b.comp('R', 208, 250, '1000', { id: 'RA1', rotation: 0, name: 'RA1 1kΩ' });
  const ra2 = b.comp('R', 792, 250, '1000', { id: 'RA2', rotation: 0, name: 'RA2 1kΩ' });

  b.wire(DraftBuilder.tp(ra1, 'q'), DraftBuilder.tp(ra2, 'p'), [], { id: 'WA_MID' }); // 中点长横线
  b.wire(DraftBuilder.tp(ra1, 'p'), DraftBuilder.tp(va, 'p'), [], { id: 'WA_TOP' }); // T_A(166,250)->VAp(166,348)
  b.wire(DraftBuilder.tp(va, 'q'), DraftBuilder.gp(gA1), [], { id: 'WA_G1' });
  b.wire(DraftBuilder.tp(ra2, 'q'), DraftBuilder.gp(gA2), [], { id: 'WA_G2' });

  // ---- 电路 B：20V + 两个 1k，中点跳线 WB 为长竖直线 x=500, y 200..460 ----
  const gB1 = b.ground(682, 630, { id: 'GB1' });
  const gB2 = b.ground(500, 630, { id: 'GB2' });
  const vb = b.comp('V', 640, 116, '20', { id: 'VB', rotation: 0, name: 'VB 20V' });
  const rb1 = b.comp('R', 500, 158, '1000', { id: 'RB1', rotation: 90, name: 'RB1 1kΩ' });
  const rb2 = b.comp('R', 500, 502, '1000', { id: 'RB2', rotation: 90, name: 'RB2 1kΩ' });

  b.wire(DraftBuilder.tp(rb1, 'q'), DraftBuilder.tp(rb2, 'p'), [], { id: 'WB_MID' }); // 中点长竖线
  b.wire(DraftBuilder.tp(rb1, 'p'), DraftBuilder.tp(vb, 'p'), [], { id: 'WB_TOP' }); // T_B(500,116)->VBp(598,116)
  b.wire(DraftBuilder.tp(vb, 'q'), DraftBuilder.gp(gB1), [], { id: 'WB_G1' }); // x=682 长竖线，穿过 WA_MID
  b.wire(DraftBuilder.tp(rb2, 'q'), DraftBuilder.gp(gB2), [], { id: 'WB_G2' });
  return b.draft;
}

/** 对照案 1b：同一几何，但在主交叉点加入显式结点 JX 并把两根线拆成四段 -> 真实接通。 */
export function buildCrossWithJunctionDraft(): CircuitDraft {
  const b = new DraftBuilder();
  const jx = b.junction(500, 250, { id: 'JX', name: '交叉结点（显式）' });

  const gA1 = b.ground(166, 510, { id: 'GA1' });
  const gA2 = b.ground(834, 430, { id: 'GA2' });
  const va = b.comp('V', 166, 390, '10', { id: 'VA', rotation: 90, name: 'VA 10V' });
  const ra1 = b.comp('R', 208, 250, '1000', { id: 'RA1', rotation: 0, name: 'RA1 1kΩ' });
  const ra2 = b.comp('R', 792, 250, '1000', { id: 'RA2', rotation: 0, name: 'RA2 1kΩ' });

  // A 中点被 JX 拆成两段。
  b.wire(DraftBuilder.tp(ra1, 'q'), DraftBuilder.jp(jx), [], { id: 'WA_M1' });
  b.wire(DraftBuilder.jp(jx), DraftBuilder.tp(ra2, 'p'), [], { id: 'WA_M2' });
  b.wire(DraftBuilder.tp(ra1, 'p'), DraftBuilder.tp(va, 'p'), [], { id: 'WA_TOP' });
  b.wire(DraftBuilder.tp(va, 'q'), DraftBuilder.gp(gA1), [], { id: 'WA_G1' });
  b.wire(DraftBuilder.tp(ra2, 'q'), DraftBuilder.gp(gA2), [], { id: 'WA_G2' });

  const gB1 = b.ground(682, 630, { id: 'GB1' });
  const gB2 = b.ground(500, 630, { id: 'GB2' });
  const vb = b.comp('V', 640, 116, '20', { id: 'VB', rotation: 0, name: 'VB 20V' });
  const rb1 = b.comp('R', 500, 158, '1000', { id: 'RB1', rotation: 90, name: 'RB1 1kΩ' });
  const rb2 = b.comp('R', 500, 502, '1000', { id: 'RB2', rotation: 90, name: 'RB2 1kΩ' });

  // B 中点同样被 JX 拆成两段。
  b.wire(DraftBuilder.tp(rb1, 'q'), DraftBuilder.jp(jx), [], { id: 'WB_M1' });
  b.wire(DraftBuilder.jp(jx), DraftBuilder.tp(rb2, 'p'), [], { id: 'WB_M2' });
  b.wire(DraftBuilder.tp(rb1, 'p'), DraftBuilder.tp(vb, 'p'), [], { id: 'WB_TOP' });
  b.wire(DraftBuilder.tp(vb, 'q'), DraftBuilder.gp(gB1), [], { id: 'WB_G1' });
  b.wire(DraftBuilder.tp(rb2, 'q'), DraftBuilder.gp(gB2), [], { id: 'WB_G2' });
  return b.draft;
}

/** 对照案 2：浮支路。左侧接地分压正常；右侧 VF(6V) 与 RF(2k) 构成不接地浮环，
 *  浮环节点电位含一个公共自由参数 t0，而支路电流/功率确定。 */
export function buildFloatingBranchDraft(): CircuitDraft {
  const b = new DraftBuilder();
  // 左侧基本分压（与基础样例同构，略缩）。
  const g1 = b.ground(120, 430, { id: 'G1' });
  const g2 = b.ground(400, 430, { id: 'G2' });
  const jTop = b.junction(120, 120, { id: 'JTop', name: '电源正端 A' });
  const jMid = b.junction(400, 120, { id: 'JMid', name: '分压中点 M' });
  const v1 = b.comp('V', 120, 250, '10', { id: 'V1', rotation: 90, name: 'V1 10V' });
  const r1 = b.comp('R', 260, 120, '1000', { id: 'R1', name: 'R1 1kΩ' });
  const r2 = b.comp('R', 400, 300, '1000', { id: 'R2', rotation: 90, name: 'R2 1kΩ' });
  b.wire(DraftBuilder.tp(v1, 'p'), DraftBuilder.jp(jTop), [], { id: 'W_V1p' });
  b.wire(DraftBuilder.tp(v1, 'q'), DraftBuilder.gp(g1), [], { id: 'W_V1q' });
  b.wire(DraftBuilder.jp(jTop), DraftBuilder.tp(r1, 'p'), [], { id: 'W_R1p' });
  b.wire(DraftBuilder.tp(r1, 'q'), DraftBuilder.jp(jMid), [], { id: 'W_R1q' });
  b.wire(DraftBuilder.jp(jMid), DraftBuilder.tp(r2, 'p'), [], { id: 'W_R2p' });
  b.wire(DraftBuilder.tp(r2, 'q'), DraftBuilder.gp(g2), [], { id: 'W_R2q' });

  // 右侧浮环：JF1=f1(上) JF2=f2(下)，VF 与 RF 并联，无任何接地。
  const jf1 = b.junction(760, 190, { id: 'JF1', name: '浮环节点 f1' });
  const jf2 = b.junction(760, 430, { id: 'JF2', name: '浮环节点 f2' });
  const vf = b.comp('V', 640, 310, '6', { id: 'VF', rotation: 90, name: 'VF 6V' });
  const rf = b.comp('R', 880, 310, '2000', { id: 'RF', rotation: 90, name: 'RF 2kΩ' });
  b.wire(DraftBuilder.jp(jf1), DraftBuilder.tp(vf, 'p'), [{ x: 640, y: 190 }], { id: 'W_FVp' });
  b.wire(DraftBuilder.tp(vf, 'q'), DraftBuilder.jp(jf2), [{ x: 640, y: 430 }], { id: 'W_FVq' });
  b.wire(DraftBuilder.jp(jf1), DraftBuilder.tp(rf, 'p'), [{ x: 880, y: 190 }], { id: 'W_FRp' });
  b.wire(DraftBuilder.tp(rf, 'q'), DraftBuilder.jp(jf2), [{ x: 880, y: 430 }], { id: 'W_FRq' });
  return b.draft;
}

/** 对照案 3：重复（并联同压）电压源。V1/V2 均 12V 并联在 A 与地之间，
 *  另有 1kΩ 负载；总电流确定，两源电流分配含一个自由参数。 */
export function buildParallelSameVDraft(): CircuitDraft {
  const b = new DraftBuilder();
  const ja = b.junction(320, 150, { id: 'JA', name: '并联上节点 A' });
  const jb = b.junction(320, 490, { id: 'JB', name: '并联下节点（地母线）' });
  const g = b.ground(320, 570, { id: 'G1' });

  const rl = b.comp('R', 170, 320, '1000', { id: 'RL', rotation: 90, name: 'RL 1kΩ' });
  const v1 = b.comp('V', 320, 320, '12', { id: 'V1', rotation: 90, name: 'V1 12V' });
  const v2 = b.comp('V', 470, 320, '12', { id: 'V2', rotation: 90, name: 'V2 12V' });

  b.wire(DraftBuilder.jp(ja), DraftBuilder.tp(rl, 'p'), [{ x: 170, y: 150 }], { id: 'W_RLp' });
  b.wire(DraftBuilder.tp(rl, 'q'), DraftBuilder.jp(jb), [{ x: 170, y: 490 }], { id: 'W_RLq' });
  b.wire(DraftBuilder.jp(ja), DraftBuilder.tp(v1, 'p'), [], { id: 'W_V1p' });
  b.wire(DraftBuilder.tp(v1, 'q'), DraftBuilder.jp(jb), [], { id: 'W_V1q' });
  b.wire(DraftBuilder.jp(ja), DraftBuilder.tp(v2, 'p'), [{ x: 470, y: 150 }], { id: 'W_V2p' });
  b.wire(DraftBuilder.tp(v2, 'q'), DraftBuilder.jp(jb), [{ x: 470, y: 490 }], { id: 'W_V2q' });
  b.wire(DraftBuilder.jp(jb), DraftBuilder.gp(g), [], { id: 'W_GND' });
  return b.draft;
}

/** 对照案 4：相互矛盾的并联电压源（12V 与 5V），求解必须判不相容并指出冲突源。 */
export function buildConflictVDraft(): CircuitDraft {
  const d = buildParallelSameVDraft();
  const v2 = d.components.find((c) => c.id === 'V2')!;
  v2.value = '5';
  v2.name = 'V2 5V';
  return d;
}

export interface TreeGenOptions {
  n?: number;
  spacing?: number;
  /** 第 i 个电压源电动势（默认交替 1 与 1/2，制造精确分数消元）。 */
  emf?: (i: number) => string;
  resistor?: (i: number) => string;
}

/**
 * 生成 n 节点电压源树连地网络：
 * - NJ_i 为第 i 个树节点（i=0..n-1），由电压源 V_i 沿链连到父节点
 *   （V0 连到接地端口 Gsrc），电压源构成一棵以地为根的树（恰 n 条源边）；
 * - 每个 NJ_i 经电阻 R_i 接到接地母线 BG_i（母线由显式结点段与 Gbus 接地）。
 * 身份与数值全部确定，供 64 节点基准与画布载入。
 */
export function generateTreeDraft(opts: TreeGenOptions = {}): CircuitDraft {
  const n = opts.n ?? 64;
  const spacing = opts.spacing ?? 120;
  const emf = opts.emf ?? ((i: number) => (i % 2 === 0 ? '1' : '1/2'));
  const resistor = opts.resistor ?? ((i: number) => (i % 2 === 0 ? '1000' : '2000'));
  const b = new DraftBuilder();
  const yChain = 220;
  const yBus = 580;
  const xOf = (i: number) => 240 + i * spacing;

  const gSrc = b.ground(80, yChain, { id: 'Gsrc' });
  const gBus = b.ground(80, yBus, { id: 'Gbus' });

  const nj: Junction[] = [];
  const bg: Junction[] = [];
  for (let i = 0; i < n; i++) {
    nj.push(b.junction(xOf(i), yChain, { id: `NJ${i}`, name: `树节点 ${i}` }));
    bg.push(b.junction(xOf(i), yBus, { id: `BG${i}`, name: `地母线结点 ${i}` }));
  }

  for (let i = 0; i < n; i++) {
    const x = xOf(i);
    // 电压源：中心在父-子中点，rotation=180 使 p（正端）朝右（子节点 NJ_i）。
    const cx = i === 0 ? (80 + x) / 2 : (xOf(i - 1) + x) / 2;
    const v = b.comp('V', cx, yChain, emf(i), {
      id: `V${i}`,
      rotation: 180,
      name: `V${i} ${emf(i)}V`,
    });
    // 链上短接线（端子到显式结点/接地端口）。
    if (i === 0) {
      b.wire(DraftBuilder.tp(v, 'q'), DraftBuilder.gp(gSrc), [], { id: `WV${i}Q` });
      b.wire(DraftBuilder.tp(v, 'p'), DraftBuilder.jp(nj[i]), [], { id: `WV${i}P` });
    } else {
      b.wire(DraftBuilder.tp(v, 'q'), DraftBuilder.jp(nj[i - 1]), [], { id: `WV${i}Q` });
      b.wire(DraftBuilder.tp(v, 'p'), DraftBuilder.jp(nj[i]), [], { id: `WV${i}P` });
    }
    // 对地电阻（竖直，p 在上 = NJ_i 侧）。
    const r = b.comp('R', x, (yChain + yBus) / 2, resistor(i), {
      id: `R${i}`,
      rotation: 90,
      name: `R${i} ${resistor(i)}Ω`,
    });
    b.wire(DraftBuilder.jp(nj[i]), DraftBuilder.tp(r, 'p'), [], { id: `WDR${i}P` });
    b.wire(DraftBuilder.tp(r, 'q'), DraftBuilder.jp(bg[i]), [], { id: `WDR${i}Q` });
  }

  // 接地母线：Gbus -> BG0，再逐段连接 BG_i。
  b.wire(DraftBuilder.gp(gBus), DraftBuilder.jp(bg[0]), [], { id: 'WBUS0' });
  for (let i = 1; i < n; i++) {
    b.wire(DraftBuilder.jp(bg[i - 1]), DraftBuilder.jp(bg[i]), [], { id: `WBUS${i}` });
  }
  return b.draft;
}

/** 实验簿内置案例元数据（文档本身不含任何预填测量值）。 */
export interface BuiltinCase {
  key: string;
  title: string;
  category: 'cross' | 'float' | 'parallel' | 'conflict';
  description: string;
  build: () => CircuitDraft;
  expected: string;
}

export const BUILTIN_CASES: BuiltinCase[] = [
  {
    key: 'case-cross-no-junction',
    title: '交叉无结点',
    category: 'cross',
    description:
      '两个接地分压电路的中点跳线在画面上十字交叉，但交叉处没有显式结点、也不是任何导线端点；' +
      '导线仅在端点/明确结点连接，因此交叉不接通。A 中点应为 5V，B 中点应为 10V。',
    build: buildCrossNoJunctionDraft,
    expected: '唯一解；交叉被检测为几何交叉并警告，两中点电位 5V / 10V。',
  },
  {
    key: 'case-cross-with-junction',
    title: '交叉加显式结点（对照）',
    category: 'cross',
    description:
      '与交叉案相同的元件布局，但在交叉点放置显式结点 JX 并把四根导线都接到 JX；' +
      '此时两个中点真实合并，10V 与 20V 分压网络在该点汇合，合并点为 15/2 V。',
    build: buildCrossWithJunctionDraft,
    expected: '唯一解；合并结点电位 15/2 V（7.5V）。',
  },
  {
    key: 'case-floating-branch',
    title: '浮支路（不接地浮环）',
    category: 'float',
    description:
      '左侧 10V 分压正常接地；右侧 6V 理想电压源与 2kΩ 电阻构成不接地浮环。' +
      '浮环节点绝对电位含一个公共自由参数 t0（整体平移任意），但环内电流 3mA 与功率确定。',
    build: buildFloatingBranchDraft,
    expected: '相容多解；1 个自由电位参数；VF 同向电流 -3mA，RF 电流 3mA，功率和为 0。',
  },
  {
    key: 'case-parallel-same-v',
    title: '重复电压源（同压并联）',
    category: 'parallel',
    description:
      '两个 12V 理想电压源同向并联在同一对节点，外加 1kΩ 负载。电压约束相容且节点电位确定，' +
      '但两个源的电流分配有 1 个自由度：总电流 -12mA 确定，单源电流表示为参数式。',
    build: buildParallelSameVDraft,
    expected: '相容多解；1 个源电流自由参数；RL 电压 12V、电流 12mA。',
  },
  {
    key: 'case-conflict-v',
    title: '相互矛盾的电压源',
    category: 'conflict',
    description:
      '两个理想电压源并联却分别规定 12V 与 5V，同一对节点不可能同时满足两个约束；' +
      '求解必须判为不相容，并明确指出冲突的源与差值 7V，而不是给出拼凑电压。',
    build: buildConflictVDraft,
    expected: '不相容；冲突诊断点名 V1(12V) 与 V2(5V)，残差 7V。',
  },
];

export function buildInitialDraft(): CircuitDraft {
  return buildBasicDividerDraft();
}

// ---------- 主动诊断教学样例：四条互不耦合分压支路 + 八个命名假设 ----------

/**
 * 四支路分压网络的几何约定（电气上四条支路互不耦合，仅共用 1V 源与地母线）：
 * - 最左 V1=1V：p 接顶母线 JTop，q 接地；顶母线逐段连到四列顶端 JT0..JT3。
 * - 每列 i：上阻 RU_i=1000Ω 竖直接 JT_i→中点 JP_i（测点 P_i），
 *   下阻 RD_i 竖直接 JP_i→底端 JB_i；底母线串联回地。
 * - 基础草稿下阻全部 1000Ω；假设把对应下阻替换为 3000Ω。
 * - 位 0（RD=1000）：P_i = 1000/(1000+1000) = 1/2 V；
 *   位 1（RD=3000）：P_i = 3000/(1000+3000) = 3/4 V。
 */
export const FOUR_DIVIDER_POINT_IDS = ['P0', 'P1', 'P2', 'P3'] as const;
export const FOUR_DIVIDER_BIT_PATTERNS = [
  '0000', '0001', '0010', '0100', '1111', '1110', '1101', '1011',
] as const;

export function buildFourDividerDraft(): CircuitDraft {
  const b = new DraftBuilder();
  const xs = [180, 360, 540, 720];
  const yTop = 120;
  const yMid = 300;
  const yBottom = 480;

  // 1V 源在最左，p 上 q 下；上下母线各自接地/接顶。
  const gSrc = b.ground(80, yBottom, { id: 'Gsrc' });
  const gBus = b.ground(800, yBottom, { id: 'Gbus' });
  const jTop = b.junction(80, yTop, { id: 'JTop', name: '1V 顶母线' });
  const v1 = b.comp('V', 80, (yTop + yBottom) / 2, '1', { id: 'V1', rotation: 90, name: 'V1 1V' });
  b.wire(DraftBuilder.tp(v1, 'p'), DraftBuilder.jp(jTop), [], { id: 'W_V1p' });
  b.wire(DraftBuilder.tp(v1, 'q'), DraftBuilder.gp(gSrc), [], { id: 'W_V1q' });

  const jt: Junction[] = [];
  const jp: Junction[] = [];
  const jb: Junction[] = [];
  for (let i = 0; i < 4; i++) {
    const x = xs[i];
    jt.push(b.junction(x, yTop, { id: `JT${i}`, name: `支路 ${i} 顶端` }));
    jp.push(b.junction(x, yMid, { id: `JP${i}`, name: `P${i} 分压中点` }));
    jb.push(b.junction(x, yBottom, { id: `JB${i}`, name: `支路 ${i} 底端` }));

    const ru = b.comp('R', x, (yTop + yMid) / 2, '1000', { id: `RU${i}`, rotation: 90, name: `RU${i} 上阻 1kΩ` });
    const rd = b.comp('R', x, (yMid + yBottom) / 2, '1000', { id: `RD${i}`, rotation: 90, name: `RD${i} 下阻 1kΩ` });
    b.wire(DraftBuilder.jp(jt[i]), DraftBuilder.tp(ru, 'p'), [], { id: `W_RU${i}p` });
    b.wire(DraftBuilder.tp(ru, 'q'), DraftBuilder.jp(jp[i]), [], { id: `W_RU${i}q` });
    b.wire(DraftBuilder.jp(jp[i]), DraftBuilder.tp(rd, 'p'), [], { id: `W_RD${i}p` });
    b.wire(DraftBuilder.tp(rd, 'q'), DraftBuilder.jp(jb[i]), [], { id: `W_RD${i}q` });
  }

  // 顶母线：JTop -> JT0 -> ... -> JT3；底母线：Gsrc -> JB0 -> ... -> JB3 -> Gbus。
  b.wire(DraftBuilder.jp(jTop), DraftBuilder.jp(jt[0]), [], { id: 'W_TOP0' });
  for (let i = 1; i < 4; i++) {
    b.wire(DraftBuilder.jp(jt[i - 1]), DraftBuilder.jp(jt[i]), [], { id: `W_TOP${i}` });
  }
  b.wire(DraftBuilder.gp(gSrc), DraftBuilder.jp(jb[0]), [], { id: 'W_BOT0' });
  for (let i = 1; i < 4; i++) {
    b.wire(DraftBuilder.jp(jb[i - 1]), DraftBuilder.jp(jb[i]), [], { id: `W_BOT${i}` });
  }
  b.wire(DraftBuilder.jp(jb[3]), DraftBuilder.gp(gBus), [], { id: 'W_BOTG' });
  return b.draft;
}

/**
 * 主动诊断实验定义：8 个命名假设（题面指定的八个四位状态），
 * 每位对应一条支路的下阻取值（0=1kΩ→1/2V，1=3kΩ→3/4V）；
 * 测点 P0..P3 固定到四条支路的中点连接身份。
 * 注意：这里只声明电路/假设/测点，不预存任何“正确测点序列”，
 * 贪心路径与诊断树都由 diagnosis.ts 现场计算。
 */
export function buildFourDividerExperiment(): DiagnosisExperiment {
  const baseDraft = buildFourDividerDraft();
  const hypotheses: FaultHypothesis[] = FOUR_DIVIDER_BIT_PATTERNS.map((pattern) => {
    const replacements: Record<string, string> = {};
    for (let i = 0; i < 4; i++) {
      replacements[`RD${i}`] = pattern[i] === '1' ? '3000' : '1000';
    }
    return {
      id: `H${pattern}`,
      name: `假设 ${pattern}`,
      replacements,
      note: `下阻状态 ${pattern}：位 1 的支路下阻为 3kΩ（中点 3/4V），位 0 为 1kΩ（中点 1/2V）`,
    };
  });
  const points: VoltagePoint[] = FOUR_DIVIDER_POINT_IDS.map((id, i) => ({
    id,
    label: `${id} 支路${i}中点`,
    ref: { kind: 'junction', junctionId: `JP${i}` },
  }));
  return {
    name: '四支路分压诊断（8 假设 / 4 测点）',
    baseDraft,
    hypotheses,
    points,
  };
}
