import { describe, expect, it } from 'vitest';

import { getLang, LANGS, setLang, t } from './core';
import { en } from './en';
import { es } from './es';
import { ja } from './ja';
import { ko } from './ko';
import { zh } from './zh';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n', () => {
  it('defaults to English outside the browser', () => {
    expect(getLang()).toBe('en');
    expect(t('claim.left', { left: 2, total: 5 })).toBe(' · 2 of 5 left');
  });

  it('every language uses the same placeholders as English', () => {
    for (const [lang, dict] of Object.entries({ ko, ja, zh, es })) {
      for (const key of Object.keys(en) as (keyof typeof en)[]) {
        expect(placeholders(dict[key]), `${lang} ${key}`).toEqual(placeholders(en[key]));
        expect(dict[key].trim(), `${lang} ${key}`).not.toBe('');
      }
    }
  });

  it('switches language and leaves unknown placeholders alone', () => {
    setLang('ko');
    expect(t('nav.new')).toBe('새 캠페인');
    expect(t('camp.upTo')).toBe('(최대 {n}개)');
    setLang('en');
    expect(LANGS.map((l) => l.code)).toEqual(['en', 'ko', 'ja', 'zh', 'es']);
  });
});
