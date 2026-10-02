import { createContext, useContext, useEffect, useSyncExternalStore } from 'react'
import { DEFAULT_PARTICIPANT_LANGUAGE, isParticipantLanguage, type ParticipantLanguage } from '../experimentContract.ts'
import { activeAccountStorageScope } from '../experiments/storage.ts'
import { en, type ParticipantStrings } from './en.ts'

export type { ParticipantStrings } from './en.ts'

/*
 * Participant interface language (contract C20): `experiment.participantLanguage`
 * drives every participant-facing string of a study — the study pages, the
 * study-mode shell (navbar) and the sign-in / registration pages reached from
 * a study link (`?lang=` carried through the redirect). `<html lang>` follows
 * while a study language is active.
 *
 * English (the platform's own language and every fallback) is part of the
 * main bundle; French, Dutch and German are separate chunks, loaded on demand
 * (each implements `ParticipantStrings`, so a missing key still fails `tsc`).
 * A screen in one of those languages waits for its dictionary
 * (`useParticipantDictionary` → null meanwhile: pages show a neutral loader,
 * never English text), and a study language is registered for the shell and
 * `<html lang>` only once its dictionary is there.
 */

type LazyParticipantLanguage = Exclude<ParticipantLanguage, 'en'>

const DICTIONARY_LOADERS: Readonly<Record<LazyParticipantLanguage, () => Promise<ParticipantStrings>>> = {
  fr: () => import('./fr.ts').then((module) => module.fr),
  nl: () => import('./nl.ts').then((module) => module.nl),
  de: () => import('./de.ts').then((module) => module.de),
}

const dictionaries: Partial<Record<ParticipantLanguage, ParticipantStrings>> = { en }
/** Languages whose chunk failed to load (offline, a deploy replaced it): English is shown until a retry succeeds. */
const failedDictionaries = new Set<ParticipantLanguage>()
const dictionaryLoads = new Map<ParticipantLanguage, Promise<ParticipantStrings>>()
const dictionaryListeners = new Set<() => void>()

function subscribeDictionaries(listener: () => void): () => void {
  dictionaryListeners.add(listener)
  return () => dictionaryListeners.delete(listener)
}

/** Fetches the dictionary of `language` once (concurrent callers share the request). */
export function loadParticipantStrings(language: ParticipantLanguage): Promise<ParticipantStrings> {
  const known = dictionaries[language]
  if (known) return Promise.resolve(known)
  const pending = dictionaryLoads.get(language)
  if (pending) return pending
  const load = DICTIONARY_LOADERS[language as LazyParticipantLanguage]()
    .then(
      (strings) => {
        dictionaries[language] = strings
        failedDictionaries.delete(language)
        return strings
      },
      (error: unknown) => {
        failedDictionaries.add(language)
        throw error
      },
    )
    .finally(() => {
      dictionaryLoads.delete(language)
      for (const listener of dictionaryListeners) listener()
    })
  dictionaryLoads.set(language, load)
  return load
}

/** The dictionary of `language` if it is loaded, English otherwise (non-React callers and already-loaded screens). */
export function participantStrings(language: ParticipantLanguage | null | undefined): ParticipantStrings {
  return dictionaries[language ?? DEFAULT_PARTICIPANT_LANGUAGE] ?? en
}

function dictionarySnapshot(language: ParticipantLanguage): ParticipantStrings | null {
  return dictionaries[language] ?? (failedDictionaries.has(language) ? en : null)
}

/**
 * The dictionary of a participant screen in `language` (none: English).
 * Null while its chunk loads — render a neutral loader then, not English
 * text; English when the chunk could not be loaded.
 */
export function useParticipantDictionary(language: ParticipantLanguage | null | undefined): ParticipantStrings | null {
  const wanted = language ?? DEFAULT_PARTICIPANT_LANGUAGE
  const strings = useSyncExternalStore(subscribeDictionaries, () => dictionarySnapshot(wanted), () => dictionarySnapshot(wanted))
  useEffect(() => {
    if (!dictionaries[wanted]) loadParticipantStrings(wanted).catch(() => { /* English is shown (failedDictionaries). */ })
  }, [wanted])
  return strings
}

/** The study language provided by the study page to everything it renders (its dictionary is loaded). */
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

/**
 * A sentence with one link in it, written `text [link text] text` in the
 * dictionaries (the word order differs by language): the parts around and
 * inside the brackets. Without brackets the whole text is the link.
 */
export function linkParts(text: string): { before: string; link: string; after: string } {
  const match = /^([^[]*)\[([^\]]+)\](.*)$/s.exec(text)
  return match ? { before: match[1]!, link: match[2]!, after: match[3]! } : { before: '', link: text, after: '' }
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
 * the calling component is mounted (null: nothing to register), from the
 * moment its dictionary is loaded (the chrome never switches to a language it
 * cannot speak yet). The platform itself is English, so `<html lang>`
 * returns to `en` afterwards.
 */
export function useStudyLanguage(language: ParticipantLanguage | null): void {
  const strings = useParticipantDictionary(language)
  // A dictionary that failed to load reads as English: nothing to register then.
  const registered = language && strings && (language === DEFAULT_PARTICIPANT_LANGUAGE || strings !== en) ? language : null
  useEffect(() => {
    if (!registered) return
    const registration = { language: registered }
    registrations.push(registration)
    applyShellLanguage()
    return () => {
      const index = registrations.indexOf(registration)
      if (index >= 0) registrations.splice(index, 1)
      applyShellLanguage()
    }
  }, [registered])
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
