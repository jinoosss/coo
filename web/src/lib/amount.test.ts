import { describe, expect, it } from 'vitest';

import { amountProblem, cleanAmountInput, parseUnits, smallestUnit } from './amount';

describe('amounts and token decimals', () => {
  it('parses what a person types, within the token precision', () => {
    expect(parseUnits('1.5', 6)).toBe(1_500_000n);
    expect(parseUnits('1.', 6)).toBe(1_000_000n);
    expect(parseUnits('.5', 6)).toBe(500_000n);
    expect(parseUnits('0.000001', 6)).toBe(1n);
    expect(() => parseUnits('0.0000001', 6)).toThrow();
    expect(() => parseUnits('.', 6)).toThrow();
    expect(() => parseUnits('1.0', 0)).toThrow();
    expect(parseUnits('7', 0)).toBe(7n);
  });

  it('names the problem of an amount', () => {
    expect(amountProblem('', 6)).toBe('empty');
    expect(amountProblem('abc', 6)).toBe('invalid');
    expect(amountProblem('.', 6)).toBe('invalid');
    expect(amountProblem('0.0000001', 6)).toBe('tooPrecise');
    expect(amountProblem('1.5', 0)).toBe('tooPrecise');
    expect(amountProblem('0', 6)).toBe('zero');
    expect(amountProblem('0.000000', 6)).toBe('zero');
    expect(amountProblem('0.000001', 6)).toBeNull();
    expect(amountProblem('12', 0)).toBeNull();
  });

  it('keeps only what the token can hold as it is typed', () => {
    expect(cleanAmountInput('0.0000001', 6)).toEqual({ value: '0.000000', clipped: true });
    expect(cleanAmountInput('0.000001', 6)).toEqual({ value: '0.000001', clipped: false });
    expect(cleanAmountInput('1,000.25', 6)).toEqual({ value: '1000.25', clipped: false });
    expect(cleanAmountInput(' 1 5 ', 6)).toEqual({ value: '15', clipped: false });
    expect(cleanAmountInput('1.2.3', 6)).toEqual({ value: '1.23', clipped: false });
    expect(cleanAmountInput('1a2', 6)).toEqual({ value: '12', clipped: false });
    expect(cleanAmountInput('3.5', 0)).toEqual({ value: '3', clipped: true });
    expect(cleanAmountInput('1.', 6)).toEqual({ value: '1.', clipped: false });
  });

  it('shows the smallest amount', () => {
    expect(smallestUnit(6)).toBe('0.000001');
    expect(smallestUnit(1)).toBe('0.1');
    expect(smallestUnit(0)).toBe('1');
  });
});
