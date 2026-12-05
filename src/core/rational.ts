/**
 * 精确有理数：分子/分母均为 BigInt，始终归一化（分母 > 0，gcd=1）。
 * 求解全过程不使用浮点数，保证分压 5V、5mA、-5mA 这类结果严格相等。
 */

export interface Rat {
  /** 分子 */
  readonly n: bigint;
  /** 分母（恒为正） */
  readonly d: bigint;
}

const ZERO = 0n;
const ONE = 1n;

export function gcdBig(a: bigint, b: bigint): bigint {
  a = a < ZERO ? -a : a;
  b = b < ZERO ? -b : b;
  while (b !== ZERO) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a === ZERO ? ONE : a;
}

/** 由整数分子/分母构造归一化有理数。 */
export function rat(n: bigint | number | string, d: bigint | number | string = 1): Rat {
  let nn: bigint;
  let dd: bigint;
  if (typeof n === 'string') {
    nn = BigInt(n);
  } else if (typeof n === 'number') {
    if (!Number.isInteger(n)) throw new Error(`rat() 分子需为整数，收到 ${n}`);
    nn = BigInt(n);
  } else nn = n;
  if (typeof d === 'string') dd = BigInt(d);
  else if (typeof d === 'number') {
    if (!Number.isInteger(d)) throw new Error(`rat() 分母需为整数，收到 ${d}`);
    dd = BigInt(d);
  } else dd = d;
  if (dd === ZERO) throw new Error('有理数分母不能为 0');
  if (dd < ZERO) {
    nn = -nn;
    dd = -dd;
  }
  if (nn === ZERO) return { n: ZERO, d: ONE };
  const g = gcdBig(nn, dd);
  return { n: nn / g, d: dd / g };
}

/**
 * 解析用户输入的精确数值：支持整数、小数（0.005）、分数（1/3）、
 * 以及可选科学计数法（1e3）。绝不经过 number 浮点中转。
 */
export function parseRat(input: string | number | Rat): Rat {
  if (typeof input === 'object') return input;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`无法解析数值: ${String(input)}`);
    // number 输入仅用于内部字面量；先转成精确十进制字符串再解析，避免浮点误差。
    return parseDecimalString(String(input));
  }
  let s = input.trim().replace(/\s+/g, '');
  if (s === '') throw new Error('数值为空');
  // 分数形式
  if (s.includes('/')) {
    const [a, b, ...rest] = s.split('/');
    if (rest.length > 0 || a === '' || b === '') throw new Error(`非法分数: ${input}`);
    return rat(a, b);
  }
  // 科学计数法：尾数按十进制展开为 digits / 10^fd，整体 = digits * 10^(exp - fd)。
  const sci = /^([+-]?\d+(?:\.\d+)?)[eE]([+-]?\d+)$/.exec(s);
  if (sci) {
    const mantText = sci[1];
    const sign = mantText.startsWith('-') ? -1n : 1n;
    const body = mantText.replace(/^[+-]/, '');
    const [intPart = '0', fracPart = ''] = body.split('.');
    const digits = BigInt((intPart || '0') + fracPart) * sign;
    const fd = fracPart.length;
    const exp = Number(sci[2]);
    const p = exp - fd;
    if (p >= 0) return rat(digits * 10n ** BigInt(p), 1n);
    return rat(digits, 10n ** BigInt(-p));
  }
  return parseDecimalString(s);
}

function parseDecimalParts(s: string): { n: bigint; d: bigint } {
  const sign = s.startsWith('-') ? -1n : s.startsWith('+') ? 1n : 1n;
  const body = s.replace(/^[+-]/, '');
  const [intPart = '0', fracPart = ''] = body.split('.');
  const digits = (intPart || '0') + fracPart;
  const n = sign * BigInt(digits === '' ? '0' : digits);
  const d = 10n ** BigInt(fracPart.length);
  return { n, d };
}

function parseDecimalString(s: string): Rat {
  const { n, d } = parseDecimalParts(s);
  return rat(n, d);
}

export const R0: Rat = { n: ZERO, d: ONE };
export const R1: Rat = { n: ONE, d: ONE };

export function isZero(a: Rat): boolean {
  return a.n === ZERO;
}
export function isPositive(a: Rat): boolean {
  return a.n > ZERO;
}
export function isNegative(a: Rat): boolean {
  return a.n < ZERO;
}

export function add(a: Rat, b: Rat): Rat {
  return rat(a.n * b.d + b.n * a.d, a.d * b.d);
}
export function sub(a: Rat, b: Rat): Rat {
  return rat(a.n * b.d - b.n * a.d, a.d * b.d);
}
export function mul(a: Rat, b: Rat): Rat {
  return rat(a.n * b.n, a.d * b.d);
}
export function div(a: Rat, b: Rat): Rat {
  if (b.n === ZERO) throw new Error('有理数除法除数为 0');
  return rat(a.n * b.d, a.d * b.n);
}
export function neg(a: Rat): Rat {
  return { n: -a.n, d: a.d };
}
export function abs(a: Rat): Rat {
  return a.n < ZERO ? { n: -a.n, d: a.d } : a;
}
export function cmp(a: Rat, b: Rat): number {
  const lhs = a.n * b.d;
  const rhs = b.n * a.d;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}
export function eq(a: Rat, b: Rat): boolean {
  return a.n * b.d === b.n * a.d;
}
export function minRat(a: Rat, b: Rat): Rat {
  return cmp(a, b) <= 0 ? a : b;
}

/** 精确分数字符串：整数直接输出，否则 `分子/分母`。 */
export function fracString(a: Rat): string {
  if (a.d === ONE) return a.n.toString();
  return `${a.n}/${a.d}`;
}

/** 带单位的精确值，例如 `5 V`、`-1/200 A`。 */
export function fracWithUnit(a: Rat, unit: string): string {
  return `${fracString(a)} ${unit}`;
}

/**
 * 转十进制展示（仅用于 UI 阅读，不参与求解）。
 * 保留至多 12 位小数，去掉末尾 0；超大/超小值退化为科学计数法。
 */
export function toDecimalString(a: Rat, maxDigits = 12): string {
  if (a.d === ONE) return a.n.toString();
  const sign = a.n < ZERO ? '-' : '';
  const num = a.n < ZERO ? -a.n : a.n;
  const intPart = num / a.d;
  let rem = num % a.d;
  if (rem === ZERO) return sign + intPart.toString();
  let frac = '';
  let digits = 0;
  while (rem !== ZERO && digits < maxDigits) {
    rem *= 10n;
    frac += (rem / a.d).toString();
    rem %= a.d;
    digits++;
  }
  let out = `${sign}${intPart.toString()}.${frac}`;
  out = out.replace(/0+$/, '');
  // 若截断后仍有大余数（分数很小），加省略标记
  if (rem !== ZERO) out += '…';
  return out;
}

/** 转 number（仅用于绘图比例尺/可选数值预览），可能丢精度。 */
export function toNumber(a: Rat): number {
  return Number(a.n) / Number(a.d);
}

/** 分数的最大位长，用于基准记录分数膨胀。 */
export function bitLength(a: Rat): number {
  return Math.max(a.n < ZERO ? (-a.n).toString(2).length : a.n.toString(2).length, a.d.toString(2).length);
}

export function maxBitLength(rs: Rat[]): number {
  let m = 0;
  for (const r of rs) m = Math.max(m, bitLength(r));
  return m;
}
