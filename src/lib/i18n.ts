import { create } from 'zustand';
import { en } from '../locales/en';
import { zhCN } from '../locales/zh-CN';

export const languageNames = { en: 'English', 'zh-CN': '简体中文' } as const;
export type Locale = keyof typeof languageNames;
export type Messages = typeof en;

const catalogs: Record<Locale, Messages> = { en, 'zh-CN': zhCN };
const storageKey = 'redred-language';

export function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh-CN';
}

function storedLocale(): Locale {
  try {
    const value = localStorage.getItem(storageKey);
    if (isLocale(value)) return value;
  } catch {
    // Storage may be unavailable in a restricted browser preview.
  }
  return 'en';
}

export const useLocaleStore = create<{
  locale: Locale;
  setLocale: (locale: Locale) => void;
}>((set) => ({
  locale: storedLocale(),
  setLocale(locale) {
    set({ locale });
    try {
      localStorage.setItem(storageKey, locale);
    } catch {
      // Keep using the chosen language for the current session.
    }
  },
}));

export function getLocale() {
  return useLocaleStore.getState().locale;
}

export function getMessages(locale: Locale) {
  return catalogs[locale];
}

export function useMessages() {
  return useLocaleStore((state) => getMessages(state.locale));
}

export type Message = (messages: Messages) => string;

export class LocalizedError extends Error {
  constructor(readonly format: Message) {
    super(format(en));
  }
}

export function asError(problem: unknown): Error {
  return problem instanceof Error ? problem : new Error(String(problem));
}

export function errorText(error: Error, messages: Messages): string {
  return error instanceof LocalizedError ? error.format(messages) : error.message;
}

const lists: Record<Locale, Intl.ListFormat> = {
  en: new Intl.ListFormat('en'),
  'zh-CN': new Intl.ListFormat('zh-CN'),
};

export function useListFormatter() {
  return useLocaleStore((state) => lists[state.locale]);
}
