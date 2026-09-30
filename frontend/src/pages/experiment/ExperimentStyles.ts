/**
 * Page-scoped styles for the participant experiment flow (shorts stage, external
 * player, warmup/training, questionnaire). Shipped as a <style> element by each
 * phase because index.css is shared/frozen.
 */

export const PAGE_CSS = `
.shorts-experiment { min-height: calc(100vh - var(--navbar-h) - 48px); display: grid; grid-template-columns: minmax(280px, 1fr) minmax(240px, 320px); gap: 24px; align-items: center; }
.shorts-stage { display: grid; grid-template-columns: minmax(0, auto) 72px; gap: 14px; justify-content: center; align-items: center; min-width: 0; }
.shorts-frame { position: relative; width: min(420px, 100%); height: min(78vh, 760px); min-height: 560px; aspect-ratio: 9 / 16; overflow: hidden; border-radius: 8px; background: #000; box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45); }
.shorts-frame video, .shorts-frame img { width: 100%; height: 100%; object-fit: cover; }
.shorts-poster { filter: brightness(0.75); }
.shorts-player-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.38); color: #fff; }
.shorts-overlay { position: absolute; inset: auto 0 0; min-height: 45%; padding: 92px 16px 16px; display: flex; flex-direction: column; justify-content: flex-end; background: linear-gradient(180deg, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.82)); color: #fff; pointer-events: none; }
.shorts-channel { display: flex; align-items: center; gap: 9px; min-width: 0; font-weight: 600; }
.shorts-channel span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shorts-title { margin-top: 10px; font-size: 17px; line-height: 1.3; font-weight: 650; overflow-wrap: anywhere; }
.shorts-stats { margin-top: 6px; color: rgba(255, 255, 255, 0.76); font-size: 12px; }
.shorts-error { position: absolute; left: 14px; right: 14px; bottom: 96px; padding: 10px 12px; border-radius: 8px; background: rgba(255, 78, 69, 0.18); color: #fff; font-size: 13px; }
.shorts-rail { display: grid; gap: 10px; align-self: end; padding-bottom: 10px; }
.shorts-action { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; width: 60px; min-height: 58px; border-radius: 8px; background: var(--chip); color: var(--text); font-size: 12px; font-weight: 600; }
.shorts-action:hover { background: var(--bg-hover); }
.shorts-action:disabled { opacity: 0.45; pointer-events: none; }
.shorts-action.active { color: #fff; background: var(--accent); }
.shorts-study { align-self: center; padding: 20px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.shorts-study__eyebrow { color: var(--text-2); font-size: 12px; text-transform: uppercase; letter-spacing: 0; }
.shorts-study h1 { margin-top: 6px; font-size: 22px; line-height: 1.2; font-weight: 650; overflow-wrap: anywhere; }
.shorts-code { display: inline-flex; align-items: center; height: 30px; margin-top: 12px; padding: 0 10px; border-radius: 8px; background: var(--chip); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.shorts-meter { margin-top: 18px; display: grid; gap: 8px; }
.shorts-meter__track { height: 7px; overflow: hidden; border-radius: 999px; background: var(--chip); }
.shorts-meter__fill { height: 100%; background: var(--accent); }
.shorts-meter__label { display: flex; justify-content: space-between; gap: 10px; color: var(--text-2); font-size: 12px; }
.shorts-meta { display: grid; gap: 14px; margin-top: 20px; }
.shorts-meta h2 { font-size: 13px; color: var(--text-2); font-weight: 500; margin-bottom: 8px; }
.shorts-chip-list { display: flex; flex-wrap: wrap; gap: 6px; }
.shorts-chip { display: inline-flex; align-items: center; min-height: 28px; padding: 4px 8px; border-radius: 8px; background: var(--chip); color: var(--text); font-size: 12px; }
.shorts-footer { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 22px; }
.external-player { position: relative; overflow: hidden; border-radius: 8px; background: #000; }
.external-player iframe, .external-player video { width: 100%; height: 100%; border: 0; display: block; }
.external-player--long { aspect-ratio: 16 / 9; }
.external-player--short { width: 100%; height: 100%; }
.external-player__state { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 18px; background: #111; color: #fff; text-align: center; }
.external-player__state code { max-width: 100%; overflow-wrap: anywhere; color: rgba(255, 255, 255, 0.78); }
.external-study { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 24px; align-items: start; }
.external-main { min-width: 0; }
.external-title { margin-top: 14px; font-size: 22px; line-height: 1.25; font-weight: 650; overflow-wrap: anywhere; }
.external-subtitle { margin-top: 6px; color: var(--text-2); }
.external-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.external-actions .active { color: #fff; background: var(--accent); }
.external-sidebar { display: grid; gap: 16px; }
.external-panel { padding: 18px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.external-panel h2 { font-size: 18px; font-weight: 650; margin-bottom: 8px; overflow-wrap: anywhere; }
.external-list { display: grid; gap: 8px; }
.external-row { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 10px; align-items: center; width: 100%; padding: 8px; border-radius: 8px; background: var(--bg-input); text-align: left; }
.external-row:hover, .external-row.active { background: var(--bg-hover); }
.external-row:disabled { opacity: 0.48; cursor: not-allowed; pointer-events: none; }
.external-thumb { display: flex; align-items: center; justify-content: center; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 6px; background: #111; color: #fff; font-size: 12px; }
.external-thumb img { width: 100%; height: 100%; object-fit: cover; }
.external-row strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.external-row span { display: block; margin-top: 2px; color: var(--text-2); font-size: 12px; }
.study-intro { width: min(720px, 100%); margin: 48px auto; padding: 28px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.study-intro__eyebrow { color: var(--text-2); font-size: 12px; font-weight: 600; }
.study-intro h1 { margin-top: 6px; font-size: 26px; line-height: 1.2; font-weight: 650; overflow-wrap: anywhere; }
.study-intro__text { margin-top: 18px; color: var(--text); line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.study-intro__actions { display: flex; justify-content: flex-end; margin-top: 24px; }
.questionnaire { width: min(760px, 100%); margin: 32px auto; }
.questionnaire__head { margin-bottom: 22px; }
.questionnaire__head h1 { margin-top: 6px; font-size: 26px; line-height: 1.2; font-weight: 650; }
.questionnaire__head p { margin-top: 8px; color: var(--text-2); line-height: 1.5; }
.questionnaire__form { display: grid; gap: 14px; }
.questionnaire__question { padding: 18px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.questionnaire__question legend, .questionnaire__question > label { display: block; width: 100%; margin-bottom: 12px; font-weight: 600; line-height: 1.45; }
.questionnaire__required { color: var(--text-2); font-weight: 400; }
.questionnaire__scale { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.questionnaire__scale-option { display: grid; place-items: center; gap: 6px; min-height: 70px; padding: 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); text-align: center; cursor: pointer; }
.questionnaire__scale-option:has(input:checked) { border-color: var(--accent); background: var(--bg-hover); }
.questionnaire__scale-option input { accent-color: var(--accent); }
.questionnaire__scale-option span { font-size: 12px; line-height: 1.25; overflow-wrap: anywhere; }
.questionnaire__actions { display: flex; justify-content: flex-end; margin-top: 4px; }
.questionnaire__scale-option:has(input:focus-visible) { outline: 2px solid var(--link); outline-offset: 2px; }
.questionnaire__status { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); color: var(--text-2); line-height: 1.45; }
@media (max-width: 980px) {
  .shorts-experiment { grid-template-columns: 1fr; align-items: start; }
  .shorts-study { order: -1; }
  .external-study { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .shorts-experiment { gap: 16px; min-height: 0; }
  .shorts-stage { grid-template-columns: 1fr; }
  .shorts-frame { width: 100%; min-height: 0; height: auto; max-height: none; }
  .shorts-rail { grid-template-columns: repeat(auto-fit, minmax(64px, 1fr)); padding-bottom: 0; }
  .shorts-action { width: 100%; min-height: 50px; }
  .questionnaire__scale { grid-template-columns: 1fr; }
  .questionnaire__scale-option { grid-template-columns: 24px minmax(0, 1fr); place-items: center start; min-height: 48px; text-align: left; }
}
`
