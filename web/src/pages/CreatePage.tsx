import { useMemo, useRef, useState, type ReactNode } from 'react';

import { AmountInput } from '../components/AmountInput';
import { FlowSteps } from '../components/FlowSteps';
import { Pigeon } from '../components/Pigeon';
import { TierEditor } from '../components/TierEditor';
import { Amount, Gnot, Notice, Spinner, Steps } from '../components/ui';
import { config } from '../config';
import { useAsync } from '../hooks';
import { keeperMatches, keeperServes, keeperServesAsset } from '../lib/keeper';
import { useI18n } from '../i18n/react';
import { GNOT, parseUnits, type AssetInfo } from '../lib/amount';
import { maxMessageBytes, messageBytes } from '../lib/card';
import { cooCalls, createDeposit, createGas, LINKS_PER_TX, MAX_LINKS_PER_CAMPAIGN, MAX_TITLE_LEN, parseTxNumber, realmSpender, serviceFee, storagePerLink, titleBytes, topUpDeposit, type Campaign, type CampaignMode } from '../lib/coo';
import { startSession } from '../lib/creatorSession';
import { describeError, isCardLenChanged } from '../lib/errors';
import { tierTotals, toStoredTiers, TIERS_OPTION, type TierRow } from '../lib/tiers';
import { keyNonce, keyNonceOption, newKeyNonce } from '../lib/linkKeys';
import { LinkStore } from '../lib/linkStore';
import { linkOrigin } from '../lib/siteOrigin';
import { navigate } from '../router';
import { planFlow, setStep, walletApprovals, withLive, type FlowStep } from '../lib/flowSteps';
import { depositBudget, maxGiftsPerMessage, missingGifts, splitGifts, topUpParts } from '../lib/sharedSplit';
import { txGasCap } from '../lib/simulate';
import { sendSized, type TxPhase } from '../lib/txGas';
import type { TxResult } from '../lib/signer';
import { coo, keeper, rpc } from '../services';
import { MessageField } from '../components/MessageField';
import { useWallet } from '../wallet/WalletContext';
import { WalletMenu } from '../wallet/WalletMenu';

const EXAMPLE_TOKEN = 'gno.land/r/demo/defi/foo20.FOO';

/** Kinds offered on the form. Lucky gifts and gifts by amount are both sealed-mode campaigns (lib/tiers). */
const MODES: FormMode[] = ['fixed', 'tiers', 'lucky', 'shared'];
type FormMode = Exclude<CampaignMode, 'sealed'> | 'tiers' | 'lucky';

/**
 * The campaign a CreateCampaign tx made, when the wallet does not return
 * its id: the creator's newest campaigns carrying this tx's key nonce. The
 * RPC node may trail the one the tx went to, so it retries for a few blocks.
 */
async function findCreated(creator: string, nonce: string): Promise<Campaign | null> {
  for (let i = 0; i < 6; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    try {
      const found = (await coo.campaignsByCreator(creator, 20)).find((c) => keyNonce(c.options) === nonce);
      if (found) return found;
    } catch {
      // a flaky read: try again
    }
  }
  return null;
}

