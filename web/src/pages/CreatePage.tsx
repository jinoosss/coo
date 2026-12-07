import { useRef, useState, type ReactNode } from 'react';

import { AmountInput } from '../components/AmountInput';
import { FlowSteps } from '../components/FlowSteps';
import { Pigeon } from '../components/Pigeon';
import { RelayNotice } from '../components/RelayNotice';
import { TierEditor } from '../components/TierEditor';
import { Amount, Gnot, Notice, Spinner, Steps } from '../components/ui';
import { config } from '../config';
import { useAsync, useRelayStatus } from '../hooks';
import { keeperMatches, keeperServes, keeperServesAsset, minClaimFee } from '../lib/keeper';
import { useI18n } from '../i18n/react';
import { GNOT, parseUnits, type AssetInfo } from '../lib/amount';
import { MAX_CARD_LEN, maxMessageBytes, messageBytes, MIN_CARD_LEN, validCardLen } from '../lib/card';
import { cooCalls, createCost, createGas, formatGnot, linksPerTx, MAX_LINKS_PER_CAMPAIGN, MAX_TITLE_LEN, realmSpender, serviceFee, titleBytes, type CampaignMode } from '../lib/coo';
import { canStart, settleCreate, type CreateOutcome } from '../lib/createOutcome';
import { startSession } from '../lib/creatorSession';
import { describeError, isCardLenChanged, isClaimFeeChanged } from '../lib/errors';
import { tierTotals, toStoredTiers, TIERS_OPTION, type TierRow } from '../lib/tiers';
import { keyNonce, keyNonceOption, newKeyNonce } from '../lib/linkKeys';
import { LinkStore } from '../lib/linkStore';
import { linkOrigin } from '../lib/siteOrigin';
import { Link, navigate } from '../router';
import { planFlow, setStep, walletApprovals, withLive, type FlowStep } from '../lib/flowSteps';
import { DEFAULT_TX_GAS_CAP, txGasCap } from '../lib/simulate';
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
 * The id of the campaign a CreateCampaign tx made, when the wallet does not
 * return it: the creator's newest campaign carrying this tx's key nonce.
 */
