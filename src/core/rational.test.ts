import { describe, it, expect } from 'vitest';
import {
  rat, parseRat, add, sub, mul, div, eq, fracString, toDecimalString, gcdBig,
} from './rational';

describe('精确有理数', () => {
  it('归一化与 gcd', () => {
    expect(fracString(rat(2, 4))).toBe('1/2');
    expect(fracString(rat(-3, -6))).toBe('1/2');
    expect(fracString(rat(0, 100))).toBe('0');
    expect(gcdBig(12n, 18n)).toBe(6n);
  });

  it('精确解析小数与分数，不经过浮点', () => {
    expect(eq(parseRat('0.005'), rat(1, 200))).toBe(true);
    expect(eq(parseRat('5'), rat(5))).toBe(true);
    expect(eq(parseRat('1/3'), rat(1, 3))).toBe(true);
    expect(eq(parseRat('-0.005'), rat(-1, 200))).toBe(true);
    expect(eq(parseRat('1e3'), rat(1000))).toBe(true);
    expect(eq(parseRat('1.5e-1'), rat(3, 20))).toBe(true);
    // 0.1 + 0.2 在精确分数下严格等于 3/10（浮点会得到 0.30000000000000004）
    expect(eq(add(parseRat('0.1'), parseRat('0.2')), rat(3, 10))).toBe(true);
  });

  it('四则运算保持精确', () => {
    const a = rat(1, 3);
    const b = rat(1, 6);
    expect(fracString(add(a, b))).toBe('1/2');
    expect(fracString(sub(a, b))).toBe('1/6');
    expect(fracString(mul(a, b))).toBe('1/18');
    expect(fracString(div(a, b))).toBe('2');
    expect(toDecimalString(rat(1, 3), 6)).toBe('0.333333…');
  });

  it('非法输入抛错', () => {
    expect(() => parseRat('abc')).toThrow();
    expect(() => rat(1, 0)).toThrow();
    expect(() => parseRat('1/2/3')).toThrow();
  });
});
