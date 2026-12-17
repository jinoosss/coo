import { describe, expect, it } from 'vitest';
import { LANGS } from '../i18n/core';
import { docsUrl, REPO_URL } from './Layout';

describe('footer links', () => {
  it('opens the repository and the service overview in its language', () => {
    expect(REPO_URL).toBe('https://github.com/jinoosss/coo');
    expect(docsUrl('ko')).toBe('https://github.com/jinoosss/coo/blob/main/docs/overview.ko.md');
    for (const { code } of LANGS.filter((l) => l.code !== 'ko')) {
      expect(docsUrl(code)).toBe('https://github.com/jinoosss/coo/blob/main/docs/overview.md');
    }
  });
});
