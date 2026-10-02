import { useEffect, useSyncExternalStore } from 'react'
import type { ParticipantLanguage } from '../experimentContract.ts'
import { en, type TermsText } from './terms/en.ts'

export type { TermsText } from './terms/en.ts'

/*
 * The Terms of Use (`/terms`) in the four participant languages. Only the
 * terms page imports this module (it is lazy-loaded, so even the English text
 * stays out of the main bundle); French, Dutch and German are separate chunks
 * loaded on demand, like the privacy notice and the participant dictionaries.
 */

type LazyLanguage = Exclude<ParticipantLanguage, 'en'>

const LOADERS: Readonly<Record<LazyLanguage, () => Promise<TermsText>>> = {
  fr: () => import('./terms/fr.ts').then((module) => module.fr),
  nl: () => import('./terms/nl.ts').then((module) => module.nl),
  de: () => import('./terms/de.ts').then((module) => module.de),
}

const texts: Partial<Record<ParticipantLanguage, TermsText>> = { en }
const failed = new Set<ParticipantLanguage>()
const loads = new Map<ParticipantLanguage, Promise<TermsText>>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Fetches the terms of `language` once (concurrent callers share the request). */
export function loadTermsText(language: ParticipantLanguage): Promise<TermsText> {
  const known = texts[language]
  if (known) return Promise.resolve(known)
  const pending = loads.get(language)
  if (pending) return pending
  const load = LOADERS[language as LazyLanguage]()
    .then(
      (text) => {
        texts[language] = text
        failed.delete(language)
        return text
      },
      (error: unknown) => {
        failed.add(language)
        throw error
      },
    )
    .finally(() => {
      loads.delete(language)
      for (const listener of listeners) listener()
    })
  loads.set(language, load)
  return load
}

function snapshot(language: ParticipantLanguage): TermsText | null {
  return texts[language] ?? (failed.has(language) ? en : null)
}

/** The terms in `language`: null while its chunk loads, English when it could not be loaded. */
export function useTermsText(language: ParticipantLanguage): TermsText | null {
  const text = useSyncExternalStore(subscribe, () => snapshot(language), () => snapshot(language))
  useEffect(() => {
    if (!texts[language]) loadTermsText(language).catch(() => { /* English is shown (failed). */ })
  }, [language])
  return text
}
