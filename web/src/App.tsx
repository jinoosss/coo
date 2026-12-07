import { Component, type ErrorInfo, type ReactNode } from 'react';

import { Layout } from './components/Layout';
import { Notice } from './components/ui';
import { t } from './i18n/core';
import { match, usePath } from './router';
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

/** Pages are keyed by campaign id: moving to another campaign starts from a clean state. */
function Route({ path }: { path: string }) {
  let m: Record<string, string> | null;

  if ((m = match('/c/:id', path))) {
    return (
      <Layout bare>
        <ClaimPage key={m.id} id={m.id!} />
      </Layout>
    );
  }
  if ((m = match('/campaigns/:id/print', path))) return <PrintPage key={m.id} id={m.id!} />;
  if ((m = match('/campaigns/:id/manage', path))) {
    return (
      <Layout>
        <ManagePage key={m.id} id={m.id!} />
      </Layout>
    );
  }
  if ((m = match('/campaigns/:id', path))) {
    return (
      <Layout>
        <CampaignPage key={m.id} id={m.id!} />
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
