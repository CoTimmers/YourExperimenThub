import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, FormEvent, ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/useAuth.ts'
import { EXPERIMENT_CODE_MAX_LENGTH, EXPERIMENT_CODE_PATTERN } from '../lib/experimentContract.ts'

/*
 * The public home page (`/`): what the platform does for researchers, how a
 * study runs, what participants can expect, and a way in for both. Every
 * feature named here exists; the session illustration is labelled as one.
 * English only (the participant pages speak the study's language).
 */

/** The builder's steps and data sources, as the builder names them (create-experiment/options.ts; tested). */
const BUILDER_STEP_LABELS = ['Study', 'Data', 'Recommender', 'Participants', 'Participant flow', 'Review'] as const
const DATA_SOURCE_LABELS = [
  { label: 'Choose existing dataset', hint: 'Start from shared public datasets and seeded videos.' },
  { label: 'Videos on this platform', hint: 'Pick videos hosted here: public videos of any channel, or your own public and unlisted uploads.' },
  { label: 'Import video IDs', hint: 'Provide YouTube IDs, YouTube URLs, or direct MP4/WebM URLs.' },
  { label: 'Import users, videos, and feedback', hint: 'Provide ratings, reactions, watch time, clicks, text responses, impressions, or custom feedback fields.' },
] as const

/** The consent step's button in the participant languages (lib/i18n/*.ts `consent.continue`; tested). */
const CONSENT_BUTTONS = [
  { lang: 'en', language: 'English', text: 'Agree and continue' },
  { lang: 'fr', language: 'Français', text: 'Accepter et continuer' },
  { lang: 'nl', language: 'Nederlands', text: 'Akkoord en doorgaan' },
  { lang: 'de', language: 'Deutsch', text: 'Zustimmen und fortfahren' },
] as const

/** The tables of a study export, each described in the codebook (docs/CODEBOOK.md "Tables"). */
const EXPORT_TABLES = [
  { name: 'interactions', anchor: 'interactions', what: 'Every impression, click, watch time and answer, one row per event' },
  { name: 'rankingEvents', anchor: 'rankingevents', what: 'Each ranking: the arm, its outcome, latency and fallback reason' },
  { name: 'users', anchor: 'users', what: 'Participants, their arm, recruitment id and consent time' },
  { name: 'videos', anchor: 'videos', what: 'The study’s videos with their source and metadata' },
  { name: 'questionnaireResponses', anchor: 'questionnaireresponses', what: 'Answers to the end-of-study questionnaire' },
  { name: 'feedbackQuestions', anchor: 'feedbackquestions', what: 'The questionnaire’s questions, in order' },
  { name: 'algorithms', anchor: 'algorithms', what: 'The study’s arms, from its configuration' },
  { name: 'syntheticLlmCalls', anchor: 'syntheticllmcalls', what: 'Prompts and answers of every synthetic participant call' },
] as const

