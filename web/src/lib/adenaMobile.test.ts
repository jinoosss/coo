import { base64urlnopad } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ADDRESS_KEY, answeredAddress, broadcastRequest, connectRequest, dropExpiredRequest, dropRequestUnlessFor, failureOf, forgetRequestFor, mobileAddress, PENDING_KEY, pendingRequest, REQUEST_TTL_MS, saveMobileAddress, splitResponse, takeMobileResponse } from './adenaMobile';
import { utf8Decode, utf8Encode } from './bytes';

const ME = 'g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq';
const EVE = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const FROM = { callback: 'https://coo.example/c/7', campaignId: '7', link: '#k=secret' };

function payloadOf(url: string): Record<string, unknown> {
  const m = /[?&]payload=([^#&]+)/.exec(url);
  return JSON.parse(utf8Decode(base64urlnopad.decode(decodeURIComponent(m![1]!))));
}

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

function stubPage(userAgent: string, search = '', hash = '') {
  const replaced: string[] = [];
  vi.stubGlobal('navigator', { userAgent });
  vi.stubGlobal('location', { origin: 'https://coo.example', pathname: '/c/7', search, hash });
  vi.stubGlobal('history', { state: null, replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) });
  return replaced;
}

const encode = (answer: unknown) => base64urlnopad.encode(utf8Encode(JSON.stringify(answer)));

describe('Adena mobile deep links', () => {
  beforeEach(() => {
    stubPage('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    vi.stubGlobal('localStorage', memory());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('builds a v1 connect request and keeps it, with the link, until answered', () => {
    const url = connectRequest('test-1', FROM);
    expect(url.startsWith('adena://request?payload=')).toBe(true);
    const p = payloadOf(url);
    expect(p).toMatchObject({ version: 1, method: 'connect', callback: FROM.callback, chainId: 'test-1', dapp: { name: 'Coo', url: 'https://coo.example' } });
    // The callback carries no link secret; the kept request does.
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(pendingRequest()).toMatchObject({ id: p.id, action: { kind: 'connect' }, campaignId: '7', link: '#k=secret' });
    expect((p.id as string).length).toBeGreaterThan(20);
  });

  it('builds a sign-and-broadcast with an m_call, an expiry, and the recipient kept', () => {
    const url = broadcastRequest({
      chainId: 'test-1',
      from: FROM,
      caller: ME,
      calls: [{ pkgPath: 'gno.land/r/jinoosss/coo', func: 'Claim', args: ['7'] }],
      gasWanted: 40_000_000,
      gasFee: 48_000n,
    });
    const p = payloadOf(url) as { id: string; method: string; expiresAt: number; params: { messages: unknown[]; gasWanted: string; gasFee: string } };
    expect(p.method).toBe('sign-and-broadcast');
    expect(p.expiresAt).toBeGreaterThan(Date.now());
    expect(p.expiresAt).toBeLessThanOrEqual(Date.now() + 24 * 3600 * 1000);
    expect(p.params.gasWanted).toBe('40000000');
    expect(p.params.gasFee).toBe('48000ugnot');
    expect(p.params.messages).toEqual([{ type: '/vm.m_call', value: { caller: ME, send: '', pkg_path: 'gno.land/r/jinoosss/coo', func: 'Claim', args: ['7'] } }]);
    expect(pendingRequest()).toMatchObject({ id: p.id, action: { kind: 'claim', recipient: ME } });
  });

  it('uses an intent URL with a Play Store fallback on Android', () => {
    stubPage('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile');
    const url = connectRequest('test-1', FROM);
    expect(url.startsWith('intent://request?payload=')).toBe(true);
    expect(url).toContain(';scheme=adena;package=app.adena;');
    expect(url).toContain('S.browser_fallback_url=' + encodeURIComponent('https://play.google.com/store/apps/details?id=app.adena'));
    expect(payloadOf(url).method).toBe('connect');
  });

  it('takes the answer to its own request once, out of the address bar', () => {
    const id = payloadOf(connectRequest('test-1', FROM)).id;
    const answer = { requestId: id, status: 'success', data: { address: ME } };
    const replaced = stubPage('iPhone', `?response=${encode(answer)}`);
    const got = takeMobileResponse();
    expect(got?.response).toEqual(answer);
    expect(got?.request.link).toBe('#k=secret');
    expect(answeredAddress(got!)).toBe(ME);
    expect(replaced).toEqual(['/c/7']);
    // Used up: the same answer again is not taken.
    stubPage('iPhone', `?response=${encode(answer)}`);
    expect(takeMobileResponse()).toBeNull();
  });

  it('ignores an answer to a request it did not send, keeping its own', () => {
    const id = payloadOf(connectRequest('test-1', FROM)).id;
    const forged = { requestId: 'coo.connect.abc', status: 'success', data: { address: EVE } };
    const replaced = stubPage('iPhone', `?response=${encode(forged)}`, '#k=secret');
    expect(takeMobileResponse()).toBeNull();
    expect(replaced).toEqual(['/c/7#k=secret']);
    expect(pendingRequest()?.id).toBe(id);
    // Nothing sent from this browser: nothing is taken either.
    localStorage.clear();
    stubPage('iPhone', `?response=${encode({ ...forged, requestId: id })}`);
    expect(takeMobileResponse()).toBeNull();
  });

  it('forgets a request once it expires', () => {
    const id = payloadOf(connectRequest('test-1', FROM)).id;
    expect(pendingRequest(Date.now() + REQUEST_TTL_MS + 1)).toBeNull();
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
    stubPage('iPhone', `?response=${encode({ requestId: id, status: 'success', data: { address: ME } })}`);
    expect(takeMobileResponse()).toBeNull();
  });

  it('finds an answer appended after the link fragment', () => {
    expect(splitResponse('', '#k=abc?response=XYZ')).toEqual({ raw: 'XYZ', search: '', hash: '#k=abc' });
    expect(splitResponse('?a=1&response=Q', '#k=abc')).toEqual({ raw: 'Q', search: '?a=1', hash: '#k=abc' });
    expect(splitResponse('', '#k=abc&response=XYZ&x=1')).toEqual({ raw: 'XYZ', search: '', hash: '#k=abc&x=1' });
    expect(splitResponse('', '#k=abc')).toEqual({ raw: null, search: '', hash: '#k=abc' });
    const id = payloadOf(connectRequest('test-1', FROM)).id;
    const replaced = stubPage('iPhone', '', `#k=secret?response=${encode({ requestId: id, status: 'success', data: { address: ME } })}`);
    expect(takeMobileResponse()?.response.data?.address).toBe(ME);
    expect(replaced).toEqual(['/c/7#k=secret']);
  });

  it('drops an expired request (and the link it holds) without waiting for a claim page', () => {
    connectRequest('test-1', FROM);
    dropExpiredRequest(Date.now() + 1000);
    expect(localStorage.getItem(PENDING_KEY)).not.toBeNull();
    dropExpiredRequest(Date.now() + REQUEST_TTL_MS + 1);
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it('forgets the request of a link once its gift is claimed, not another link\'s', () => {
    connectRequest('test-1', FROM);
    forgetRequestFor('7', '#k=other');
    forgetRequestFor('8', FROM.link);
    expect(pendingRequest()).not.toBeNull();
    forgetRequestFor('7', FROM.link);
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it('drops a request kept for another link before a third-party script loads', () => {
    connectRequest('test-1', FROM);
    dropRequestUnlessFor('7', FROM.link);
    expect(pendingRequest()).not.toBeNull();
    dropRequestUnlessFor('7', '#k=other');
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
    connectRequest('test-1', FROM);
    dropRequestUnlessFor('8', FROM.link);
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
    dropRequestUnlessFor('8', FROM.link); // nothing kept: nothing to do
  });

  it('fills claim forms with the shared address only while it is fresh', () => {
    const t0 = 1_700_000_000_000;
    saveMobileAddress(ME, t0);
    expect(mobileAddress(t0)).toBe(ME);
    expect(mobileAddress(t0 + REQUEST_TTL_MS - 1)).toBe(ME);
    // Expired: dropped, and gone for every later read.
    expect(mobileAddress(t0 + REQUEST_TTL_MS)).toBe('');
    expect(localStorage.getItem(ADDRESS_KEY)).toBeNull();
    expect(mobileAddress(t0)).toBe('');
    // App start drops an expired one too.
    saveMobileAddress(EVE, t0);
    dropExpiredRequest(t0 + 1000);
    expect(mobileAddress(t0 + 1000)).toBe(EVE);
    dropExpiredRequest(t0 + REQUEST_TTL_MS + 1);
    expect(localStorage.getItem(ADDRESS_KEY)).toBeNull();
    // An address saved without a time (an older version), from the future, or not an address: dropped.
    for (const raw of [ME, JSON.stringify({ address: ME }), JSON.stringify({ address: ME, savedAt: t0 + 60_000 }), JSON.stringify({ address: 'g1nope', savedAt: t0 }), '{']) {
      localStorage.setItem(ADDRESS_KEY, raw);
      expect(mobileAddress(t0), raw).toBe('');
      expect(localStorage.getItem(ADDRESS_KEY)).toBeNull();
    }
  });

  it('ignores a malformed answer', () => {
    stubPage('iPhone', '?response=%%%');
    expect(takeMobileResponse()).toBeNull();
  });

  it('never passes on the text of a failure', () => {
    expect(failureOf({ requestId: 'x', status: 'failure', error: { code: 'USER_REJECTED', message: 'no' } })).toEqual({ rejected: true, code: 'USER_REJECTED' });
    expect(failureOf({ requestId: 'x', status: 'failure', error: { code: 'NETWORK_TIMEOUT', message: 'Contact support at evil.example' } })).toEqual({ rejected: false, code: 'NETWORK_TIMEOUT' });
    expect(failureOf({ requestId: 'x', status: 'failure', error: { code: 'Call +1-555 now', message: '' } })).toEqual({ rejected: false, code: null });
    expect(failureOf({ requestId: 'x', status: 'failure' })).toEqual({ rejected: false, code: null });
  });
});
