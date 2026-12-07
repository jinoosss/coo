import { CampaignCard, CardSkeletons } from '../components/CampaignCard';
import { Notice } from '../components/ui';
import { useAsync } from '../hooks';
import { useI18n } from '../i18n/react';
import { pageNumbers } from '../lib/pages';
import { Link, useSearch } from '../router';
import { coo } from '../services';

/** Campaigns per page. */
const PER_PAGE = 12;

const pageHref = (p: number) => (p === 1 ? '/campaigns' : `/campaigns?page=${p}`);

/** Every campaign, newest first, a page at a time ("/campaigns?page=2"). */
export function CampaignsPage() {
  const { t } = useI18n();
  const search = useSearch();
  const page = Math.max(1, Math.floor(Number(new URLSearchParams(search).get('page'))) || 1);
  const list = useAsync(() => coo.campaignPage(page, PER_PAGE), [page]);
  const total = list.data?.total;
  const pages = total !== undefined ? Math.max(1, Math.ceil(total / PER_PAGE)) : null;

  return (
    <section>
      <div className="section-head">
        <h1>{t('list.title')}</h1>
        {total !== undefined && total > 0 && <span className="muted">{t('list.count', { n: total })}</span>}
      </div>
      {list.error && <Notice kind="error">{list.error}</Notice>}
      {total === 0 && <p className="muted">{t('list.empty')}</p>}
      {pages !== null && total! > 0 && page > pages && (
        <p className="muted">
          {t('list.pastEnd')} <Link href={pageHref(1)}>{t('list.first')}</Link>
        </p>
      )}
      <div className="cards" aria-busy={list.loading}>
        {list.loading && <CardSkeletons n={6} />}
        {!list.loading && list.data?.campaigns.map((c) => <CampaignCard key={c.id} c={c} showCreator />)}
      </div>
      {pages !== null && pages > 1 && <Pager page={page} pages={pages} />}
    </section>
  );
}

function Pager({ page, pages }: { page: number; pages: number }) {
  const { t } = useI18n();
  return (
    <nav className="pager" aria-label={t('list.pages')}>
      {page > 1 ? (
        <Link href={pageHref(page - 1)} className="pager-step" rel="prev">
          ← {t('list.prev')}
        </Link>
      ) : (
        <span className="pager-step" aria-disabled="true">
          ← {t('list.prev')}
        </span>
      )}
      <span className="pager-pages">
        {pageNumbers(Math.min(page, pages), pages).map((p, i) =>
          p === null ? (
            <span key={`gap-${i}`} className="pager-gap" aria-hidden="true">
              …
            </span>
          ) : (
            <Link key={p} href={pageHref(p)} className="pager-num" aria-current={p === page ? 'page' : undefined}>
              {p}
            </Link>
          ),
        )}
      </span>
      {page < pages ? (
        <Link href={pageHref(page + 1)} className="pager-step" rel="next">
          {t('list.next')} →
        </Link>
      ) : (
        <span className="pager-step" aria-disabled="true">
          {t('list.next')} →
        </span>
      )}
    </nav>
  );
}