const PAGE_CSS = `
.lp {
  --lp-ink: #1f1f1f;
  --lp-graphite: #5b5b5b;
  --lp-paper: #ffffff;
  --lp-line: #dadada;
  --lp-rec: #e0002d;
  --lp-rec-hover: #c40027;
  --lp-screen: #18181a;
  --lp-screen-line: rgba(255, 255, 255, .09);
  --lp-screen-text: #e9e9ea;
  --lp-screen-muted: #a2a2a6;
  --lp-arm: #065fd4;
  max-width: 1200px;
  margin: 0 auto;
  color: var(--lp-ink);
}
.lp h1, .lp h2, .lp h3 { text-wrap: balance; }
.lp p { text-wrap: pretty; }
.lp code, .lp .lp-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace; }

/* Buttons of this page: larger than the app's, AA contrast on the red. */
.lp-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; padding: 0 22px; border-radius: 24px; border: 1px solid transparent; font-size: 15px; font-weight: 600; white-space: nowrap; transition: background .15s ease, border-color .15s ease; }
.lp-btn--primary { background: var(--lp-rec); color: #fff; }
.lp-btn--primary:hover { background: var(--lp-rec-hover); }
.lp-btn--secondary { background: var(--lp-paper); border-color: var(--lp-line); color: var(--lp-ink); }
.lp-btn--secondary:hover { border-color: #b9b9b9; background: #fafafa; }
.lp a:focus-visible, .lp button:focus-visible, .lp input:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; }
.lp-link { color: var(--link); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; }
.lp-link:hover { text-decoration-thickness: 2px; }

/* ---------- Hero ---------- */
.lp-hero { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 360px); gap: 40px 72px; align-items: end; padding: 48px 0 36px; }
.lp-title { font-size: clamp(42px, 6.2vw, 80px); line-height: .98; font-weight: 750; letter-spacing: -0.04em; max-width: 11.5em; }
.lp-lede { margin-top: 26px; max-width: 37em; font-size: 19px; line-height: 1.55; color: #3b3b3b; }
.lp-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 30px; }
.lp-aside-links { margin-top: 16px; color: var(--lp-graphite); font-size: 14px; }
.lp-aside-links a { color: var(--link); }
.lp-aside-links a + a { margin-left: 18px; }

.lp-door { padding: 24px; border-radius: 18px; background: var(--lp-paper); border: 1px solid var(--lp-line); }
.lp-door h2 { font-size: 19px; font-weight: 700; letter-spacing: -0.01em; }
.lp-door p { margin-top: 6px; color: var(--lp-graphite); font-size: 14px; line-height: 1.5; }
.lp-door form { display: flex; gap: 8px; margin-top: 16px; }
.lp-door input { flex: 1; min-width: 0; height: 48px; padding: 0 14px; border: 1px solid #c4c4c4; border-radius: 12px; background: #fff; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace; font-size: 16px; letter-spacing: .04em; text-transform: uppercase; }
.lp-door input::placeholder { color: #8a8a8a; letter-spacing: .02em; }
.lp-door input[aria-invalid="true"] { border-color: var(--danger); }
.lp-door .lp-btn { padding: 0 18px; }
.lp-door__error { margin-top: 10px; color: var(--danger); font-size: 13.5px; }
.lp-door__note { font-size: 13px !important; }

/* ---------- Session illustration: the interface and the rows it produces ---------- */
.lp-session { margin: 8px 0 0; }
.lp-session__frame { display: grid; grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr); border-radius: 20px; overflow: hidden; border: 1px solid #d4d4d4; background: var(--lp-paper); }
.lp-pane { padding: 22px 24px 26px; min-width: 0; }
.lp-pane__label { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--lp-graphite); }
.lp-pane--trace { background: var(--lp-screen); color: var(--lp-screen-text); }
.lp-pane--trace .lp-pane__label { color: var(--lp-screen-muted); }
.lp-rec-dot { width: 9px; height: 9px; border-radius: 50%; background: #ff2d4f; box-shadow: 0 0 0 3px rgba(255, 45, 79, .22); }
.lp-pane__file { margin-left: auto; font-weight: 500; font-size: 12px; }

.lp-watch { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr); gap: 16px; margin-top: 16px; }
.lp-player { position: relative; aspect-ratio: 16 / 9; border-radius: 12px; background: linear-gradient(135deg, #2b2b30, #141416); overflow: hidden; }
.lp-player__play { position: absolute; inset: 0; margin: auto; width: 46px; height: 46px; border-radius: 50%; background: rgba(255, 255, 255, .14); display: grid; place-items: center; }
.lp-player__track { position: absolute; left: 12px; right: 12px; bottom: 12px; height: 4px; border-radius: 2px; background: rgba(255, 255, 255, .22); overflow: hidden; }
.lp-player__fill { display: block; height: 100%; width: 72%; background: #ff2d4f; transform-origin: left center; }
.lp-player__time { position: absolute; right: 12px; bottom: 22px; color: rgba(255, 255, 255, .8); font-size: 11px; }
.lp-bar { display: block; height: 9px; border-radius: 5px; background: #e2e2e2; }
.lp-watch__meta { display: grid; gap: 7px; margin-top: 12px; }
.lp-feedback { display: flex; align-items: center; gap: 10px; margin-top: 14px; padding: 10px 12px; border-radius: 12px; background: #f3f3f3; font-size: 12.5px; font-weight: 600; }
.lp-stars { display: flex; gap: 3px; margin-left: auto; }
.lp-star { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; background: #fff; border: 1px solid #d6d6d6; color: #9a9a9a; font-size: 11px; font-weight: 700; }
.lp-star[data-on] { background: var(--lp-ink); border-color: var(--lp-ink); color: #fff; }
.lp-next { display: grid; gap: 8px; align-content: start; }
.lp-next__title { font-size: 12px; font-weight: 600; color: var(--lp-graphite); }
.lp-card { position: relative; display: grid; grid-template-columns: 58px minmax(0, 1fr); gap: 8px; align-items: center; padding: 5px; border-radius: 10px; border: 1.5px solid transparent; }
.lp-card[data-selected] { border-color: var(--lp-ink); background: #fff; }
.lp-thumb { aspect-ratio: 16 / 10; border-radius: 6px; }
.lp-card__bars { display: grid; gap: 5px; }
.lp-card__bars .lp-bar { height: 7px; }
.lp-card__rank { position: absolute; left: 9px; top: 9px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 5px; background: rgba(0, 0, 0, .72); color: #fff; font-size: 10px; font-weight: 700; display: grid; place-items: center; }

.lp-trace { width: 100%; margin-top: 16px; border-collapse: collapse; font-size: 12.5px; line-height: 1.4; }
.lp-trace th { padding: 0 10px 8px 0; text-align: left; font-weight: 500; color: var(--lp-screen-muted); border-bottom: 1px solid var(--lp-screen-line); }
.lp-trace td { padding: 7px 10px 7px 0; border-bottom: 1px solid var(--lp-screen-line); white-space: nowrap; }
.lp-trace td:first-child { color: #fff; }
.lp-trace td.lp-trace__arm { color: #8ab4f8; }
.lp-trace tr[data-kind="action"] td:first-child { color: #ffd479; }
.lp-session__caption { margin-top: 12px; max-width: 70ch; color: var(--lp-graphite); font-size: 13.5px; line-height: 1.5; }

/* The one orchestrated moment: impressions appear, one is chosen, watched and rated. */
@keyframes lp-row-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@keyframes lp-row-flash { from { background: rgba(255, 255, 255, .13); } to { background: transparent; } }
@keyframes lp-fill { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes lp-select { from { border-color: transparent; background: transparent; } to { border-color: var(--lp-ink); background: #fff; } }
@keyframes lp-star-on { from { background: #fff; border-color: #d6d6d6; color: #9a9a9a; } to { background: var(--lp-ink); border-color: var(--lp-ink); color: #fff; } }
.lp-anim .lp-card { animation: lp-row-in .35s ease-out var(--d) both; }
.lp-anim .lp-card[data-selected] { animation: lp-row-in .35s ease-out var(--d) both, lp-select .3s ease-out var(--pick) both; }
.lp-anim .lp-trace tbody tr { animation: lp-row-in .35s ease-out var(--d) both; }
.lp-anim .lp-trace tbody td { animation: lp-row-flash 1.2s ease-out var(--d) both; }
.lp-anim .lp-player__fill { animation: lp-fill 1.6s cubic-bezier(.3, .6, .4, 1) 2.4s both; }
.lp-anim .lp-star[data-on] { animation: lp-star-on .2s ease-out var(--d) both; }
.lp-anim:not([data-playing]) * { animation-play-state: paused !important; }
@media (prefers-reduced-motion: reduce) {
  .lp-anim .lp-card, .lp-anim .lp-card[data-selected], .lp-anim .lp-trace tbody tr, .lp-anim .lp-trace tbody td,
  .lp-anim .lp-player__fill, .lp-anim .lp-star[data-on] { animation: none !important; }
}

/* ---------- Sections ---------- */
.lp-section { padding: 96px 0 0; }
.lp-section__head { max-width: 46em; }
.lp-section__head h2, .lp-h2 { font-size: clamp(30px, 3.4vw, 42px); line-height: 1.1; font-weight: 750; letter-spacing: -0.03em; }
.lp-section__head p { margin-top: 14px; font-size: 18px; line-height: 1.55; color: #3b3b3b; }

/* How a study runs: four steps on a rail. */
.lp-steps { list-style: none; margin: 48px 0 0; padding: 0; position: relative; display: grid; gap: 72px; }
.lp-steps::before { content: ""; position: absolute; left: 17px; top: 18px; bottom: 18px; width: 2px; background: linear-gradient(var(--lp-line), var(--lp-line)) no-repeat; }
.lp-step { position: relative; display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 6fr); gap: 32px 56px; padding-left: 64px; align-items: start; }
.lp-step__num { position: absolute; left: 0; top: -2px; width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: var(--lp-ink); color: #fff; font-size: 15px; font-weight: 700; box-shadow: 0 0 0 6px var(--bg); }
.lp-step h3 { font-size: 26px; line-height: 1.2; font-weight: 700; letter-spacing: -0.02em; }
.lp-step__text > p { margin-top: 12px; font-size: 16.5px; line-height: 1.6; color: #333; }
.lp-points { list-style: none; margin: 18px 0 0; padding: 0; display: grid; gap: 10px; }
.lp-points li { position: relative; padding-left: 20px; font-size: 15px; line-height: 1.55; color: #3b3b3b; }
.lp-points li::before { content: ""; position: absolute; left: 2px; top: .62em; width: 7px; height: 7px; border-radius: 2px; background: var(--lp-ink); }
.lp-points strong { color: var(--lp-ink); font-weight: 650; }
.lp-points code, .lp-step__text code { font-size: .88em; padding: .1em .35em; border-radius: 5px; background: rgba(0, 0, 0, .07); white-space: nowrap; }
.lp-guide-link { display: inline-block; margin-top: 18px; font-size: 14.5px; font-weight: 600; }

.lp-exhibit { min-width: 0; border-radius: 18px; border: 1px solid var(--lp-line); background: var(--lp-paper); padding: 20px; }

/* Exhibit 1: the builder. */
.lp-builder__steps { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.lp-builder__steps li { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px 0 5px; border-radius: 15px; background: #f0f0f0; color: var(--lp-graphite); font-size: 12.5px; font-weight: 600; }
.lp-builder__steps li span { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: #fff; font-size: 11px; color: var(--lp-ink); }
.lp-builder__steps li[aria-current] { background: var(--lp-ink); color: #fff; }
.lp-builder__steps li[aria-current] span { background: rgba(255, 255, 255, .18); color: #fff; }
.lp-builder__q { margin-top: 18px; font-size: 14px; font-weight: 700; }
.lp-options { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
.lp-option { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; padding: 11px 12px; border: 1px solid #e3e3e3; border-radius: 12px; }
.lp-option[data-selected] { border-color: var(--lp-ink); box-shadow: inset 0 0 0 1px var(--lp-ink); }
.lp-radio { width: 16px; height: 16px; margin-top: 2px; border-radius: 50%; border: 1.5px solid #9a9a9a; }
.lp-option[data-selected] .lp-radio { border: 5px solid var(--lp-ink); }
.lp-option strong { display: block; font-size: 13.5px; font-weight: 650; }
.lp-option small { display: block; margin-top: 2px; font-size: 12.5px; line-height: 1.45; color: var(--lp-graphite); }

/* Exhibit 2: a Python project. */
.lp-exhibit--code { padding: 0; background: var(--lp-screen); border-color: var(--lp-screen); color: var(--lp-screen-text); overflow: hidden; }
.lp-code__bar { display: flex; align-items: center; gap: 10px; padding: 12px 18px; border-bottom: 1px solid var(--lp-screen-line); font-size: 12.5px; color: var(--lp-screen-muted); }
.lp-code__bar b { color: var(--lp-screen-text); font-weight: 600; }
.lp-code { margin: 0; padding: 16px 18px 18px; overflow-x: auto; font-size: 12.5px; line-height: 1.65; }
.lp-code .k { color: #ff9f93; }
.lp-code .f { color: #9ecbff; }
.lp-code .s { color: #a5e3b5; }
.lp-code .c { color: #8b8e94; }
.lp-code__foot { display: flex; flex-wrap: wrap; gap: 6px; padding: 14px 18px 18px; border-top: 1px solid var(--lp-screen-line); }
.lp-chip { display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: 13px; background: rgba(255, 255, 255, .08); color: var(--lp-screen-text); font-size: 12px; }
.lp-code__foot p { flex-basis: 100%; margin-bottom: 4px; font-size: 12.5px; color: var(--lp-screen-muted); }

/* Exhibit 3: the links of a study. */
.lp-links { display: grid; gap: 0; padding: 4px 20px; }
.lp-links > div { padding: 16px 0; border-bottom: 1px solid #ececec; }
.lp-links > div:last-child { border-bottom: 0; }
.lp-links dt { font-size: 13px; font-weight: 700; }
.lp-links dd { margin: 8px 0 0; }
.lp-url { display: block; padding: 10px 12px; border-radius: 10px; background: #f3f3f3; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; color: #3b3b3b; }
.lp-url mark { background: none; color: var(--lp-ink); font-weight: 700; border-bottom: 2px solid var(--lp-rec); }
.lp-links small { display: block; margin-top: 7px; font-size: 12.5px; line-height: 1.45; color: var(--lp-graphite); }

/* Exhibit 4: the export tables. */
.lp-tables { list-style: none; margin: 0; padding: 6px 8px; }
.lp-tables li + li { border-top: 1px solid #ececec; }
.lp-tables a { display: grid; grid-template-columns: minmax(0, 13.5em) minmax(0, 1fr); gap: 4px 16px; padding: 11px 12px; border-radius: 10px; }
.lp-tables a:hover { background: #f5f5f5; }
.lp-tables code { font-size: 13px; font-weight: 600; color: var(--lp-ink); }
.lp-tables span { font-size: 13.5px; line-height: 1.45; color: var(--lp-graphite); }
.lp-tables__foot { padding: 12px 20px 16px; border-top: 1px solid #ececec; font-size: 13px; color: var(--lp-graphite); }

/* ---------- Participants ---------- */
.lp-people { display: grid; grid-template-columns: minmax(0, 6fr) minmax(0, 5fr); gap: 40px 72px; align-items: center; padding: 56px; border-radius: 28px; background: var(--lp-paper); }
.lp-people .lp-points li { font-size: 16px; }
.lp-people .lp-actions { margin-top: 28px; }
.lp-consent-frame { padding: 28px; border-radius: 20px; background: #f2f2f2; }
.lp-consent { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; justify-items: start; }
.lp-consent li { display: grid; gap: 4px; }
.lp-consent span { display: inline-flex; align-items: center; min-height: 44px; padding: 0 22px; border-radius: 22px; background: var(--lp-rec); color: #fff; font-size: 16px; font-weight: 600; }
.lp-consent small { padding-left: 4px; font-size: 12.5px; color: var(--lp-graphite); }
.lp-consent__caption { margin-top: 18px; font-size: 13.5px; line-height: 1.5; color: var(--lp-graphite); max-width: 32em; }

/* ---------- Privacy and open source ---------- */
.lp-trust { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 40px 72px; }
.lp-trust h2 { font-size: 28px; line-height: 1.15; font-weight: 750; letter-spacing: -0.02em; }
.lp-trust > div > p { margin-top: 12px; font-size: 16.5px; line-height: 1.6; color: #333; }
.lp-trust .lp-aside-links { margin-top: 20px; }

/* ---------- Last call ---------- */
.lp-final { margin-top: 104px; padding: 56px; border-radius: 28px; background: var(--lp-ink); color: #fff; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 24px 48px; align-items: end; }
.lp-final h2 { font-size: clamp(30px, 3.4vw, 42px); line-height: 1.1; font-weight: 750; letter-spacing: -0.03em; }
.lp-final p { margin-top: 12px; max-width: 36em; font-size: 17px; line-height: 1.55; color: #d4d4d4; }
.lp-final .lp-actions { margin-top: 0; }
.lp-final .lp-btn--secondary { background: transparent; border-color: rgba(255, 255, 255, .4); color: #fff; }
.lp-final .lp-btn--secondary:hover { background: rgba(255, 255, 255, .08); border-color: #fff; }
.lp-final a:focus-visible { outline-color: #8ab4f8; }

@media (max-width: 1080px) {
  .lp-hero { grid-template-columns: minmax(0, 1fr); align-items: start; }
  .lp-door { max-width: 520px; }
  .lp-step { grid-template-columns: minmax(0, 1fr); }
  .lp-people { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 860px) {
  .lp-session__frame { grid-template-columns: minmax(0, 1fr); }
  .lp-trust { grid-template-columns: minmax(0, 1fr); }
  .lp-final { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 600px) {
  .lp-hero { padding-top: 20px; gap: 32px; }
  .lp-title { font-size: 42px; letter-spacing: -0.035em; }
  .lp-lede { font-size: 17px; margin-top: 18px; }
  .lp-actions .lp-btn { flex: 1 1 auto; }
  .lp-door { padding: 20px; }
  .lp-pane { padding: 18px 16px 20px; }
  .lp-watch { grid-template-columns: minmax(0, 1fr); }
  .lp-next { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .lp-next__title { grid-column: 1 / -1; }
  .lp-card { grid-template-columns: minmax(0, 1fr); padding: 3px; }
  .lp-card__bars { display: none; }
  .lp-card__rank { left: 6px; top: 6px; }
  .lp-trace { font-size: 11.5px; }
  .lp-trace .lp-trace__arm { display: none; }
  .lp-section { padding-top: 72px; }
  .lp-steps { gap: 56px; }
  .lp-steps::before { left: 13px; }
  .lp-step { padding-left: 44px; }
  .lp-step__num { width: 28px; height: 28px; font-size: 13px; }
  .lp-step h3 { font-size: 22px; }
  .lp-exhibit { padding: 16px; }
  .lp-links { padding: 2px 16px; }
  .lp-tables a { grid-template-columns: minmax(0, 1fr); }
  .lp-people, .lp-final { padding: 28px 20px; border-radius: 22px; }
  .lp-final { margin-top: 80px; }
}
`

