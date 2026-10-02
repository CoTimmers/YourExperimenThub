import { useEffect } from 'react'
import { markThirdPartyScriptLoaded } from './thirdPartyPages.ts'

/*
 * Google reCAPTCHA v3 (README.md "Optional Google services"): invisible and
 * score-based, on when the server publishes a site key (`GET /capabilities`
 * → `recaptchaSiteKey`). Registration and "Forgot your password?" load
 * Google's script — no other page does, and a document that loaded it leaves
 * it behind with a full page load (lib/thirdPartyPages.ts) — then send a
 * token for their action with the form; the API asks Google about it. The
 * badge is hidden (index.css) and the forms show Google's attribution text
 * instead (components/RecaptchaNotice.tsx).
 */

/** The action each protected form names (the API checks Google's answer against it). */
export const RECAPTCHA_ACTIONS = {
  register: 'register',
  forgotPassword: 'forgot_password',
} as const
export type RecaptchaAction = (typeof RECAPTCHA_ACTIONS)[keyof typeof RECAPTCHA_ACTIONS]

/** Google's script (the CSP allows https://www.google.com/recaptcha/ and https://www.gstatic.com/recaptcha/). */
export const RECAPTCHA_SCRIPT_URL = 'https://www.google.com/recaptcha/api.js'
/** How long the script may take to become ready before the form says it could not be loaded. */
const LOAD_TIMEOUT_MS = 15_000

interface Grecaptcha {
  ready(callback: () => void): void
  execute(siteKey: string, options: { action: string }): Promise<string>
}

declare global {
  interface Window {
    grecaptcha?: Grecaptcha
  }
}

/** The script could not be loaded or did not answer (offline, a content blocker, a CSP without it). */
export class RecaptchaLoadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RecaptchaLoadError'
  }
}

let loading: Promise<Grecaptcha> | null = null

/** Adds Google's script once (concurrent callers share it); a failed load may be retried. */
export function loadRecaptcha(siteKey: string): Promise<Grecaptcha> {
  loading ??= new Promise<Grecaptcha>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = `${RECAPTCHA_SCRIPT_URL}?render=${encodeURIComponent(siteKey)}`
    script.async = true
    script.defer = true
    const fail = (message: string) => {
      window.clearTimeout(timer)
      loading = null
      reject(new RecaptchaLoadError(message))
    }
    const timer = window.setTimeout(() => fail('reCAPTCHA did not load in time'), LOAD_TIMEOUT_MS)
    script.addEventListener('load', () => {
      const grecaptcha = window.grecaptcha
      if (!grecaptcha) {
        fail('reCAPTCHA loaded without its API')
        return
      }
      grecaptcha.ready(() => {
        window.clearTimeout(timer)
        resolve(grecaptcha)
      })
    })
    script.addEventListener('error', () => fail('reCAPTCHA could not be loaded'))
    // From now on this document holds Google code: leaving these pages reloads.
    markThirdPartyScriptLoaded('recaptcha')
    document.head.appendChild(script)
  })
  return loading
}

/** A fresh token for `action` (tokens are single-use and expire after two minutes: ask right before sending). */
export async function recaptchaToken(siteKey: string, action: RecaptchaAction): Promise<string> {
  const grecaptcha = await loadRecaptcha(siteKey)
  try {
    return await grecaptcha.execute(siteKey, { action })
  } catch {
    throw new RecaptchaLoadError('reCAPTCHA did not issue a token')
  }
}

/** Test hook: a fresh document. */
export function resetRecaptchaForTests(): void {
  loading = null
}

/**
 * Loads the script as soon as a protected page knows the site key, so the
 * token is quick to get on submit (and reCAPTCHA sees the page being used,
 * which its score relies on). Nothing happens without a key.
 */
export function usePreloadRecaptcha(siteKey: string | null | undefined): void {
  useEffect(() => {
    if (siteKey) loadRecaptcha(siteKey).catch(() => { /* The submit says so. */ })
  }, [siteKey])
}
