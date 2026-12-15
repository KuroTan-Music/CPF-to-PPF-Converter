function languageId(tag) {
  const language = tag.replaceAll('_', '-').toLowerCase();
  if (/^zh-(hant|tw|hk|mo)(-|$)/.test(language)) return 'zh-Hant';
  if (/^zh(-|$)/.test(language)) return 'zh-Hans';
  if (/^pt-br(-|$)/.test(language)) return 'pt-BR';
  if (/^pt(-|$)/.test(language)) return 'pt-PT';
  if (/^(no|nn)(-|$)/.test(language)) return 'nb';
  if (/^sr-latn(-|$)/.test(language)) return 'sr-Latn';
  return language.split('-')[0];
}

export function selectLocale(locales, savedLanguage, preferredLanguages) {
  const saved = locales.find(entry => entry.id === savedLanguage);
  if (saved) return saved;
  for (const tag of preferredLanguages) {
    const id = languageId(tag);
    const match = locales.find(entry => entry.id === id);
    if (match) return match;
  }
  return locales[0];
}
