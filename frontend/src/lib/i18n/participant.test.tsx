// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { PARTICIPANT_LANGUAGES } from '../experimentContract'
import { en } from './en'
import {
  PARTICIPANT_STRINGS,
  formatTimeAgo,
  joinList,
  languageFromSearch,
  participantStrings,
  useStudyLanguage,
  withLanguageParam,
} from './participant'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Leaf = { path: string; value: unknown }

function leaves(value: unknown, path = ''): Leaf[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => leaves(child, path ? `${path}.${key}` : key))
  }
  return [{ path, value }]
}

/** Sample arguments per function (by its name), matching the reference signatures. */
const SAMPLE_ARGUMENTS: Record<string, unknown[][]> = {
  characterCount: [['12', '10 000']],
  charactersLeft: [[1, '1'], [3, '3']],
  views: [[1, '1'], [1200, '1.2K']],
  accountTypeMismatch: [[true], [false]],
  requirementSentence: [['give a rating']],
}

function render(path: string, value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.map(String)
  if (typeof value === 'function') {
    const fn = value as (...args: unknown[]) => string
    const name = path.split('.').at(-1) ?? ''
    const samples = SAMPLE_ARGUMENTS[name] ?? (fn.length === 1 ? [[1], [3]] : [[1, 1], [2, 5]])
    return samples.map((args) => fn(...args))
  }
  return [String(value)]
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean)
}

describe('participant dictionaries (contract C20)', () => {
  const reference = leaves(en)

  it('has every key of the English reference in every language, and nothing else', () => {
    const referencePaths = reference.map((leaf) => leaf.path).sort()
    for (const language of PARTICIPANT_LANGUAGES) {
      const paths = leaves(PARTICIPANT_STRINGS[language]).map((leaf) => leaf.path).sort()
      expect(paths, language).toEqual(referencePaths)
    }
  })

  it('keeps the shape of every entry (text, function with the same arity, list of the same length)', () => {
    for (const language of PARTICIPANT_LANGUAGES) {
      const translated = new Map(leaves(PARTICIPANT_STRINGS[language]).map((leaf) => [leaf.path, leaf.value]))
      for (const { path, value } of reference) {
        const other = translated.get(path)
        expect(typeof other, `${language}:${path}`).toBe(typeof value)
        if (typeof value === 'function') expect((other as (...args: unknown[]) => string).length, `${language}:${path}`).toBe(value.length)
        if (Array.isArray(value)) expect((other as unknown[]).length, `${language}:${path}`).toBe(value.length)
      }
    }
  })

  it('never renders an empty or placeholder text', () => {
    for (const language of PARTICIPANT_LANGUAGES) {
      for (const { path, value } of leaves(PARTICIPANT_STRINGS[language])) {
        for (const text of render(path, value)) {
          expect(text.trim(), `${language}:${path}`).not.toBe('')
          expect(text, `${language}:${path}`).not.toMatch(/undefined|NaN|\[object|TODO|TEMPORARY/)
        }
      }
    }
  })

  it('is really translated (not a copy of English)', () => {
    for (const language of ['fr', 'nl', 'de'] as const) {
      const translated = new Map(leaves(PARTICIPANT_STRINGS[language]).map((leaf) => [leaf.path, leaf.value]))
      const identical = reference.filter(({ path, value }) => typeof value === 'string' && translated.get(path) === value)
      // Only words that are the same in both languages (e.g. "Video", "Relevant") may match.
      expect(identical.length, `${language}: ${identical.map((leaf) => leaf.path).join(', ')}`).toBeLessThanOrEqual(3)
    }
  })

  it('writes French with non-breaking spaces before ? ! : ; and inside guillemets', () => {
    for (const { path, value } of leaves(PARTICIPANT_STRINGS.fr)) {
      for (const text of render(path, value)) {
        expect(text, path).not.toMatch(/ [?!:;»]/)
        expect(text, path).not.toMatch(/« /)
        expect(text, path).not.toMatch(/'/)
      }
    }
  })

  it('uses the formal register (vous / u / Sie)', () => {
    const vocabulary = (language: 'fr' | 'nl' | 'de') => new Set(
      leaves(PARTICIPANT_STRINGS[language]).flatMap(({ path, value }) => render(path, value)).flatMap(words),
    )
    const informal = { fr: ['tu', 'ton', 'ta', 'tes', 'toi', 'te'], nl: ['je', 'jij', 'jouw', 'jou'], de: ['du', 'dein', 'deine', 'deinen', 'dich', 'dir'] } as const
    for (const language of ['fr', 'nl', 'de'] as const) {
      const used = vocabulary(language)
      expect(informal[language].filter((word) => used.has(word)), language).toEqual([])
    }
    expect(vocabulary('fr').has('vous')).toBe(true)
    expect(vocabulary('nl').has('u')).toBe(true)
    expect(vocabulary('de').has('sie')).toBe(true)
  })

  it('formats lists, relative times and the carried language in the study language', () => {
    expect(joinList('fr', ['a', 'b'])).toBe('a et b')
    expect(joinList('de', ['a', 'b', 'c'])).toBe('a, b und c')
    const now = Date.parse('2026-09-29T12:00:00Z')
    expect(formatTimeAgo('fr', '2026-09-08T12:00:00Z', 'à l’instant', now)).toBe('il y a 3 semaines')
    expect(formatTimeAgo('de', '2026-09-29T11:59:30Z', 'gerade eben', now)).toBe('gerade eben')
    expect(languageFromSearch('?role=participant&lang=nl')).toBe('nl')
    expect(languageFromSearch('?lang=es')).toBeNull()
    expect(withLanguageParam('/login?role=participant&from=%2Fexperiment%2FX', 'de')).toBe('/login?role=participant&from=%2Fexperiment%2FX&lang=de')
    expect(withLanguageParam('/register', 'en')).toBe('/register')
    expect(participantStrings(undefined)).toBe(en)
  })

  it('sets <html lang> while a study language is registered, back to English afterwards', async () => {
    function Page({ language }: { language: 'fr' | 'de' }) {
      useStudyLanguage(language)
      return null
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    await act(async () => root.render(<Page language="fr" />))
    expect(document.documentElement.lang).toBe('fr')
    await act(async () => root.render(<Page language="de" />))
    expect(document.documentElement.lang).toBe('de')
    await act(async () => root.unmount())
    expect(document.documentElement.lang).toBe('en')
  })
})
