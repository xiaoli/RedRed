import { Languages } from 'lucide-react';
import { isLocale, languageNames, useLocaleStore, useMessages } from '../lib/i18n';

export function LanguageSelect() {
  const { locale, setLocale } = useLocaleStore();
  const { common } = useMessages();

  return (
    <label className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-gray-300 px-2 py-1.5 text-sm text-gray-700">
      <Languages aria-hidden="true" className="h-4 w-4" />
      <select
        value={locale}
        aria-label={common.language}
        title={common.language}
        onChange={(event) => {
          const value = event.target.value;
          if (isLocale(value)) setLocale(value);
        }}
        className="bg-white"
      >
        {Object.entries(languageNames).map(([language, label]) => (
          <option key={language} value={language} lang={language}>{label}</option>
        ))}
      </select>
    </label>
  );
}
