import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useAssetInfo } from '../assets';
import { Letter } from '../components/Letter';
import { RelayNotice } from '../components/RelayNotice';
import { Pigeon, type PigeonMood } from '../components/Pigeon';
import { Amount, fmtTime, Gnot, Notice, short, Spinner, TokenSource, TxProgress, type TxProgressState } from '../components/ui';
import { config } from '../config';
import { useAsync, useRelayStatus } from '../hooks';
import { t as tr } from '../i18n/core';
import { useI18n } from '../i18n/react';
import { claimMessage, cooCalls, decodeSeed, hasOption, linkUrl, parseLinkFragment, parseTxNumber, seedToPubKey, signClaim, cardRefund, type LinkState } from '../lib/coo';
import { describeError } from '../lib/errors';
import { isValidAddress, normalizeAddress } from '../lib/keys';
import { PIN_DIGITS, signingSeed } from '../lib/linkKeys';
import { challengeCData, MAX_POW_BITS, solvePow } from '../lib/pow';
import { openSeal } from '../lib/seal';
import { KeeperError, keeperMatches, keeperServes, keeperServesAsset, type Challenge, type KeeperInfo } from '../lib/keeper';
import { openCard } from '../lib/card';
import { coo, keeper, rpc } from '../services';
import { chainFee } from '../lib/fee';
import { selfClaimGas } from '../lib/claimGas';
import { simulate } from '../lib/simulate';
import { localStore, sessionStore } from '../lib/storage';
import { useWallet } from '../wallet/WalletContext';
import { AdenaInstall, useAdenaInstalled } from '../wallet/AdenaInstall';
import { answeredAddress, broadcastRequest, connectRequest, failureOf, forgetRequestFor, isMobileDevice, openAdenaApp, takeMobileResponse, type MobileAnswer } from '../lib/adenaMobile';
import { WalletMenu } from '../wallet/WalletMenu';
import { isTiers } from '../lib/tiers';

interface Done {
  amount: bigint;
  recipient: string;
  txHash: string;
  height: string;
  selfClaim: boolean;
}

interface Key {
  seed: Uint8Array;
  pubKey: string;
}

/**
 * The claim page. Pasting another #k= link into the same tab only changes the
 * fragment (no reload): the page then starts over with the new link.
 */
