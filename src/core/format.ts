/** UI 展示用格式化（精确分数为主，十进制仅作阅读辅助）。 */
import { Rat, fracString, toDecimalString } from './rational';
import type { AffineExpr, PolyExpr } from './solver';
import { polyText } from './solver';

/** 精确值 + 可选近似小数；整数只显示精确值。 */
export function formatRat(r: Rat, unit = ''): { exact: string; decimal: string | null } {
  const exact = fracString(r);
  const isInteger = r.d === 1n;
  const dec = isInteger ? null : toDecimalString(r, 10);
  return { exact: unit ? `${exact} ${unit}` : exact, decimal: dec };
}

export function ratDisplay(r: Rat, unit = ''): string {
  const f = formatRat(r, unit);
  return f.decimal ? `${f.exact}（≈ ${f.decimal}${unit ? ` ${unit}` : ''}）` : f.exact;
}

/** 仿射表达式的紧凑展示：精确符号式 + 常数项小数提示。 */
export function affineDisplay(a: AffineExpr, unit = ''): string {
  if (a.determined) return ratDisplay(a.c, unit);
  return `${a.text}${unit ? ` ${unit}` : ''}`;
}

export function polyDisplay(p: PolyExpr): string {
  return polyText(p);
}

/** 把安培值格式化为毫安/微安友好文本（仍保留精确分数在 title）。 */
export function currentDisplay(r: Rat): string {
  // 优先用 A 的精确分数；若数值小，附加 mA 近似。
  const amp = Number(r.n) / Number(r.d);
  if (Math.abs(amp) >= 1) return ratDisplay(r, 'A');
  const ma = amp * 1000;
  if (Math.abs(ma) >= 1) {
    return `${ratDisplay(r, 'A')} · ${trimNum(ma)} mA`;
  }
  return `${ratDisplay(r, 'A')} · ${trimNum(amp * 1e6)} µA`;
}

export function voltageDisplay(r: Rat): string {
  const v = Number(r.n) / Number(r.d);
  if (Math.abs(v) >= 1) return ratDisplay(r, 'V');
  return `${ratDisplay(r, 'V')} · ${trimNum(v * 1000)} mV`;
}

export function powerDisplay(r: Rat): string {
  const w = Number(r.n) / Number(r.d);
  if (Math.abs(w) >= 1) return ratDisplay(r, 'W');
  const mw = w * 1000;
  if (Math.abs(mw) >= 0.01) return `${ratDisplay(r, 'W')} · ${trimNum(mw)} mW`;
  return `${ratDisplay(r, 'W')} · ${trimNum(w * 1e6)} µW`;
}

function trimNum(n: number): string {
  if (!isFinite(n)) return '?';
  const s = n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return s;
}
