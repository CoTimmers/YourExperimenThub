/** A CLDR plural category (`Intl.PluralRules`) picks the form: `one` ("1 answer has") or `other`. */
export function plural(language: 'en' | 'fr' | 'nl' | 'de', count: number, forms: { one: string; other: string }): string {
  let category = count === 1 ? 'one' : 'other'
  try {
    category = new Intl.PluralRules(language).select(count)
  } catch {
    /* Intl unavailable: the English rule. */
  }
  return category === 'one' ? forms.one : forms.other
}
