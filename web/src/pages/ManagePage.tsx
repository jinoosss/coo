import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { FlowSteps } from '../components/FlowSteps';

import { useAssetInfo } from '../assets';
import { ClaimsChart, type ClaimPoint } from '../components/ClaimsChart';
import { AmountInput } from '../components/AmountInput';
import { MessageField } from '../components/MessageField';
import { TierEditor } from '../components/TierEditor';
import { CampaignHead } from '../components/CampaignHead';
import { AdminBar, CreatorGate } from '../components/CreatorGate';
import { Pigeon } from '../components/Pigeon';
import { Amount, ClaimMeter, Copy, fmtTime, Gnot, Notice, Qr, Share, short, Spinner, Steps, Toasts, TxProgress, type Toast, type TxProgressState } from '../components/ui';
import { config } from '../config';
import { useAsync, useBlockBeat, useCampaignEvents } from '../hooks';
import { t as tr } from '../i18n/core';
import { useI18n } from '../i18n/react';
import { formatUnits, parseUnits, toInputUnits } from '../lib/amount';
import { groupAmounts, isTiers, tierTotals, toStoredTiers, type TierRow } from '../lib/tiers';
import { maxMessageBytes, messageBytes, openCard, sealCard } from '../lib/card';
import { activeLinks, addLinksGas, CALL_GAS, cooCalls, DENOM, MAX_LINKS_PER_CAMPAIGN, storagePerLink, hasOption, realmSpender, LINKS_PER_TX, linkUrl, serviceFee, topUpDeposit, topUpGas, type Campaign, type LinkState, type RealmConfig } from '../lib/coo';
import { describeError } from '../lib/errors';
import { deriveLink, isDerivedBy } from '../lib/linkKeys';
import { download, LinkStore, toCsv, type StoredLink } from '../lib/linkStore';
import { getMaster, hasMaster } from '../lib/masterKey';
import { planFlow, setStep, walletApprovals, withLive, currentStep, type FlowStep } from '../lib/flowSteps';
import { depositBudget, maxGiftsPerMessage, missingGifts, splitGifts, topUpParts } from '../lib/sharedSplit';
import { keeperMatches, type CooEvent } from '../lib/keeper';
import { MAX_RETIRE_TXS, planRetire } from '../lib/retire';
import { openSeal, sealAmount } from '../lib/seal';
import { simulate, txGasCap } from '../lib/simulate';
import { announce, sendSized, waitForHeight } from '../lib/txGas';
import { linkOrigin } from '../lib/siteOrigin';
import { randomSplit, randomTopUpMinPot } from '../lib/split';
import { Link } from '../router';
import { coo, keeper, rpc } from '../services';
import { cross, fly, reducedMotion } from '../components/Sortie';
import { useCreatorSession } from '../wallet/useCreatorSession';
import { useWallet } from '../wallet/WalletContext';

interface Row {
  n: number;
  pubKey: string;
  url: string | null;
  pin?: string;
  amount: bigint | null;
  chain: LinkState | null;
  pending: boolean;
}

const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * Amount of a link row. A registered link's amount is the chain's (fixed
 * modes, a claim, or its seal opened with the secret), never what this
 * browser stored: another browser may have registered different amounts.
 * Only a link not yet registered uses the stored one.
 */
function amountOf(campaignId: string, ch: LinkState | null, l: StoredLink): bigint | null {
  if (!ch) return l.amount ? BigInt(l.amount) : null;
  if (!ch.sealed || ch.claimed) return ch.amount;
  return openSeal(campaignId, ch.pubKey, l.seed, ch.sealed)?.amount ?? null;
}

type Part = 'settings' | 'overview' | 'links';
const PARTS: Part[] = ['settings', 'overview', 'links'];

/** The part named by ?tab= (links from the home to-do list and the public page). */
function linkedPart(): Part | null {
  const v = new URLSearchParams(location.search).get('tab');
  return PARTS.includes(v as Part) ? (v as Part) : null;
}

/**
 * A campaign's manage page: its creator's wallet, once a creator session is
 * open (CreatorGate). One page, top to bottom: setup and settings (make links,
 * pause, extend, top up), the overview (claims) and the links (recover, share),
 * with closing last.
 */
