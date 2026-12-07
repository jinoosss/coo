import { Pigeon } from '../components/Pigeon';
import { useI18n } from '../i18n/react';
import { Link } from '../router';

/** Unknown paths: Coo got lost, holding the map upside down. */
export function NotFoundPage() {
  const { t } = useI18n();
  return (
    <section className="narrow not-found">
      <Pigeon size={180} mood="lost" />
      <h1>{t('notFound.title')}</h1>
      <p className="muted">{t('notFound.body')}</p>
      <Link href="/" className="btn btn-primary btn-lg">
        {t('notFound.home')}
      </Link>
    </section>
  );
}