/** yyyy-mm-dd (local) n days from now, for the date input. */
function dateInDays(n: number): string {
  const d = new Date(Date.now() + n * 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole days from now to the end of the given local date (yyyy-mm-dd). */
function daysUntil(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const end = new Date(y!, m! - 1, d!, 23, 59).getTime();
  return Math.max(1, Math.round((end - Date.now()) / 86400_000));
}

function tryUnits(s: string, decimals: number): bigint | null {
  try {
    return parseUnits(s, decimals);
  } catch {
    return null;
  }
}

export function CreatePage() {
  const wallet = useWallet();
  const { t, tx } = useI18n();
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<FormMode>('fixed');
  const [tiers, setTiers] = useState<TierRow[]>([
    { amount: '10', count: '1' },
    { amount: '5', count: '2' },
    { amount: '1', count: '7' },
  ]);
  const [assetKind, setAssetKind] = useState<'gnot' | 'token'>('gnot');
  const [tokenKey, setTokenKey] = useState('');
  const [amount, setAmount] = useState('1');
  const [count, setCount] = useState('10');
  const [message, setMessage] = useState('');
  const [days, setDays] = useState('30');
  const [pin, setPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // The steps' live state (lib/flowSteps.ts), the step running, and the campaign once it is on chain.
  const [live, setLive] = useState<Record<string, Partial<FlowStep>>>({});
  const running = useRef<string | null>(null);
  const [created, setCreated] = useState<{ id: string; have: number } | null>(null);

  const ctx = useAsync(async () => {
    if (!wallet.address) return null;
    const [allowed, cfg] = await Promise.all([coo.canCreate(wallet.address), coo.config()]);
    return { allowed, cfg };
  }, [wallet.address]);
  const keeperQ = useAsync(() => keeper.info().catch(() => null), []);
  const asset = assetKind === 'gnot' ? GNOT.asset : tokenKey.trim();
  const token = useAsync(
    async () => (assetKind === 'token' && asset && wallet.address ? coo.tokenInfo(asset, wallet.address) : null),
    [assetKind, asset, wallet.address],
  );
  // Only the info of the token now typed: a lookup of the previous one (still
  // shown while the new one loads, or after it failed) has other decimals.
  const tokenData = token.data && token.data.asset === asset && !token.loading && !token.error ? token.data : null;
  const info: AssetInfo | null = assetKind === 'gnot' ? GNOT : tokenData;

  const plan = mode === 'tiers' && info ? tierTotals(tiers, info.decimals) : null;
  const n = mode === 'tiers' ? (plan?.count ?? 0) : /^\d+$/.test(count) ? Number(count) : 0;
  const amountU = mode === 'tiers' ? (plan?.ok ? plan.amounts[0]! : null) : info ? tryUnits(amount, info.decimals) : null;
  const pot = mode === 'tiers' ? (plan?.ok ? plan.pot : null) : amountU === null ? null : mode === 'lucky' ? amountU : amountU * BigInt(n);
  const chainMode: CampaignMode = mode === 'tiers' || mode === 'lucky' ? 'sealed' : mode;
  const d = Number(days);
  const cfg = ctx.data?.cfg;
  const cardLen = cfg?.cardLen ?? 0;
  const fee = cfg && n > 0 ? serviceFee(cfg, n) : 0n;
  const deposit = pot !== null && n > 0 ? createDeposit({ asset, pot, serviceFee: fee }) : null;
  // Storage deposit for the links (or, shared, the claim slots): refunded to whoever claims or closes.
  const storage = useMemo(() => (n > 0 ? storagePerLink(cardLen) * BigInt(n) : 0n), [cardLen, n]);
  const site = linkOrigin(config.siteOrigin, location.origin);
  // A QR campaign stores a claim slot per gift; one transaction may lock only so much storage
  // deposit (lib/sharedSplit.ts), so a large one is created in parts.
  const budget = useAsync(async () => {
    const [b, cap] = await Promise.all([depositBudget(rpc), txGasCap(rpc)]);
    return { b, cap };
  }, []);
  const perTx = mode === 'shared' && budget.data ? maxGiftsPerMessage(cardLen, budget.data.b, budget.data.cap) : MAX_LINKS_PER_CAMPAIGN;
  const parts = n > 0 && perTx > 0 ? splitGifts(n, perTx) : [n];
  const links = mode === 'shared' ? 1 : n;
  const steps = withLive(planFlow({ created: false, parts, signed: false, links, linksPerTx: LINKS_PER_TX, shared: mode === 'shared' }), live);
  const approvals = walletApprovals(steps);
  // The site's keeper, if it serves this site's chain and realm (else it can neither deliver nor gate claims).
  const kp = keeperQ.data && keeperMatches(keeperQ.data, config) ? keeperQ.data : null;
  const keeperOther = !!keeperQ.data && !kp;
  const sharedOk = !!kp?.shared?.enabled;
  // The site keeper may relay only some tokens, and only campaigns whose message
  // cards repay its gas: other claims are made with the recipient's own wallet.
  const assetRelayed = !kp || keeperServesAsset(kp, asset);
  const served = !kp || !cfg || keeperServes(kp, { cardLen, asset });

  const problems: string[] = [];
  if (!title.trim()) problems.push(t('create.p.title'));
  if (titleBytes(title.trim()) > MAX_TITLE_LEN) problems.push(t('create.p.titleLong', { max: MAX_TITLE_LEN }));
  if (assetKind === 'token' && !info) problems.push(token.loading ? t('create.p.tokenLookup') : token.error ? t('create.p.tokenError', { error: token.error }) : t('create.p.token'));
  if (mode === 'tiers') {
    if (plan && !plan.ok) {
      problems.push(
        plan.problem === 'count'
          ? t('tiers.badCount', { n: plan.row + 1 })
          : plan.problem === 'tooMany'
            ? t('create.p.count', { max: MAX_LINKS_PER_CAMPAIGN })
            : t('create.p.tiers'),
      );
    }
  } else if (amountU === null || amountU <= 0n) problems.push(mode === 'lucky' ? t('create.p.pot') : t('create.p.gift'));
  if (n < 1 || n > MAX_LINKS_PER_CAMPAIGN) problems.push(t('create.p.count', { max: MAX_LINKS_PER_CAMPAIGN }));
  if (mode === 'lucky' && pot !== null && pot < BigInt(n)) problems.push(t('create.p.potMin'));
  if (cardLen > 0 && messageBytes(message) > maxMessageBytes(cardLen)) problems.push(t('msg.tooLong', { max: maxMessageBytes(cardLen) }));
  if (!(d >= 1 && d <= 366)) problems.push(t('create.p.days'));
  if (mode === 'shared' && keeperOther) problems.push(t('create.p.keeperOther'));
  else if (mode === 'shared' && !sharedOk) problems.push(t('create.p.shared'));
  else if (mode === 'shared' && !assetRelayed) problems.push(t('create.p.sharedAsset'));
  else if (mode === 'shared' && !served) problems.push(t('create.p.sharedCards', { cardLen, min: kp!.minCardLen }));
  if (!site.canonical) problems.push(t('site.wrongOrigin', { site: site.origin }));
  if (info && !info.native && tokenData && pot !== null && tokenData.balance < pot) problems.push(t('create.p.balance', { symbol: info.symbol }));
  if (mode === 'shared' && perTx === 0) problems.push(t('flow.tooBig'));

  /** Follows one step: its phases while it runs, done with its transaction. */
  const report = (id: string, state: FlowStep['state'], extra: Partial<FlowStep> = {}) => {
    if (state !== 'done' && state !== 'failed') running.current = id;
    setLive((l) => setStep(l, id, state, extra));
  };
  const phases = (id: string) => (phase: TxPhase, sent?: TxResult) => report(id, phase, sent ? { txHash: sent.hash } : {});

  /** What a step costs, as the form quotes it. */
  const stepCost = (step: FlowStep): ReactNode => {
    if (!cfg || !info || amountU === null) return null;
    const amountOf = (d: { ugnot: bigint; token: bigint }) => (
      <>
        {d.token > 0n && (
          <>
            <Amount value={d.token} info={info} /> +{' '}
          </>
        )}
        <Gnot ugnot={d.ugnot} />
      </>
    );
    if (step.kind === 'create' && deposit) {
      if (parts.length === 1) return <p className="small">{tx('flow.cost', { amount: amountOf(deposit) })}</p>;
      const first = parts[0]!;
      return <p className="small">{tx('flow.cost', { amount: amountOf(createDeposit({ asset, pot: amountU * BigInt(first), serviceFee: serviceFee(cfg, first) })) })}</p>;
    }
    if (step.kind === 'topUp' && step.gifts) {
      return <p className="small">{tx('flow.cost', { amount: amountOf(topUpDeposit({ asset }, amountU * BigInt(step.gifts), serviceFee(cfg, step.gifts, false))) })}</p>;
    }
    if (step.kind === 'register' && step.links && cardLen > 0) {
      const count = step.links.to - step.links.from + 1;
      return <p className="muted small">{tx('flow.deposit', { amount: <Gnot ugnot={storagePerLink(cardLen) * BigInt(count)} /> })}</p>;
    }
    return null;
  };

  /**
   * Runs the steps this page owns: create the campaign (with its first part
   * of gifts), then add the other parts. Each step says what Adena is about
   * to ask before it asks. The links (signature, registration) follow on the
   * campaign's manage page, which shows the same list and continues it. A
   * step that fails stops the run where it is: run again to continue.
   */
  const submit = async () => {
    if (!wallet.signer || !wallet.address || !ctx.data || amountU === null || pot === null) return;
    if (!created && problems.length > 0) return;
    setErr('');
    setBusy(true);
    const store = new LinkStore(config.chainId, config.realm);
    let id = created?.id ?? null;
    try {
      if (!id) {
        // The account that signs now (the one shown may have just been switched in Adena).
        const me = await wallet.signer.getAddress();
        const now = (await coo.config()).now;
        // A fresh key nonce: this campaign's links get a signature of their own.
        const nonce = newKeyNonce();
        const first = parts[0]!;
        const params = {
          title: title.trim(),
          asset,
          mode: chainMode,
          // A QR campaign in parts starts with its first part's gifts and pot.
          pot: parts.length > 1 ? amountU * BigInt(first) : pot,
          maxClaims: first,
          claimEnd: now + Math.round(d * 86400),
          gatekeeper: mode === 'shared' ? kp!.keeper : '',
          options: [...(pin ? ['pin'] : []), ...(mode === 'tiers' ? [TIERS_OPTION] : []), keyNonceOption(nonce)].join(','),
          serviceFee: serviceFee(ctx.data.cfg, first),
          // The card size the deposit and message limit above were computed with: the realm refuses another.
          cardLen: ctx.data.cfg.cardLen,
        };
        const calls = cooCalls.createCampaign(config.realm, realmSpender(config.realm, ctx.data.cfg.address), params);
        // Simulated with the deposit attached (and the Approve first, for a token), so the gas fits what it stores.
        const sent = await sendSized(wallet.signer, rpc, calls, createGas(params), phases('create'));
        id = parseTxNumber(sent.data);
        if (!id) id = (await findCreated(me, nonce))?.id ?? null;
        if (!id) throw new Error(t('create.err.noId'));
        report('create', 'done', { txHash: sent.hash });
        store.saveMessage(id, message);
        // Gifts by amount: the manage page makes the links from this plan.
        if (mode === 'tiers') store.saveTiers(id, toStoredTiers(tiers, info!.decimals));
        // A campaign in parts: the total asked for, until it is reached (the manage page continues from it).
        if (parts.length > 1) store.saveGiftsTarget(id, n);
        // The wallet has just signed for this account: its manage page opens without a sign-in.
        startSession(config.chainId, config.realm, me, 'create');
        setCreated({ id, have: first });
      }
      // The other parts: what the chain says is still missing.
      const now = await coo.campaign(id);
      const rest = now ? splitGifts(missingGifts(n, now.maxClaims), perTx) : [];
      const ids = steps.filter((x) => x.kind === 'topUp' && x.state !== 'done').map((x) => x.id);
      await topUpParts({
        signer: wallet.signer,
        rpc,
        reader: coo,
        realm: config.realm,
        id,
        parts: rest,
        onStep: (i, _n, phase, sent) => {
          const sid = ids[i] ?? `topUp-${i}`;
          if (phase === 'done') report(sid, 'done', sent ? { txHash: sent.hash } : {});
          else phases(sid)(phase, sent);
        },
      });
      for (const sid of ids.slice(rest.length)) report(sid, 'done');
      store.saveGiftsTarget(id, null);
      // The links: signature and registration, on the manage page (it continues the same steps).
      navigate(`/campaigns/${id}/manage?generate=${mode === 'shared' ? 1 : n}`);
    } catch (e) {
      const message = describeError(e);
      if (running.current) report(running.current, 'failed', { error: message });
      setErr(message);
      // The realm's card size changed: read it again, so the form quotes the new deposit and message limit.
      if (isCardLenChanged(e)) ctx.reload();
      if (id) {
        const now = await coo.campaign(id).catch(() => null);
        if (now) setCreated({ id, have: now.maxClaims });
      }
    } finally {
      setBusy(false);
    }
  };

  // On chain with fewer gifts than asked (a part was refused or failed): say so, and continue from there.
  if (created && missingGifts(n, created.have) > 0) {
    return (
      <section className="narrow">
        <h1>{t('create.title')}</h1>
        <div className="card">
          <Notice kind="warn">{t('flow.partial', { id: created.id, have: created.have, target: n })}</Notice>
          {err && <Notice kind="error">{err}</Notice>}
          <FlowSteps steps={steps} site={site.origin} perTx={perTx} cost={stepCost} />
          <div className="row gap-sm">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
              {busy ? t('create.waiting') : t('flow.continue', { n: approvals })}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => navigate(`/campaigns/${created.id}/manage`)}>
              {t('flow.open')}
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!wallet.address) {
    return (
      <section className="narrow">
        <h1>{t('create.title')}</h1>
        <p className="muted">{t('create.connect')}</p>
        <WalletMenu />
      </section>
    );
  }

  return (
    <section className="narrow">
      <h1>{t('create.title')}</h1>
      <Steps labels={[t('setup.step1'), mode === 'shared' ? t('setup.step2Shared') : t('setup.step2'), t('setup.step3')]} current={0} />
      <p className="muted">{t('create.lead')}</p>
      {ctx.loading ? (
        <Spinner />
      ) : ctx.data && !ctx.data.allowed ? (
        <Notice kind="warn">{t('create.notAllowed')}</Notice>
      ) : null}

      <form
        className="card form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="fieldset-plain" disabled={busy}>
        <label>
          {t('create.f.title')} <small className="muted">{t('create.f.titleHint', { max: MAX_TITLE_LEN })}</small>
          <input className="input" maxLength={MAX_TITLE_LEN} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('create.f.titlePlaceholder')} />
          <small className={titleBytes(title.trim()) > MAX_TITLE_LEN ? 'field-error' : 'muted'}>{t('create.f.titleCounter', { used: titleBytes(title.trim()), max: MAX_TITLE_LEN })}</small>
        </label>

        <fieldset className="choices">
          <legend>{t('create.f.kind')}</legend>
          {MODES.map((m) => (
            <label key={m} className={`choice ${mode === m ? 'choice-on' : ''}`}>
              <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} />
              <strong>{t(`create.mode.${m}.title`)}</strong>
              <small className="muted">{t(`create.mode.${m}.help`)}</small>
            </label>
          ))}
        </fieldset>

        <div className={`fields ${assetKind === 'token' ? 'with-token' : ''}`}>
          <label>
            {t('create.f.gift')}
            <select
              className="input"
              value={assetKind}
              onChange={(e) => setAssetKind(e.target.value as 'gnot' | 'token')}
            >
              <option value="gnot">GNOT</option>
              <option value="token">{t('create.f.token')}</option>
            </select>
          </label>
          {assetKind === 'token' && (
            <label>
              {t('create.f.tokenLabel')}
              <input className="input mono" value={tokenKey} onChange={(e) => setTokenKey(e.target.value)} placeholder={EXAMPLE_TOKEN} spellCheck={false} />
              <small className="muted">{t('create.f.tokenHint')}</small>
              {tokenData && (
                <small className="muted">
                  {tx('create.f.youHold', { name: tokenData.name, amount: <Amount value={tokenData.balance} info={tokenData} /> })}
                </small>
              )}
            </label>
          )}
          {mode !== 'tiers' && (
            <>
              <label>
                {t(mode === 'lucky' ? 'create.f.pot' : 'create.f.perPerson', { symbol: info?.symbol ?? t('create.f.units') })}
                <AmountInput value={amount} onChange={setAmount} decimals={info?.decimals ?? null} symbol={info?.symbol ?? t('create.f.units')} />
              </label>
              <label>
                {mode === 'shared' ? t('create.f.people') : t('create.f.links')}
                <input className="input" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
              </label>
            </>
          )}
        </div>
        {mode === 'tiers' && (
          <fieldset className="tiers-field">
            <legend>{t('tiers.label')}</legend>
            <TierEditor rows={tiers} onChange={setTiers} info={info} />
          </fieldset>
        )}

        <div className="deadline">
          <label htmlFor="claim-until">{t('create.f.until')}</label>
          <div className="row gap-sm deadline-row">
            <input
              id="claim-until"
              className="input"
              type="date"
              min={dateInDays(1)}
              max={dateInDays(366)}
              value={dateInDays(Number(days) || 0)}
              onChange={(e) => setDays(e.target.value ? String(daysUntil(e.target.value)) : '')}
            />
            <span className="row gap-sm chips">
              {[7, 30, 90].map((n) => (
                <button key={n} type="button" className={`chip ${days === String(n) ? 'chip-on' : ''}`} onClick={() => setDays(String(n))}>
                  {t('create.f.inDays', { n })}
                </button>
              ))}
            </span>
          </div>
        </div>

        {cardLen > 0 && <MessageField value={message} onChange={setMessage} cardLen={cardLen} hint={t('msg.hint')} />}

        <figure className="claim-preview" aria-label={t('create.preview')}>
          <figcaption className="muted small">{t('create.preview')}</figcaption>
          <div className="claim-preview-card">
            <Pigeon size={56} mood={pin ? 'sealed' : 'normal'} />
            <p className="eyebrow">{mode === 'lucky' ? t('claim.broughtLucky') : t('claim.broughtGift')}</p>
            <p className="gift-amount preview-amount">
              {mode === 'lucky' ? '?' : amountU !== null && info ? <Amount value={amountU} info={info} /> : '—'}
            </p>
            {mode === 'tiers' && <p className="muted small">{t('tiers.previewNote')}</p>}
            <p className="gift-title">“{title.trim() || t('create.f.titlePlaceholder')}”</p>
            {message.trim() && (
              <div className="message-card">
                <p className="eyebrow">{t('claim.messageTitle')}</p>
                <p>{message}</p>
              </div>
            )}
          </div>
        </figure>

        <label className="check">
          <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />
          <span>
            {t('create.f.pin')} <small className="muted">{t('create.f.pinHint')}</small>
          </span>
        </label>
        </fieldset>

        {mode !== 'shared' && (keeperOther || !assetRelayed || !served) && (
          <Notice kind="warn">{keeperOther ? t('create.keeperOtherSelfClaim') : !assetRelayed ? t('create.assetSelfClaim') : t('create.cardsSelfClaim')}</Notice>
        )}
        {mode === 'shared' && sharedOk && assetRelayed && served && (
          <Notice kind="info">
            {tx('create.sharedInfo', { keeper: <code>{kp!.keeper.slice(0, 10)}…</code> })}
          </Notice>
        )}
        <div className="summary">
          <span>{t('create.youDeposit')}</span>
          <strong>
            {deposit && info ? (
              <>
                {deposit.token > 0n && (
                  <>
                    <Amount value={deposit.token} info={info} /> +{' '}
                  </>
                )}
                <Gnot ugnot={deposit.ugnot} />
              </>
            ) : (
              '—'
            )}
          </strong>
          {deposit && info && pot !== null && (
            <small className="muted">
              {mode === 'tiers'
                ? tx('create.sum.tiers', { n, amount: <Amount value={pot} info={info} /> })
                : mode === 'lucky'
                ? tx('create.sum.pot', { amount: <Amount value={pot} info={info} /> })
                : tx('create.sum.each', { n, amount: <Amount value={amountU!} info={info} /> })}
              {fee > 0n && tx('create.sum.serviceFee', { fee: <Gnot ugnot={fee} /> })}.
              {!info.native && t('create.sum.approve')}
              {cardLen > 0 && tx('create.sum.storage', { storage: <Gnot ugnot={storage} /> })}
              {t('create.sum.later')}
            </small>
          )}
        </div>
        {mode === 'shared' && parts.length > 1 && <Notice kind="info">{t('flow.split', { max: perTx, steps: parts.length })}</Notice>}
        {n > 0 && <FlowSteps steps={steps} site={site.origin} perTx={perTx} cost={stepCost} />}
        {problems.length > 0 && <p className="muted small">{problems[0]}</p>}
        {err && <Notice kind="error">{err}</Notice>}
        <button className="btn btn-primary btn-lg" disabled={busy || problems.length > 0 || ctx.data?.allowed === false}>
          {busy ? t('create.waiting') : t('flow.start', { n: approvals })}
        </button>
      </form>
    </section>
  );
}