/** Which way in the hero offers, by account. */
function researcherActions(user: ReturnType<typeof useAuth>['user']): { primary: ReactNode; aside: ReactNode } {
  if (user?.accountType === 'researcher') {
    return {
      primary: <Link to="/researcher" className="lp-btn lp-btn--primary">Open your dashboard</Link>,
      aside: (
        <p className="lp-aside-links">
          <Link to="/researcher/experiments/new">Create an experiment</Link>
          <Link to="/datasets">Shared datasets</Link>
        </p>
      ),
    }
  }
  if (user) {
    return {
      primary: <Link to="/participant" className="lp-btn lp-btn--primary">Join a study</Link>,
      aside: <p className="lp-aside-links">Signed in with a participant account. Studies are built with a researcher account.</p>,
    }
  }
  return {
    primary: (
      <Link
        to="/register?role=researcher&from=/researcher"
        state={{ from: '/researcher', role: 'researcher' }}
        className="lp-btn lp-btn--primary"
      >
        Create a researcher account
      </Link>
    ),
    aside: (
      <p className="lp-aside-links">
        Already registered?{' '}
        <Link to="/login?role=researcher&from=/researcher" state={{ from: '/researcher', role: 'researcher' }}>Sign in</Link>
      </p>
    ),
  }
}

