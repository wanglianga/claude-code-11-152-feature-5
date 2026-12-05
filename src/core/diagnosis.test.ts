import { describe, it, expect } from 'vitest';
import { rat, eq, fracString, parseRat } from './rational';
import {
  prepareExperiment,
  ExperimentDefinitionError,
  predictionGroups,
  applyMeasurement,
  recomputeCandidates,
  chooseGreedyPoint,
  simulateGreedy,
  buildDiagnosticTree,
  simulateTree,
  treeStep,
  mountInstrument,
  parseReading,
  applyHypothesis,
  type ActualMeasurement,
  type PreparedExperiment,
} from './diagnosis';
import {
  buildFourDividerDraft,
  buildFourDividerExperiment,
  buildFloatingBranchDraft,
  FOUR_DIVIDER_BIT_PATTERNS,
} from './samples';

function prepareFour(): PreparedExperiment {
  return prepareExperiment(buildFourDividerExperiment());
}

const H0 = rat(1, 2); // 位 0：下阻 1k -> 1/2 V
const H1 = rat(3, 4); // 位 1：下阻 3k -> 3/4 V

describe('四支路分压实验定义与逐假设唯一求解', () => {
  const prepared = prepareFour();

  it('八个假设全部唯一求解，矩阵求解次数 = 8，每个假设 5 个非地节点 + 1 个源电流未知量', () => {
    expect(prepared.signatures).toHaveLength(8);
    expect(prepared.solveCount).toBe(8);
    for (const s of prepared.signatures) {
      expect(s.matrixInfo.totalUnknowns).toBe(6); // 4 中点 + 顶母线电位，外加 V1 的同向电流
      expect(s.matrixInfo.voltageUnknowns).toBe(5);
      expect(s.matrixInfo.sourceCurrentUnknowns).toBe(1);
      expect(s.voltages).toHaveLength(4);
    }
  });

  it('位 0/1 的预测电压严格为 1/2 V 与 3/4 V（精确分数，不经过浮点）', () => {
    for (const s of prepared.signatures) {
      const pattern = s.hypothesisId.slice(1); // H0101 -> 0101
      for (let i = 0; i < 4; i++) {
        expect(eq(s.voltages[i], pattern[i] === '1' ? H1 : H0)).toBe(true);
      }
    }
  });

  it('八个假设两两可区分：观测等价类恰为 8 个单元素组', () => {
    expect(prepared.equivalenceClasses).toHaveLength(8);
    for (const cls of prepared.equivalenceClasses) expect(cls).toHaveLength(1);
  });

  it('每个测点首次都把全部候选分成两组且各 4 个', () => {
    const all = prepared.signatures.map((s) => s.hypothesisId);
    for (let i = 0; i < 4; i++) {
      const groups = predictionGroups(prepared, all, i);
      expect(groups).toHaveLength(2);
      expect(groups[0].members).toHaveLength(4);
      expect(groups[1].members).toHaveLength(4);
      expect(eq(groups[0].value, H0)).toBe(true);
      expect(eq(groups[1].value, H1)).toBe(true);
    }
  });
});

describe('贪心测点：最小化最大剩余组，平局按测点声明序', () => {
  const prepared = prepareFour();
  const all = prepared.signatures.map((s) => s.hypothesisId);

  it('根节点四点完全平局（最坏剩余均为 4），声明序首选 P0', () => {
    const choice = chooseGreedyPoint(prepared, all)!;
    expect(choice.pointId).toBe('P0');
    expect(choice.worstRemaining).toBe(4);
    expect(choice.groups).toHaveLength(2);
  });

  it('实际展开全部八个隐藏情况走贪心路径，最坏路径恰为 4 测（不预存测点序列）', () => {
    const counts: Record<string, number> = {};
    for (const hidden of all) {
      const sim = simulateGreedy(prepared, hidden);
      expect(sim.outside).toBe(false);
      expect(sim.located).toEqual([hidden]); // 每个可区分假设都最终定位
      counts[hidden] = sim.measurements.length;
      // 每一步的测点都由当时候选现场贪心选出，序列不允许预先写死：
      // 这里校验首个测点对所有隐藏情况都是现场平局选出的 P0。
      expect(sim.measurements[0].pointId).toBe('P0');
    }
    const worst = Math.max(...Object.values(counts));
    const best = Math.min(...Object.values(counts));
    expect(worst).toBe(4); // 题面：贪心最坏 4 测
    expect(best).toBe(2); // 0100 / 1011 两步即定位
    // 1111 与 1110 正是走到 4 测的最坏分支（P0→P1→P2→P3）。
    expect(counts['H1111']).toBe(4);
    expect(counts['H1110']).toBe(4);
  });
});

