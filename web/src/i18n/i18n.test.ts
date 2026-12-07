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

  it('labels the cost summary of the create form plainly, without storage wording', () => {
    const labels = (d: Record<keyof typeof en, string>) => (['create.cost.total', 'create.cost.serviceFee', 'create.cost.claimFees', 'create.cost.links', 'create.cost.feePerLink'] as const).map((k) => d[k]);
    expect(labels(en)).toEqual(['Total cost', 'Service fee', 'Claim fees', 'Link registration', 'Fee per link']);
    expect(labels(ko)).toEqual(['총 비용', '서비스 수수료', '받기 수수료', '링크 등록 비용', '링크당 수수료']);
    // Only claim fees come back: the sentence names them, not the service fee.
    expect(en['create.cost.note']).toBe('Unused claim fees come back when you close the campaign.');
    expect(ko['create.cost.note']).toBe('쓰이지 않은 받기 수수료는 캠페인을 종료하면 돌려받습니다.');
    const createTexts = (d: Record<string, string>) =>
      Object.entries(d)
        .filter(([k]) => k.startsWith('create.cost.') || k.startsWith('flow.why.') || k === 'flow.intro' || k === 'flow.cost')
        .map(([, v]) => v);
    for (const d of [en, ko, ja, zh, es]) {
      for (const text of createTexts(d)) expect(text).not.toMatch(/storage|deposit|purge|스토리지|예치|정리|ストレージ|保証金|存储|押金|almacenamiento|depósito/i);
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