/** The participants' way in: a study code opens the study link (sign-in follows in the study's language). */
function StudyCodeDoor({ signedIn }: { signedIn: boolean }) {
  const navigate = useNavigate()
  const inputId = useId()
  const errorId = useId()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)

  function submit(event: FormEvent) {
    event.preventDefault()
    const clean = code.trim().toUpperCase()
    if (!clean) {
      setError('Enter the study code you were given.')
      return
    }
    if (clean.length > EXPERIMENT_CODE_MAX_LENGTH || !EXPERIMENT_CODE_PATTERN.test(clean)) {
      setError('A study code has only letters, digits, - and _.')
      return
    }
    navigate(`/experiment/${encodeURIComponent(clean)}`)
  }

  return (
    <aside className="lp-door" aria-labelledby={`${inputId}-title`}>
      <h2 id={`${inputId}-title`}>Taking part in a study?</h2>
      <p>Enter the code from your invitation or recruitment page.</p>
      <form onSubmit={submit} noValidate>
        <label htmlFor={inputId} className="visually-hidden">Study code</label>
        <input
          id={inputId}
          value={code}
          maxLength={EXPERIMENT_CODE_MAX_LENGTH}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="Study code"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setCode(event.currentTarget.value)
            setError(null)
          }}
        />
        <button type="submit" className="lp-btn lp-btn--primary">Join</button>
      </form>
      {error && <p id={errorId} className="lp-door__error" role="alert">{error}</p>}
      <p className="lp-door__note">
        {signedIn
          ? 'The study opens in its own language.'
          : 'Next, you sign in or create a participant account, in the study’s language.'}
      </p>
    </aside>
  )
}

