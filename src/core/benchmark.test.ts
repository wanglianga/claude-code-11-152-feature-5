import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { runTreeBenchmark, benchmarkMarkdown } from './benchmark';

describe('64 节点电压源树基准', () => {
  it('128 未知量联合 MNA 唯一解，64 个源电流全部回收且与回流精确一致', () => {
    const rec = runTreeBenchmark(64);

    expect(rec.matrix.totalUnknowns).toBe(128);
    expect(rec.matrix.voltageUnknowns).toBe(64);
    expect(rec.matrix.sourceCurrentUnknowns).toBe(64);
    expect(rec.matrix.totalRows).toBe(128);
    expect(rec.solveStatus).toBe('unique');
    expect(rec.elimination.rank).toBe(128);

    expect(rec.checks.mnaStatusUnique).toBe(true);
    expect(rec.checks.kclResidualsAllZero).toBe(true);
    expect(rec.checks.totalPowerZero).toBe(true);
    expect(rec.checks.groundKclZero).toBe(true);
    expect(rec.checks.recoveryMatchesMna).toBe(true);
    expect(rec.checks.sourceCurrentsMatched).toBe(64);
    expect(rec.checks.sourceCurrentsTotal).toBe(64);

    // 回流恰好 64 步、64 个源电流，没有省略。
    expect(rec.recovery.currents).toHaveLength(64);
    expect(rec.recovery.voltages).toHaveLength(64);

    // 首节点电位：V0 E=1 -> NJ0=1V；第二节点 E1=1/2 -> NJ1=3/2 V。
    expect(rec.voltageSamples[0].value).toBe('1');
    const v1 = rec.recovery.voltages[1].value;
    expect(v1).toBe('3/2');

    // 写出基准报告（JSON 摘要 + Markdown），供 README 与实验簿引用。
    mkdirSync('reports', { recursive: true });
    const summary: Record<string, unknown> = { ...rec };
    delete summary.report;
    delete summary.draft;
    writeFileSync('reports/benchmark-64.json', JSON.stringify(summary, null, 2), 'utf8');
    writeFileSync('reports/benchmark-64.md', benchmarkMarkdown(rec), 'utf8');
  }, 120_000);

  it('小规模树（4 节点）同样满足全部守恒', () => {
    const rec = runTreeBenchmark(4);
    expect(rec.checks.recoveryMatchesMna).toBe(true);
    expect(rec.checks.kclResidualsAllZero).toBe(true);
    expect(rec.checks.totalPowerZero).toBe(true);
  }, 60_000);
});
