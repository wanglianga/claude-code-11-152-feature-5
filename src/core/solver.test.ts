import { describe, it, expect } from 'vitest';
import { rat, eq, fracString, add } from './rational';
import { solveLinearSystem } from './linsolve';
import { buildNetlist } from './netlist';
import { solveDraft, evaluateReportRats, SolveReport } from './solver';
import { portKey, PortRef } from './types';
import {
  buildBasicDividerDraft,
  buildCrossNoJunctionDraft,
  buildCrossWithJunctionDraft,
  buildFloatingBranchDraft,
  buildParallelSameVDraft,
  buildConflictVDraft,
  BUILTIN_CASES,
} from './samples';

function nodeVoltage(report: SolveReport, ref: PortRef) {
  const nid = report.netlist.portNode.get(portKey(ref));
  if (!nid) return null;
  return report.nodes.find((n) => n.nodeId === nid) ?? null;
}

function branchCurrent(report: SolveReport, id: string) {
  return report.branches.find((b) => b.branch.id === id)!.current;
}

describe('线性求解器三类结果', () => {
  it('唯一解', () => {
    const r = solveLinearSystem(
      [[rat(2), rat(1)], [rat(1), rat(-1)]],
      [rat(3), rat(0)],
    );
    expect(r.status).toBe('unique');
    expect(r.freeCols).toHaveLength(0);
    expect(eq(r.expr[0].c, rat(1))).toBe(true);
    expect(eq(r.expr[1].c, rat(1))).toBe(true);
  });

  it('相容多解（自由列）', () => {
    const r = solveLinearSystem([[rat(1), rat(1)]], [rat(2)]);
    expect(r.status).toBe('multiple');
    expect(r.freeCols).toEqual([1]);
    expect(eq(r.expr[1].c, rat(0))).toBe(true);
    expect(r.expr[1].k.get(1) && eq(r.expr[1].k.get(1)!, rat(1))).toBe(true);
    // x0 = 2 - t1
    expect(eq(r.expr[0].c, rat(2))).toBe(true);
    expect(eq(r.expr[0].k.get(1)!, rat(-1))).toBe(true);
  });

  it('不相容 0=非零', () => {
    const r = solveLinearSystem([[rat(1), rat(0)], [rat(0), rat(0)]], [rat(1), rat(2)]);
    expect(r.status).toBe('inconsistent');
    expect(r.inconsistentRows).toHaveLength(1);
    expect(eq(r.inconsistentRows[0].rhs, rat(2))).toBe(true);
  });
});

describe('基本分压样例（题面基准数值）', () => {
  const report = solveDraft(buildBasicDividerDraft());

  it('状态唯一且无参数', () => {
    expect(report.status).toBe('unique');
    expect(report.params).toHaveLength(0);
    expect(report.conflicts).toHaveLength(0);
  });

  it('地到电源正端 10V、中点 5V', () => {
    const top = nodeVoltage(report, { kind: 'junction', junctionId: 'JTop' });
    const mid = nodeVoltage(report, { kind: 'junction', junctionId: 'JMid' });
    const gnd = report.nodes.find((n) => n.isGround)!;
    expect(top).not.toBeNull();
    expect(eq(top!.voltage.c, rat(10))).toBe(true);
    expect(mid).not.toBeNull();
    expect(eq(mid!.voltage.c, rat(5))).toBe(true);
    expect(gnd.voltage.determined).toBe(true);
    expect(eq(gnd.voltage.c, rat(0))).toBe(true);
  });

  it('两个 1kΩ 同向电流均为 5mA', () => {
    expect(eq(branchCurrent(report, 'R1').c, rat(1, 200))).toBe(true);
    expect(eq(branchCurrent(report, 'R2').c, rat(1, 200))).toBe(true);
  });

  it('电源按 p 为正端时电流为 -5mA', () => {
    const iv = branchCurrent(report, 'V1');
    expect(iv.determined).toBe(true);
    expect(eq(iv.c, rat(-1, 200))).toBe(true);
  });

  it('所有元件吸收功率之和严格为 0（25mW+25mW-50mW）', () => {
    const pR1 = report.branches.find((b) => b.branch.id === 'R1')!.power;
    const pR2 = report.branches.find((b) => b.branch.id === 'R2')!.power;
    const pV1 = report.branches.find((b) => b.branch.id === 'V1')!.power;
    expect(fracString([...pR1.values()][0])).toBe('1/40'); // 0.025 W
    expect(fracString([...pR2.values()][0])).toBe('1/40');
    expect(fracString([...pV1.values()][0])).toBe('-1/20'); // -0.05 W
    expect(report.totalPower.size).toBe(0);
  });

  it('逐节点 KCL 符号残差全部为 0', () => {
    expect(report.kcl).toHaveLength(report.matrixInfo.kclRows);
    for (const row of report.kcl) {
      expect(row.residual.size).toBe(0);
    }
  });
});