async function createdByNonce(creator: string, nonce: string): Promise<string | null> {
  return (await coo.campaignsByCreator(creator, 20)).find((c) => keyNonce(c.options) === nonce)?.id ?? null;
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
  // Set once a CreateCampaign was sent (or may have been): this form never sends another.
  const [outcome, setOutcome] = useState<CreateOutcome | null>(null);
  const locked = !canStart(outcome);
  // The steps' live state (lib/flowSteps.ts) and the step running.
  const [live, setLive] = useState<Record<string, Partial<FlowStep>>>({});
  const running = useRef<string | null>(null);

  const ctx = useAsync(async () => {
    if (!wallet.address) return null;
    const [allowed, cfg] = await Promise.all([coo.canCreate(wallet.address), coo.config()]);
    return { allowed, cfg };
  }, [wallet.address]);
  const keeperQ = useAsync(() => keeper.info().catch(() => null), []);
  // The per-transaction gas cap: the steps plan as many registrations as the links need at it.
  const gasCap = useAsync(() => txGasCap(rpc), []);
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
  // The claim fee of every gift, paid to the keeper that delivers it; Close refunds the unused ones.
  const claimFee = cfg?.claimFee ?? 0n;
  const links = mode === 'shared' ? 1 : n;
  // What creating costs: the gifts, the service fee, the claim fees, the fee per link, the total
  // CreateCampaign takes, and the estimated cost of registering the links after it.
  const cost = cfg && pot !== null && n > 0 ? createCost(cfg, { asset, pot, maxClaims: n, links }) : null;
  const site = linkOrigin(config.siteOrigin, location.origin);
  const steps = withLive(planFlow({ created: false, gifts: n, signed: false, links, linksPerTx: linksPerTx(cardLen, gasCap.data ?? DEFAULT_TX_GAS_CAP), shared: mode === 'shared' }), live);
  const approvals = walletApprovals(steps);
  // The site's keeper, if it serves this site's chain and realm (else it can neither deliver nor gate claims).
  const kp = keeperQ.data && keeperMatches(keeperQ.data, config) ? keeperQ.data : null;
  const keeperOther = !!keeperQ.data && !kp;
  const sharedOk = !!kp?.shared?.enabled;
  // The site keeper may relay only some tokens, and only campaigns whose claim
  // fee is what it asks at least: other claims are made with the recipient's own wallet.
  const assetRelayed = !kp || keeperServesAsset(kp, asset);
  const served = !kp || !cfg || keeperServes(kp, { claimFee, asset });
  // A shared QR's gatekeeper must be relaying: checked while the form is on a shared QR (lib/relay.ts).
  // Only a keeper without the keeper role blocks creating (the realm refuses it as gatekeeper);
  // a keeper paused for gas, funds or by its operator gets a warning.
  const relay = useRelayStatus(mode === 'shared' && kp ? kp.keeper : null, kp?.relay, mode === 'shared');
  const noKeeperRole = relay.view?.ready === false && relay.view.reason === 'no_keeper_role';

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
  // A card size the realm no longer accepts (too short to hold a message): its links could not be registered.
  if (cfg && !validCardLen(cardLen)) problems.push(t('create.p.cardLen', { len: cardLen, min: MIN_CARD_LEN, max: MAX_CARD_LEN }));
  if (cardLen > 0 && messageBytes(message) > maxMessageBytes(cardLen)) problems.push(t('msg.tooLong', { max: maxMessageBytes(cardLen) }));
  if (!(d >= 1 && d <= 366)) problems.push(t('create.p.days'));
  if (mode === 'shared' && keeperOther) problems.push(t('create.p.keeperOther'));
  else if (mode === 'shared' && !sharedOk) problems.push(t('create.p.shared'));
  else if (mode === 'shared' && !assetRelayed) problems.push(t('create.p.sharedAsset'));
  else if (mode === 'shared' && !served) problems.push(t('create.p.sharedFee', { fee: `${formatGnot(claimFee)} GNOT`, min: `${formatGnot(minClaimFee(kp!))} GNOT` }));
  else if (mode === 'shared' && noKeeperRole) problems.push(t('create.p.sharedNoRole'));
  if (!site.canonical) problems.push(t('site.wrongOrigin', { site: site.origin }));
  if (info && !info.native && tokenData && pot !== null && tokenData.balance < pot) problems.push(t('create.p.balance', { symbol: info.symbol }));

  /** Follows one step: its phases while it runs, done with its transaction. */
  const report = (id: string, state: FlowStep['state'], extra: Partial<FlowStep> = {}) => {
    if (state !== 'done' && state !== 'failed') running.current = id;
    setLive((l) => setStep(l, id, state, extra));
  };
  const phases = (id: string) => (phase: TxPhase, sent?: TxResult) => report(id, phase, sent ? { txHash: sent.hash } : {});

  /** The total cost: GNOT gifts and fees in one figure; a token's gifts apart from the GNOT fees (never mixed units). */
  const totalOf = (d: { ugnot: bigint; token: bigint }): ReactNode =>
    info && d.token > 0n ? (
      <>
        <Amount value={d.token} info={info} /> + <Gnot ugnot={d.ugnot} />
      </>
    ) : (
      <Gnot ugnot={d.ugnot} />
    );

  /** What a step costs, as the form quotes it: only the step that takes the gifts and fees. */
  const stepCost = (step: FlowStep): ReactNode =>
    step.kind === 'create' && cost && info ? <p className="small">{tx('flow.cost', { amount: totalOf(cost.total) })}</p> : null;

  /**
   * Runs the step this page owns: create the campaign. The step says what
   * Adena is about to ask before it asks. The links (signature,
   * registration) follow on the campaign's manage page, which shows the same
   * list and continues it. A step that fails stops the run where it is: run
   * again to continue.
   */
  const submit = async () => {
    if (locked || !wallet.signer || !wallet.address || !ctx.data || amountU === null || pot === null || problems.length > 0) return;
    setErr('');
    setBusy(true);
    const store = new LinkStore(config.chainId, config.realm);
    try {
      // The account that signs now (the one shown may have just been switched in Adena).
      const me = await wallet.signer.getAddress();
      const now = (await coo.config()).now;
      // A fresh key nonce: this campaign's links get a signature of their own.
      const nonce = newKeyNonce();
      const params = {
        title: title.trim(),
        asset,
        mode: chainMode,
        pot,
        maxClaims: n,
        claimEnd: now + Math.round(d * 86400),
        gatekeeper: mode === 'shared' ? kp!.keeper : '',
        options: [...(pin ? ['pin'] : []), ...(mode === 'tiers' ? [TIERS_OPTION] : []), keyNonceOption(nonce)].join(','),
        serviceFee: serviceFee(ctx.data.cfg, n),
        // The card size the deposit and message limit above were computed with: the realm refuses another.
        cardLen: ctx.data.cfg.cardLen,
        // The claim fee quoted above, deposited for every gift: the realm refuses another.
        claimFee: ctx.data.cfg.claimFee,
      };
      const calls = cooCalls.createCampaign(config.realm, realmSpender(config.realm, ctx.data.cfg.address), params);
      // Simulated with the deposit attached (and the Approve first, for a token), so the gas fits what it stores.
      let sent: TxResult | null = null;
      let error: unknown;
      try {
        sent = await sendSized(wallet.signer, rpc, calls, createGas(params), phases('create'));
      } catch (e) {
        error = e;
      }
      // A transaction with a hash, or one the wallet may have broadcast, locks this form:
      // the campaign is found by its id or its key nonce, and never created a second time.
      const settled = await settleCreate({ sent, error, find: () => createdByNonce(me, nonce) });
      if (settled.kind === 'open') throw error;
      setOutcome(settled);
      if (settled.kind === 'unknown') {
        report('create', 'failed', { error: t('create.lost'), ...(settled.hash ? { txHash: settled.hash } : {}) });
        // A transaction the wallet signed for this account: "Your campaigns" opens without a sign-in.
        if (settled.hash) startSession(config.chainId, config.realm, me, 'create');
        return;
      }
      const id = settled.id;
      report('create', 'done', settled.hash ? { txHash: settled.hash } : {});
      store.saveMessage(id, message);
      // Gifts by amount: the manage page makes the links from this plan.
      if (mode === 'tiers') store.saveTiers(id, toStoredTiers(tiers, info!.decimals));
      // The wallet has just signed for this account: its manage page opens without a sign-in.
      startSession(config.chainId, config.realm, me, 'create');
      // The links: signature and registration, on the manage page (it continues the same steps).
      navigate(`/campaigns/${id}/manage?generate=${links}`);
    } catch (e) {
      const message = describeError(e);
      if (running.current) report(running.current, 'failed', { error: message });
      setErr(message);
      // The realm's card size or claim fee changed: read them again, so the form quotes the new deposit.
      if (isCardLenChanged(e) || isClaimFeeChanged(e)) ctx.reload();
    } finally {
      setBusy(false);
    }
  };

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
        <fieldset className="fieldset-plain" disabled={busy || locked}>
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
          <Notice kind="warn">{keeperOther ? t('create.keeperOtherSelfClaim') : !assetRelayed ? t('create.assetSelfClaim') : t('create.feeSelfClaim')}</Notice>
        )}
        {mode === 'shared' && sharedOk && assetRelayed && served && <RelayNotice view={relay.view} context="create" />}
        {mode === 'shared' && sharedOk && assetRelayed && served && (
          <Notice kind="info">
            {tx('create.sharedInfo', { keeper: <code>{kp!.keeper.slice(0, 10)}…</code> })}
            {cfg && cfg.sharedClaimsPerHour > 0 && <> {t('create.sharedHourly', { n: cfg.sharedClaimsPerHour })}</>}
          </Notice>
        )}
        <div className="summary cost-summary">
          <dl className="cost-list">
            <div className="cost-total">
              <dt>{t('create.cost.total')}</dt>
              <dd>{cost && info ? (cost.linkRegistration > 0n ? <>≈ {totalOf(cost.estimate)}</> : totalOf(cost.total)) : '—'}</dd>
            </div>
            {cost && info && (
              <>
                <div>
                  <dt>{t('create.cost.gifts')}</dt>
                  <dd>
                    {mode === 'tiers'
                      ? tx('create.sum.tiers', { n, amount: <Amount value={cost.gifts} info={info} /> })
                      : mode === 'lucky'
                        ? <Amount value={cost.gifts} info={info} />
                        : tx('create.cost.giftsEach', { n, amount: <Amount value={amountU!} info={info} />, total: <Amount value={cost.gifts} info={info} /> })}
                  </dd>
                </div>
                {cost.serviceFee > 0n && (
                  <div>
                    <dt>{t('create.cost.serviceFee')}</dt>
                    <dd>
                      <Gnot ugnot={cost.serviceFee} />
                    </dd>
                  </div>
                )}
                {cost.claimFees > 0n && (
                  <div>
                    <dt>{t('create.cost.claimFees')}</dt>
                    <dd>
                      <Gnot ugnot={cost.claimFees} />
                    </dd>
                  </div>
                )}
                {cost.linkRegistration > 0n && (
                  <div>
                    <dt>{t('create.cost.links')}</dt>
                    <dd>
                      ≈ <Gnot ugnot={cost.linkRegistration} />
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{mode === 'shared' ? t('create.cost.feePerClaim') : t('create.cost.feePerLink')}</dt>
                  <dd>
                    <Gnot ugnot={cost.feePerLink} />
                  </dd>
                </div>
              </>
            )}
          </dl>
          {cost && cost.claimFees > 0n && <small className="muted">{t('create.cost.note')}</small>}
        </div>
        {n > 0 && <FlowSteps steps={steps} site={site.origin} cost={stepCost} />}
        {problems.length > 0 && <p className="muted small">{problems[0]}</p>}
        {err && <Notice kind="error">{err}</Notice>}
        {outcome?.kind === 'unknown' ? (
          <Notice kind="warn">
            <p>{t('create.lost')}</p>
            <Link href="/#mine" className="btn btn-primary">
              {t('create.lostOpen')}
            </Link>
          </Notice>
        ) : (
          <button className="btn btn-primary btn-lg" disabled={busy || locked || problems.length > 0 || ctx.data?.allowed === false}>
            {busy ? t('create.waiting') : t('flow.start', { n: approvals })}
          </button>
        )}
      </form>
    </section>
  );
}
