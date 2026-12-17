import { beforeEach, describe, expect, it } from 'vitest';

import { clearCreatorSession, creatorSessionMessage, SESSION_MS, sessionValid, startSession, storedSession, useSessionStorage, type SessionStorage } from './creatorSession';
import { campaignMasterMessage, masterMessage } from './linkKeys';

const CHAIN = 'dev';
const REALM = 'gno.land/r/jinoosss/coo';
const ALICE = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const BOB = 'g1us8428u2a5satrlxzagqqa5m6vmuze025anjlj';
const ORIGIN = 'https://coo.example';

function memory(): SessionStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

describe('creator sign-in message', () => {
  const msg = creatorSessionMessage({ origin: ORIGIN, chainId: CHAIN, realm: REALM, account: ALICE, issuedAt: 0, expiresAt: SESSION_MS, nonce: '00'.repeat(16) });

  // A signature over a link-key message is a master key that derives gift
  // links: the sign-in text must never be one of them.
  it('never reads like a link-key message', () => {
    expect(msg).not.toBe(masterMessage(CHAIN, REALM, ALICE, ORIGIN));
    expect(msg).not.toBe(campaignMasterMessage(CHAIN, REALM, ALICE, ORIGIN, '1', '00'.repeat(16)));
    expect(msg).not.toBe(campaignMasterMessage(CHAIN, REALM, ALICE, ORIGIN, '1', '00'.repeat(16), 4));
    expect(msg).toMatch(/^Coo creator sign-in on /);
    expect(msg).not.toMatch(/^Coo link keys/);
  });

  it('is one line naming the site, account, network and expiry', () => {
    // Ledger signs no line break in the sign-data format.
    expect(msg).not.toContain('\n');
    expect(msg).toContain(`on ${ORIGIN} (`);
    expect(msg).toContain(`account ${ALICE}`);
    expect(msg).toContain(`chain ${CHAIN}`);
    expect(msg).toContain(`realm ${REALM}`);
    expect(msg).toContain(`expires ${new Date(SESSION_MS).toISOString()}`);
  });
});

describe('creator sessions', () => {
  let store: ReturnType<typeof memory>;
  beforeEach(() => {
    store = memory();
    useSessionStorage(store);
  });

  it('opens for the account, network and realm it was made for, for 24 hours', () => {
    const s = startSession(CHAIN, REALM, ALICE, 'signature', 1000);
    expect(s.expiresAt).toBe(1000 + SESSION_MS);
    expect(sessionValid(storedSession(), CHAIN, REALM, ALICE, 1000)).toBe(true);
    expect(sessionValid(storedSession(), CHAIN, REALM, ALICE, 1000 + SESSION_MS - 1)).toBe(true);
    expect(sessionValid(storedSession(), CHAIN, REALM, ALICE, 1000 + SESSION_MS)).toBe(false);
    expect(sessionValid(storedSession(), CHAIN, REALM, BOB, 1000)).toBe(false);
    expect(sessionValid(storedSession(), 'other', REALM, ALICE, 1000)).toBe(false);
    expect(sessionValid(storedSession(), CHAIN, 'gno.land/r/other', ALICE, 1000)).toBe(false);
    expect(sessionValid(storedSession(), CHAIN, REALM, null, 1000)).toBe(false);
  });

  it('survives a reload and keeps no signature', () => {
    startSession(CHAIN, REALM, ALICE, 'create', 5);
    useSessionStorage(store); // re-read, as after a reload
    expect(storedSession()).toEqual({ chainId: CHAIN, realm: REALM, address: ALICE, expiresAt: 5 + SESSION_MS, via: 'create' });
    expect([...store.data.values()].join()).not.toMatch(/signature"\s*:\s*"/);
  });

  it('ends on sign-out and ignores garbage', () => {
    startSession(CHAIN, REALM, ALICE, 'signature');
    clearCreatorSession();
    expect(storedSession()).toBeNull();
    expect(store.data.size).toBe(0);
    store.data.set('coo:creator-session', '{not json');
    useSessionStorage(store);
    expect(storedSession()).toBeNull();
    store.data.set('coo:creator-session', JSON.stringify({ address: ALICE }));
    useSessionStorage(store);
    expect(storedSession()).toBeNull();
  });
});
