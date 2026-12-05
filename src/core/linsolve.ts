/**
 * 精确有理数线性方程组求解：高斯-若尔当消元到最简行阶梯（RREF）。
 *
 * 三类结果：
 *  - unique：所有列都是主元列，每个未知量有唯一有理值；
 *  - multiple：存在自由列，主元变量表示为自由变量的仿射式（相容多解）；
 *  - inconsistent：出现 0 = 非零 行（不相容）。
 *
 * 全程 BigInt 分数，记录消元工作量与分数位长，供 64 节点基准报告使用。
 */
import { Rat, add, sub, mul, div, isZero, eq, bitLength } from './rational';

export interface RawExpr {
  /** 常数项 */
  c: Rat;
  /** 自由列下标 -> 系数 */
  k: Map<number, Rat>;
}

export interface ElimStats {
  nRows: number;
  nCols: number;
  rank: number;
  rowSwaps: number;
  pivotCount: number;
  /** 主元行归一化的单元格数 */
  normalizationCells: number;
  /** 行消元次数（某次某行某主元列非零即一次） */
  eliminations: number;
  /** 内层单元格更新数 */
  cellUpdates: number;
  /** 高层有理数运算次数（乘/加/减/除） */
  fractionOps: number;
  /** 消元后矩阵中分数的最大位长（分子/分母） */
  maxFractionBits: number;
  elapsedMs: number;
}

export interface InconsistentRow {
  row: number;
  rhs: Rat;
}

export interface LinSolveResult {
  status: 'unique' | 'multiple' | 'inconsistent';
  nRows: number;
  nCols: number;
  rank: number;
  pivotCols: number[];
  freeCols: number[];
  /** expr[col] = 该未知量关于自由列的仿射表达式 */
  expr: RawExpr[];
  inconsistentRows: InconsistentRow[];
  stats: ElimStats;
}

export function solveLinearSystem(A: Rat[][], b: Rat[]): LinSolveResult {
  const t0 = (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
  const nRows = A.length;
  const nCols = b.length === 0 ? (A[0]?.length ?? 0) : A[0]?.length ?? 0;
  if (b.length !== nRows) throw new Error(`线性方程组行数不一致: A=${nRows} b=${b.length}`);

  let fractionOps = 0;
  const opMul = (x: Rat, y: Rat): Rat => {
    fractionOps++;
    return mul(x, y);
  };
  const opSub = (x: Rat, y: Rat): Rat => {
    fractionOps++;
    return sub(x, y);
  };
  const opDiv = (x: Rat, y: Rat): Rat => {
    fractionOps++;
    return div(x, y);
  };

  // 增广矩阵（每行末尾为 rhs）。
  const M: Rat[][] = A.map((row, i) => [...row, b[i]]);
  let rowSwaps = 0;
  let normalizationCells = 0;
  let eliminations = 0;
  let cellUpdates = 0;

  const pivotCols: number[] = [];
  const pivotRowByCol = new Map<number, number>();
  let r = 0;

  for (let col = 0; col < nCols && r < nRows; col++) {
    let pivot = -1;
    for (let i = r; i < nRows; i++) {
      if (!isZero(M[i][col])) {
        pivot = i;
        break;
      }
    }
    if (pivot === -1) continue; // 自由列
    if (pivot !== r) {
      const tmp = M[pivot];
      M[pivot] = M[r];
      M[r] = tmp;
      rowSwaps++;
    }
    const piv = M[r][col];
    // 主元行归一化，使主元为 1。
    for (let j = col; j <= nCols; j++) {
      M[r][j] = opDiv(M[r][j], piv);
      normalizationCells++;
    }
    // 从所有其他行消去该列（Gauss-Jordan -> RREF）。
    for (let i = 0; i < nRows; i++) {
      if (i === r) continue;
      const factor = M[i][col];
      if (isZero(factor)) continue;
      eliminations++;
      for (let j = col; j <= nCols; j++) {
        const prod = opMul(factor, M[r][j]);
        M[i][j] = opSub(M[i][j], prod);
        cellUpdates++;
      }
    }
    pivotCols.push(col);
    pivotRowByCol.set(col, r);
    r++;
  }

  // 检查不相容行：系数全 0 而 rhs 非 0。
  const inconsistentRows: InconsistentRow[] = [];
  for (let i = 0; i < nRows; i++) {
    let allZero = true;
    for (let j = 0; j < nCols; j++) {
      if (!isZero(M[i][j])) {
        allZero = false;
        break;
      }
    }
    if (allZero && !isZero(M[i][nCols])) inconsistentRows.push({ row: i, rhs: M[i][nCols] });
  }

  const freeCols: number[] = [];
  for (let c = 0; c < nCols; c++) if (!pivotRowByCol.has(c)) freeCols.push(c);

  // 由 RREF 构造每个未知量的仿射表达式。
  const expr: RawExpr[] = [];
  for (let c = 0; c < nCols; c++) {
    const pr = pivotRowByCol.get(c);
    if (pr === undefined) {
      // 自由变量：x_c = 自身参数
      expr.push({ c: { n: 0n, d: 1n }, k: new Map([[c, { n: 1n, d: 1n }]]) });
    } else {
      const k = new Map<number, Rat>();
      for (const f of freeCols) {
        const coeff = M[pr][f];
        if (!isZero(coeff)) k.set(f, { n: -coeff.n, d: coeff.d });
      }
      expr.push({ c: M[pr][nCols], k });
    }
  }

  let maxBits = 0;
  for (const row of M) for (const cell of row) maxBits = Math.max(maxBits, bitLength(cell));

  const t1 = (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
  const status: LinSolveResult['status'] =
    inconsistentRows.length > 0 ? 'inconsistent' : freeCols.length === 0 ? 'unique' : 'multiple';

  return {
    status,
    nRows,
    nCols,
    rank: pivotCols.length,
    pivotCols,
    freeCols,
    expr,
    inconsistentRows,
    stats: {
      nRows,
      nCols,
      rank: pivotCols.length,
      rowSwaps,
      pivotCount: pivotCols.length,
      normalizationCells,
      eliminations,
      cellUpdates,
      fractionOps,
      maxFractionBits: maxBits,
      elapsedMs: Math.round((t1 - t0) * 1000) / 1000,
    },
  };
}

/** 把仿射表达式在给定自由列赋值下求值（赋值必须覆盖所需自由列）。 */
export function evalRawExpr(e: RawExpr, assignment: Map<number, Rat>): Rat {
  let acc = e.c;
  for (const [col, coeff] of e.k) {
    const v = assignment.get(col);
    if (!v) throw new Error(`缺少自由列 ${col} 的赋值，不能求具体数值`);
    acc = add(acc, mul(coeff, v));
  }
  return acc;
}

/** 自检：用 RREF 表达式回代原方程，返回最大残差是否严格为 0（分数精确）。 */
export function residualCheck(A: Rat[][], b: Rat[], x: Rat[]): Rat[] {
  return A.map((row, i) => {
    let s = { n: 0n, d: 1n } as Rat;
    for (let j = 0; j < row.length; j++) s = add(s, mul(row[j], x[j]));
    return sub(s, b[i]);
  });
}

export { eq as ratEq };
