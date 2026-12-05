import { describe, it, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import {
  seedBuiltinCases, listExperiments, putExperiment, getExperiment, deleteExperiment,
  listBenchmarks, putBenchmark, resetNotebookDB,
} from './notebook';
import { buildBasicDividerDraft } from '../core/samples';

describe('IndexedDB 实验簿', () => {
  beforeEach(async () => {
    await resetNotebookDB();
    // 每个测试使用全新的 fake DB：删除数据库。
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('dc-circuit-workbench');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });

  it('播种 5 个内置对照案例，草稿含完整身份与精确数值', async () => {
    const seeded = await seedBuiltinCases(1000);
    expect(seeded).toHaveLength(5);
    const list = await listExperiments();
    expect(list).toHaveLength(5);
    const cross = list.find((e) => e.builtinKey === 'case-cross-no-junction')!;
    expect(cross.draft.wires.some((w) => w.id === 'WA_MID')).toBe(true);
    expect(cross.draft.components.find((c) => c.id === 'VA')!.value).toBe('10');
    // 记录里不存预填测量值字段
    expect('lastResult' in cross).toBe(false);
  });

  it('保存/读取/删除用户实验（连接身份与精确数值往返）', async () => {
    const draft = buildBasicDividerDraft();
    await putExperiment({
      id: 'user:t1',
      kind: 'user',
      title: '我的分压',
      createdAt: 1,
      updatedAt: 2,
      draft,
    });
    const got = await getExperiment('user:t1');
    expect(got).toBeTruthy();
    expect(got!.draft.components.map((c) => c.id)).toEqual(['V1', 'R1', 'R2']);
    expect(got!.draft.components.find((c) => c.id === 'R1')!.value).toBe('1000');
    await deleteExperiment('user:t1');
    expect(await getExperiment('user:t1')).toBeUndefined();
  });

  it('基准记录可存取', async () => {
    await putBenchmark({ id: 'bm1', createdAt: 5, summary: { n: 64 } as never });
    const list = await listBenchmarks();
    expect(list).toHaveLength(1);
    expect(list[0].summary.n).toBe(64);
  });
});
