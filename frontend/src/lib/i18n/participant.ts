import { createContext, useContext, useEffect, useSyncExternalStore } from 'react'
import { DEFAULT_PARTICIPANT_LANGUAGE, isParticipantLanguage, type ParticipantLanguage } from '../experimentContract.ts'
import { activeAccountStorageScope } from '../experiments/storage.ts'
import { de } from './de.ts'
import { en, type ParticipantStrings } from './en.ts'
import { fr } from './fr.ts'
import { nl } from './nl.ts'

export type { ParticipantStrings } from './en.ts'

/*
 * Participant interface language (contract C20): `experiment.participantLanguage`
 * drives every participant-facing string of a study — the study pages, the
 * study-mode shell (navbar) and the sign-in / registration pages reached from
 * a study link (`?lang=` carried through the redirect). `<html lang>` follows
 * while a study language is active.
 */

export const PARTICIPANT_STRINGS: Readonly<Record<ParticipantLanguage, ParticipantStrings>> = { en, fr, nl, de }

export function participantStrings(language: ParticipantLanguage | null | undefined): ParticipantStrings {
  return PARTICIPANT_STRINGS[language ?? DEFAULT_PARTICIPANT_LANGUAGE] ?? en
}

/** The study language provided by the study page to everything it renders. */
export const ParticipantLanguageContext = createContext<ParticipantLanguage>(DEFAULT_PARTICIPANT_LANGUAGE)

export function useParticipantLanguage(): ParticipantLanguage {
  return useContext(ParticipantLanguageContext)
}

export function useParticipantStrings(): ParticipantStrings {
  return participantStrings(useContext(ParticipantLanguageContext))
}

/** `?lang=fr` of a study link carried through sign-in (only the four study languages). */
export function languageFromSearch(search: string): ParticipantLanguage | null {
  const value = new URLSearchParams(search).get('lang')
  return isParticipantLanguage(value) ? value : null
}

/** `url` with `lang=<language>` set (other parameters kept); unchanged for English or no language. */
export function withLanguageParam(url: string, language: ParticipantLanguage | null | undefined): string {
  if (!language || language === DEFAULT_PARTICIPANT_LANGUAGE) return url
  const [path, query = ''] = url.split('?', 2)
  const params = new URLSearchParams(query)
  params.set('lang', language)
  return `${path}?${params.toString()}`
}

/** Each language in its own name (the start page's language switcher). */
export const PARTICIPANT_LANGUAGE_NAMES: Readonly<Record<ParticipantLanguage, string>> = {
  en: 'English',
  fr: 'Français',
  nl: 'Nederlands',
  de: 'Deutsch',
}

/**
 * The language of a page shown before any study is known (code entry): `?lang=`,
 * else the first of the browser's preferred languages that a study can use,
 * else English.
 */
export function preferredParticipantLanguage(
  search: string,
  browserLanguages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language],
): ParticipantLanguage {
  const fromSearch = languageFromSearch(search)
  if (fromSearch) return fromSearch
  for (const tag of browserLanguages) {
    const base = typeof tag === 'string' ? tag.toLowerCase().split('-')[0] : ''
    if (isParticipantLanguage(base)) return base
  }
  return DEFAULT_PARTICIPANT_LANGUAGE
}

/* ---------- the study language of the shell (navbar, <html lang>) ---------- */

let shellLanguage: ParticipantLanguage | null = null
const shellListeners = new Set<() => void>()
/** Mounted registrations, newest last: the newest one wins. */
const registrations: Array<{ language: ParticipantLanguage }> = []

function subscribeShell(listener: () => void): () => void {
  shellListeners.add(listener)
  return () => shellListeners.delete(listener)
}

function applyShellLanguage(): void {
  const language = registrations.at(-1)?.language ?? null
  if (typeof document !== 'undefined') document.documentElement.lang = language ?? DEFAULT_PARTICIPANT_LANGUAGE
  if (shellLanguage === language) return
  shellLanguage = language
  for (const listener of shellListeners) listener()
}

/**
 * Makes `language` the language of the page chrome and of `<html lang>` while
 * the calling component is mounted (null: nothing to register). The platform
 * itself is English, so `<html lang>` returns to `en` afterwards.
 */
export function useStudyLanguage(language: ParticipantLanguage | null): void {
  useEffect(() => {
    if (!language) return
    const registration = { language }
    registrations.push(registration)
    applyShellLanguage()
    return () => {
      const index = registrations.indexOf(registration)
      if (index >= 0) registrations.splice(index, 1)
      applyShellLanguage()
    }
  }, [language])
}

/** The language a study page registered, or null outside a study. */
export function useShellLanguage(): ParticipantLanguage | null {
  return useSyncExternalStore(subscribeShell, () => shellLanguage, () => null)
}

/* ---------- a per-tab hint, so pages shown before the study payload (spinners, sign-in) speak its language ---------- */

function hintKey(code: string): string {
  return `yeh.study.lang.${encodeURIComponent(activeAccountStorageScope())}.${encodeURIComponent(code.trim().toUpperCase())}`
}

export function rememberStudyLanguage(code: string, language: ParticipantLanguage): void {
  try {
    sessionStorage.setItem(hintKey(code), language)
  } catch {
    /* A convenience only. */
  }
}

export function rememberedStudyLanguage(code: string): ParticipantLanguage | null {
  try {
    const value = sessionStorage.getItem(hintKey(code))
    return isParticipantLanguage(value) ? value : null
  } catch {
    return null
  }
}

/* ---------- locale-aware formatting ---------- */

export function formatCompactCount(language: ParticipantLanguage, count: number): string {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  try {
    return new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
  } catch {
    return String(value)
  }
}

const RELATIVE_UNITS: Array<[number, Intl.RelativeTimeFormatUnit]> = [
  [31_536_000, 'year'],
  [2_592_000, 'month'],
  [604_800, 'week'],
  [86_400, 'day'],
  [3_600, 'hour'],
  [60, 'minute'],
]

/** "3 weeks ago" / "il y a 3 semaines" / "vor 3 Wochen" / "3 weken geleden". */
export function formatTimeAgo(language: ParticipantLanguage, iso: string, justNow: string, now = Date.now()): string {
  const then = new Date(iso).getTime()
  if (!iso || Number.isNaN(then)) return ''
  const seconds = Math.max(0, Math.floor((now - then) / 1000))
  for (const [size, unit] of RELATIVE_UNITS) {
    const value = Math.floor(seconds / size)
    if (value >= 1) {
      try {
        return new Intl.RelativeTimeFormat(language, { numeric: 'always' }).format(-value, unit)
      } catch {
        return ''
      }
    }
  }
  return justNow
}

export function formatLongDate(language: ParticipantLanguage, iso: string): string {
  const date = new Date(iso)
  if (!iso || Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(language, { year: 'numeric', month: 'long', day: 'numeric' })
}

/** "a, b and c" in the study language. */
export function joinList(language: ParticipantLanguage, items: readonly string[]): string {
  try {
    return new Intl.ListFormat(language, { style: 'long', type: 'conjunction' }).format(items)
  } catch {
    return items.join(', ')
  }
}