describe('交叉无结点 vs 显式结点对照', () => {
  it('交叉案检测到 WA_MID×WB_MID 几何交叉，但两中点分属不同电气节点', () => {
    const draft = buildCrossNoJunctionDraft();
    const net = buildNetlist(draft);
    const star = net.crossings.find(
      (c) =>
        (c.wireA === 'WA_MID' && c.wireB === 'WB_MID') ||
        (c.wireA === 'WB_MID' && c.wireB === 'WA_MID'),
    );
    expect(star).toBeTruthy();
    expect(Math.abs(star!.point.x - 500)).toBeLessThan(1);
    expect(Math.abs(star!.point.y - 250)).toBeLessThan(1);
    expect(star!.atPort).toBe(false);

    const ma = net.portNode.get(portKey({ kind: 'terminal', compId: 'RA1', side: 'q' }));
    const mb = net.portNode.get(portKey({ kind: 'terminal', compId: 'RB1', side: 'q' }));
    expect(ma).toBeTruthy();
    expect(mb).toBeTruthy();
    expect(ma).not.toBe(mb);

    const report = solveNetlistSafe(draft);
    expect(report.status).toBe('unique');
    expect(eq(nodeVoltage(report, { kind: 'terminal', compId: 'RA1', side: 'q' })!.voltage.c, rat(5))).toBe(true);
    expect(eq(nodeVoltage(report, { kind: 'terminal', compId: 'RB1', side: 'q' })!.voltage.c, rat(10))).toBe(true);
    expect(eq(nodeVoltage(report, { kind: 'terminal', compId: 'RA1', side: 'p' })!.voltage.c, rat(10))).toBe(true);
    expect(eq(nodeVoltage(report, { kind: 'terminal', compId: 'RB1', side: 'p' })!.voltage.c, rat(20))).toBe(true);
    // 交叉警告存在但不产生冲突
    expect(report.warnings.some((w) => w.includes('几何交叉'))).toBe(true);
  });

  it('加显式结点后两中点合并为 15/2 V', () => {
    const report = solveDraft(buildCrossWithJunctionDraft());
    expect(report.status).toBe('unique');
    const jx = nodeVoltage(report, { kind: 'junction', junctionId: 'JX' });
    expect(eq(jx!.voltage.c, rat(15, 2))).toBe(true);
    // 合并点 KCL：(Vm-10)/1k + (Vm-20)/1k + Vm/1k + Vm/1k = 0
    for (const row of report.kcl) expect(row.residual.size).toBe(0);
  });
});

describe('浮支路：自由电位参数不得冒充唯一', () => {
  const report = solveDraft(buildFloatingBranchDraft());

  it('状态为相容多解且恰有 1 个节点电位参数', () => {
    expect(report.status).toBe('multiple');
    expect(report.params).toHaveLength(1);
    expect(report.params[0].kind).toBe('node-potential');
  });

  it('浮环 f1=6+t0、f2=t0；支路电流与功率确定', () => {
    const f1 = nodeVoltage(report, { kind: 'junction', junctionId: 'JF1' });
    const f2 = nodeVoltage(report, { kind: 'junction', junctionId: 'JF2' });
    expect(f1!.voltage.determined).toBe(false);
    expect(f2!.voltage.determined).toBe(false);
    expect(eq(f1!.voltage.c, rat(6))).toBe(true);
    expect(f1!.voltage.terms).toHaveLength(1);
    expect(eq(f1!.voltage.terms[0].coeff, rat(1))).toBe(true);
    expect(eq(f2!.voltage.c, rat(0))).toBe(true);
    expect(eq(f2!.voltage.terms[0].coeff, rat(1))).toBe(true);

    expect(eq(branchCurrent(report, 'RF').c, rat(3, 1000))).toBe(true);
    expect(branchCurrent(report, 'RF').determined).toBe(true);
    expect(eq(branchCurrent(report, 'VF').c, rat(-3, 1000))).toBe(true);
    expect(branchCurrent(report, 'VF').determined).toBe(true);
    // RF 吸收 6V*3mA = 18mW；VF 吸收 -18mW
    const pRF = report.branches.find((b) => b.branch.id === 'RF')!.power;
    expect(eq([...pRF.values()][0], rat(9, 500))).toBe(true);
    expect(report.totalPower.size).toBe(0);
  });

  it('不同自由赋值都满足 KCL 与功率守恒（不把 t0 偷偷置 0 当唯一）', () => {
    for (const t of [rat(0), rat(7), rat(-13, 2)]) {
      const ev = evaluateReportRats(report, new Map([[report.params[0].token, t]]));
      expect(eq(ev.nodeVoltages[report.params[0].nodeId!], t)).toBe(true);
      const f1id = report.netlist.portNode.get(portKey({ kind: 'junction', junctionId: 'JF1' }))!;
      expect(eq(ev.nodeVoltages[f1id], add(rat(6), t))).toBe(true);
      for (const v of Object.values(ev.kclResidual)) expect(eq(v, rat(0))).toBe(true);
      expect(eq(ev.totalPower, rat(0))).toBe(true);
    }
  });
});

