/**
 * Message cards. Every link carries the campaign's message, encrypted for
 * that link's holder and padded to the realm's fixed card size (cardLen
 * chars), so the chain sees neither the text nor its length. The card
 * stays on chain after a claim, until the creator purges the campaign's
 * storage (its storage deposit then goes back to the creator).
 *
 *   key      = HMAC-SHA256(link secret, "coo:card:v1|<campaignId>")
 *   body     = uint16be(len(utf8 message)) ‖ message ‖ zero padding
 *   stream_i = HMAC-SHA256(HMAC(key, "enc"), nonce ‖ uint32be(i))
 *   tag      = HMAC-SHA256(HMAC(key, "mac"), nonce ‖ ciphertext)[:16]
 *   card     = base64url(nonce(12) ‖ ciphertext ‖ tag), right-padded with "."
 *
 * Encrypt-then-MAC with an HMAC keystream: synchronous and available on
 * any origin (WebCrypto needs a secure context, which phones on a LAN
 * address do not have). Each link key encrypts exactly one card.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';

import { t } from '../i18n/core';
import { concatBytes, utf8Decode, utf8Encode } from './bytes';
import { decodeSeed } from './coo';
import { cleanMessage } from './text';

const NONCE = 12;
const TAG = 16;
const LEN = 2;
const FILL = '.';

/** Raw bytes that fit in a card of cardLen base64url chars. */
const rawBytes = (cardLen: number) => Math.floor((cardLen * 3) / 4);

/** The longest message (UTF-8 bytes) a card of cardLen chars holds; 0 when cards are off. */
export function maxMessageBytes(cardLen: number): number {
  return Math.max(0, rawBytes(cardLen) - NONCE - TAG - LEN);
}

export function messageBytes(message: string): number {
  return utf8Encode(message).length;
}

function keys(secret: string, campaignId: string) {
  const key = hmac(sha256, decodeSeed(secret), utf8Encode(`coo:card:v1|${BigInt(campaignId)}`));
  return { enc: hmac(sha256, key, utf8Encode('enc')), mac: hmac(sha256, key, utf8Encode('mac')) };
}

function xorStream(encKey: Uint8Array, nonce: Uint8Array, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  const ctr = new Uint8Array(4);
  for (let off = 0, i = 0; off < data.length; off += 32, i++) {
    new DataView(ctr.buffer).setUint32(0, i);
    const block = hmac(sha256, encKey, concatBytes(nonce, ctr));
    for (let j = 0; j < 32 && off + j < data.length; j++) out[off + j] = data[off + j]! ^ block[j]!;
  }
  return out;
}

function tagOf(macKey: Uint8Array, nonce: Uint8Array, ct: Uint8Array): Uint8Array {
  return hmac(sha256, macKey, concatBytes(nonce, ct)).slice(0, TAG);
}

/** Longest card the realm accepts (campaign.MaxCardLength). */
export const MAX_CARD_LEN = 4096;

/**
 * Shortest card the realm accepts: 40 chars (30 bytes) hold the nonce, the
 * tag and the message length, so an empty message; anything shorter holds
 * no card at all.
 */
export const MIN_CARD_LEN = 40;

/** Whether the realm accepts cardLen as a card size: 0 (no cards) or MIN_CARD_LEN..MAX_CARD_LEN. */
export function validCardLen(cardLen: number): boolean {
  return cardLen === 0 || (Number.isInteger(cardLen) && cardLen >= MIN_CARD_LEN && cardLen <= MAX_CARD_LEN);
}

/** The card registered with AddLinks for the link with this secret. Throws for a card size the realm does not accept. */
export function sealCard(campaignId: string, secret: string, message: string, cardLen: number, nonce = crypto.getRandomValues(new Uint8Array(NONCE))): string {
  if (cardLen === 0) return '';
  if (!validCardLen(cardLen)) throw new Error(t('error.cardLenRange', { len: cardLen, min: MIN_CARD_LEN, max: MAX_CARD_LEN }));
  const text = utf8Encode(message);
  const max = maxMessageBytes(cardLen);
  if (text.length > max) throw new Error(`message is ${text.length} bytes, the card holds ${max}`);
  const body = new Uint8Array(rawBytes(cardLen) - NONCE - TAG);
  new DataView(body.buffer).setUint16(0, text.length);
  body.set(text, LEN);
  const k = keys(secret, campaignId);
  const ct = xorStream(k.enc, nonce, body);
  return base64urlnopad.encode(concatBytes(nonce, ct, tagOf(k.mac, nonce, ct))).padEnd(cardLen, FILL);
}

/** A well-formed card: base64url then "." padding, within the realm's size.
 * The realm stores any string; anything else is not a card this app sealed. */
export function validCard(card: string): boolean {
  return card.length <= MAX_CARD_LEN && /^[A-Za-z0-9_-]*\.*$/.test(card);
}

export { cleanMessage };

/** Decrypts a card with the link secret; null when it does not open (wrong
 * link, tampered, malformed, or no card). The text is cleaned (cleanMessage). */
export function openCard(campaignId: string, secret: string, card: string): string | null {
  if (!validCard(card)) return null;
  const enc = card.replace(/\.+$/, '');
  if (!enc) return null;
  let raw: Uint8Array;
  try {
    raw = base64urlnopad.decode(enc);
  } catch {
    return null;
  }
  if (raw.length < NONCE + LEN + TAG) return null;
  const nonce = raw.slice(0, NONCE);
  const ct = raw.slice(NONCE, raw.length - TAG);
  const k = keys(secret, campaignId);
  const want = tagOf(k.mac, nonce, ct);
  const got = raw.slice(raw.length - TAG);
  let diff = 0;
  for (let i = 0; i < TAG; i++) diff |= want[i]! ^ got[i]!;
  if (diff !== 0) return null;
  const body = xorStream(k.enc, nonce, ct);
  const n = new DataView(body.buffer, body.byteOffset).getUint16(0);
  if (n > body.length - LEN) return null;
  return cleanMessage(utf8Decode(body.slice(LEN, LEN + n)));
}
