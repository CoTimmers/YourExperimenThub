/**
 * Page-scoped styles for the experiment builder (all classes prefixed
 * `builder-`, plus `question-row`). Shipped as a <style> element because
 * index.css is shared/frozen.
 */
export const PAGE_CSS = `
.builder-lock { border: 0; margin: 0; padding: 0; min-width: 0; }
.builder-lock:disabled { opacity: 0.62; }
.builder-page { max-width: 1180px; margin: 0 auto; }
.builder-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.builder-head h1 { font-size: 26px; font-weight: 650; }
.builder-head p { color: var(--text-2); margin-top: 6px; }
.builder-layout { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 22px; align-items: start; }
/* Grid items default to min-width:auto, so this main column would refuse to
   shrink below its widest content (the 620px reference tables) and overflow
   under the sticky summary aside. min-width:0 lets it fit its track; the wide
   children scroll/wrap inside. overflow-x:clip is a hard guarantee that no
   content can ever paint under the summary panel (inner tables keep their own
   horizontal scroll; the full-screen editor is position:fixed so it escapes). */
.builder-main { min-width: 0; overflow-x: clip; }
.builder-steps { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--bg-input); }
.builder-step { min-width: 0; min-height: 58px; padding: 9px 12px; border-right: 1px solid var(--border); color: var(--text-2); text-align: left; }
.builder-step:last-child { border-right: 0; }
.builder-step:hover { background: var(--bg-hover); }
.builder-step.active { background: var(--text); color: var(--bg-input); }
.builder-step span { display: block; font-size: 11px; }
.builder-step strong { display: block; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
.builder-error { grid-column: 1 / -1; }
.builder-section { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 20px; margin-bottom: 16px; }
.builder-section h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.builder-section > p { color: var(--text-2); margin-bottom: 18px; }
.builder-section__label { margin-bottom: 6px; color: var(--text-2); font-size: 12px; font-weight: 600; }
.builder-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.builder-options { display: grid; gap: 10px; }
.builder-pipeline { display: grid; gap: 16px; margin-top: 18px; }
.builder-filter-stage { min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: color-mix(in srgb, var(--bg-input) 72%, transparent); }
.builder-filter-stage h3 { margin: 2px 0 5px; font-size: 16px; font-weight: 650; }
.builder-filter-stage > p { margin-bottom: 13px; color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-filter-stage .builder-options { gap: 8px; }
.builder-filter-methods { margin-top: 12px; }
.builder-filter-methods > p { margin-bottom: 13px; color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-filter-composition { margin-bottom: 13px; padding: 10px 12px; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-filter-composition strong { color: var(--text); }
.builder-filter-option { overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-filter-option.selected { border-color: color-mix(in srgb, var(--accent) 62%, var(--border)); }
.builder-filter-option .builder-option { border: 0; border-radius: 0; }
.builder-filter-option details { padding: 0 12px 11px 42px; color: var(--text-2); font-size: 12px; }
.builder-filter-option summary { cursor: pointer; color: var(--text); font-weight: 600; }
.builder-filter-option dl { display: grid; gap: 7px; margin-top: 9px; }
.builder-filter-option dl div { display: grid; grid-template-columns: 68px minmax(0, 1fr); gap: 8px; }
.builder-filter-option dt { color: var(--text); font-weight: 600; }
.builder-filter-option dd { margin: 0; line-height: 1.4; }
.builder-filter-python { margin-top: 10px; }
.builder-filter-python > strong { color: var(--text); font-size: 11px; }
.builder-filter-python pre { overflow-x: auto; margin: 6px 0 0; padding: 9px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-raised); color: var(--text); font-size: 11px; line-height: 1.45; }
.builder-filter-order { display: inline-flex !important; align-items: center; justify-content: center; min-width: 25px; margin-left: 7px; padding: 1px 6px; border-radius: 999px; background: var(--accent); color: white !important; font-size: 10px !important; vertical-align: 1px; }
.builder-filter-custom { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
.builder-filter-custom textarea { min-height: 150px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.builder-custom-filter-editor { display: grid; gap: 13px; margin-top: 12px; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.builder-custom-filter-editor.expanded { position: fixed; inset: 18px; z-index: 350; overflow-y: auto; margin: 0; padding: 20px; box-shadow: 0 24px 80px rgba(0, 0, 0, .6); }
.builder-python-editor-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 7px; }
.builder-python-editor-heading label { margin: 0; }
.builder-python-editor-title { display: inline-flex; align-items: center; }
.builder-option-help { position: relative; }
.builder-option-help > .builder-option { padding-right: 44px; }
.builder-option-help > .help-tip { position: absolute; top: 11px; right: 12px; margin: 0; }
.builder-python-editor-heading div { display: flex; align-items: center; gap: 10px; color: var(--text-2); font-size: 11px; }
.builder-filter-custom .builder-python-editor { min-height: 420px; resize: vertical; tab-size: 4; white-space: pre; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 13px; line-height: 1.55; }
.builder-custom-filter-editor.expanded .builder-python-editor { min-height: 58vh; }
.builder-expression-help { display: block; margin-top: 6px; color: var(--text-2); font-size: 11px; line-height: 1.5; }
.builder-variable-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.builder-expression-status { padding: 10px 12px; border: 1px solid; border-radius: 7px; font-size: 12px; line-height: 1.4; }
.builder-expression-status.valid { border-color: rgba(34, 197, 94, .5); background: rgba(34, 197, 94, .12); color: #15803d; }
.builder-expression-status.error { border-color: rgba(239, 68, 68, .5); background: rgba(239, 68, 68, .1); color: var(--danger); }
.builder-filter-reference { border-top: 1px solid var(--border); padding-top: 11px; }
.builder-filter-reference summary { cursor: pointer; font-size: 12px; font-weight: 650; }
.builder-filter-reference > p { margin-top: 10px; color: var(--text-2); font-size: 12px; }
.builder-filter-table-wrap { overflow-x: auto; margin-top: 10px; }
.builder-filter-table-wrap table { width: 100%; min-width: 620px; border-collapse: collapse; font-size: 11px; }
.builder-filter-table-wrap th, .builder-filter-table-wrap td { padding: 7px 8px; border-top: 1px solid var(--border); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
.builder-filter-table-wrap th { color: var(--text-2); font-weight: 600; }
.builder-option { display: flex; align-items: flex-start; gap: 10px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-option input { margin-top: 3px; accent-color: var(--accent); }
.builder-option strong { display: block; font-weight: 600; margin-bottom: 2px; }
.builder-option span { color: var(--text-2); font-size: 12px; line-height: 1.35; }
.builder-warning { padding: 12px; border: 1px solid rgba(245, 158, 11, .55); border-radius: 8px; background: rgba(245, 158, 11, .14); color: #92400e; margin-top: 12px; }
.builder-preview { position: sticky; top: calc(var(--navbar-h) + 18px); background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 18px; }
.builder-preview h2 { font-size: 18px; font-weight: 600; margin-bottom: 14px; }
.builder-row { display: flex; justify-content: space-between; gap: 12px; border-top: 1px solid var(--border); padding: 11px 0; }
.builder-row:first-of-type { border-top: none; }
.builder-row span { color: var(--text-2); }
.builder-row strong { text-align: right; font-weight: 500; }
.builder-actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
.builder-status-note { margin-top: 10px; color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-main-nav { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 4px; }
.builder-publish-backdrop { position: fixed; inset: 0; z-index: 300; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0, 0, 0, .62); }
.builder-publish-dialog { width: min(440px, 100%); padding: 22px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); box-shadow: 0 24px 60px rgba(0, 0, 0, .4); }
.builder-publish-dialog h2 { margin-bottom: 8px; font-size: 20px; font-weight: 650; }
.builder-publish-dialog p { color: var(--text-2); line-height: 1.5; }
.builder-publish-dialog__actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }
.builder-review { display: grid; gap: 10px; }
.builder-review__row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--border); }
.builder-review__row:last-child { border-bottom: 0; }
.builder-review__row span { color: var(--text-2); }
.builder-review__row strong { max-width: 62%; text-align: right; font-weight: 600; }
.builder-file { display: grid; gap: 6px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-file strong { font-weight: 600; }
.builder-file > span { color: var(--text-2); font-size: 12px; line-height: 1.35; }
.builder-format { grid-column: 1 / -1; padding: 14px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.builder-format__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.builder-format__head strong { display: block; font-weight: 600; }
.builder-format__head span { display: block; margin-top: 3px; color: var(--text-2); font-size: 12px; line-height: 1.4; }
.builder-format__table-wrap { overflow-x: auto; }
.builder-format table { width: 100%; min-width: 620px; border-collapse: collapse; font-size: 12px; }
.builder-format th, .builder-format td { padding: 8px 10px; border-top: 1px solid var(--border); text-align: left; vertical-align: top; }
.builder-format th { color: var(--text-2); font-weight: 500; }
.builder-format code { overflow-wrap: anywhere; }
.builder-video-sources { display: grid; gap: 14px; align-content: start; min-width: 0; margin-bottom: 16px; }
.builder-file .help-tip { vertical-align: middle; }
.builder-playlist-open { justify-self: start; }
.builder-playlist-dialog { width: min(520px, 100%); max-height: calc(100vh - 36px); overflow-y: auto; }
.builder-playlist-dialog .field { margin: 14px 0 0; }
.builder-playlist-dialog .input[aria-invalid='true'] { border-color: var(--danger); }
.builder-playlist-note { color: var(--text-2); font-size: 12px; line-height: 1.45; }
.builder-playlist-note a { color: var(--link); text-decoration: underline; text-underline-offset: 2px; }
.builder-playlist-status { display: flex; align-items: center; gap: 10px; margin-top: 14px; color: var(--text-2); font-size: 13px; line-height: 1.45; }
.builder-playlist-problem { margin-top: 14px; line-height: 1.45; }
.builder-playlist-summary { display: grid; gap: 4px; margin-top: 14px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); font-size: 13px; line-height: 1.45; }
.builder-playlist-dialog .builder-playlist-summary p { color: var(--text); }
.builder-import-status { display: block; margin-top: 6px; color: #15803d; font-size: 12px; line-height: 1.4; }
.builder-import-status.error { color: var(--danger); }
.builder-datasets { margin-top: 16px; }
.builder-platform { display: grid; gap: 16px; margin-top: 16px; }
.builder-platform__selected, .builder-platform__browse { min-width: 0; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-platform__heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.builder-platform__list { display: grid; gap: 6px; margin: 10px 0 0; padding: 0; list-style: none; max-height: 420px; overflow-y: auto; }
.builder-platform__row { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 6px 8px; border-radius: 6px; }
.builder-platform__row.picked { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.builder-platform__row:hover { background: var(--bg-hover); }
.builder-platform__position { flex: none; width: 24px; color: var(--text-2); font-size: 12px; text-align: right; }
.builder-platform__thumb { flex: none; width: 80px; height: 45px; border-radius: 4px; object-fit: cover; background: var(--chip); }
.builder-platform__thumb--empty { display: inline-block; }
.builder-platform__text { display: grid; flex: 1; gap: 2px; min-width: 0; }
.builder-platform__text strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.builder-platform__text code, .builder-platform__text .muted { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: var(--text-2); }
.builder-platform__actions { display: flex; flex: none; align-items: center; gap: 4px; }
.builder-platform .chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.builder-dataset-state { padding: 12px 0; color: var(--text-2); font-size: 13px; }
.builder-personas { margin-top: 16px; border-top: 1px solid var(--border); }
.builder-persona { padding: 16px 0; border-bottom: 1px solid var(--border); }
.builder-persona__head { display: grid; grid-template-columns: minmax(0, 1fr) 150px; gap: 12px; }
.builder-prompt-action { display: flex; justify-content: flex-end; margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--border); }
.builder-prompt-dialog { width: min(760px, 100%); max-height: calc(100vh - 36px); overflow-y: auto; }
.builder-prompt-fields { display: grid; gap: 14px; margin-top: 18px; }
.builder-prompt-field { padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-prompt-field textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; }
.builder-prompt-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
.builder-prompt-state { color: var(--text-2); font-size: 11px; }
.builder-prompt-variables { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.builder-prompt-variable { min-height: 26px; padding: 3px 8px; border-radius: 7px; background: var(--chip); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.builder-prompt-variable.required { color: var(--link); }
.builder-prompt-help { margin-top: 7px; color: var(--text-2); font-size: 11px; line-height: 1.4; }
.builder-invitation-result { display: grid; gap: 8px; margin-top: 14px; }
.builder-invitation-row { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-invitation-row__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 13px; }
.builder-invitation-row__head strong { overflow-wrap: anywhere; }
.builder-invitation-status { display: inline-flex; align-items: center; min-height: 24px; padding: 0 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.builder-invitation-status.failed { color: var(--danger); }
.builder-invitation-row__error { color: var(--danger); font-size: 12px; }
.builder-invitation-link { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.builder-invitation-link input { min-width: 0; }
.builder-conflict { grid-column: 1 / -1; display: grid; gap: 10px; padding: 14px 16px; border: 1px solid rgba(245, 158, 11, .55); border-radius: 8px; background: rgba(245, 158, 11, .14); color: var(--text); }
.builder-conflict__actions { display: flex; gap: 8px; flex-wrap: wrap; }
.builder-catalog { display: grid; gap: 12px; margin-top: 16px; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.builder-catalog__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.builder-catalog__item { padding: 13px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.builder-catalog__meta, .builder-catalog__actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.builder-catalog__meta { color: var(--text-2); font-size: 12px; }
.builder-catalog__source { max-height: 320px; overflow: auto; margin-top: 10px; padding: 12px; border-radius: 7px; background: var(--bg-input); white-space: pre-wrap; }
.question-row { display: grid; grid-template-columns: minmax(0, 1fr) 190px 40px; gap: 10px; align-items: center; margin-bottom: 10px; }
.builder-mode-switch { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 12px; }
.builder-mode-switch .builder-option.disabled { opacity: .6; }
.builder-project { display: grid; gap: 13px; margin-top: 12px; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.builder-project.expanded { position: fixed; inset: 18px; z-index: 350; overflow-y: auto; margin: 0; padding: 20px; box-shadow: 0 24px 80px rgba(0, 0, 0, .6); }
.builder-project.expanded .builder-python-editor { min-height: 58vh; }
.builder-project code { font-size: 11px; }
.builder-project__layout { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 14px; align-items: start; }
.builder-project__files { display: grid; gap: 6px; align-content: start; }
.builder-project__meta { color: var(--text-2); font-size: 11px; line-height: 1.45; }
.builder-project__file { display: grid; gap: 6px; padding: 7px 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-input); }
.builder-project__file.active { border-color: color-mix(in srgb, var(--accent) 62%, var(--border)); box-shadow: inset 3px 0 var(--accent); }
.builder-project__file.invalid { border-color: color-mix(in srgb, var(--danger) 60%, var(--border)); }
.builder-project__file-name { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; padding: 0; border: 0; background: none; color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
.builder-project__file-actions { display: flex; gap: 4px; flex-wrap: wrap; }
.builder-project__file-actions .btn { height: 26px; padding: 0 9px; font-size: 11px; }
.builder-project__file-issue { color: var(--danger); font-size: 11px; line-height: 1.4; }
.builder-project__rename { display: grid; gap: 6px; }
.builder-project__add { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
.builder-project__add .input { height: 34px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.builder-project__add .btn { height: 34px; }
.builder-project__editor { margin: 0; }
.builder-project__validate { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding-top: 12px; border-top: 1px solid var(--border); }
.builder-project__result { display: grid; gap: 10px; }
.builder-project__output { max-height: 240px; overflow: auto; margin: 10px 0 0; padding: 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-input); color: var(--text); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
.builder-project__packages { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.builder-project__packages span { padding: 3px 8px; border-radius: 7px; background: var(--chip); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
@media (max-width: 980px) {
  .builder-layout { grid-template-columns: 1fr; }
  .builder-preview { position: static; }
  .builder-project__layout { grid-template-columns: 1fr; }
}
@media (max-width: 680px) {
  .builder-head { align-items: flex-start; flex-direction: column; }
  .builder-steps { display: flex; overflow-x: auto; }
  .builder-step { flex: 0 0 132px; }
  .builder-grid, .question-row, .builder-mode-switch { grid-template-columns: 1fr; }
  .builder-persona__head, .builder-invitation-link { grid-template-columns: 1fr; }
  .builder-format__head { flex-direction: column; }
}
`
