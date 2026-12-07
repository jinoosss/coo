import { useEffect, useRef, useState } from 'react';

import { useRecentCampaigns } from '../recentCampaigns';
import { CampaignCard, CardSkeletons, isOpen, SOON_S } from '../components/CampaignCard';
import { SignInCard } from '../components/CreatorGate';
import { Pigeon } from '../components/Pigeon';
import { Notice, short } from '../components/ui';
import { activeLinks, type Campaign } from '../lib/coo';
import { useAsync } from '../hooks';
import { describeError } from '../lib/errors';
import { useI18n } from '../i18n/react';
import { Link } from '../router';
import { coo } from '../services';
import { useCreatorSession } from '../wallet/useCreatorSession';
import { useWallet } from '../wallet/WalletContext';

/** Campaigns per page of "your campaigns". */
const PAGE = 24;

/**
 * A newest-first campaign list fetched page by page: fetchPage(beforeId)
 * returns the campaigns below beforeId ("0": from the newest).
 */
function usePagedCampaigns(fetchPage: ((beforeId: string) => Promise<Campaign[]>) | null, pageSize: number, deps: unknown[]) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const first = useAsync(async () => (fetchPage ? fetchPage('0') : null), deps);
  // Older pages, fetched below the last id shown.
  const [older, setOlder] = useState<Campaign[]>([]);
  const [done, setDone] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  useEffect(() => {
    setOlder([]);
    setDone(false);
    setMoreError('');
  }, [first.data]);
  const shown = first.data ? [...first.data, ...older] : undefined;
  const hasMore = !!first.data && first.data.length === pageSize && !done;

  async function loadMore() {
    const last = shown?.[shown.length - 1];
    if (!fetchPage || !last) return;
    setLoadingMore(true);
    setMoreError('');
    try {
      const page = await fetchPage(last.id);
      setOlder((o) => [...o, ...page]);
      if (page.length < pageSize) setDone(true);
    } catch (e) {
      setMoreError(describeError(e));
    } finally {
      setLoadingMore(false);
    }
  }
  return { first, shown, hasMore, loadingMore, moreError, loadMore };
}

export function HomePage() {
  const { t } = useI18n();

  return (
    <>
      <section className="hero">
        <div>
          <h1>
            {t('home.title1')}
            <br />
            {t('home.title2')}
          </h1>
          <p className="lead">
            {t('home.lead')}
          </p>
          <div className="row gap">
            <Link href="/new" className="btn btn-primary btn-lg">
              {t('home.cta')}
            </Link>
          </div>
        </div>
        <Pigeon size={220} />
      </section>

      <section className="steps">
        <div className="step">
          <b>1</b>
          <h3>{t('home.step1.title')}</h3>
          <p>{t('home.step1.body')}</p>
        </div>
        <div className="step">
          <b>2</b>
          <h3>{t('home.step2.title')}</h3>
          <p>{t('home.step2.body')}</p>
        </div>
        <div className="step">
          <b>3</b>
          <h3>{t('home.step3.title')}</h3>
          <p>{t('home.step3.body')}</p>
        </div>
      </section>

      <MyCampaigns />

      <RecentCampaigns />
    </>
  );
}

/** The newest few campaigns, open or not, with the way to every campaign. */
function RecentCampaigns() {
  const { t } = useI18n();
  const recent = useRecentCampaigns();
  return (
    <section>
      <div className="section-head">
        <h2>{t('home.recent')}</h2>
        <Link href="/campaigns" className="btn btn-ghost btn-sm">
          {t('home.allCampaigns')} →
        </Link>
      </div>
      {recent.error && <Notice kind="error">{recent.error}</Notice>}
      {recent.data && recent.data.length === 0 && <p className="muted">{t('home.recentEmpty')}</p>}
      <div className="cards" aria-busy={recent.loading}>
        {recent.loading && !recent.data && <CardSkeletons />}
        {recent.data?.map((c) => <CampaignCard key={c.id} c={c} showCreator />)}
      </div>
    </section>
  );
}

/**
 * The creator's corner. Connecting a wallet is not enough to list its
 * campaigns: an account that has any is asked to sign in first (without
 * saying how many), then gets its to-dos and campaigns, each opening its
 * manage page. An account with none is asked for nothing.
 */
