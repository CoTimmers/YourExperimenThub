import { useEffect, useSyncExternalStore } from 'react'
import type { ParticipantLanguage } from '../experimentContract.ts'
import { en, type PrivacyNoticeText } from './privacy/en.ts'

export type { PrivacyNoticeText } from './privacy/en.ts'

/*
 * The privacy notice's text (`/privacy`) in the four participant languages.
 * Only the privacy page imports this module (it is lazy-loaded, so even the
 * English text stays out of the main bundle); French, Dutch and German are
 * separate chunks loaded on demand, like the participant dictionaries.
 */

type LazyLanguage = Exclude<ParticipantLanguage, 'en'>

const LOADERS: Readonly<Record<LazyLanguage, () => Promise<PrivacyNoticeText>>> = {
  fr: () => import('./privacy/fr.ts').then((module) => module.fr),
  nl: () => import('./privacy/nl.ts').then((module) => module.nl),
  de: () => import('./privacy/de.ts').then((module) => module.de),
}

const notices: Partial<Record<ParticipantLanguage, PrivacyNoticeText>> = { en }
const failed = new Set<ParticipantLanguage>()
const loads = new Map<ParticipantLanguage, Promise<PrivacyNoticeText>>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Fetches the notice of `language` once (concurrent callers share the request). */
export function loadPrivacyNotice(language: ParticipantLanguage): Promise<PrivacyNoticeText> {
  const known = notices[language]
  if (known) return Promise.resolve(known)
  const pending = loads.get(language)
  if (pending) return pending
  const load = LOADERS[language as LazyLanguage]()
    .then(
      (text) => {
        notices[language] = text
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

function snapshot(language: ParticipantLanguage): PrivacyNoticeText | null {
  return notices[language] ?? (failed.has(language) ? en : null)
}

/** The notice in `language`: null while its chunk loads, English when it could not be loaded. */
export function usePrivacyNotice(language: ParticipantLanguage): PrivacyNoticeText | null {
  const text = useSyncExternalStore(subscribe, () => snapshot(language), () => snapshot(language))
  useEffect(() => {
    if (!notices[language]) loadPrivacyNotice(language).catch(() => { /* English is shown (failed). */ })
  }, [language])
  return text
}