/** Animation delay of an element of the session illustration. */
function delay(seconds: number, pick?: number): CSSProperties {
  return { '--d': `${seconds}s`, ...(pick === undefined ? {} : { '--pick': `${pick}s` }) } as CSSProperties
}

const SLATE = [
  { rank: 1, id: 'v014', thumb: 'linear-gradient(135deg, #c9d6e8, #8ea7c9)' },
  { rank: 2, id: 'v027', thumb: 'linear-gradient(135deg, #f1c9b5, #d98f73)' },
  { rank: 3, id: 'v031', thumb: 'linear-gradient(135deg, #cfe3cf, #8fb995)' },
  { rank: 4, id: 'v008', thumb: 'linear-gradient(135deg, #e3dcc4, #bfae7f)' },
] as const

const TRACE: ReadonlyArray<{ event: string; video: string; rank: string; watch: string; rating: string; at: number; action?: boolean }> = [
  ...SLATE.map((item, index) => ({ event: 'impression', video: item.id, rank: String(item.rank), watch: '', rating: '', at: 0.5 + index * 0.18 })),
  { event: 'click', video: 'v027', rank: '2', watch: '', rating: '', at: 1.9, action: true },
  { event: 'watch_time', video: 'v027', rank: '', watch: '48000', rating: '', at: 4.1, action: true },
  { event: 'rating', video: 'v027', rank: '', watch: '', rating: '4', at: 4.8, action: true },
]