export function ClaimPage({ id }: { id: string }) {
  const [gen, setGen] = useState(0);
  // The Adena app's answer, taken out of the address bar once per page.
  const [answer, setAnswer] = useState(() => takeAnswer(id));
  useEffect(() => {
    const onHash = () => {
      if (!parseLinkFragment(location.hash)) return;
      // An Adena app answer belonged to the previous link.
      setAnswer(null);
      setGen((g) => g + 1);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return <ClaimView key={gen} id={id} answer={answer} />;
}

/** The app's answer to a request sent from this campaign's claim page (lib/adenaMobile.ts), else null. */
function takeAnswer(id: string): MobileAnswer | null {
  const a = takeMobileResponse();
  return a && a.request.campaignId === id ? a : null;
}

function ClaimView({ id, answer }: { id: string; answer: MobileAnswer | null }) {
  // The answer opens this page without the link fragment: its request kept it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const secret = useMemo(() => takeLinkSecret(id, answer?.request.link), [id]);
  const wallet = useWallet();
  const adena = useAdenaInstalled();
  // The full link, for a phone user to open on a computer where Adena installs.
  const pcLink = secret ? linkUrl(location.origin, id, secret) : undefined;
  const { t, tx } = useI18n();
  const base = useAsync(async () => {
    if (!secret || !/^\d+$/.test(id)) return null;
    const [campaign, keeperRes] = await Promise.all([coo.campaign(id), keeper.info().catch((e: unknown) => ({ error: describeError(e) }))]);
    return { campaign, keeperRes };
  }, [id, secret]);
  const campaign = base.data?.campaign ?? null;
  const needsPin = !!campaign && hasOption(campaign, 'pin');
  const info = useAssetInfo(campaign?.asset);

  const [key, setKey] = useState<Key | null>(null);
  useEffect(() => {
    if (secret && campaign && !needsPin) {
      const seed = decodeSeed(secret);
      setKey({ seed, pubKey: seedToPubKey(seed) });
    }
  }, [secret, campaign, needsPin]);
  const link = useAsync(async () => (key ? coo.link(id, key.pubKey) : null), [id, key?.pubKey]);
  // The campaign message, sealed into this link's card. A claim deletes the
  // card, so it is read once up front and kept for the delivered screen.
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!key || !secret) return;
    let stop = false;
    void coo
      .linkCard(id, key.pubKey)
      .then((card) => {
        const text = card ? openCard(id, secret, card) : null;
        if (!stop && text) setMessage(text);
      })
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [id, secret, key?.pubKey]);

  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState<Done | null>(null);
  const [flight, setFlight] = useState<TxProgressState | null>(null);
  // Claimed: an Adena app request sent from this link (it keeps the link secret) is no longer needed.
  useEffect(() => {
    if (done && secret) forgetRequestFor(id, `#k=${secret}`);
  }, [done, id, secret]);
  // Shared QR with Turnstile: the keeper's challenge comes first, and the widget is
  // bound to it (cData = sha256 of the challenge), so the token proves the check for
  // this very challenge. Both are single use: every submit gets a new pair.
  const captchaKey = (() => {
    const r = base.data?.keeperRes;
    const c = base.data?.campaign;
    return c && c.mode === 'shared' && c.status === 'active' && r && !('error' in r) ? (r as KeeperInfo).shared?.captchaSiteKey : undefined;
  })();
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [challengeErr, setChallengeErr] = useState('');
  const [challengeGen, setChallengeGen] = useState(0);
  /** The Turnstile token and the challenge whose cData it was made with. */
  const [captcha, setCaptcha] = useState<{ token: string; challenge: string } | null>(null);
  useEffect(() => {
    if (!captchaKey) return;
    let live = true;
    setCaptcha(null);
    setChallengeErr('');
    keeper.challenge(id).then(
      (ch) => live && setChallenge(ch),
      (e: unknown) => live && (setChallenge(null), setChallengeErr(describeError(e))),
    );
    return () => {
      live = false;
    };
  }, [captchaKey, id, challengeGen]);
  const onCaptcha = useCallback((token: string) => setCaptcha(token && challenge ? { token, challenge: challenge.challenge } : null), [challenge]);
  // Stops a running proof of work when the page goes away.
  const powAbort = useRef<AbortController | null>(null);
  useEffect(() => () => powAbort.current?.abort(), []);

  // Fill the address from a newly connected wallet once; clearing the field keeps it empty.
  useEffect(() => {
    if (wallet.address) setRecipient(wallet.address);
  }, [wallet.address]);

  // Adena mobile: the address the app shared last (kept for the next gift), and its answer to this page.
  const [mobileAddr, setMobileAddr] = useState(loadMobileAddress);
  const [mobileNote, setMobileNote] = useState('');
  // An address the app just shared: used only once the user accepts it.
  const [offered, setOffered] = useState('');
  useEffect(() => {
    if (mobileAddr && !wallet.address && !recipient) setRecipient(mobileAddr);
    // Only the first fill: the field stays the user's to change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobileAddr]);
  useEffect(() => {
    if (!answer) return;
    if (answer.response.status === 'failure') {
      // The app's own words are not shown: only whether it was declined, and a plain error code.
      const f = failureOf(answer.response);
      setErr(f.rejected ? t('error.rejected') : f.code ? t('adena.mobileFailedCode', { code: f.code }) : t('adena.mobileFailed'));
      return;
    }
    const addr = answeredAddress(answer);
    if (addr) setOffered(addr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answer]);
  const acceptOffered = () => {
    saveMobileAddress(offered);
    setMobileAddr(offered);
    setRecipient(offered);
    setMobileNote(t('adena.mobileFilled'));
    setOffered('');
  };
  // A claim sent from the app: done once the chain shows the link paid to the address it was sent for.
  const mobileClaim = answer?.response.status === 'success' && answer.response.data?.hash && answer.request.action.kind === 'claim' ? { recipient: answer.request.action.recipient, hash: answer.response.data.hash, height: answer.response.data.height ?? '' } : null;
  useEffect(() => {
    if (!mobileClaim || !key || done) return;
    let stop = false;
    setBusy(t('claim.confirming'));
    void landedOnChain(id, key.pubKey, mobileClaim.recipient, false)
      .then((paid) => {
        if (stop) return;
        if (paid === null) setErr(t('claim.err.unconfirmed', { tx: mobileClaim.hash }));
        else setDone({ amount: paid, recipient: mobileClaim.recipient, txHash: mobileClaim.hash, height: mobileClaim.height, selfClaim: true });
      })
      .finally(() => !stop && setBusy(''));
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answer, key?.pubKey]);

  /** The Claim call a self-claim by `me` sends (the link signs for me as recipient and keeper). */
  const selfClaimCall = (me: string, k: Key, l: LinkState) => {
    const opened = base.data?.campaign?.mode === 'sealed' && secret ? openSeal(id, l.pubKey, secret, l.sealed) : null;
    return cooCalls.claim(config.realm, id, k.pubKey, me, me, signClaim(k.seed, claimMessage(config.chainId, config.realm, id, me, me)), opened ?? undefined);
  };

  // The app needs gasWanted and the fee up front; work them out before the tap, which must open the app at once.
  const mobileGas = useAsync(async () => {
    const c = base.data?.campaign;
    // Only where the app button shows: a single-use link still open, on a phone with an address from the app.
    if (!isMobileDevice() || !mobileAddr || !key || !link.data || !c || c.mode === 'shared' || link.data.claimed || link.data.revoked) return null;
    const call = selfClaimCall(mobileAddr, key, link.data);
    const { gasWanted } = await selfClaimGas((calls, gas) => simulate(rpc, mobileAddr, calls, gas).catch(() => null), call, c);
    return { call, gasWanted, fee: (await chainFee(rpc, BigInt(gasWanted))).amount };
  }, [mobileAddr, key?.pubKey, link.data, base.data?.campaign]);

  // Whether the site's keeper relays claims now: checked again every few
  // seconds while the gift waits, so the page says when it can deliver again.
  const relayInfo = (() => {
    const r = base.data?.keeperRes;
    return r && !('error' in r) && keeperMatches(r as KeeperInfo, config) ? (r as KeeperInfo) : null;
  })();
  const relay = useRelayStatus(relayInfo?.keeper ?? null, relayInfo?.relay, !done && base.data?.campaign?.status === 'active');

  /** Where the app sends its answer: this claim page, without the link secret (kept with the request). */
  const requestFrom = () => ({ callback: location.origin + location.pathname, campaignId: id, link: secret ? `#k=${secret}` : '' });

  /** Asks the Adena app for its address; it comes back to this page with the answer. */
  const connectMobile = () => {
    setErr('');
    openAdenaApp(connectRequest(config.chainId, requestFrom()), () => setErr(t('adena.mobileMissing')));
  };

  if (!secret) {
    return (
      <ClaimShell mood="confused">
        <h1>{t('claim.incomplete.title')}</h1>
        <p className="muted">{tx('claim.incomplete.body', { k: <code>#k=</code> })}</p>
      </ClaimShell>
    );
  }
  if ((base.loading && !base.data) || (key && link.loading && !link.data && !link.error)) {
    return (
      <ClaimShell>
        <Spinner label={t('claim.checking')} />
      </ClaimShell>
    );
  }
  if (base.error || link.error) {
    return (
      <ClaimShell mood="confused">
        <h1>{t('claim.loadFailed')}</h1>
        <Notice kind="error">{base.error || link.error}</Notice>
        <button className="btn btn-ghost" onClick={() => (base.error ? base.reload() : link.reload())}>
          {t('claim.retry')}
        </button>
      </ClaimShell>
    );
  }

  const keeperRes = base.data?.keeperRes;
  const keeperInfo = keeperRes && !('error' in keeperRes) ? (keeperRes as KeeperInfo) : null;
  const keeperErr = keeperRes && 'error' in keeperRes ? keeperRes.error : '';

  if (done) {
    return (
      <ClaimShell flying>
        <p className="eyebrow">{t('claim.delivered')}</p>
        {/* The letter shows the amount; the heading says it for screen readers right away. */}
        <h1 className="sr-only">{tx('claim.yours', { amount: <Amount value={done.amount} info={info} /> })}</h1>
        <Letter
          amount={done.amount}
          info={info}
          title={campaign?.title ?? ''}
          message={
            <>
              <TokenSource info={info} />
              <MessageCard text={message} />
              <p className="muted">{tx('claim.sentTo', { addr: <code>{short(done.recipient, 8)}</code> })}</p>
              <dl className="kv">
                <dt>{t('claim.tx')}</dt>
                <dd>
                  <code className="wrap">{done.txHash}</code>
                </dd>
                <dt>{t('claim.block')}</dt>
                <dd>{done.height || '—'}</dd>
              </dl>
              <p className="muted small">{campaign?.mode === 'shared' ? t('claim.sharedOnce') : t('claim.usedUp')}</p>
            </>
          }
        />
      </ClaimShell>
    );
  }
  if (!campaign) {
    return (
      <ClaimShell mood="confused">
        <h1>{t('claim.noGift')}</h1>
        <p className="muted">{t('claim.noCampaign', { id })}</p>
      </ClaimShell>
    );
  }
  if (campaign.status === 'closed') {
    return (
      <ClaimShell mood="nest">
        <p className="eyebrow">{campaign.title}</p>
        <h1>{t('claim.ended.title')}</h1>
        <p className="muted">{t('claim.ended.body', { date: fmtTime(campaign.closedAt) })}</p>
      </ClaimShell>
    );
  }
  if (needsPin && !key) {
    return (
      <ClaimShell mood="sealed">
        <p className="eyebrow">{t('claim.broughtGift')}</p>
        <p className="gift-title">“{campaign.title}”</p>
        <PinForm
          onUnlock={async (pin) => {
            const seed = await signingSeed(secret, pin);
            const pubKey = seedToPubKey(seed);
            if (!(await coo.link(id, pubKey))) throw new Error(t('claim.badPin'));
            setKey({ seed, pubKey });
          }}
        />
      </ClaimShell>
    );
  }

  const l = link.data;
  if (!l) {
    return (
      <ClaimShell mood="confused">
        <h1>{t('claim.noGift')}</h1>
        <p className="muted">{t('claim.notInCampaign', { id })}</p>
      </ClaimShell>
    );
  }
  if (l.revoked) {
    return (
      <ClaimShell mood="empty">
        <p className="eyebrow">{campaign.title}</p>
        <h1>{t('claim.revoked.title')}</h1>
        <p className="muted">{t('claim.revoked.body')}</p>
      </ClaimShell>
    );
  }
  const shared = campaign.mode === 'shared';
  if (!shared && l.claimed && mobileClaim && l.recipient === mobileClaim.recipient) {
    return (
      <ClaimShell>
        <Spinner label={busy || t('claim.confirming')} />
      </ClaimShell>
    );
  }
  if (!shared && l.claimed) {
    return (
      <ClaimShell mood="empty">
        <p className="eyebrow">{campaign.title}</p>
        <h1>{t('claim.claimed.title')}</h1>
        <p className="muted">{tx('claim.claimed.body', { addr: <code>{short(l.recipient, 8)}</code>, date: fmtTime(l.claimedAt) })}</p>
      </ClaimShell>
    );
  }
  if (shared && campaign.claimed >= campaign.maxClaims) {
    return (
      <ClaimShell mood="mailbox">
        <p className="eyebrow">{campaign.title}</p>
        <h1>{t('claim.allTaken.title')}</h1>
        <p className="muted">{t('claim.allTaken.body', { n: campaign.maxClaims })}</p>
      </ClaimShell>
    );
  }
  if (campaign.status !== 'active') {
    return (
      <ClaimShell mood={campaign.status === 'paused' ? 'stop' : 'nest'}>
        <p className="eyebrow">{campaign.title}</p>
        <h1>{t('claim.notNow.title')}</h1>
        <p className="muted">{campaign.status === 'paused' ? t('claim.notNow.paused') : t('claim.notNow.ended', { date: fmtTime(campaign.claimEnd) })}</p>
      </ClaimShell>
    );
  }

  // Lucky gifts: the amount is sealed on chain; the link secret opens it.
  const opened = campaign.mode === 'sealed' ? openSeal(id, l.pubKey, secret, l.sealed) : null;
  if (campaign.mode === 'sealed' && !opened) {
    return (
      <ClaimShell mood="confused">
        <p className="eyebrow">{campaign.title}</p>
        <h1>{t('claim.sealBad.title')}</h1>
        <p className="muted">{t('claim.sealBad.body')}</p>
      </ClaimShell>
    );
  }
  const open = opened ? { amount: opened.amount.toString(), salt: opened.salt } : {};

  const k = key!;
  const gift = opened ? opened.amount : l.amount;
  const feeOk = keeperInfo ? keeperServes(keeperInfo, campaign) : false;
  const assetOk = keeperInfo ? keeperServesAsset(keeperInfo, campaign.asset) : true;
  const gatekeeperOk = !shared || (!!keeperInfo && keeperInfo.keeper === campaign.gatekeeper && !!keeperInfo.shared?.enabled);
  const keeperHere = !!keeperInfo && keeperMatches(keeperInfo, config);
  const canUseKeeper = !!keeperInfo && feeOk && gatekeeperOk && keeperHere;
  // The keeper serves this gift but is not relaying right now (lib/relay.ts): nothing is sent through it.
  const relayDown = relay.view?.ready === false;
  const siteKey = shared ? keeperInfo?.shared?.captchaSiteKey : undefined;
  const to = normalizeAddress(recipient);
  const validRecipient = to !== null;

  const claimFree = async () => {
    if (!keeperInfo || relayDown) return;
    setErr('');
    setBusy(t('claim.sending'));
    try {
      if (!to) return;
      if (to === keeperInfo.keeper) throw new Error(t('claim.err.keeperAddr'));
      const signature = signClaim(k.seed, claimMessage(config.chainId, config.realm, id, to, keeperInfo.keeper));
      let proof = {};
      if (shared) {
        if (await coo.hasClaimed(id, to)) throw new Error(t('claim.err.alreadyQr'));
        // With Turnstile, the challenge the widget was bound to, and only a token made for it.
        let ch: Challenge;
        if (siteKey) {
          if (!challenge || !captcha || captcha.challenge !== challenge.challenge) throw new Error(t('claim.err.captcha'));
          // Leave time for the proof of work and the request.
          if (challenge.expiresAt * 1000 < Date.now() + 30_000) {
            setChallengeGen((g) => g + 1);
            throw new Error(t('claim.err.captchaExpired'));
          }
          ch = challenge;
        } else {
          ch = await keeper.challenge(id);
        }
        if (ch.bits > MAX_POW_BITS) throw new Error(t('claim.err.powTooHard', { bits: ch.bits, max: MAX_POW_BITS }));
        setBusy(t('claim.pow'));
        powAbort.current?.abort();
        powAbort.current = new AbortController();
        const nonce = await solvePow(ch.challenge, to, ch.bits, { signal: powAbort.current.signal });
        setBusy(t('claim.sending'));
        proof = { challenge: ch.challenge, nonce, ...(siteKey && captcha ? { captcha: captcha.token } : {}) };
      }
      setFlight({ phase: 'send', done: 0, total: 1, words: t('claim.sending') });
      const res = await keeper.claim({ campaignId: id, pubKey: k.pubKey, recipient: to, signature, ...open, ...proof });
      // The keeper's word is not proof: the chain must show the claim, and the amount shown is the chain's.
      setBusy(t('claim.confirming'));
      setFlight({ phase: 'block', done: 1, total: 1, words: t('claim.confirming') });
      const paid = await landedOnChain(id, k.pubKey, to, shared);
      if (paid === null) throw new Error(t('claim.err.unconfirmed', { tx: res.txHash }));
      setDone({ amount: shared ? campaign.amountPerClaim : paid, recipient: to, txHash: res.txHash, height: res.height, selfClaim: false });
    } catch (e) {
      setErr(describeError(e));
      // The keeper stopped relaying: show why, and when it is back.
      if (e instanceof KeeperError && e.code === 'relay_paused') relay.refresh();
      base.reload();
    } finally {
      setBusy('');
      setFlight(null);
      // Used up (or refused): a new challenge and a new check for the next try.
      if (siteKey) setChallengeGen((g) => g + 1);
    }
  };

  /** Self-claim through the Adena app: it signs and broadcasts, then reopens this page with the hash. */
  const claimSelfMobile = () => {
    if (!mobileAddr) return;
    setErr('');
    const g = mobileGas.data;
    if (!g) {
      setErr(mobileGas.error || t('error.gasPrice'));
      return;
    }
    // The fee is for the same gasWanted the app is asked to send.
    const url = broadcastRequest({ chainId: config.chainId, from: requestFrom(), caller: mobileAddr, calls: [g.call], gasWanted: g.gasWanted, gasFee: g.fee });
    openAdenaApp(url, () => setErr(t('adena.mobileMissing')));
  };

  const claimSelf = async () => {
    const signer = wallet.signer;
    if (!signer || !wallet.address) return;
    setErr('');
    setBusy(t('claim.waitingWallet'));
    setFlight({ phase: 'sign', done: 0, total: 1, words: t('claim.waitingWallet') });
    try {
      // The account that signs now: the one shown may have just been switched in the wallet.
      const me = await signer.getAddress();
      const call = selfClaimCall(me, k, l);
      // Sized by simulation (the wallet charges the fee on gasWanted in full).
      const pub = (await signer.publicKey?.()) ?? null;
      const { gasWanted } = await selfClaimGas((calls, gas) => simulate(rpc, me, calls, gas, pub).catch(() => null), call, campaign);
      const tx = await signer.call(call, { gasWanted });
      // Claim returns what it paid (a lucky gift may get less than sealed when the pot ran short).
      setBusy(t('claim.confirming'));
      setFlight({ phase: 'block', done: 1, total: 1, words: t('claim.confirming') });
      const paid = await paidBySelfClaim(id, k.pubKey, me, tx.data);
      setDone({ amount: paid ?? gift, recipient: me, txHash: tx.hash, height: tx.height, selfClaim: true });
    } catch (e) {
      setErr(describeError(e));
      link.reload();
    } finally {
      setBusy('');
      setFlight(null);
    }
  };

  return (
    <ClaimShell>
      <p className="eyebrow">{campaign.mode === 'sealed' && !isTiers(campaign) ? t('claim.broughtLucky') : t('claim.broughtGift')}</p>
      <h1 className="gift-amount">
        <Amount value={gift} info={info} />
      </h1>
      <TokenSource info={info} />
      <p className="gift-title">“{campaign.title}”</p>
      <MessageCard text={message} />
      <p className="muted small">
        {tx('claim.from', { addr: <code>{short(campaign.creator, 6)}</code>, date: fmtTime(campaign.claimEnd) })}
        {shared && t('claim.left', { left: campaign.maxClaims - campaign.claimed, total: campaign.maxClaims })}
      </p>

      {canUseKeeper ? (
        <div className="claim-form">
          <RelayNotice view={relay.view} context={shared ? 'claimShared' : 'claim'} />
          <label htmlFor="recipient">{t('claim.address')}</label>
          <input
            id="recipient"
            className="input mono"
            placeholder="g1…"
            autoComplete="off"
            spellCheck={false}
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
          />
          {recipient && !validRecipient && <p className="field-error">{t('claim.badAddress')}</p>}
          {mobileNote && <p className="ok-text small">{mobileNote}</p>}
          {!wallet.address &&
            (adena === false ? (
              <AdenaInstall linkForPc={pcLink} onMobileConnect={connectMobile} mobileAddress={mobileAddr} />
            ) : (
              <div className="row gap-sm">
                <span className="muted small">{t('claim.fillFrom')}</span>
                <WalletMenu compact />
              </div>
            ))}
          {siteKey && challenge && <Turnstile key={challenge.challenge} siteKey={siteKey} cData={challengeCData(challenge.challenge)} onToken={onCaptcha} />}
          {siteKey && challengeErr && <p className="field-error">{challengeErr}</p>}
          <button className="btn btn-primary btn-lg" disabled={!validRecipient || !!busy || relayDown} onClick={() => void claimFree()}>
            {busy || t('claim.submit')}
          </button>
          {flight && <TxProgress p={flight} />}
          <p className="muted small">{t('claim.keeperNote')}</p>
          <details className="how-free">
            <summary className="small">{t('claim.howFree')}</summary>
            <p className="muted small">{t('claim.howFreeBody')}</p>
          </details>
        </div>
      ) : (
        <Notice kind="warn">
          {keeperErr
            ? shared
              ? t('claim.keeperDownShared')
              : t('claim.keeperDown')
            : keeperInfo && keeperInfo.chainId !== config.chainId
              ? t('claim.wrongChain', { keeper: keeperInfo.chainId, site: config.chainId })
              : keeperInfo && !keeperHere
                ? t('claim.wrongRealm', { keeper: keeperInfo.realm, site: config.realm })
                : !gatekeeperOk
                ? t('claim.otherGatekeeper')
                : !assetOk
                  ? shared
                    ? t('claim.assetNotServedShared')
                    : t('claim.assetNotServed')
                  : t('claim.noFee')}
        </Notice>
      )}

      {err && <Notice kind="error">{err}</Notice>}
      {offered && (
        <div className="notice notice-info">
          <p className="small">{tx('adena.mobileOffer', { addr: <code className="wrap">{offered}</code> })}</p>
          <div className="row gap-sm">
            <button type="button" className="btn btn-primary btn-sm" onClick={acceptOffered}>
              {t('adena.mobileUse')}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOffered('')}>
              {t('adena.mobileDismiss')}
            </button>
          </div>
        </div>
      )}

      {!shared && (
        <details className="advanced" open={!canUseKeeper || relayDown}>
          <summary>{t('claim.self.summary')}</summary>
          <p className="muted small">
            {tx('claim.self.body', { deposit: <Gnot ugnot={cardRefund(campaign.cardLen)} /> })}
          </p>
          {wallet.address ? (
            <button className="btn btn-ghost" disabled={!!busy} onClick={() => void claimSelf()}>
              {t('claim.self.button', { addr: short(wallet.address, 4) })}
            </button>
          ) : adena === false && isMobileDevice() && mobileAddr ? (
            <button className="btn btn-ghost" disabled={!!busy || mobileGas.loading} onClick={claimSelfMobile}>
              {t('adena.mobileClaim', { addr: short(mobileAddr, 4) })}
            </button>
          ) : adena === false ? (
            <AdenaInstall linkForPc={pcLink} onMobileConnect={connectMobile} />
          ) : (
            <WalletMenu />
          )}
        </details>
      )}

      <p className="muted small caution">
        {shared ? t('claim.sharedOnce') : t('claim.caution')}
      </p>
    </ClaimShell>
  );
}

function PinForm({ onUnlock }: { onUnlock: (pin: string) => Promise<void> }) {
  const { t } = useI18n();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const valid = new RegExp(`^\\d{${PIN_DIGITS}}$`).test(pin);
  return (
    <form
      className="claim-form"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setErr('');
        onUnlock(pin)
          .catch((x: unknown) => setErr(describeError(x)))
          .finally(() => setBusy(false));
      }}
    >
      <label htmlFor="pin">{t('claim.pin.label', { n: PIN_DIGITS })}</label>
      <input
        id="pin"
        className="input mono pin-input"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={PIN_DIGITS}
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
      />
      {err && <Notice kind="error">{err}</Notice>}
      <button className="btn btn-primary btn-lg" disabled={!valid || busy}>
        {busy ? t('claim.pin.unlocking') : t('claim.pin.unlock')}
      </button>
    </form>
  );
}

interface TurnstileApi {
  render(el: HTMLElement, opts: { sitekey: string; action?: string; cData?: string; callback: (token: string) => void; 'expired-callback'?: () => void }): string;
  remove(id: string): void;
}

/**
 * Reads the link secret from the #k= fragment once, moves it to
 * sessionStorage and strips it from the address bar and from this tab's
 * history entry (replaceState). A reload in the same tab still finds it;
 * closing the tab forgets it. The browser may already have saved the full
 * URL, fragment included, in its global history (and synced it to other
 * devices) before this runs: that copy cannot be removed from here.
 */
function takeLinkSecret(id: string, restored?: string): string | null {
  const key = `coo:claim:${id}`;
  const fromUrl = parseLinkFragment(location.hash);
  if (fromUrl) {
    // Storage blocked: the secret only lives in this page.
    sessionStore.setItem(key, `#k=${fromUrl}`);
    history.replaceState(history.state, '', location.pathname + location.search);
    return fromUrl;
  }
  const kept = sessionStore.getItem(key);
  if (kept) return parseLinkFragment(kept);
  // Back from the Adena app in a new tab: the link its request was sent from.
  const back = restored ? parseLinkFragment(restored) : null;
  if (back) sessionStore.setItem(key, `#k=${back}`);
  return back;
}

/**
 * Confirms a keeper claim on chain: the link claimed by `to` (a shared link:
 * `to` recorded as a claimant). Returns the amount paid (shared: 0n, the
 * caller uses the campaign's amount per claim), or null when the chain does
 * not show it after a few blocks. The RPC node may trail the keeper's by a
 * block or two.
 */
async function landedOnChain(id: string, pubKey: string, to: string, shared: boolean): Promise<bigint | null> {
  for (let i = 0; i < 6; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    try {
      if (shared) {
        if (await coo.hasClaimed(id, to)) return 0n;
      } else {
        const l = await coo.link(id, pubKey);
        if (l?.claimed) return l.recipient === to ? l.amount : null;
      }
    } catch {
      // a flaky read: try again
    }
  }
  return null;
}

/**
 * What a self-claim paid: Claim's return value when the wallet hands the tx
 * result back, else the link as the chain now records it; null when neither
 * says (the caller falls back to the link's amount).
 */
async function paidBySelfClaim(id: string, pubKey: string, me: string, data: string | undefined): Promise<bigint | null> {
  const n = parseTxNumber(data);
  if (n !== null) return BigInt(n);
  for (let i = 0; i < 3; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    try {
      const l = await coo.link(id, pubKey);
      if (l?.claimed && l.recipient === me) return l.amount;
    } catch {
      // a flaky read: try again
    }
  }
  return null;
}

const MOBILE_ADDRESS = 'coo:adena-mobile:address';

function loadMobileAddress(): string {
  const a = localStore.getItem(MOBILE_ADDRESS) ?? '';
  return isValidAddress(a) ? a : '';
}

function saveMobileAddress(a: string): void {
  // Storage blocked: the address only fills this page.
  localStore.setItem(MOBILE_ADDRESS, a);
}

let turnstileScript: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  turnstileScript ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => resolve((window as unknown as { turnstile: TurnstileApi }).turnstile);
    s.onerror = () => reject(new Error(tr('claim.turnstileFailed')));
    document.head.appendChild(s);
  });
  return turnstileScript;
}

/**
 * Cloudflare Turnstile widget, bound to one keeper challenge (cData). Its
 * script is loaded here only, on demand: on a shared claim page whose keeper
 * publishes a site key (claim pages have their own policy for it, lib/csp.ts).
 */
function Turnstile({ siteKey, cData, onToken }: { siteKey: string; cData: string; onToken: (t: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let widget = '';
    let api: TurnstileApi | null = null;
    loadTurnstile()
      .then((t) => {
        api = t;
        // The keeper only accepts tokens of this action (keeper/internal/adapter/turnstile).
        if (el.current) widget = t.render(el.current, { sitekey: siteKey, action: 'coo-claim', cData, callback: onToken, 'expired-callback': () => onToken('') });
      })
      .catch((e: Error) => setErr(e.message));
    return () => {
      if (api && widget) api.remove(widget);
    };
  }, [siteKey, cData, onToken]);
  return (
    <>
      <div ref={el} className="turnstile" />
      {err && <p className="field-error">{err}</p>}
    </>
  );
}

/** The claim card under the big pigeon, whose mood shows the link's state (the text says it too). */
function ClaimShell({ children, flying = false, mood = 'normal' }: { children: ReactNode; flying?: boolean; mood?: PigeonMood }) {
  return (
    <section className="claim">
      <div className="claim-hero">
        <Pigeon size={132} flying={flying} mood={mood} />
      </div>
      <div className="card claim-card">{children}</div>
    </section>
  );
}

/** The creator's message, opened from this link's card. */
function MessageCard({ text }: { text: string }) {
  const { t } = useI18n();
  if (!text) return null;
  return (
    <figure className="message-card">
      <figcaption className="eyebrow">{t('claim.messageTitle')}</figcaption>
      <blockquote>{text}</blockquote>
    </figure>
  );
}
