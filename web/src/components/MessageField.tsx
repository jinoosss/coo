import { useI18n } from '../i18n/react';
import { maxMessageBytes, messageBytes } from '../lib/card';

/** The campaign message, encrypted into every new link's card. */
export function MessageField({ value, onChange, cardLen, hint }: { value: string; onChange: (v: string) => void; cardLen: number; hint: string }) {
  const { t } = useI18n();
  const max = maxMessageBytes(cardLen);
  const used = messageBytes(value);
  return (
    <label>
      {t('msg.label')} <small className="muted">{hint}</small>
      <textarea className="input message-input" rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t('msg.placeholder')} />
      <small className={used > max ? 'field-error' : 'muted'}>{t('msg.counter', { used, max })}</small>
    </label>
  );
}