describe('并联同压源：电流分配自由度', () => {
  const report = solveDraft(buildParallelSameVDraft());

  it('多解且自由参数是某个源电流', () => {
    expect(report.status).toBe('multiple');
    expect(report.params).toHaveLength(1);
    expect(report.params[0].kind).toBe('source-current');
    expect(report.params[0].branchId).toBe('V2'); // RREF 最后一个 J 列成为自由列
  });

  it('节点 A=12V 确定；RL 电流 12mA；V1 = -12mA - t0，V2 = t0', () => {
    const a = nodeVoltage(report, { kind: 'junction', junctionId: 'JA' });
    expect(eq(a!.voltage.c, rat(12))).toBe(true);
    expect(a!.voltage.determined).toBe(true);
    expect(eq(branchCurrent(report, 'RL').c, rat(3, 250))).toBe(true);
    const j1 = branchCurrent(report, 'V1');
    const j2 = branchCurrent(report, 'V2');
    expect(eq(j2.c, rat(0))).toBe(true);
    expect(eq(j2.terms[0].coeff, rat(1))).toBe(true);
    expect(eq(j1.c, rat(-3, 250))).toBe(true);
    expect(eq(j1.terms[0].coeff, rat(-1))).toBe(true);
    // 总功率恒为 0（含参数项相消）
    expect(report.totalPower.size).toBe(0);
  });

  it('t0=-6mA 的等分赋值下两源均为 -6mA，且 KCL/功率成立', () => {
    const ev = evaluateReportRats(report, new Map([['t0', rat(-3, 500)]]));
    expect(eq(ev.branchCurrents['V2'], rat(-3, 500))).toBe(true);
    expect(eq(ev.branchCurrents['V1'], rat(-3, 500))).toBe(true);
    expect(eq(ev.totalPower, rat(0))).toBe(true);
    for (const v of Object.values(ev.kclResidual)) expect(eq(v, rat(0))).toBe(true);
  });
});

describe('矛盾电压源：必须指出冲突', () => {
  const report = solveDraft(buildConflictVDraft());
  it('判为不相容并点名 V1/V2 与 7V 差值', () => {
    expect(report.status).toBe('inconsistent');
    expect(report.conflicts.length).toBeGreaterThan(0);
    const c = report.conflicts.find((x) => x.kind === 'parallel-mismatch')!;
    expect(c).toBeTruthy();
    expect(c.sourceIds).toContain('V1');
    expect(c.sourceIds).toContain('V2');
    expect(eq(c.discrepancy!, rat(7))).toBe(true);
    expect(c.detail).toContain('12');
    expect(c.detail).toContain('5');
  });
});

describe('实验簿内置案例全部可现场求解且分类符合预期', () => {
  it.each(BUILTIN_CASES)('$title -> $expected', (c) => {
    const r = solveDraft(c.build());
    if (c.category === 'conflict') expect(r.status).toBe('inconsistent');
    else if (c.category === 'float' || c.key === 'case-parallel-same-v') expect(r.status).toBe('multiple');
    else expect(r.status).toBe('unique');
  });
});

// 测试辅助：solveDraft 的薄封装（保持上面 import 清晰）。
function solveNetlistSafe(draft: ReturnType<typeof buildCrossNoJunctionDraft>) {
  return solveDraft(draft);
}
