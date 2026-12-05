/**
 * IndexedDB 实验簿：保存电路草稿的连接身份与精确数值（CircuitDraft 为纯 JSON），
 * 以及 64 节点基准运行记录。测量结果不入库为“预填答案”——
 * 每次打开/对照都由 core solver 对保存的草稿现场求解。
 */
import type { CircuitDraft } from '../core/types';
import { BUILTIN_CASES } from '../core/samples';
import type { BenchmarkRecord } from '../core/benchmark';

export const DB_NAME = 'dc-circuit-workbench';
export const DB_VERSION = 1;
export const STORE_EXPERIMENTS = 'experiments';
export const STORE_BENCHMARKS = 'benchmarks';

export interface ExperimentRecord {
  id: string;
  /** builtin = 内置对照案例（草稿随代码版本生成）；user = 用户保存的实验 */
  kind: 'builtin' | 'user';
  builtinKey?: string;
  title: string;
  category?: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
  draft: CircuitDraft;
  tags?: string[];
}

export type BenchmarkSummary = Omit<BenchmarkRecord, 'report' | 'draft'>;

export interface BenchmarkStoredRecord {
  id: string;
  createdAt: number;
  summary: BenchmarkSummary;
  markdown?: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_EXPERIMENTS)) {
        const st = db.createObjectStore(STORE_EXPERIMENTS, { keyPath: 'id' });
        st.createIndex('builtinKey', 'builtinKey', { unique: false });
        st.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BENCHMARKS)) {
        db.createObjectStore(STORE_BENCHMARKS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = run(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
      }),
  );
}

export async function putExperiment(rec: ExperimentRecord): Promise<void> {
  await tx(STORE_EXPERIMENTS, 'readwrite', (s) => s.put(rec));
}

export async function getExperiment(id: string): Promise<ExperimentRecord | undefined> {
  return tx<ExperimentRecord | undefined>(STORE_EXPERIMENTS, 'readonly', (s) => s.get(id) as IDBRequest<ExperimentRecord | undefined>);
}

export async function deleteExperiment(id: string): Promise<void> {
  await tx(STORE_EXPERIMENTS, 'readwrite', (s) => s.delete(id));
}

export async function listExperiments(): Promise<ExperimentRecord[]> {
  const all = await tx<ExperimentRecord[]>(STORE_EXPERIMENTS, 'readonly', (s) =>
    s.getAll() as IDBRequest<ExperimentRecord[]>,
  );
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function putBenchmark(rec: BenchmarkStoredRecord): Promise<void> {
  await tx(STORE_BENCHMARKS, 'readwrite', (s) => s.put(rec));
}

export async function listBenchmarks(): Promise<BenchmarkStoredRecord[]> {
  const all = await tx<BenchmarkStoredRecord[]>(STORE_BENCHMARKS, 'readonly', (s) =>
    s.getAll() as IDBRequest<BenchmarkStoredRecord[]>,
  );
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteBenchmark(id: string): Promise<void> {
  await tx(STORE_BENCHMARKS, 'readwrite', (s) => s.delete(id));
}

/**
 * 首次进入实验簿时把四个（实为五个，含交叉加结点对照）内置案例写入 IndexedDB。
 * 只保存草稿与说明，绝不保存求解结果。
 */
export async function seedBuiltinCases(now: number = Date.now()): Promise<ExperimentRecord[]> {
  const existing = await listExperiments();
  const byKey = new Map(existing.filter((e) => e.builtinKey).map((e) => [e.builtinKey!, e]));
  const seeded: ExperimentRecord[] = [];
  for (const c of BUILTIN_CASES) {
    const id = `builtin:${c.key}`;
    const rec: ExperimentRecord = {
      id,
      kind: 'builtin',
      builtinKey: c.key,
      title: c.title,
      category: c.category,
      description: c.description,
      createdAt: byKey.get(c.key)?.createdAt ?? now,
      updatedAt: byKey.get(c.key)?.updatedAt ?? now,
      draft: c.build(),
      tags: ['内置对照', c.category],
    };
    await putExperiment(rec);
    seeded.push(rec);
  }
  return seeded;
}

/** 生成用户实验 id。 */
export function newExperimentId(): string {
  return `user:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
}

/** 测试辅助：关闭并清除缓存连接，便于每个用例重建 IndexedDB。 */
export async function resetNotebookDB(): Promise<void> {
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      // 忽略关闭异常
    }
  }
  dbPromise = null;
}