export function ManagePage({ id }: { id: string }) {
  const wallet = useWallet();
  const session = useCreatorSession();
  const { t, tx } = useI18n();
  /** Scrolls to a part of the page (the old ?tab= links land there too). */
  const goTo = (part: Part) => document.getElementById(`manage-${part}`)?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  const store = useMemo(() => new LinkStore(config.chainId, config.realm), []);
  const data = useAsync(async () => {
    const [c, cfg] = await Promise.all([coo.campaign(id), coo.config()]);
    return c ? { c, cfg, onChain: await coo.allLinks(id) } : null;
  }, [id]);
  const c = data.data?.c;
  // ?tab=… (home to-dos, the public page): scroll there once the page is drawn.
  const scrolled = useRef(false);
  useEffect(() => {
    const part = linkedPart();
    if (!c || !part || scrolled.current) return;
    scrolled.current = true;
    requestAnimationFrame(() => goTo(part));
  });
  const info = useAssetInfo(c?.asset);
  // Gifts by amount: the plan for the links still to make (lib/tiers).
  const tiers = !!c && isTiers(c);
  // The token's decimals are known (useAssetInfo gives null until then): amounts can be read and typed.
  const infoReady = !!info;
  const [tierRows, setTierRows] = useState<TierRow[] | null>(null);
  useEffect(() => {
    if (!tiers || !infoReady || tierRows) return;
    const saved = store.loadTiers(id);
    setTierRows(saved.length ? saved.map((r) => ({ amount: toInputUnits(BigInt(r.amount), info!.decimals), count: String(r.count) })) : [{ amount: '', count: '1' }]);
  }, [tiers, infoReady, tierRows, store, id, info]);
  const [local, setLocal] = useState<StoredLink[]>(() => store.load(id));
  const [message, setMessage] = useState(() => store.loadMessage(id));
  const [genCount, setGenCount] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [qrFor, setQrFor] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [progress, setProgress] = useState<TxProgressState | null>(null);
  // Setup steps (lib/flowSteps.ts): their live state and the one running.
  const [flowLive, setFlowLive] = useState<Record<string, Partial<FlowStep>>>({});
  const flowRunning = useRef<string | null>(null);
  const flowReport = useCallback((sid: string, state: FlowStep['state'], extra: Partial<FlowStep> = {}) => {
    if (state !== 'done' && state !== 'failed') flowRunning.current = sid;
    setFlowLive((l) => setStep(l, sid, state, extra));
  }, []);
  // Links were just made in this visit: the setup card turns into "ready, share them".
  const [justMade, setJustMade] = useState(false);
  const autoStarted = useRef(false);
  const setupCard = useRef<HTMLDivElement>(null);
  // Links just made: one pigeon per link takes off from the card (at most a dozen).
  const [sortie, setSortie] = useState(0);
  useEffect(() => {
    if (!sortie) return;
    const id = requestAnimationFrame(() => fly(setupCard.current, sortie));
    return () => cancelAnimationFrame(id);
  }, [sortie]);
  const reloadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const toast = useCallback((text: string) => {
    const t = { id: Date.now() + Math.random(), text };
    setToasts((prev) => [...prev.slice(-3), t]);
    setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== t.id)), 8000);
  }, []);

  const onLive = useCallback(
    (e: CooEvent) => {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(data.reload, 400);
      if (e.type !== 'Claimed') return;
      const text = tr('camp.toastClaimed', { n: e.attrs.claimed ?? '', addr: short(e.attrs.recipient ?? '', 4) });
      toast(`${tr('camp.justClaimed')} · ${text}`);
      cross();
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
        new Notification('Coo', { body: text, tag: `coo-${id}-${e.seq}` });
      }
    },
    // data.reload changes identity every render; the timer only needs the latest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, toast],
  );
  const live = useCampaignEvents(id, onLive);
  const beat = useBlockBeat();

  useEffect(() => {
    if (data.data) setLocal(store.syncRegistered(id, new Set(data.data.onChain.map((l) => l.pubKey))));
  }, [data.data, id, store]);

  // Another browser: read the message back from one of our unclaimed links' cards.
  useEffect(() => {
    if (message || !data.data?.c.cardLen) return;
    const chainBy = new Map(data.data.onChain.map((l) => [l.pubKey, l]));
    const mine = local.find((l) => {
      const ch = chainBy.get(l.pubKey);
      return ch && !ch.revoked && (!ch.claimed || ch.shared);
    });
    if (!mine) return;
    let stop = false;
    void coo
      .linkCard(id, mine.pubKey)
      .then((card) => {
        const text = card ? openCard(id, mine.seed, card) : null;
        if (!stop && text) {
          store.saveMessage(id, text);
          setMessage(text);
        }
      })
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [data.data, local, message, id, store]);

  const onChain = useMemo(() => data.data?.onChain ?? [], [data.data]);
  // Link URLs and link keys name the site's origin (VITE_SITE_ORIGIN when set).
  const site = linkOrigin(config.siteOrigin, location.origin);
  // The gate below lets only this through; effects check it too, as they run before the gate renders.
  const isCreator = !!c && wallet.address === c.creator && session.active;
  const shared = c?.mode === 'shared';
  const withPin = !!c && hasOption(c, 'pin');
  const pending = local.filter((l) => !l.registered);
  const remaining = c ? (shared ? (activeLinks(c) + pending.length === 0 ? 1 : 0) : c.maxClaims - activeLinks(c) - pending.length) : 0;
  const open = !!c && (c.status === 'active' || c.status === 'paused');
  // QR campaigns built in parts (lib/sharedSplit.ts): gifts per transaction, and the gifts still missing
  // against the total the creator asked for (kept in this browser until reached).
  const budget = useAsync(async () => {
    const [b, cap] = await Promise.all([depositBudget(rpc), txGasCap(rpc)]);
    return { b, cap };
  }, []);
  const perTx = shared && c && budget.data ? maxGiftsPerMessage(c.cardLen, budget.data.b, budget.data.cap) : MAX_LINKS_PER_CAMPAIGN;
  const [giftsTarget, setGiftsTarget] = useState(() => store.loadGiftsTarget(id));
  const missing = c && open ? missingGifts(giftsTarget, c.maxClaims) : 0;
  const missingParts = missing > 0 && perTx > 0 ? splitGifts(missing, perTx) : [];
  // The setup steps left (lib/flowSteps.ts): missing gifts, then the link-key signature and the registrations.
  const needsLinks = !!c && open && activeLinks(c) === 0;
  const setupLinkCount = shared ? 1 : pending.length > 0 ? pending.length : remaining;
  const keysReady = !!c && !!wallet.address && hasMaster(config.chainId, config.realm, site.origin, wallet.address, c);
  const setupSteps = withLive(
    planFlow({ created: true, parts: missingParts, signed: keysReady, links: needsLinks ? setupLinkCount : 0, linksPerTx: LINKS_PER_TX, shared: !!shared }),
    flowLive,
  );
  const setupFailed = currentStep(setupSteps)?.state === 'failed';
  useEffect(() => {
    // Reached (or no longer reachable): forget the total.
    if (c && giftsTarget !== null && (missingGifts(giftsTarget, c.maxClaims) === 0 || !open)) {
      store.saveGiftsTarget(id, null);
      setGiftsTarget(null);
    }
  }, [c, giftsTarget, open, store, id]);
  const localKeys = new Set(local.map((l) => l.pubKey));
  const missingSecrets = onChain.filter((l) => !localKeys.has(l.pubKey) && !l.claimed && !l.revoked).length;

  useEffect(() => {
    if (!c || genCount) return;
    const want = Number(new URLSearchParams(location.search).get('generate') ?? 0);
    setGenCount(String(Math.max(0, Math.min(want || remaining, remaining))));
  }, [c, genCount, remaining]);

  const rows: Row[] = useMemo(() => {
    const chainBy = new Map(onChain.map((l) => [l.pubKey, l]));
    const out: Row[] = local.map((l, i) => {
      const ch = chainBy.get(l.pubKey) ?? null;
      return {
        n: i + 1,
        pubKey: l.pubKey,
        url: linkUrl(site.origin, id, l.seed),
        ...(l.pin ? { pin: l.pin } : {}),
        amount: amountOf(id, ch, l),
        chain: ch,
        pending: !l.registered,
      };
    });
    for (const l of onChain) {
      if (!localKeys.has(l.pubKey)) out.push({ n: out.length + 1, pubKey: l.pubKey, url: null, amount: l.sealed && !l.claimed ? null : l.amount, chain: l, pending: false });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local, onChain, id, c?.amountPerClaim, site.origin]);

  /**
   * Lucky gifts: the chain only holds sealed amounts, so what is already
   * split off the pot is known to this browser alone (its own links, opened
   * with their secrets). Links whose secret is missing count as unknown.
   */
  const allocated = rows.reduce((s, r) => (r.chain?.revoked ? s : s + (r.amount ?? 0n)), 0n);
  const unknownAmounts = c?.mode === 'sealed' ? rows.filter((r) => r.amount === null && !r.chain?.revoked).length : 0;
  const unallocated = c ? c.pot - allocated : 0n;

  const claims: ClaimPoint[] = useMemo(() => {
    if (shared) return live.events.filter((e) => e.type === 'Claimed').map((e) => ({ t: e.time, recipient: e.attrs.recipient ?? '' }));
    return onChain.filter((l) => l.claimed).map((l) => ({ t: l.claimedAt, recipient: l.recipient }));
  }, [shared, live.events, onChain]);

  const act = async (label: string, fn: () => Promise<void>) => {
    setErr('');
    setNote('');
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusy('');
      setProgress(null);
      data.reload();
    }
  };

  /**
   * Ends the campaign: Close (the unclaimed gifts go back to the creator)
   * and Purge until its storage is gone (the storage deposit comes back to
   * the signer), bundled into as few wallet transactions as the gas cap
   * allows (lib/retire.ts). Each transaction is simulated as the signer's
   * current account first; one that stops short (or fails) is picked up by
   * the next round, or by "continue" later: Purge resumes where it stopped.
   */
  const retire = async () => {
    const signer = wallet.signer!;
    const me = await signer.getAddress();
    if (me !== c!.creator) throw new Error(t('error.notCreator', { creator: c!.creator, addr: me }));
    const cap = await txGasCap(rpc);
    for (let i = 0; i < MAX_RETIRE_TXS; i++) {
      const now = await coo.campaign(id);
      if (!now || now.purged) return;
      const plan = await planRetire(now, config.realm, cap, (calls, gas) => simulate(rpc, me, calls, gas).catch(() => null));
      const tx = await signer.callMany(plan.calls, { gasWanted: plan.gasWanted });
      // The next round re-reads the campaign: from a node that has this block, or it would send Close again.
      await waitForHeight(rpc, tx.height);
    }
  };

  /** The campaign's link master key: the creator's wallet, on the site's own origin. */
  const master = async () => {
    if (!site.canonical) throw new Error(t('site.wrongOrigin', { site: site.origin }));
    const signer = wallet.signer!;
    // Say that Adena is about to ask for the signature before it does (unless it was signed in this session).
    if (!hasMaster(config.chainId, config.realm, site.origin, await signer.getAddress(), c!)) {
      flowReport('sign', 'wallet');
      await announce();
    }
    const m = await getMaster(signer, config.chainId, config.realm, site.origin, c!);
    flowReport('sign', 'done');
    return m;
  };

  /** Re-derives links whose secrets are missing in this browser (deterministic keys). */
  const recover = async (quiet = false) => {
    const chain = await coo.allLinks(id);
    const have = new Set(store.load(id).map((s) => s.pubKey));
    const want = new Map(chain.filter((l) => !have.has(l.pubKey)).map((l) => [l.pubKey, l]));
    if (want.size === 0) {
      if (!quiet) setNote(t('camp.allHere'));
      return;
    }
    const m = await master();
    const found: StoredLink[] = [];
    const limit = c!.linkCount + 25;
    for (let i = 0; i < limit && found.length < want.size; i++) {
      if (withPin) setBusy(t('camp.recovering', { i: i + 1, n: limit }));
      const d = await deriveLink(m, id, i, withPin);
      const ch = want.get(d.pubKey);
      if (ch) {
        const amount = ch.sealed ? (ch.claimed ? ch.amount : openSeal(id, ch.pubKey, d.seed, ch.sealed)?.amount) : ch.amount;
        found.push({ ...d, ...(amount !== undefined ? { amount: amount.toString() } : {}), account: c!.creator, registered: true, createdAt: Date.now() });
      }
    }
    setLocal(store.upsert(id, found));
    const lost = want.size - found.length;
    if (!quiet || lost) {
      setNote(
        t('camp.recovered', { found: found.length, want: want.size }) + (lost ? t('camp.recoveredLost', { lost }) : ''),
      );
    }
  };

  /**
   * Registers this browser's unregistered links. A derived link goes on
   * chain only if the creator's key derives it again (checked against a
   * fresh master): one made with another account's key could never be
   * recovered, so it is dropped and the creator is told.
   */
  const registerPending = async (extraFirst: ReturnType<typeof cooCalls.revokeLink>[] = []) => {
    if (!site.canonical) throw new Error(t('site.wrongOrigin', { site: site.origin }));
    const signerAddr = await wallet.signer!.getAddress();
    if (signerAddr !== c!.creator) throw new Error(t('error.notCreator', { creator: c!.creator, addr: signerAddr }));
    const known = new Set((await coo.allLinks(id)).map((l) => l.pubKey));
    let todo = store.syncRegistered(id, known).filter((l) => !l.registered);
    setLocal(store.load(id));
    let dropped = 0;
    if (todo.some((l) => l.index !== undefined)) {
      const m = await master();
      const foreign = new Set(
        todo.filter((l) => l.index !== undefined && ((l.account !== undefined && l.account !== c!.creator) || !isDerivedBy(m, id, l))).map((l) => l.pubKey),
      );
      if (foreign.size) {
        dropped = foreign.size;
        setLocal(store.dropUnregistered(id, [...foreign]));
        todo = todo.filter((l) => !foreign.has(l.pubKey));
      }
    }
    if (c!.cardLen > 0) {
      if (messageBytes(message) > maxMessageBytes(c!.cardLen)) throw new Error(t('msg.tooLong', { max: maxMessageBytes(c!.cardLen) }));
      store.saveMessage(id, message);
    }
    for (let i = 0; i < todo.length; i += LINKS_PER_TX) {
      const chunk = todo.slice(i, i + LINKS_PER_TX);
      const entries = chunk.map((l) => {
        let e = l.pubKey;
        if (c!.mode === 'sealed') e += `:${sealAmount(id, l.pubKey, l.seed, BigInt(l.amount!))}`;
        if (c!.cardLen > 0) e += `:${sealCard(id, l.seed, message, c!.cardLen)}`;
        return e;
      });
      setBusy(t('camp.registeringRange', { from: i + 1, to: i + chunk.length, total: todo.length }));
      setProgress({ phase: 'send', done: i, total: todo.length });
      const calls = [...(i === 0 ? extraFirst : []), cooCalls.addLinks(config.realm, id, entries)];
      const sid = `register-${i / LINKS_PER_TX}`;
      const sent = await sendSized(wallet.signer!, rpc, calls, addLinksGas(chunk.length, c!.cardLen) + 20_000_000 * (calls.length - 1), (phase, tx) =>
        flowReport(sid, phase, tx ? { txHash: tx.hash } : {}),
      );
      flowReport(sid, 'done', { txHash: sent.hash });
      // The wallet answers once the transaction is in a block.
      setProgress({ phase: i + chunk.length >= todo.length ? 'block' : 'send', done: i + chunk.length, total: todo.length });
      setLocal(store.markRegistered(id, chunk.map((l) => l.pubKey)));
    }
    if (dropped) throw new Error(t('camp.droppedForeign', { n: dropped }));
  };

  /** Derives the next n links and assigns their amounts: set ones (gifts by amount) or a random split (lucky mode). */
  const derive = async (n: number, set?: bigint[]) => {
    setProgress({ phase: 'sign', done: 0, total: n });
    const m = await master();
    await recover(true);
    const chain = new Set(onChain.map((l) => l.pubKey));
    const keys = [];
    for (let i = store.nextIndex(id); keys.length < n; i++) {
      if (withPin || n > 20) setBusy(t('camp.creatingKeys', { i: keys.length + 1, n }));
      const d = await deriveLink(m, id, i, withPin);
      if (!chain.has(d.pubKey)) keys.push(d);
    }
    let amounts: bigint[] = [];
    if (set) amounts = set;
    else if (c!.mode === 'sealed') {
      const slots = BigInt(c!.maxClaims - activeLinks(c!) - pending.length);
      const share = BigInt(n) === slots ? unallocated : (unallocated * BigInt(n)) / slots;
      amounts = randomSplit(share, n);
    }
    setLocal(store.addPending(id, keys.map((k, i) => ({ ...k, account: c!.creator, ...(amounts[i] ? { amount: amounts[i]!.toString() } : {}) }))));
  };

  const makeLinksNow = async (n: number, set?: bigint[]) => {
      if (!Number.isInteger(n) || n < 1 || n > remaining) throw new Error(t('camp.err.range', { max: remaining }));
      if (c!.mode === 'sealed' && unknownAmounts > 0) throw new Error(t('camp.err.recoverFirst'));
      if (c!.mode === 'sealed' && unallocated < BigInt(n)) throw new Error(t('camp.err.potFull'));
      if (tiers && !info) throw new Error(t('token.unknown'));
      if (tiers && (!set || set.length !== n || set.reduce((a, b) => a + b, 0n) !== unallocated)) throw new Error(t('tiers.mustMatch', { n: remaining, amount: `${formatUnits(unallocated, info!.decimals)} ${info!.symbol}` }));
      await derive(n, set);
      await registerPending();
      setGenCount('');
      setJustMade(true);
      setSortie(n);
      if (tiers) store.saveTiers(id, []);
  };
  const makeLinks = (n: number, set?: bigint[]) => act(t('camp.generating'), () => makeLinksNow(n, set));
  const generate = () => makeLinks(Number(genCount));
  // Gifts by amount make every remaining link at once, from a plan that adds up to what is left.
  const tierPlan = tiers && tierRows && info ? tierTotals(tierRows, info.decimals) : null;
  const tierFits = !!tierPlan?.ok && tierPlan.count === remaining && tierPlan.pot === unallocated && unknownAmounts === 0;
  const makeTierLinks = () => (tierPlan?.ok ? makeLinks(remaining, tierPlan.amounts) : undefined);

  /** First links of a campaign (the setup card): finish pending ones, else make them all. */
  const setupLinksNow = async () => {
    if (pending.length > 0) {
      const n = pending.length;
      await registerPending();
      setJustMade(true);
      setSortie(n);
    } else if (shared) {
      await derive(1);
      await registerPending();
      setJustMade(true);
      setSortie(1);
    } else if (tiers) {
      if (!tierPlan?.ok) throw new Error(t('tiers.mustMatch', { n: remaining, amount: info ? `${formatUnits(unallocated, info.decimals)} ${info.symbol}` : '…' }));
      await makeLinksNow(remaining, tierPlan.amounts);
    } else {
      await makeLinksNow(remaining);
    }
  };

  /**
   * A QR campaign built in parts (lib/sharedSplit.ts) that holds fewer gifts
   * than asked: adds the missing ones, one TopUp transaction per part.
   */
  const addMissingNow = async () => {
    if (missingParts.length === 0) return;
    await topUpParts({
      signer: wallet.signer!,
      rpc,
      reader: coo,
      realm: config.realm,
      id,
      parts: missingParts,
      onStep: (i, n, phase, tx) => {
        const sid = `topUp-${i}`;
        flowReport(sid, phase === 'done' ? 'done' : phase, tx ? { txHash: tx.hash } : {});
        if (phase === 'preparing') setProgress({ phase: 'send', done: i, total: n, words: t('topup.part', { i: i + 1, n }) });
      },
    });
    store.saveGiftsTarget(id, null);
    setGiftsTarget(null);
  };

  /**
   * Runs the setup steps left (lib/flowSteps.ts): the missing gifts of a QR
   * campaign in parts, the link-key signature, the link registrations. Each
   * step says what Adena is about to ask before it asks; one that fails
   * stops the run there, and running again continues from it.
   */
  const runSetup = () =>
    act(t('camp.generating'), async () => {
      try {
        await addMissingNow();
        if (needsLinks) await setupLinksNow();
      } catch (e) {
        if (flowRunning.current) flowReport(flowRunning.current, 'failed', { error: describeError(e) });
        throw e;
      }
    });

  // Straight from the create form (?generate=n): carry on into making the
  // links, so a funded campaign does not sit there with none. Once per visit.
  useEffect(() => {
    if (autoStarted.current || !c || !isCreator || !open || busy || activeLinks(c) > 0 || pending.length > 0 || !budget.data) return;
    // Gifts by amount: only with the plan made on the create form (else the creator fills it in).
    if (tiers && !tierFits) return;
    const params = new URLSearchParams(location.search);
    if (!params.has('generate')) return;
    autoStarted.current = true;
    params.delete('generate');
    const q = params.toString();
    history.replaceState(history.state, '', location.pathname + (q ? `?${q}` : ''));
    // Arrived from the create page, which listed these steps and started them: carry on.
    void runSetup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c, isCreator, open, busy, pending.length, tierFits, budget.data]);

  /**
   * Replaces the shared QR: revokes the old one and registers exactly one new
   * key in the same transaction (a shared campaign holds one active QR). A
   * replacement left unregistered by an earlier try (refused in the wallet,
   * or failed) is reused instead of making another; extra ones are dropped
   * (unregistered derived keys hold nothing and can be derived again).
   */
  const rotateQr = (old: string) =>
    act(t('camp.rotating'), async () => {
      const waiting = store.load(id).filter((l) => !l.registered);
      if (waiting.length > 1) setLocal(store.dropUnregistered(id, waiting.slice(1).map((l) => l.pubKey)));
      if (waiting.length === 0) await derive(1);
      await registerPending([cooCalls.revokeLink(config.realm, id, old)]);
    });

  // PINs go to a file of their own: a PIN next to its link protects nothing.
  const exportCsv = () => {
    // The links are the backup: exported even when the token's decimals are not known (amounts then in base units).
    const header = ['#', 'link', t('camp.csv.amount', { symbol: info ? info.symbol : `${c!.asset} (base units)` }), 'pubKey', 'status', 'recipient', 'claimedAt'];
    const body = rows.map((r) => [
      String(r.n),
      r.url ?? '',
      r.amount !== null ? (info ? formatUnits(r.amount, info.decimals) : r.amount.toString()) : '',
      r.pubKey,
      t(r.pending ? 'camp.csv.notRegistered' : r.chain?.revoked ? 'camp.csv.revoked' : r.chain?.claimed ? 'camp.csv.claimed' : 'camp.csv.unclaimed'),
      r.chain?.recipient ?? '',
      r.chain?.claimedAt ? new Date(r.chain.claimedAt * 1000).toISOString() : '',
    ]);
    download(`coo-campaign-${id}-links.csv`, toCsv([header, ...body]));
  };
  const exportPins = () => {
    const body = rows.filter((r) => r.pin).map((r) => [String(r.n), r.pin!, r.pubKey]);
    download(`coo-campaign-${id}-pins.csv`, toCsv([['#', 'pin', 'pubKey'], ...body]));
  };

  if (data.loading && !data.data) return <Spinner label={t('camp.loading')} />;
  if (data.error) return <Notice kind="error">{data.error}</Notice>;
  if (!c) return <Notice kind="warn">{t('camp.missing', { id, chain: config.chainId })}</Notice>;

  if (!isCreator) {
    return (
      <section>
        <CreatorGate creator={c.creator} campaignId={id}>
          {null}
        </CreatorGate>
      </section>
    );
  }

  const sharedActive = shared ? rows.find((r) => r.url && !r.pending && r.chain && !r.chain.revoked) : undefined;
  // The QR live on chain (its secret may be on another device): a shared campaign holds one.
  const activeQr = shared ? onChain.find((l) => !l.revoked)?.pubKey : undefined;
  const unclaimedLocal = rows.filter((r) => r.url && !r.pending && !r.chain?.claimed && !r.chain?.revoked).length;
  const chartEnd = c.closed ? c.closedAt : Math.min(nowSec(), c.claimEnd);
  const canNotify = typeof Notification !== 'undefined' && Notification.permission === 'default';
  // A funded campaign without a single link yet: walk the creator through making them.
  const needsSetup = open && activeLinks(c) === 0;
  const setupCount = pending.length > 0 ? pending.length : remaining;
  const recoverLinks = () => void act(t('camp.recoveringShort'), () => recover());

  return (
    <section>
      <Toasts items={toasts} onDismiss={(tid) => setToasts((p) => p.filter((t) => t.id !== tid))} />
      <AdminBar campaignId={id} />
      <CampaignHead c={c} live={live.connected} beat={beat} />

      <div className="stats">
        <div className="stat">
          <span>{t('camp.stat.claimed')}</span>
          <strong>
            {c.claimed} / {c.maxClaims}
          </strong>
          <ClaimMeter claimed={c.claimed} max={c.maxClaims} />
        </div>
        <div className="stat">
          <span>{c.mode === 'sealed' ? t('camp.stat.pot') : t('camp.stat.perPerson')}</span>
          <strong>
            <Amount value={c.mode === 'sealed' ? c.pot : c.amountPerClaim} info={info} />
          </strong>
          <small className="muted">
            {c.mode === 'sealed' && (
              <>
                {tx('camp.stat.inLinks', { amount: !unknownAmounts ? <Amount value={allocated} info={info} /> : t('camp.stat.sealed') })}
              </>
            )}
          </small>
        </div>
        <div className="stat">
          <span>{c.closed ? t('camp.stat.refunded') : t('camp.stat.inPot')}</span>
          <strong>
            <Amount value={c.closed ? c.refundedGift : c.giftReserve} info={info} />
          </strong>
          <small className="muted">
            {tx('camp.stat.claimedAmount', { amount: <Amount value={c.claimedAmount} info={info} /> })}
          </small>
        </div>
        <div className="stat">
          <span>{shared ? t('camp.stat.qrCodes') : t('camp.stat.registered')}</span>
          <strong>
            {activeLinks(c)}
            {!shared && ` / ${c.maxClaims}`}
          </strong>
          {c.revoked > 0 && <small className="muted">{t('camp.stat.revoked', { n: c.revoked })}</small>}
          {pending.length > 0 && <small className="warn-text">{t('camp.stat.notRegistered', { n: pending.length })}</small>}
        </div>
      </div>

      {err && <Notice kind="error">{err}</Notice>}
      {note && <Notice kind="ok">{note}</Notice>}
      {busy && !needsSetup && (progress ? <TxProgress p={progress} /> : <Spinner label={busy} />)}
      {open && !site.canonical && <Notice kind="warn">{t('site.wrongOrigin', { site: site.origin })}</Notice>}
      {open && pending.length > 0 && !needsSetup && (
        <Notice kind="warn">
          {t('camp.pending', { n: pending.length })}{' '}
          <button
            className="btn btn-sm btn-primary"
            disabled={!!busy || !site.canonical}
            // Shared: a QR replacement that did not go through; finishing it revokes the live QR in the same transaction.
            onClick={() => void (activeQr ? rotateQr(activeQr) : act(t('camp.registering'), () => registerPending()))}
          >
            {t('camp.registerNow')}
          </button>
        </Notice>
      )}

      {needsSetup && (
        <div className="card setup" ref={setupCard}>
          <Steps labels={[t('setup.step1'), shared ? t('setup.step2Shared') : t('setup.step2'), t('setup.step3')]} current={1} />
          <h2>{shared ? t('setup.titleShared') : t('setup.title', { n: setupCount })}</h2>
          <p className="muted">{t('setup.body')}</p>
          {!busy && !Object.keys(flowLive).length && <Notice kind="info">{t('flow.resume')}</Notice>}
          {missing > 0 && <p className="small warn-text">{t('flow.missing', { have: c.maxClaims, target: giftsTarget ?? c.maxClaims })}</p>}
          {c.cardLen > 0 && pending.length === 0 && <MessageField value={message} onChange={setMessage} cardLen={c.cardLen} hint={t('msg.newLinksHint')} />}
          {tiers && pending.length === 0 && tierRows && (
            <TierPlanField rows={tierRows} onChange={setTierRows} info={info} remaining={remaining} unallocated={unallocated} unknown={unknownAmounts} fits={tierFits} />
          )}
          <FlowSteps
            steps={setupSteps}
            site={site.origin}
            perTx={perTx}
            cost={(step) =>
              step.kind === 'register' && step.links && c.cardLen > 0 ? (
                <p className="muted small">{tx('flow.deposit', { amount: <Gnot ugnot={storagePerLink(c.cardLen) * BigInt(step.links.to - step.links.from + 1)} /> })}</p>
              ) : step.kind === 'topUp' && step.gifts ? (
                <p className="small">
                  {tx('flow.cost', {
                    amount: (() => {
                      const d = topUpDeposit(c, BigInt(step.gifts) * c.amountPerClaim, serviceFee(data.data!.cfg, step.gifts, false));
                      return (
                        <>
                          {d.token > 0n && (
                            <>
                              <Amount value={d.token} info={info} /> +{' '}
                            </>
                          )}
                          <Gnot ugnot={d.ugnot} />
                        </>
                      );
                    })(),
                  })}
                </p>
              ) : null
            }
          />
          {busy && <Spinner label={busy} />}
          <div className="row gap-sm">
            <button className="btn btn-primary btn-lg" disabled={!!busy || !site.canonical || (tiers && pending.length === 0 && !tierFits)} onClick={() => void runSetup()}>
              {setupFailed ? t('flow.retry') : t('flow.continue', { n: walletApprovals(setupSteps) })}
            </button>
          </div>
        </div>
      )}
      {open && !needsSetup && missing > 0 && (
        <div className="card actions">
          <Notice kind="warn">{t('flow.missing', { have: c.maxClaims, target: giftsTarget ?? c.maxClaims })}</Notice>
          <button className="btn btn-primary" disabled={!!busy} onClick={() => void act(t('camp.adding'), addMissingNow)}>
            {t('flow.addMissing', { n: missing, steps: missingParts.length })}
          </button>
        </div>
      )}
      {justMade && !needsSetup && activeLinks(c) > 0 && (
        <div className="card setup" ref={setupCard}>
          <Steps labels={[t('setup.step1'), shared ? t('setup.step2Shared') : t('setup.step2'), t('setup.step3')]} current={2} />
          <h2>{shared ? t('setup.readyTitleShared') : t('setup.readyTitle', { n: activeLinks(c) })}</h2>
          <p className="muted">{t('setup.readyBody')}</p>
          <div className="row gap-sm">
            <button className="btn btn-primary" onClick={() => (setJustMade(false), requestAnimationFrame(() => goTo('links')))}>
              {t('setup.toLinks')}
            </button>
            {!shared && (
              <a className="btn btn-ghost" href={`/campaigns/${id}/print`} target="_blank" rel="noreferrer">
                {t('camp.printCards', { n: unclaimedLocal })}
              </a>
            )}
            <button className="btn btn-ghost" onClick={() => setJustMade(false)}>
              {t('setup.dismiss')}
            </button>
          </div>
        </div>
      )}

      <div id="manage-settings">
      {open && remaining > 0 && !needsSetup && (
        <div className="card actions">
          {c.cardLen > 0 && <MessageField value={message} onChange={setMessage} cardLen={c.cardLen} hint={t('msg.newLinksHint')} />}
          <div className="row gap">
            {shared ? (
              <button className="btn btn-primary" disabled={!!busy || !site.canonical} onClick={() => void act(t('camp.creatingQr'), () => derive(1).then(() => registerPending()))}>
                {t('camp.createQr')}
              </button>
            ) : tiers ? (
              <div className="grow">
                {tierRows && <TierPlanField rows={tierRows} onChange={setTierRows} info={info} remaining={remaining} unallocated={unallocated} unknown={unknownAmounts} fits={tierFits} />}
                <button className="btn btn-primary" disabled={!!busy || !site.canonical || !tierFits} onClick={() => void makeTierLinks()}>
                  {t('setup.make', { n: remaining })}
                </button>
              </div>
            ) : (
              <>
                <label className="inline">
                  {tx('camp.generateN', {
                    input: <input className="input input-sm" inputMode="numeric" value={genCount} onChange={(e) => setGenCount(e.target.value)} />,
                  })}{' '}
                  <small className="muted">{t('camp.upTo', { n: remaining })}</small>
                </label>
                <button className="btn btn-primary" disabled={!!busy || !site.canonical} onClick={() => void generate()}>
                  {t('camp.generateRegister')}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {open && (
        <div className="card actions">
          <CreatorControls
            c={c}
            busy={!!busy}
            act={act}
            cfg={data.data!.cfg}
            openSlots={c.maxClaims - activeLinks(c) - pending.length}
            unallocated={unknownAmounts ? null : unallocated}
            onTiersAdded={(rows, decimals) => {
              store.saveTiers(id, toStoredTiers(rows, decimals));
              setTierRows(rows);
            }}
            perTx={perTx}
            onTarget={(target) => {
              store.saveGiftsTarget(id, target);
              setGiftsTarget(target);
            }}
            onProgress={setProgress}
          />
        </div>
      )}
      {c.status === 'expired' && (
        <div className="card actions">
          <Notice kind="info">{t('camp.expired')}</Notice>
          <div className="row gap">
            <button className="btn btn-danger" disabled={!!busy} onClick={() => void act(t('camp.closing'), retire)}>
              {t('camp.closeRefund')}
            </button>
            <ExtendControl c={c} busy={!!busy} act={act} />
          </div>
        </div>
      )}
      {c.closed && !c.purged && (
        <div className="card actions">
          <Notice kind="info">{t('camp.purgeInfo')}</Notice>
          <div className="row gap">
            <button className="btn btn-primary" disabled={!!busy} onClick={() => void act(t('camp.purging'), retire)}>
              {t('camp.purge')}
            </button>
          </div>
        </div>
      )}
      {c.closed && c.purged && <p className="muted">{t('manage.ended')}</p>}
      </div>

      <div id="manage-overview">
      {missingSecrets > 0 && (
        <Notice kind="info">
          {t('manage.missingHere', { n: missingSecrets })}{' '}
          <button className="btn btn-sm btn-ghost" onClick={() => goTo('links')}>
            {t('manage.toLinksTab')}
          </button>
        </Notice>
      )}
      <div className="section-head">
        <h2>{t('camp.chartTitle')}</h2>
        {canNotify && (
          <button className="btn btn-ghost btn-sm" onClick={() => void Notification.requestPermission().then(() => setNote(t('camp.notifyOn')))}>
            {t('camp.notify')}
          </button>
        )}
      </div>
      <div className="card">
        <ClaimsChart claims={claims} start={c.createdAt} end={chartEnd} total={c.maxClaims} />
        {shared && <p className="muted small">{t('camp.sharedHistory')}</p>}
      </div>
      </div>

      <div id="manage-links">
      {missingSecrets > 0 && (
        // Another device (or cleared storage): the same wallet derives the links again.
        <div className="card recover-card">
          <Pigeon size={72} mood="sealed" />
          <div>
            <h3>{t('manage.recoverTitle', { n: missingSecrets })}</h3>
            <p className="muted small">{t('manage.recoverBody')}</p>
            <button className="btn btn-primary" disabled={!!busy || !site.canonical} onClick={recoverLinks}>
              {t('manage.recoverButton', { n: missingSecrets })}
            </button>
          </div>
        </div>
      )}
      {shared && sharedActive?.url && open && (
        <div className="card shared-qr">
          <Qr text={sharedActive.url} size={220} />
          <div>
            <h3>{t('camp.yourQr')}</h3>
            <p className="muted small">
              {t('camp.qrHelp', { n: c.maxClaims })}
              {sharedActive.pin && (
                <>
                  {' '}
                  {t('camp.eventPin')} <strong className="mono">{sharedActive.pin}</strong>
                </>
              )}
            </p>
            <div className="row gap-sm">
              <Copy text={sharedActive.url} label={t('camp.copyLink')} sortie />
              <Share url={sharedActive.url} title={c.title} />
              <a className="btn btn-ghost btn-sm" href={`/campaigns/${id}/print`} target="_blank" rel="noreferrer">
                {t('camp.printPoster')}
              </a>
              <button
                className="btn btn-ghost btn-sm"
                disabled={!!busy || !site.canonical}
                onClick={() => {
                  if (confirm(t('camp.replaceConfirm'))) void rotateQr(sharedActive.pubKey);
                }}
              >
                {t('camp.replaceQr')}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="section-head" id="links">
        <h2>{shared ? t('camp.qrHistory') : t('camp.links')}</h2>
        <div className="row gap-sm">
          <button className="btn btn-ghost btn-sm" onClick={data.reload}>
            {t('camp.refresh')}
          </button>
          {local.length > 0 && open && (
            <>
              <button className="btn btn-ghost btn-sm" onClick={exportCsv}>
                {t('camp.exportCsv')}
              </button>
              {withPin && (
                <button className="btn btn-ghost btn-sm" onClick={exportPins} title={t('camp.pinsApart')}>
                  {t('camp.exportPins')}
                </button>
              )}
              {!shared && (
                <a className="btn btn-ghost btn-sm" href={`/campaigns/${id}/print`} target="_blank" rel="noreferrer">
                  {t('camp.printCards', { n: unclaimedLocal })}
                </a>
              )}
            </>
          )}
        </div>
      </div>
      {local.length > 0 && !shared && (
        <Notice kind="info">
          {t('camp.derivedInfo')} {withPin && t('camp.pinSeparately')}
        </Notice>
      )}
      {tiers && rows.length > 0 && <TierSummary rows={rows} info={info} />}
      {rows.length === 0 ? (
        <p className="muted">{t('camp.noLinks')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table links-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('camp.th.status')}</th>
                {c.mode === 'sealed' && <th>{t('camp.th.gift')}</th>}
                {withPin && <th>PIN</th>}
                <th>{t('camp.th.link')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(tiers ? byAmount(rows) : rows).map((r) => (
                <tr key={r.pubKey}>
                  <td className="cell-n">{r.n}</td>
                  <td className="cell-status">
                    <LinkStatus r={r} open={open} status={c.status} shared={shared} />
                  </td>
                  {c.mode === 'sealed' && <td data-label={t('camp.th.gift')}>{r.amount !== null ? <Amount value={r.amount} info={info} /> : '—'}</td>}
                  {withPin && <td className="mono" data-label="PIN">{r.pin ?? '—'}</td>}
                  <td className="mono small cell-link">
                    {r.url ? <span className="truncate">{r.url}</span> : <span className="muted">{t('camp.secretMissing', { key: r.pubKey.slice(0, 10) })}</span>}
                  </td>
                  <td className="cell-actions">
                    {open && !r.pending && r.chain && !r.chain.claimed && !r.chain.revoked && (
                      <div className="row gap-sm right">
                        {r.url && <Copy text={r.url} sortie />}
                        {r.url && <Share url={r.url} title={c.title} />}
                        {r.url && (
                          <button className="btn btn-ghost btn-sm" onClick={() => setQrFor(qrFor === r.pubKey ? null : r.pubKey)}>
                            QR
                          </button>
                        )}
                        {!shared && (
                          <button
                            className="btn btn-ghost btn-sm"
                            disabled={!!busy}
                            title={t('camp.revokeTitle')}
                            onClick={() => {
                              if (confirm(t('camp.revokeConfirm', { n: r.n })))
                                void act(t('camp.revoking'), async () => void (await sendSized(wallet.signer!, rpc, [cooCalls.revokeLink(config.realm, id, r.pubKey)], CALL_GAS)));
                            }}
                          >
                            {t('camp.revoke')}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </div>

      {open && (
        <div className="card danger-zone">
          <h3>{t('manage.danger')}</h3>
          <p className="muted small">{t('manage.dangerBody')}</p>
          <p className="muted small">{t('camp.depositWarning', { date: fmtTime(c.claimEnd) })}</p>
          <button
            className="btn btn-danger"
            disabled={!!busy}
            onClick={() => {
              if (!confirm(t('camp.closeConfirm'))) return;
              void act(t('camp.closing'), retire);
            }}
          >
            {t('camp.closeRefund')}
          </button>
        </div>
      )}

      {qrFor && (
        <div className="modal" onClick={() => setQrFor(null)}>
          <div className="card modal-card" onClick={(e) => e.stopPropagation()}>
            <Qr text={rows.find((r) => r.pubKey === qrFor)?.url ?? ''} size={240} />
            <p className="muted small">{t('camp.scan', { title: c.title })}</p>
            <div className="row gap-sm center">
              <Share url={rows.find((r) => r.pubKey === qrFor)?.url ?? ''} title={c.title} />
              <button className="btn btn-ghost" onClick={() => setQrFor(null)}>
                {t('camp.close')}
              </button>
            </div>
          </div>
        </div>
      )}
      <p className="muted small">
        <Link href="/#mine">{t('manage.back')}</Link>
      </p>
    </section>
  );
}

/** Gifts by amount: biggest gifts first (amounts still sealed here last), so the top prize is easy to find. */
function byAmount(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => (a.amount === b.amount ? a.n - b.n : a.amount === null ? 1 : b.amount === null ? -1 : a.amount > b.amount ? -1 : 1));
}

/** Gifts by amount: links per amount, and how many of them were claimed. */
function TierSummary({ rows, info }: { rows: Row[]; info: ReturnType<typeof useAssetInfo> }) {
  const { t } = useI18n();
  const live = rows.filter((r) => r.amount !== null && !r.chain?.revoked);
  const claimed = new Map<bigint, number>();
  for (const r of live) if (r.chain?.claimed) claimed.set(r.amount!, (claimed.get(r.amount!) ?? 0) + 1);
  return (
    <div className="row gap-sm tier-summary" aria-label={t('tiers.label')}>
      {groupAmounts(live.map((r) => r.amount!)).map((g) => (
        <span key={g.amount.toString()} className="badge tier-chip">
          <Amount value={g.amount} info={info} /> × {g.count}
          <small className="muted"> · {t('tiers.claimedOf', { n: claimed.get(g.amount) ?? 0 })}</small>
        </span>
      ))}
    </div>
  );
}

/** Gifts by amount: the plan editor, checked against the links and pot still open. */
function TierPlanField({
  rows,
  onChange,
  info,
  remaining,
  unallocated,
  unknown,
  fits,
}: {
  rows: TierRow[];
  onChange: (rows: TierRow[]) => void;
  info: ReturnType<typeof useAssetInfo>;
  remaining: number;
  unallocated: bigint;
  /** Links whose sealed amount this device does not know: the rest of the pot is unknown too. */
  unknown: number;
  fits: boolean;
}) {
  const { t, tx } = useI18n();
  if (unknown > 0) return <p className="small warn-text">{t('camp.err.recoverFirst')}</p>;
  return (
    <div className="tier-plan">
      <TierEditor rows={rows} onChange={onChange} info={info} presets={false} />
      <p className={fits ? 'muted small' : 'small warn-text'}>{tx('tiers.toMake', { n: remaining, amount: <Amount value={unallocated} info={info} /> })}</p>
    </div>
  );
}

function LinkStatus({ r, open, status, shared }: { r: Row; open: boolean; status: Campaign['status']; shared: boolean }) {
  const { t } = useI18n();
  if (r.pending) return <span className="pill pill-warn">{t('camp.pill.notRegistered')}</span>;
  if (r.chain?.revoked) return <span className="pill pill-void">{t('camp.pill.revoked')}</span>;
  if (r.chain?.claimed)
    return (
      <span className="pill pill-done" title={fmtTime(r.chain.claimedAt)}>
        {t('camp.pill.claimed', { addr: short(r.chain.recipient, 4) })}
      </span>
    );
  if (open) return <span className="pill">{shared ? t('camp.pill.live') : t('camp.pill.waiting')}</span>;
  return <span className="pill pill-void">{t('camp.pill.void', { status: t(`status.${status}`) })}</span>;
}

type Act = (label: string, fn: () => Promise<void>) => Promise<void>;

/** Pause, extend and top up (creator, open campaign); closing is in the danger zone. */
function CreatorControls({
  c,
  busy,
  act,
  cfg,
  openSlots,
  unallocated,
  onTiersAdded,
  perTx,
  onTarget,
  onProgress,
}: {
  c: Campaign;
  busy: boolean;
  act: Act;
  cfg: RealmConfig;
  /** Gifts not given a link yet (sealed mode: still to split off the pot). */
  openSlots: number;
  /** Sealed mode: the pot not yet split into links, null when this browser cannot tell. */
  unallocated: bigint | null;
  /** Gifts by amount: the gifts just added (typed with the token's decimals), for the links to make next. */
  onTiersAdded: (rows: TierRow[], decimals: number) => void;
  /** QR campaigns: gifts one transaction may add (lib/sharedSplit.ts). */
  perTx: number;
  /** QR campaigns in parts: the total the creator asked for, kept until reached (a stopped run is continued from it). */
  onTarget: (target: number) => void;
  onProgress: (p: TxProgressState) => void;
}) {
  const wallet = useWallet();
  const { t, tx } = useI18n();
  const info = useAssetInfo(c.asset);
  const tiers = isTiers(c);
  const [topOpen, setTopOpen] = useState(false);
  const [addClaims, setAddClaims] = useState('5');
  const [addPot, setAddPot] = useState('');
  const [addTiers, setAddTiers] = useState<TierRow[]>([{ amount: '', count: '1' }]);
  // Typed amounts need the token's decimals (null until known): no amount is read with a guess.
  const plan = tiers && info ? tierTotals(addTiers, info.decimals) : null;
  const n = tiers ? (plan?.ok ? plan.count : -1) : /^\d+$/.test(addClaims) ? Number(addClaims) : -1;
  let pot: bigint | null = null;
  try {
    pot = tiers ? (plan?.ok ? plan.pot : null) : c.mode === 'sealed' ? (info ? parseUnits(addPot || '0', info.decimals) : null) : BigInt(Math.max(0, n)) * c.amountPerClaim;
  } catch {
    pot = null;
  }
  const fees = n > 0 ? serviceFee(cfg, n, false) : 0n;
  const dep = pot !== null && n >= 0 ? topUpDeposit(c, pot, fees) : null;
  // Sealed mode keeps at least 1 unit per gift still to make, as on creation.
  const minPot = c.mode === 'sealed' && !tiers ? randomTopUpMinPot(c, n, openSlots, unallocated) : 0n;
  const potShort = minPot > 0n && (pot ?? 0n) < minPot;
  // Gifts by amount: links are made from one plan at a time, so the open ones come first.
  const tiersWait = tiers && openSlots > 0;
  // A token gift is pulled from the creator's balance (TransferFrom): checked before the wallet is asked.
  const balance = useAsync(
    async () => (topOpen && c.asset !== DENOM && wallet.address ? ((await coo.tokenInfo(c.asset, wallet.address))?.balance ?? null) : null),
    [topOpen, c.asset, wallet.address],
  );
  const tokenShort = !!dep && dep.token > 0n && balance.data != null && balance.data < dep.token;
  const valid = dep !== null && n >= 0 && (n > 0 || (pot ?? 0n) > 0n) && !potShort && !tiersWait && !tokenShort;
  // A QR campaign stores a claim slot per gift: more gifts than one transaction may pay storage for go in parts.
  const parts = c.mode === 'shared' && n > 0 && perTx > 0 ? splitGifts(n, perTx) : [n];
  /** TopUp (with its Approve for a token), gas sized by simulation; a QR top-up too big for one transaction, in parts. */
  const topUp = async () => {
    if (parts.length === 1) {
      await sendSized(wallet.signer!, rpc, cooCalls.topUp(config.realm, realmSpender(config.realm, cfg.address), c, n, pot!, fees), topUpGas(c, Math.max(0, n)));
      return;
    }
    onTarget(c.maxClaims + n);
    await topUpParts({
      signer: wallet.signer!,
      rpc,
      reader: coo,
      realm: config.realm,
      id: c.id,
      parts,
      onStep: (i, count, phase) => phase === 'preparing' && onProgress({ phase: 'send', done: i, total: count, words: t('topup.part', { i: i + 1, n: count }) }),
    });
  };

  return (
    <>
      <div className="row gap">
        <button
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => void act(t('camp.updating'), async () => void (await sendSized(wallet.signer!, rpc, [cooCalls.setPaused(config.realm, c.id, !c.paused)], CALL_GAS)))}
        >
          {c.paused ? t('camp.resume') : t('camp.pause')}
        </button>
        <ExtendControl c={c} busy={busy} act={act} />
        <button className="btn btn-ghost" disabled={busy} onClick={() => setTopOpen(!topOpen)}>
          {t('camp.addGifts')}
        </button>
      </div>
      {c.mode === 'shared' && <GatekeeperControl c={c} busy={busy} act={act} />}
      {topOpen && tiers && (
        <div className="topup">
          {tiersWait ? (
            <p className="muted small">{t('tiers.makeFirst', { n: openSlots })}</p>
          ) : !info ? (
            <p className="small warn-text">{t('token.unknown')}</p>
          ) : (
            <TierEditor rows={addTiers} onChange={setAddTiers} info={info} presets={false} />
          )}
          <div className="row gap">
            <span className="muted small">
              {dep && (
                <>
                  {t('camp.costs')} {dep.token > 0n && <><Amount value={dep.token} info={info} /> + </>}
                  <Gnot ugnot={dep.ugnot} />
                </>
              )}
            </span>
            {tokenShort && <span className="small warn-text">{t('create.p.balance', { symbol: info?.symbol ?? c.asset })}</span>}
            <button
              className="btn btn-primary btn-sm"
              disabled={busy || !valid}
              onClick={() =>
                void act(t('camp.adding'), async () => {
                  await topUp();
                  onTiersAdded(addTiers, info!.decimals);
                  setTopOpen(false);
                })
              }
            >
              {t('camp.addPay')}
            </button>
          </div>
        </div>
      )}
      {topOpen && !tiers && (
        <div className="row gap topup">
          <label className="inline">
            {tx(c.mode === 'shared' ? 'camp.addPeople' : 'camp.addLinks', {
              input: <input className="input input-sm" inputMode="numeric" value={addClaims} onChange={(e) => setAddClaims(e.target.value)} />,
            })}
          </label>
          {c.mode === 'sealed' && info && (
            <label className="inline">
              {tx('camp.addPot', {
                input: <AmountInput className="input input-sm" value={addPot} onChange={setAddPot} decimals={info.decimals} symbol={info.symbol} placeholder="0" allowEmpty hint={false} />,
                symbol: info.symbol,
              })}
            </label>
          )}
          {c.mode === 'sealed' && !info && <span className="small warn-text">{t('token.unknown')}</span>}
          {potShort && info && <span className="small warn-text">{t('camp.topUpMinPot', { amount: formatUnits(minPot, info.decimals), symbol: info.symbol })}</span>}
          <span className="muted small">
            {dep && (
              <>
                {t('camp.costs')} {dep.token > 0n && <><Amount value={dep.token} info={info} /> + </>}
                <Gnot ugnot={dep.ugnot} />
              </>
            )}
          </span>
          {tokenShort && <span className="small warn-text">{t('create.p.balance', { symbol: info?.symbol ?? c.asset })}</span>}
          {parts.length > 1 && <p className="small warn-text">{t('topup.split', { max: perTx, n, steps: parts.length })}</p>}
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || !valid}
            onClick={() =>
              void act(t('camp.adding'), async () => {
                await topUp();
                setTopOpen(false);
              })
            }
          >
            {parts.length > 1 ? t('topup.payN', { steps: parts.length }) : t('camp.addPay')}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Shared campaigns: warns when the gatekeeper lost its keeper role (claims
 * are then refused) and offers to hand the QR to this site's keeper.
 */
function GatekeeperControl({ c, busy, act }: { c: Campaign; busy: boolean; act: Act }) {
  const wallet = useWallet();
  const { t } = useI18n();
  const state = useAsync(
    async () => ({
      active: await coo.isKeeper(c.gatekeeper),
      site: await keeper.info().catch(() => null),
    }),
    [c.gatekeeper],
  );
  if (!state.data) return null;
  const { active, site } = state.data;
  const siteKeeper = site?.shared?.enabled && keeperMatches(site, config) ? site.keeper : '';
  const canSwitch = !!siteKeeper && siteKeeper !== c.gatekeeper;
  if (active && !canSwitch) return null;
  return (
    <>
      {!active && <Notice kind="warn">{t('camp.gatekeeperRevoked', { addr: short(c.gatekeeper) })}</Notice>}
      {canSwitch && (
        <div className="row gap topup">
          <span className="muted small">{t('camp.gatekeeperOther', { addr: short(c.gatekeeper) })}</span>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() =>
              void act(t('camp.updating'), async () => {
                await sendSized(wallet.signer!, rpc, [cooCalls.setGatekeeper(config.realm, c.id, siteKeeper)], CALL_GAS);
                state.reload();
              })
            }
          >
            {t('camp.useSiteKeeper')}
          </button>
        </div>
      )}
    </>
  );
}

function ExtendControl({ c, busy, act }: { c: Campaign; busy: boolean; act: Act }) {
  const wallet = useWallet();
  const { t } = useI18n();
  const [days, setDays] = useState('');
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button className="btn btn-ghost" disabled={busy} onClick={() => setOpen(true)}>
        {t('camp.extend')}
      </button>
    );
  const d = Number(days);
  return (
    <span className="row gap-sm">
      <input className="input input-sm" inputMode="numeric" placeholder={t('camp.days')} value={days} onChange={(e) => setDays(e.target.value)} aria-label={t('camp.extendAria')} />
      <button
        className="btn btn-primary btn-sm"
        disabled={busy || !(d >= 1 && d <= 365)}
        onClick={() =>
          void act(t('camp.extending'), async () => {
            const base = Math.max(c.claimEnd, (await coo.config()).now);
            await sendSized(wallet.signer!, rpc, [cooCalls.extend(config.realm, c.id, base + Math.round(d * 86400))], CALL_GAS);
            setOpen(false);
          })
        }
      >
        {t('camp.extendBy', { n: d >= 1 ? d : '…' })}
      </button>
    </span>
  );
}