describe('完整诊断树：按候选子集构造，最坏测量深度最小', () => {
  const prepared = prepareFour();
  const built = buildDiagnosticTree(prepared);

  it('整棵树最坏深度为 3，根测点为 P1（P0 的子候选只有 3/1 分裂，P1 可达 2/2）', () => {
    expect(built.worstDepth).toBe(3);
    expect(built.tree.leaf).toBe(false);
    // 贪心平局死认 P0 -> 最坏 4；树准备发现 P1 作根才能把两个 4 候选子集压到深度 2。
    expect(built.tree.pointId).toBe('P1');
    expect(built.tree.depth).toBe(3);
    // 根仍必须是 4/4 分组。
    expect(built.tree.branches).toHaveLength(2);
    for (const br of built.tree.branches) expect(br.child.candidates).toHaveLength(4);
  });

  it('树准备统计了展开的子集数：DP 探索的内部子集多于最终采用的树节点（准备成本）', () => {
    // 枚举测点时会评估大量未入选的子集；最终最优树只采用其中 internalNodes 个。
    expect(built.stats.subsetsVisited).toBeGreaterThan(built.tree.internalNodes);
    expect(built.stats.internalSubsets).toBeGreaterThanOrEqual(built.tree.internalNodes);
    expect(built.stats.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('展开全部八个隐藏情况沿树下行，均在至多 3 次真实测量内定位到单假设', () => {
    for (const hidden of prepared.signatures.map((s) => s.hypothesisId)) {
      const sim = simulateTree(prepared, built.tree, hidden);
      expect(sim.outside).toBe(false);
      expect(sim.measurements.length).toBeLessThanOrEqual(3);
      expect(sim.leaf.leaf).toBe(true);
      expect(sim.leaf.candidates).toEqual([hidden]);
      expect(built.leafOf.get(hidden)!.depth).toBe(sim.measurements.length);
    }
  });

  it('树的每个叶子都是单假设（不存在观测等价组残留）', () => {
    const leaves: string[][] = [];
    const walk = (n: typeof built.tree): void => {
      if (n.leaf) leaves.push(n.candidates);
      else n.branches.forEach((b) => walk(b.child));
    };
    walk(built.tree);
    expect(leaves).toHaveLength(8);
    expect(leaves.every((l) => l.length === 1)).toBe(true);
  });
});

describe('实测过滤：精确匹配预测组，模型之外不四舍五入', () => {
  const prepared = prepareFour();
  const all = prepared.signatures.map((s) => s.hypothesisId);

  it('读数 1/2 精确命中低组，候选收缩为 4 个 bit0=0 的假设', () => {
    const res = applyMeasurement(prepared, all, 'P0', parseRat('1/2'));
    expect(res.outsideModel).toBe(false);
    expect(res.nextCandidates.sort()).toEqual(['H0000', 'H0001', 'H0010', 'H0100'].sort());
  });

  it('十进制 0.5001 不等于任何预测分数：报告模型之外，候选不变、不向最近假设靠拢', () => {
    const res = applyMeasurement(prepared, all, 'P0', parseReading('0.5001'));
    expect(res.outsideModel).toBe(true);
    expect(res.matched).toBeNull();
    expect(res.nextCandidates).toEqual(all);
  });

  it('分数 2/5 同样不属于 1/2 或 3/4 任一组', () => {
    const res = applyMeasurement(prepared, all, 'P1', rat(2, 5));
    expect(res.outsideModel).toBe(true);
  });

  it('treeStep 对模型之外读数不下行、不删候选', () => {
    const built = buildDiagnosticTree(prepared);
    const step = treeStep(built.tree, rat(99, 100));
    expect(step.outsideModel).toBe(true);
    expect(step.branch).toBeNull();
  });

  it('模型之外读数进入 recompute 后被标记 outside，且不产生排除', () => {
    const measurements: ActualMeasurement[] = [
      { seq: 1, pointId: 'P0', value: rat(1, 2), valueText: '1/2' },
      { seq: 2, pointId: 'P1', value: rat(2, 5), valueText: '2/5' },
    ];
    const state = recomputeCandidates(prepared, measurements);
    expect(state.outside).toBe(true);
    expect(state.candidates.sort()).toEqual(['H0000', 'H0001', 'H0010', 'H0100'].sort());
    expect(state.evaluations[1].outsideModel).toBe(true);
  });
});

describe('撤回与重算：结论只从仍保留的实际测量推导', () => {
  const prepared = prepareFour();

  it('三次测量后撤回第二次，排除名单按剩余测量重新计算，不沿用旧排除', () => {
    const measurements: ActualMeasurement[] = [
      { seq: 1, pointId: 'P0', value: rat(1, 2), valueText: '1/2' }, // 留 bit0=0 四个
      { seq: 2, pointId: 'P1', value: rat(3, 4), valueText: '3/4' }, // 留 0100
      { seq: 3, pointId: 'P2', value: rat(1, 2), valueText: '1/2' }, // 0100 的 bit2=0，仍留它
    ];
    const before = recomputeCandidates(prepared, measurements);
    expect(before.candidates).toEqual(['H0100']);
    expect(before.excluded.length).toBe(7);

    // 撤回第 2 次测量：一切从第 1、3 次测量重算。
    const retained = [measurements[0], { ...measurements[2], seq: 2 }];
    const after = recomputeCandidates(prepared, retained);
    // P0=0 且 P2=0 -> {0000,0001,0100}
    expect(after.candidates.sort()).toEqual(['H0000', 'H0001', 'H0100'].sort());
    expect(after.excluded.map((e) => e.hypothesisId).sort()).toEqual(
      ['H0010', 'H1011', 'H1101', 'H1110', 'H1111'].sort(),
    );
    // 早先被排除的 0000/0001 必须重新成为候选，而不是被旧名单挡住。
    expect(after.candidates).toContain('H0000');
    expect(after.candidates).toContain('H0001');
  });
});

describe('实验定义不满足条件：整体拒绝并点名，不偷偷删假设', () => {
  it('替换值非正/不可解析/目标缺失都在错误中逐假设列出', () => {
    const exp = buildFourDividerExperiment();
    exp.hypotheses.push({
      id: 'HBAD1',
      name: '坏假设-零电阻',
      replacements: { RD0: '0' },
    });
    exp.hypotheses.push({
      id: 'HBAD2',
      name: '坏假设-缺目标',
      replacements: { RX9: '1000' },
    });
    exp.hypotheses.push({
      id: 'HBAD3',
      name: '坏假设-乱码',
      replacements: { RD1: 'abc' },
    });
    expect(() => prepareExperiment(exp)).toThrow(ExperimentDefinitionError);
    try {
      prepareExperiment(exp);
    } catch (e) {
      const err = e as ExperimentDefinitionError;
      const ids = err.hypothesisIssues.map((h) => h.hypothesisId);
      expect(ids).toEqual(expect.arrayContaining(['HBAD1', 'HBAD2', 'HBAD3']));
      // 八个正常假设一个都不许被静默删掉：错误必须先抛出。
      expect(err.hypothesisIssues.length).toBe(3);
    }
  });

  it('假设求解不唯一（测点电位含自由参数）时拒绝整个实验定义', () => {
    // 浮支路草稿的 JF1 电位含自由参数 t0，任何假设下该测点都不唯一。
    const floating = buildFloatingBranchDraft();
    const exp = {
      name: '浮节点非法实验',
      baseDraft: floating,
      hypotheses: [
        { id: 'H1', name: '假设一', replacements: { RF: '3000' } },
      ],
      points: [{ id: 'PF', label: '浮环节点', ref: { kind: 'junction' as const, junctionId: 'JF1' } }],
    };
    expect(() => prepareExperiment(exp)).toThrow(ExperimentDefinitionError);
    try {
      prepareExperiment(exp);
    } catch (e) {
      const err = e as ExperimentDefinitionError;
      expect(err.hypothesisIssues[0].hypothesisId).toBe('H1');
      expect(err.hypothesisIssues[0].reasons.join(' ')).toContain('自由参数');
    }
  });

  it('超过 16 个假设 / 测点 id 重复 / 假设 id 重复均被拒绝', () => {
    const exp = buildFourDividerExperiment();
    const extra = Array.from({ length: 9 }, (_, i) => ({
      id: `HX${i}`,
      name: `多余假设 ${i}`,
      replacements: { RD0: '1000' },
    }));
    expect(() => prepareExperiment({ ...exp, hypotheses: [...exp.hypotheses, ...extra] })).toThrow(
      /上限为 16/,
    );
    const dupHyp = { ...exp, hypotheses: [...exp.hypotheses, { ...exp.hypotheses[0] }] };
    expect(() => prepareExperiment(dupHyp)).toThrow(/id 重复/);
    const dupPoint = {
      ...exp,
      points: [...exp.points, { ...exp.points[0], label: '重复测点' }],
    };
    expect(() => prepareExperiment(dupPoint)).toThrow(/测点 id 重复/);
  });
});

describe('仪表端秘密选假设：推荐端只收到测点与精确分数', () => {
  const prepared = prepareFour();

  it('仪表按隐藏假设给出精确读数，身份仅保留在仪表端', () => {
    const inst = mountInstrument(prepared, 'H0010');
    expect(eq(inst.read('P0'), H0)).toBe(true);
    expect(eq(inst.read('P1'), H0)).toBe(true);
    expect(eq(inst.read('P2'), H1)).toBe(true);
    expect(eq(inst.read('P3'), H0)).toBe(true);
    expect(inst.secretHypothesisId).toBe('H0010');
  });

  it('用仪表读数驱动推荐器（不经身份），八局全部定位且树方案 ≤3 测', () => {
    const built = buildDiagnosticTree(prepared);
    for (const hidden of prepared.signatures.map((s) => s.hypothesisId)) {
      const inst = mountInstrument(prepared, hidden);
      let node = built.tree;
      let used = 0;
      while (!node.leaf && node.pointId) {
        const v = inst.read(node.pointId); // 推荐器只拿到分数
        const step = treeStep(node, v);
        expect(step.outsideModel).toBe(false);
        node = step.branch!.child;
        used++;
      }
      expect(node.candidates).toEqual([hidden]);
      expect(used).toBeLessThanOrEqual(3);
    }
  });
});

describe('假设元件值变更：重算签名，旧读数不迁移到新板卡', () => {
  it('新板卡重算签名后，旧板卡的读数按新签名重新评估，不迁移到任何新假设', () => {
    const exp = buildFourDividerExperiment();
    const preparedOld = prepareExperiment(exp);
    const oldSig = preparedOld.signatures.find((s) => s.hypothesisId === 'H0010')!;
    expect(eq(oldSig.voltages[2], H1)).toBe(true);

    // 场景一：仅改一个假设的元件值 -> 只重算它自己的签名，其他假设签名不变。
    const oneChanged = JSON.parse(JSON.stringify(exp)) as typeof exp;
    oneChanged.hypotheses.find((x) => x.id === 'H0010')!.replacements.RD2 = '1000';
    const preparedOne = prepareExperiment(oneChanged);
    expect(eq(preparedOne.signatures.find((s) => s.hypothesisId === 'H0010')!.voltages[2], H0)).toBe(true);
    expect(eq(preparedOne.signatures.find((s) => s.hypothesisId === 'H0000')!.voltages[2], H0)).toBe(true);
    expect(eq(preparedOne.signatures.find((s) => s.hypothesisId === 'H1111')!.voltages[2], H1)).toBe(true);

    // 场景二：所有假设的 RD2 都改为 1000（元件值变更）-> P2 签名全部重算为 1/2。
    const modified = JSON.parse(JSON.stringify(exp)) as typeof exp;
    for (const h of modified.hypotheses) h.replacements.RD2 = '1000';
    const preparedNew = prepareExperiment(modified);
    for (const s of preparedNew.signatures) expect(eq(s.voltages[2], H0)).toBe(true);

    // 旧板卡上 P2 的实测 3/4 用在新板卡：新签名里根本不存在 3/4 组，
    // 判为模型之外、候选不变，系统不把旧读数挪到新板卡的任何假设。
    const all = preparedNew.signatures.map((s) => s.hypothesisId);
    const res = applyMeasurement(preparedNew, all, 'P2', rat(3, 4));
    expect(res.outsideModel).toBe(true);
    expect(res.nextCandidates).toEqual(all);
  });

  it('applyHypothesis 深拷贝基础草稿，替换不回写原电路', () => {
    const draft = buildFourDividerDraft();
    const h = buildFourDividerExperiment().hypotheses[1]; // H0001
    const next = applyHypothesis(draft, h);
    expect(next.components.find((c) => c.id === 'RD3')!.value).toBe('3000');
    expect(draft.components.find((c) => c.id === 'RD3')!.value).toBe('1000');
  });
});

describe('八假设声明序与题面一致', () => {
  it('假设顺序正是 0000、0001、0010、0100、1111、1110、1101、1011', () => {
    expect(buildFourDividerExperiment().hypotheses.map((h) => h.id)).toEqual(
      FOUR_DIVIDER_BIT_PATTERNS.map((p) => `H${p}`),
    );
  });

  it('分数文本可直接用于读数解析往返', () => {
    expect(fracString(parseReading('3/4'))).toBe('3/4');
  });
});
