/**
 * Tiny i18n core (no React): the current language, message lookup with
 * `{name}` interpolation, and change notifications. English is the source
 * dictionary; the others must define every key (checked by the Messages type).
 */
import { en, type MessageKey, type Messages } from './en';
import { es } from './es';
import { ja } from './ja';
import { ko } from './ko';
import { zh } from './zh';

export const LANGS = [
  { code: 'en', label: 'English', locale: 'en-US' },
  { code: 'ko', label: '한국어', locale: 'ko-KR' },
  { code: 'ja', label: '日本語', locale: 'ja-JP' },
  { code: 'zh', label: '中文', locale: 'zh-CN' },
  { code: 'es', label: 'Español', locale: 'es-ES' },
] as const;

export type Lang = (typeof LANGS)[number]['code'];
export type { MessageKey };
export type Vars = Record<string, string | number>;

const DICTS: Record<Lang, Messages> = { en, ko, ja, zh, es };
const STORAGE_KEY = 'coo:lang';

export function isLang(v: unknown): v is Lang {
  return typeof v === 'string' && LANGS.some((l) => l.code === v);
}

/** ?lang=xx, then the saved choice, then the browser languages, then English. Node (tests) is always English. */
function detect(): Lang {
  if (typeof window === 'undefined') return 'en';
  const fromUrl = new URLSearchParams(window.location.search).get('lang');
  if (isLang(fromUrl)) return fromUrl;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isLang(saved)) return saved;
  } catch {
    // storage disabled
  }
  for (const tag of window.navigator.languages ?? [window.navigator.language]) {
    const base = tag?.toLowerCase().split('-')[0];
    if (isLang(base)) return base;
  }
  return 'en';
}

let current: Lang = detect();
const listeners = new Set<() => void>();

function apply() {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = current === 'zh' ? 'zh-CN' : current;
  document.title = t('meta.title');
}
apply();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang) {
  if (lang === current) return;
  current = lang;
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // storage disabled
  }
  apply();
  listeners.forEach((fn) => fn());
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** BCP 47 locale of the current language, for Intl date formatting. */
export function locale(): string {
  return LANGS.find((l) => l.code === current)!.locale;
}

/** Whether `key` exists (for dynamic keys such as error codes). */
export function has(key: string): key is MessageKey {
  return key in en;
}

/** The message for `key` in the current language, with `{name}` placeholders filled. */
export function t(key: MessageKey, vars?: Vars): string {
  const msg = DICTS[current][key] ?? en[key];
  return vars ? msg.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : msg;
}
