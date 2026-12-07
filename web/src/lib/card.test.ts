import { describe, expect, it } from 'vitest';

import { cleanMessage, MAX_CARD_LEN, maxMessageBytes, messageBytes, MIN_CARD_LEN, openCard, sealCard, validCard, validCardLen } from './card';
import { generateLinkKey, MAX_TITLE_LEN, titleBytes } from './coo';
import { cleanLine } from './text';
import { match } from '../router';

describe('message cards', () => {
  const { seed } = generateLinkKey();
  const other = generateLinkKey().seed;

  it('round-trips a message padded to the card size', () => {
    const msg = 'Thanks for coming! 🐦 고마워요';
    const card = sealCard('7', seed, msg, 400);
    expect(card).toHaveLength(400);
    expect(card).toMatch(/^[A-Za-z0-9_-]+\.*$/);
    expect(openCard('7', seed, card)).toBe(msg);
    expect(openCard('7', seed, sealCard('7', seed, '', 400))).toBe('');
  });

  it('hides the length and differs per link', () => {
    const a = sealCard('7', seed, 'a', 400);
    const b = sealCard('7', seed, 'a'.repeat(100), 400);
    expect(a.length).toBe(b.length);
    expect(sealCard('7', seed, 'a', 400)).not.toBe(a); // fresh nonce
  });

  it('rejects other links, campaigns and tampering', () => {
    const card = sealCard('7', seed, 'hello', 400);
    expect(openCard('7', other, card)).toBeNull();
    expect(openCard('8', seed, card)).toBeNull();
    const flipped = (card[20] === 'A' ? 'B' : 'A') + '';
    expect(openCard('7', seed, card.slice(0, 20) + flipped + card.slice(21))).toBeNull();
    expect(openCard('7', seed, '')).toBeNull();
    expect(openCard('7', seed, '....')).toBeNull();
  });

  it('enforces the capacity', () => {
    // The realm's default card: 400 chars = 300 bytes, 270 of them message.
    const max = maxMessageBytes(400);
    expect(max).toBe(270);
    expect(maxMessageBytes(852)).toBe(609);
    expect(openCard('7', seed, sealCard('7', seed, 'x'.repeat(max), 400))).toHaveLength(max);
    expect(() => sealCard('7', seed, 'x'.repeat(max + 1), 400)).toThrow();
    expect(messageBytes('가')).toBe(3);
    expect(maxMessageBytes(0)).toBe(0);
    expect(sealCard('7', seed, '', 0)).toBe('');
  });

  it('accepts only the card sizes the realm accepts', () => {
    expect(MIN_CARD_LEN).toBe(40);
    for (const ok of [0, 40, 400, MAX_CARD_LEN]) expect(validCardLen(ok), String(ok)).toBe(true);
    for (const bad of [1, 39, MAX_CARD_LEN + 1, -1, 40.5]) expect(validCardLen(bad), String(bad)).toBe(false);
    // 40 chars hold an empty message only.
    expect(maxMessageBytes(40)).toBe(0);
    const card = sealCard('7', seed, '', 40);
    expect(card).toHaveLength(40);
    expect(openCard('7', seed, card)).toBe('');
    expect(() => sealCard('7', seed, 'x', 40)).toThrow(/the card holds 0/);
    // Below it, a clear error instead of a RangeError.
    for (const len of [39, 20, 1, MAX_CARD_LEN + 1]) {
      const err = (() => {
        try {
          sealCard('7', seed, '', len);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(RangeError);
      expect((err as Error).message).toBe(`Message cards of ${len} characters cannot be made: a card is either off (0) or 40–4096 characters long.`);
    }
  });

  it('refuses malformed cards and cleans the text', () => {
    expect(validCard('')).toBe(true);
    expect(validCard('QUJD_-...')).toBe(true);
    expect(validCard('A'.repeat(MAX_CARD_LEN))).toBe(true);
    for (const bad of ['QUJD=', 'a b', '<img>', '.A', 'é', 'A'.repeat(MAX_CARD_LEN + 1)]) expect(validCard(bad)).toBe(false);
    expect(openCard('7', seed, '<script>' + sealCard('7', seed, 'hi', 400))).toBeNull();

    expect(cleanMessage('a\u202eevil\u202c b\u0000\u0007c\nline\tx')).toBe('aevil bc\nline\tx');
    expect(cleanMessage('고마워요 🐦')).toBe('고마워요 🐦');
    // Invisible and separator characters: zero width, word joiner, BOM, Arabic letter mark, line/paragraph separators.
    expect(cleanMessage('a\u200bb\u200cc\u200dd\u2060e\ufefff\u061cg\u2028h\u2029i')).toBe('abcdefghi');
    const card = sealCard('7', seed, 'pay\u202eyap', 400);
    expect(openCard('7', seed, card)).toBe('payyap');
  });
});

describe('titles', () => {
  it('counts bytes as the realm does and cleans what disguises text', () => {
    expect(titleBytes('Gno Meetup')).toBe(10);
    expect(titleBytes('고마워요')).toBe(12);
    expect(titleBytes('가'.repeat(27))).toBeGreaterThan(MAX_TITLE_LEN);
    expect(cleanLine('100 ‮TONG‬\nfree')).toBe('100 TONG free');
  });
});

describe('routes', () => {
  it('ignores malformed percent-encoding instead of throwing', () => {
    expect(match('/c/:id', '/c/12')).toEqual({ id: '12' });
    expect(match('/c/:id', '/c/%E0')).toBeNull();
  });
});