function SessionIllustration() {
  // The sequence plays once, when the illustration comes into view (at once without IntersectionObserver).
  const figureRef = useRef<HTMLElement | null>(null)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    const figure = figureRef.current
    if (!figure || typeof IntersectionObserver !== 'function') {
      setPlaying(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setPlaying(true)
        observer.disconnect()
      }
    }, { threshold: 0.35 })
    observer.observe(figure)
    return () => observer.disconnect()
  }, [])

  return (
    <figure ref={figureRef} className="lp-session lp-anim" data-playing={playing || undefined}>
      <div className="lp-session__frame" aria-hidden="true">
        <div className="lp-pane">
          <p className="lp-pane__label">What the participant sees</p>
          <div className="lp-watch">
            <div>
              <div className="lp-player">
                <span className="lp-player__play">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M8 5.5v13l10.5-6.5L8 5.5Z" /></svg>
                </span>
                <span className="lp-player__time lp-mono">0:48</span>
                <span className="lp-player__track"><span className="lp-player__fill" /></span>
              </div>
              <div className="lp-watch__meta">
                <span className="lp-bar" style={{ width: '82%', background: '#cfcfcf' }} />
                <span className="lp-bar" style={{ width: '46%' }} />
              </div>
              <div className="lp-feedback">
                Your rating
                <span className="lp-stars">
                  {[1, 2, 3, 4, 5].map((value) => (
                    <span key={value} className="lp-star" data-on={value <= 4 || undefined} style={delay(4.8 + value * 0.06)}>{value}</span>
                  ))}
                </span>
              </div>
            </div>
            <div className="lp-next">
              <p className="lp-next__title">Recommended for you</p>
              {SLATE.map((item, index) => (
                <div
                  key={item.id}
                  className="lp-card"
                  data-selected={item.rank === 2 || undefined}
                  style={delay(0.5 + index * 0.18, 1.9)}
                >
                  <span className="lp-thumb" style={{ background: item.thumb }} />
                  <span className="lp-card__rank">{item.rank}</span>
                  <span className="lp-card__bars">
                    <span className="lp-bar" />
                    <span className="lp-bar" style={{ width: '60%' }} />
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="lp-pane lp-pane--trace">
          <p className="lp-pane__label">
            <span className="lp-rec-dot" />
            What you export
            <span className="lp-pane__file lp-mono">interactions.csv</span>
          </p>
          <table className="lp-trace lp-mono">
            <thead>
              <tr>
                <th>eventType</th>
                <th>videoId</th>
                <th className="lp-trace__arm">algorithmId</th>
                <th>rank</th>
                <th>watchTimeMs</th>
                <th>rating</th>
              </tr>
            </thead>
            <tbody>
              {TRACE.map((row) => (
                <tr key={`${row.event}-${row.video}`} data-kind={row.action ? 'action' : undefined} style={delay(row.at)}>
                  <td>{row.event}</td>
                  <td>{row.video}</td>
                  <td className="lp-trace__arm">item-knn</td>
                  <td>{row.rank}</td>
                  <td>{row.watch}</td>
                  <td>{row.rating}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <figcaption className="lp-session__caption">
        Illustration: a participant is shown four recommendations from the <code>item-knn</code> arm, selects the
        second, watches it for 48 seconds and rates it 4 out of 5. Each step becomes a row of the study’s
        interactions table.
      </figcaption>
    </figure>
  )
}

function ProjectCode() {
  return (
    <pre className="lp-code lp-mono" tabIndex={0} aria-label="Example: recommender.py">
      <code>
        <span className="k">import</span> yeh{'\n'}
        <span className="k">from</span> collections <span className="k">import</span> Counter{'\n\n'}
        <span className="k">class</span> <span className="f">Recommender</span>:{'\n'}
        {'    '}<span className="k">def</span> <span className="f">fit</span>(self, dataset):{'\n'}
        {'        '}<span className="c"># runs once per sandbox, before any ranking</span>{'\n'}
        {'        '}self.score = Counter(){'\n'}
        {'        '}<span className="k">for</span> row <span className="k">in</span> dataset[<span className="s">"interactions"</span>]:{'\n'}
        {'            '}self.score[row[<span className="s">"videoId"</span>]] += yeh.interaction_weight(row){'\n\n'}
        {'    '}<span className="k">def</span> <span className="f">rank</span>(self, request):{'\n'}
        {'        '}kept = yeh.apply_pre_filters(request, [<span className="s">"exclude-seen"</span>]){'\n'}
        {'        '}<span className="k">return</span> {'{'}c[<span className="s">"videoId"</span>]: self.score[c[<span className="s">"videoId"</span>]] <span className="k">for</span> c <span className="k">in</span> kept{'}'}
      </code>
    </pre>
  )
}

export default function RoleLandingPage() {
  const { user } = useAuth()
  const { primary, aside } = researcherActions(user)
  const researcher = user?.accountType === 'researcher'

  return (
    <div className="lp">
      <style>{PAGE_CSS}</style>

      <section className="lp-hero" aria-labelledby="lp-title">
        <div>
          <h1 id="lp-title" className="lp-title">Put your recommender in front of real viewers.</h1>
          <p className="lp-lede">
            YourExperimentHub runs online experiments for recommender systems. Participants browse a familiar video
            site, your algorithms decide what they see, and every impression, click, second watched and rating is
            recorded for analysis.
          </p>
          <div className="lp-actions">
            {primary}
            <Link to="/guide" className="lp-btn lp-btn--secondary">Read the guide</Link>
          </div>
          {aside}
        </div>
        <StudyCodeDoor signedIn={Boolean(user)} />
      </section>

      <SessionIllustration />

      <section className="lp-section" aria-labelledby="lp-flow-title">
        <div className="lp-section__head">
          <h2 id="lp-flow-title">How a study runs</h2>
          <p>From an empty draft to a documented dataset, in the order you will do it.</p>
        </div>
        <ol className="lp-steps">
          <li className="lp-step">
            <span className="lp-step__num" aria-hidden="true">1</span>
            <div className="lp-step__text">
              <h3>Build the study</h3>
              <p>
                A six-step builder covers the purpose, the videos, the recommenders, the participants and what they
                do, then lists what is still missing. Drafts are saved on the server and stay private until you
                publish.
              </p>
              <ul className="lp-points">
                <li>Videos from <strong>YouTube</strong> ids or URLs, <strong>direct</strong> MP4/WebM links, videos uploaded to this platform, an interaction log in CSV, or a <strong>dataset another researcher shared</strong>.</li>
                <li>Feedback on each video: a 1–5 rating, relevant or not, a written comment, watch time, or a choice among the recommendations.</li>
                <li>A classic watch page or a vertical short-video feed, with your instructions, a consent text, an optional warm-up and an end questionnaire.</li>
              </ul>
              <Link to="/guide#building-a-study" className="lp-link lp-guide-link">Building a study, in the guide</Link>
            </div>
            <div className="lp-exhibit" aria-label="The builder’s data step" role="img">
              <ol className="lp-builder__steps" aria-hidden="true">
                {BUILDER_STEP_LABELS.map((label, index) => (
                  <li key={label} aria-current={label === 'Data' ? 'step' : undefined}><span>{index + 1}</span>{label}</li>
                ))}
              </ol>
              <p className="lp-builder__q" aria-hidden="true">Where do the study’s videos come from?</p>
              <ul className="lp-options" aria-hidden="true">
                {DATA_SOURCE_LABELS.map((option) => (
                  <li key={option.label} className="lp-option" data-selected={option.label === 'Import video IDs' || undefined}>
                    <span className="lp-radio" />
                    <span><strong>{option.label}</strong><small>{option.hint}</small></span>
                  </li>
                ))}
              </ul>
            </div>
          </li>

          <li className="lp-step">
            <span className="lp-step__num" aria-hidden="true">2</span>
            <div className="lp-step__text">
              <h3>Compare recommenders</h3>
              <p>
                Split participants across arms and see which one they prefer. Start from built-in baselines, write a
                scoring function in the browser, or bring a whole Python project.
              </p>
              <ul className="lp-points">
                <li><strong>Built-in arms</strong>: <code>popularity</code>, <code>recency</code>, <code>content-tags</code>, <code>item-knn</code>, <code>epsilon-greedy</code>, with pre-filters and re-rankers such as MMR diversity, novelty and provider fairness.</li>
                <li><strong>Quick Python functions</strong>, validated when you save, with a sample ranking.</li>
                <li><strong>Python projects</strong>: several files, pandas, scikit-learn and your own pinned packages, built into an environment and run in isolated gVisor sandboxes without network access.</li>
                <li>Round-robin or manual assignment, and a preview of every arm as participants will see it, with nothing recorded.</li>
              </ul>
              <Link to="/guide#arms-and-algorithms" className="lp-link lp-guide-link">Arms and algorithms, in the guide</Link>
            </div>
            <div className="lp-exhibit lp-exhibit--code">
              <div className="lp-code__bar"><b className="lp-mono">recommender.py</b> a Python project arm</div>
              <ProjectCode />
              <div className="lp-code__foot">
                <p>Available in every project, plus the packages you pin:</p>
                {['Python 3.12', 'numpy', 'scipy', 'pandas', 'scikit-learn', 'the yeh SDK'].map((chip) => (
                  <span key={chip} className="lp-chip">{chip}</span>
                ))}
              </div>
            </div>
          </li>

          <li className="lp-step">
            <span className="lp-step__num" aria-hidden="true">3</span>
            <div className="lp-step__text">
              <h3>Pilot, then recruit</h3>
              <p>
                Rehearse the study with synthetic participants: language-model personas that browse, choose and rate,
                using your own OpenRouter key. Then open it to people, on your recruitment platform or by email.
              </p>
              <ul className="lp-points">
                <li><strong>Synthetic participants</strong>: up to 50 personas and 500 runs, every model call kept for audit; your key is used for the run and never stored.</li>
                <li><strong>Open enrollment</strong> with a study code, or personal <strong>email invitations</strong> that only work for the invited address.</li>
                <li><strong>Prolific-style links</strong> carry each participant’s recruitment id, and a <strong>completion URL</strong> sends them back once the server confirms they finished.</li>
              </ul>
              <Link to="/guide#recruiting-participants" className="lp-link lp-guide-link">Recruiting participants, in the guide</Link>
            </div>
            <dl className="lp-exhibit lp-links">
              <div>
                <dt>Study link with a recruitment id</dt>
                <dd>
                  <code className="lp-url">https://your-site/experiment/<mark>STUDY-CODE</mark>?<mark>PROLIFIC_PID</mark>={'{{%PROLIFIC_PID%}}'}</code>
                  <small>The id is stored with the participant’s rows as <code>externalId</code>; <code>?participant=</code> and <code>?pid=</code> work too.</small>
                </dd>
              </div>
              <div>
                <dt>Completion URL</dt>
                <dd>
                  <code className="lp-url">https://app.prolific.com/submissions/complete?<mark>cc</mark>=YOURCODE</code>
                  <small>Opened only after the server counts the participant’s study as complete.</small>
                </dd>
              </div>
              <div>
                <dt>Synthetic pilot</dt>
                <dd>
                  <code className="lp-url">model <mark>openai/gpt-4o-mini</mark>, 3 personas, 10 runs each</code>
                  <small>Results land in the same tables as human data, marked <code>source: synthetic</code>.</small>
                </dd>
              </div>
            </dl>
          </li>

          <li className="lp-step">
            <span className="lp-step__num" aria-hidden="true">4</span>
            <div className="lp-step__text">
              <h3>Analyse every interaction</h3>
              <p>
                Follow the study live in the dashboard, then export the data as CSV or JSON. Every table and column is
                described in the export codebook, so a colleague can reuse your files without asking you.
              </p>
              <ul className="lp-points">
                <li>The dashboard shows participants, invitations, and how often each arm ranked or fell back, and why.</li>
                <li>A study export carries a provenance block: the study version, the export time and the software version.</li>
                <li>Share a <strong>pseudonymized copy</strong> as a dataset other researchers can browse, export and build on.</li>
              </ul>
              <Link to="/guide/codebook" className="lp-link lp-guide-link">Read the export codebook</Link>
            </div>
            <div className="lp-exhibit" style={{ padding: 0 }}>
              <ul className="lp-tables" aria-label="Tables of a study export">
                {EXPORT_TABLES.map((table) => (
                  <li key={table.name}>
                    <Link to={`/guide/codebook#${table.anchor}`}>
                      <code>{table.name}</code>
                      <span>{table.what}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="lp-tables__foot">CSV with a UTF-8 BOM, or JSON, per table or for the whole study.</p>
            </div>
          </li>
        </ol>
      </section>

      <section className="lp-section" aria-labelledby="lp-people-title">
        <div className="lp-people">
          <div>
            <h2 id="lp-people-title" className="lp-h2">For participants: a video site you already know how to use</h2>
            <ul className="lp-points">
              <li>Watch, rate and choose videos in a familiar interface, on a phone or a computer.</li>
              <li>The study speaks your language: English, French, Dutch or German.</li>
              <li>You read the researchers’ information first. Nothing is recorded for the study until you agree, and declining records nothing.</li>
              <li>Your participant account gets a neutral name and no public channel. You can download your data, or delete your account and withdraw from studies, at any time.</li>
            </ul>
            <div className="lp-actions">
              <Link
                to={user ? '/participant' : '/login?role=participant&from=/participant'}
                state={user ? undefined : { from: '/participant', role: 'participant' }}
                className="lp-btn lp-btn--secondary"
              >
                Enter a study code
              </Link>
              <Link to="/privacy" className="lp-btn lp-btn--secondary">Privacy notice</Link>
            </div>
          </div>
          <div className="lp-consent-frame">
            <ul className="lp-consent" aria-label="The consent button in the four participant languages">
              {CONSENT_BUTTONS.map((button) => (
                <li key={button.lang}>
                  <span lang={button.lang}>{button.text}</span>
                  <small lang={button.lang}>{button.language}</small>
                </li>
              ))}
            </ul>
            <p className="lp-consent__caption">The last step before a study starts, in each participant language.</p>
          </div>
        </div>
      </section>

      <section className="lp-section lp-trust" aria-label="Privacy and open source">
        <div>
          <h2>Privacy by design</h2>
          <p>
            The platform is built for studies that must pass an ethics review and the GDPR. You stay in charge of
            your study; the platform does the groundwork.
          </p>
          <ul className="lp-points">
            <li>Consent is recorded with its time and a hash of the text agreed to; once the first participant joins, the text can no longer change.</li>
            <li>Participant ids are keyed digests and recruitment ids are never public.</li>
            <li>Shared datasets are pseudonymized: recruitment ids, profiles, written answers and event details are removed.</li>
            <li>Deleting a study or an account deletes its data; participants choose to withdraw theirs or keep it unlinked.</li>
          </ul>
          <p className="lp-aside-links">
            <Link to="/guide#consent-and-data-protection">Consent and data protection</Link>
            <Link to="/terms">Terms of Use</Link>
          </p>
        </div>
        <div>
          <h2>Open source, on your own server</h2>
          <p>
            Run YourExperimentHub on your institution’s infrastructure with Docker Compose: the web app, the API and
            PostgreSQL, plus the optional Python sandboxes. You decide where study data is stored and who operates it.
          </p>
          <ul className="lp-points">
            <li>Video uploads, email delivery and Python projects are switched on by the operator when needed.</li>
            <li>The researcher guide and the export codebook ship with every installation, at <code>/guide</code>.</li>
            <li>Backups, updates and hardening are documented for operators.</li>
          </ul>
        </div>
      </section>

      <section className="lp-final" aria-labelledby="lp-final-title">
        <div>
          <h2 id="lp-final-title">{researcher ? 'Your next study starts as a draft' : 'Start with a draft'}</h2>
          <p>
            Nothing is visible to participants until you publish. The quick start in the guide walks through a first
            study in ten steps.
          </p>
        </div>
        <div className="lp-actions">
          {researcher ? (
            <Link to="/researcher/experiments/new" className="lp-btn lp-btn--primary">Create an experiment</Link>
          ) : !user ? (
            <Link
              to="/register?role=researcher&from=/researcher"
              state={{ from: '/researcher', role: 'researcher' }}
              className="lp-btn lp-btn--primary"
            >
              Create a researcher account
            </Link>
          ) : null}
          <Link to="/guide#quick-start" className="lp-btn lp-btn--secondary">Read the quick start</Link>
        </div>
      </section>
    </div>
  )
}