function MyCampaigns() {
  const wallet = useWallet();
  const session = useCreatorSession();
  const { t } = useI18n();
  const addr = wallet.address;
  const el = useRef<HTMLElement>(null);
  // Only whether there is one: the count stays hidden until the sign-in.
  const any = useAsync(async () => (addr && !session.active ? (await coo.campaignsByCreator(addr, 1)).length > 0 : null), [addr, session.active]);
  const mine = usePagedCampaigns(addr && session.active ? (before) => coo.campaignsByCreator(addr, PAGE, before) : null, PAGE, [addr, session.active]);
  const show = !!addr && (session.active || any.data === true);

  // Reached from the wallet menu ("/#mine").
  useEffect(() => {
    if (show && location.hash === '#mine') el.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [show, mine.first.data]);

  if (!show) return null;
  if (!session.active) {
    return (
      <section id="mine" ref={el}>
        <SignInCard title={t('creator.signTitle')} />
      </section>
    );
  }
  return (
    <section id="mine" ref={el} className="mine">
      <div className="admin-bar">
        <span>
          <b>{t('creator.bar')}</b> · <code>{short(addr!, 6)}</code>
        </span>
        <span className="row gap-sm">
          <Link href="/new" className="btn btn-primary btn-sm">
            + {t('nav.new')}
          </Link>
          <button type="button" className="btn btn-ghost btn-sm" onClick={session.signOut}>
            {t('creator.signOut')}
          </button>
        </span>
      </div>
      {mine.shown && <Todos campaigns={mine.shown} />}
      <CampaignSection title={t('home.yours')} list={mine} empty={t('home.empty')} filters manage />
    </section>
  );
}

/** What needs the creator: links to make, deadlines, campaigns to close or clean up. */
function Todos({ campaigns }: { campaigns: Campaign[] }) {
  const { t } = useI18n();
  const now = Date.now() / 1000;
  const items: { key: string; text: string; action: string; href: string }[] = [];
  for (const c of campaigns) {
    const manage = `/campaigns/${c.id}/manage`;
    if (isOpen(c) && activeLinks(c) === 0) items.push({ key: `${c.id}-links`, text: t('home.todo.noLinks', { title: c.title }), action: t('home.todo.noLinksAction'), href: manage });
    else if (isOpen(c) && c.claimEnd > now && c.claimEnd - now < SOON_S)
      items.push({ key: `${c.id}-soon`, text: t('home.todo.endingSoon', { title: c.title }), action: t('home.todo.endingSoonAction'), href: `${manage}?tab=settings` });
    if (c.status === 'expired') items.push({ key: `${c.id}-expired`, text: t('home.todo.expired', { title: c.title }), action: t('home.todo.expiredAction'), href: `${manage}?tab=settings` });
    if (c.closed && !c.purged) items.push({ key: `${c.id}-purge`, text: t('home.todo.purge', { title: c.title }), action: t('home.todo.purgeAction'), href: `${manage}?tab=settings` });
  }
  if (items.length === 0) return null;
  return (
    <div className="card todos">
      <h3>{t('home.todo', { n: items.length })}</h3>
      <ul>
        {items.map((i) => (
          <li key={i.key}>
            <span>{i.text}</span>
            <Link href={i.href} className="btn btn-ghost btn-sm">
              {i.action}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Filter = 'all' | 'open' | 'ended';
const FILTERS: Filter[] = ['all', 'open', 'ended'];

function CampaignSection({
  title,
  list,
  empty,
  filters = false,
  manage = false,
}: {
  title: string;
  list: ReturnType<typeof usePagedCampaigns>;
  empty: string;
  /** Offer all / open / ended tabs over the loaded campaigns. */
  filters?: boolean;
  /** Cards open the manage page (the creator's own campaigns). */
  manage?: boolean;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<Filter>('all');
  const shown = list.shown?.filter((c) => filter === 'all' || (filter === 'open') === isOpen(c));
  return (
    <section>
      <div className="section-head">
        <h2>{title}</h2>
        {filters && (
          <div className="segmented" role="group" aria-label={t('home.filter')}>
            {FILTERS.map((f) => (
              <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {t(`home.filter.${f}`)}
              </button>
            ))}
          </div>
        )}
      </div>
      {list.first.error && <Notice kind="error">{list.first.error}</Notice>}
      {list.first.data && list.first.data.length === 0 && <p className="muted">{empty}</p>}
      {shown && shown.length === 0 && list.first.data && list.first.data.length > 0 && <p className="muted">{t('home.filterEmpty')}</p>}
      <div className="cards" aria-busy={list.first.loading}>
        {list.first.loading && !list.first.data && <CardSkeletons />}
        {shown?.map((c) => <CampaignCard key={c.id} c={c} showCreator={false} manage={manage} />)}
      </div>
      {list.moreError && <Notice kind="error">{list.moreError}</Notice>}
      {list.hasMore && (
        <div className="row center">
          <button type="button" className="btn btn-ghost" onClick={() => void list.loadMore()} disabled={list.loadingMore}>
            {t('home.more')}
          </button>
        </div>
      )}
    </section>
  );
}
