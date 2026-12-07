import { Component, type ErrorInfo, type ReactNode } from 'react';

import { Layout } from './components/Layout';
import { Notice } from './components/ui';
import { t } from './i18n/core';
import { campaignId, match, usePath } from './router';
import { CampaignPage } from './pages/CampaignPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { ClaimPage } from './pages/ClaimPage';
import { CreatePage } from './pages/CreatePage';
import { HomePage } from './pages/HomePage';
import { ManagePage } from './pages/ManagePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PrintPage } from './pages/PrintPage';

export function App() {
  const path = usePath();
  return (
    <ErrorBoundary path={path}>
      <Route path={path} />
    </ErrorBoundary>
  );
}

/**
 * Pages are keyed by campaign id: moving to another campaign starts from a
 * clean state. Only an id in its one plain spelling opens a campaign page
 * (router.campaignId); "0x1", "+1", "01" and the like are not found.
 */
function Route({ path }: { path: string }) {
  let m: Record<string, string> | null;
  let id: string | null;

  if ((m = match('/c/:id', path))) {
    if (!(id = campaignId(m.id!))) return <NotFound />;
    return (
      <Layout bare>
        <ClaimPage key={id} id={id} />
      </Layout>
    );
  }
  if ((m = match('/campaigns/:id/print', path))) {
    if (!(id = campaignId(m.id!))) return <NotFound />;
    return <PrintPage key={id} id={id} />;
  }
  if ((m = match('/campaigns/:id/manage', path))) {
    if (!(id = campaignId(m.id!))) return <NotFound />;
    return (
      <Layout>
        <ManagePage key={id} id={id} />
      </Layout>
    );
  }
  if ((m = match('/campaigns/:id', path))) {
    if (!(id = campaignId(m.id!))) return <NotFound />;
    return (
      <Layout>
        <CampaignPage key={id} id={id} />
      </Layout>
    );
  }
  if (match('/campaigns', path)) {
    return (
      <Layout>
        <CampaignsPage />
      </Layout>
    );
  }
  if (match('/new', path)) {
    return (
      <Layout>
        <CreatePage />
      </Layout>
    );
  }
  if (path === '/' || path === '') {
    return (
      <Layout>
        <HomePage />
      </Layout>
    );
  }
  return <NotFound />;
}

function NotFound() {
  return (
    <Layout>
      <NotFoundPage />
    </Layout>
  );
}

/** Shows an error instead of a blank page when rendering throws; moving to another path clears it. */
class ErrorBoundary extends Component<{ path: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidUpdate(prev: { path: string }) {
    if (prev.path !== this.props.path && this.state.error) this.setState({ error: null });
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <section className="narrow">
        <h1>{t('app.crashed')}</h1>
        <Notice kind="error">{this.state.error.message}</Notice>
        <p>
          <a className="btn btn-ghost" href="/">
            {t('app.home')}
          </a>
        </p>
      </section>
    );
  }
}
