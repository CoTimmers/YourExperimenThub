/**
 * Page-scoped styles for the researcher dashboard (all classes prefixed
 * `dash-`). Shipped as a <style> element because index.css is shared/frozen.
 */
export const PAGE_CSS = `
.dash-page { max-width: 1240px; margin: 0 auto; }
.dash-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.dash-head h1 { font-size: 26px; font-weight: 650; }
.dash-head p { color: var(--text-2); margin-top: 6px; }
.dash-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
.dash-stat { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; min-width: 0; }
.dash-stat span { color: var(--text-2); font-size: 12px; }
.dash-stat strong { display: block; font-size: 24px; margin-top: 4px; }
.dash-table { width: 100%; border-collapse: collapse; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.dash-table th, .dash-table td { padding: 14px 16px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
.dash-table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--bg-input); }
.dash-table tr:last-child td { border-bottom: none; }
.dash-name { font-weight: 600; margin-bottom: 4px; }
.dash-code { color: var(--text-2); font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.dash-status { display: inline-flex; align-items: center; gap: 7px; height: 26px; padding: 0 10px; border-radius: 999px; background: var(--chip); font-size: 12px; }
.dash-status__dot { width: 7px; height: 7px; border-radius: 50%; }
.dash-feedback { display: flex; flex-wrap: wrap; gap: 6px; max-width: 320px; }
.dash-feedback span { padding: 3px 7px; border-radius: 6px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.dash-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.dash-share-note { display: inline-flex; align-items: center; min-height: 24px; margin-top: 6px; padding: 0 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; }
.dash-run-progress { display: grid; gap: 5px; min-width: 150px; }
.dash-run-progress__label { color: var(--text-2); font-size: 12px; }
.dash-run-progress__track { position: relative; height: 8px; overflow: hidden; border-radius: 999px; background: var(--chip); }
.dash-run-progress__fill { height: 100%; border-radius: inherit; background: #3ea6ff; transition: width .35s ease; }
.dash-run-progress__fill.active { background-image: linear-gradient(110deg, transparent 0 35%, rgba(255,255,255,.5) 45% 55%, transparent 65% 100%); background-size: 220% 100%; animation: dash-progress-stripes 1.4s linear infinite; }
.dash-run-progress__fill.indeterminate { width: 30% !important; animation: dash-progress-slide 1.4s ease-in-out infinite; }
.dash-run-progress__fill.failed { background: var(--danger); }
@keyframes dash-progress-stripes { to { background-position: -220% 0; } }
@keyframes dash-progress-slide { from { transform: translateX(-110%); } to { transform: translateX(440%); } }
.dash-db { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 16px; align-items: center; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 20px; }
.dash-db h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.dash-db p { color: var(--text-2); line-height: 1.45; }
.dash-db__actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.dash-db-view { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin: -8px 0 20px; }
.dash-db-view h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.dash-db-view p { color: var(--text-2); line-height: 1.45; margin-bottom: 14px; }
.dash-db-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.dash-db-selector { display: grid; grid-template-columns: auto minmax(220px, 440px); align-items: center; gap: 8px; margin-bottom: 12px; }
.dash-db-selector label { color: var(--text-2); font-size: 13px; font-weight: 600; }
.dash-db-selector select { min-height: 40px; padding: 0 36px 0 11px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.dash-db-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 14px; }
.dash-db-card { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); min-width: 0; }
.dash-db-card span { display: block; color: var(--text-2); font-size: 12px; }
.dash-db-card strong { display: block; margin-top: 3px; font-size: 18px; }
.dash-db-empty { padding: 18px; color: var(--text-2); background: var(--bg-input); border: 1px solid var(--border); border-radius: 8px; }
.dash-db-empty code { color: var(--text); }
.dash-json { max-height: 260px; overflow: auto; margin-top: 14px; padding: 12px; border-radius: 8px; background: var(--bg-input); border: 1px solid var(--border); font-size: 12px; line-height: 1.45; }
.dash-empty { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 34px; text-align: center; }
.dash-shared-list { display: grid; gap: 10px; margin-top: 14px; }
.dash-shared-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-shared-row strong { display: block; overflow-wrap: anywhere; }
.dash-shared-row span { color: var(--text-2); font-size: 12px; }
.dash-modal-backdrop { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(15, 15, 15, 0.52); }
.dash-modal { width: min(520px, 100%); padding: 18px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28); }
.dash-modal h2 { font-size: 20px; font-weight: 650; margin-bottom: 6px; overflow-wrap: anywhere; }
.dash-modal p { color: var(--text-2); line-height: 1.45; margin-bottom: 14px; }
.dash-field { display: grid; gap: 7px; margin-bottom: 16px; }
.dash-field label { font-size: 13px; font-weight: 600; }
.dash-field input { width: 100%; min-height: 42px; padding: 0 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.dash-modal-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.dash-live-modal { width: min(960px, 100%); max-height: calc(100vh - 36px); overflow: hidden; display: flex; flex-direction: column; }
.dash-live-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.dash-live-head p { margin-bottom: 0; }
.dash-live-summary .dash-live-indicator { display: inline-flex; align-items: center; gap: 7px; min-height: 28px; padding: 0 10px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; white-space: nowrap; }
.dash-live-indicator::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--text-2); }
.dash-live-indicator.active::before { background: #3fb950; box-shadow: 0 0 0 4px rgba(63, 185, 80, .14); animation: dash-live-pulse 1.4s ease-in-out infinite; }
.dash-live-summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 9px; margin-bottom: 12px; }
.dash-live-summary div { padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-live-summary span { display: block; color: var(--text-2); font-size: 11px; }
.dash-live-summary strong { display: block; margin-top: 3px; font-size: 15px; overflow-wrap: anywhere; }
.dash-live-list { display: grid; gap: 9px; overflow-y: auto; padding-right: 4px; }
.dash-live-call { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-live-call.running { border-color: #3ea6ff; box-shadow: inset 3px 0 #3ea6ff; }
.dash-live-call.failed, .dash-live-call.invalid { border-color: color-mix(in srgb, var(--danger) 55%, var(--border)); }
.dash-live-call__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dash-live-call__title { font-weight: 650; }
.dash-live-call__meta { margin-top: 4px; color: var(--text-2); font-size: 12px; overflow-wrap: anywhere; }
.dash-live-call__status { flex: none; padding: 3px 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 11px; text-transform: capitalize; }
.dash-live-call.running .dash-live-call__status { background: rgba(62, 166, 255, .14); color: #3ea6ff; }
.dash-live-call__message { margin: 9px 0 0 !important; padding: 8px 10px; border-radius: 7px; background: var(--bg-raised); color: var(--text) !important; font-size: 12px; }
.dash-live-call details { margin-top: 9px; }
.dash-live-call summary { cursor: pointer; color: var(--text-2); font-size: 12px; }
.dash-live-call h4 { margin: 10px 0 5px; font-size: 12px; }
.dash-live-call pre { max-height: 220px; overflow: auto; padding: 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-raised); color: var(--text-2); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
.dash-live-empty { padding: 28px; border: 1px dashed var(--border); border-radius: 8px; color: var(--text-2); text-align: center; }
.dash-rank { margin-bottom: 14px; padding: 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-rank h3 { font-size: 15px; font-weight: 650; margin-bottom: 4px; }
.dash-rank > p { color: var(--text-2); font-size: 12px; line-height: 1.45; margin-bottom: 12px; }
.dash-rank-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 12px; }
.dash-rank-grid div { padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.dash-rank-grid span { display: block; color: var(--text-2); font-size: 11px; }
.dash-rank-grid strong { display: block; margin-top: 3px; font-size: 16px; }
.dash-rank-table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
.dash-rank-table { width: 100%; border-collapse: collapse; background: var(--bg-raised); font-size: 13px; }
.dash-rank-table th, .dash-rank-table td { padding: 8px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; white-space: nowrap; }
.dash-rank-table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--chip); }
.dash-rank-table tr:last-child td { border-bottom: none; }
.dash-rank-warnings { margin-top: 10px; color: var(--text-2); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.dash-rank-warnings code { color: var(--text); }
.dash-key-note { display: block; margin-top: 6px; color: var(--text-2); font-size: 12px; line-height: 1.45; }
.dash-invite-toolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.dash-invite-toolbar span { color: var(--text-2); font-size: 12px; }
.dash-invite-table-wrap { overflow: auto; border: 1px solid var(--border); border-radius: 8px; }
.dash-invite-table { width: 100%; border-collapse: collapse; background: var(--bg-input); font-size: 13px; }
.dash-invite-table th, .dash-invite-table td { padding: 9px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
.dash-invite-table th { color: var(--text-2); font-size: 12px; font-weight: 500; background: var(--chip); }
.dash-invite-table tr:last-child td { border-bottom: none; }
.dash-invite-status { display: inline-flex; align-items: center; min-height: 24px; padding: 0 8px; border-radius: 999px; background: var(--chip); color: var(--text-2); font-size: 12px; white-space: nowrap; }
.dash-invite-status.failed, .dash-invite-status.expired { color: var(--danger); }
.dash-invite-status.accepted { color: #3fb950; }
.dash-invite-links { display: grid; gap: 8px; margin: 12px 0; }
.dash-invite-link { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.dash-invite-link input { min-width: 0; width: 100%; min-height: 38px; padding: 0 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.dash-env { background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-top: 20px; }
.dash-env__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.dash-env__head h2 { font-size: 18px; font-weight: 600; margin-bottom: 4px; }
.dash-env__head p { color: var(--text-2); line-height: 1.45; max-width: 760px; }
.dash-env-quotas { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
.dash-env-quota { padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); min-width: 0; }
.dash-env-quota span { display: block; color: var(--text-2); font-size: 12px; }
.dash-env-quota strong { display: block; margin: 3px 0 8px; font-size: 16px; overflow-wrap: anywhere; }
.dash-env-quota .dash-run-progress__fill.exhausted { background: var(--danger); }
.dash-env-note { margin-bottom: 12px; padding: 10px 12px; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); color: var(--text-2); font-size: 12px; line-height: 1.45; }
.dash-env-note strong { color: var(--text); }
.dash-env-list { display: grid; gap: 10px; }
.dash-env-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); }
.dash-env-row__title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 600; overflow-wrap: anywhere; }
.dash-env-row__meta { margin-top: 4px; color: var(--text-2); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
.dash-env-row__error { margin-top: 6px; color: var(--danger); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
.dash-env-row details { margin-top: 6px; color: var(--text-2); font-size: 12px; }
.dash-env-row summary { cursor: pointer; }
.dash-env-row pre { max-height: 160px; overflow: auto; margin-top: 6px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-raised); color: var(--text); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
.dash-env-row .dash-actions { align-content: start; }
.dash-env-packages { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.dash-env-packages span { padding: 2px 7px; border-radius: 6px; background: var(--chip); color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.dash-env-empty { padding: 18px; color: var(--text-2); background: var(--bg-input); border: 1px dashed var(--border); border-radius: 8px; line-height: 1.5; }
.dash-env-status-line { margin: 0 0 12px; color: var(--text-2); font-size: 12px; }
.dash-field select { width: 100%; min-height: 42px; padding: 0 36px 0 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); }
.dash-field textarea { width: 100%; min-height: 150px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-input); color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; resize: vertical; }
.dash-field textarea[aria-invalid="true"], .dash-field input[aria-invalid="true"] { border-color: var(--danger); }
.dash-env-issues { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font-size: 12px; line-height: 1.45; }
.dash-env-issues.errors { color: var(--danger); }
.dash-env-issues.warnings { color: #92400e; }
.dash-env-modal { width: min(640px, 100%); max-height: calc(100vh - 36px); overflow-y: auto; }
.dash-env-log { max-height: 50vh; overflow: auto; margin: 0; padding: 10px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg-input); color: var(--text); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; }
@keyframes dash-live-pulse { 50% { opacity: .45; } }
@media (max-width: 900px) {
  .dash-head { align-items: flex-start; flex-direction: column; }
  .dash-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dash-table, .dash-table tbody, .dash-table tr, .dash-table td { display: block; }
  .dash-table thead { display: none; }
  .dash-table tr { border-bottom: 1px solid var(--border); padding: 10px 0; }
  .dash-table td { border-bottom: none; padding: 8px 14px; }
  .dash-actions { justify-content: flex-start; }
  .dash-db { grid-template-columns: 1fr; }
  .dash-db__actions { justify-content: flex-start; }
  .dash-db-selector { grid-template-columns: 1fr; }
  .dash-db-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dash-live-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dash-env-quotas, .dash-env-row { grid-template-columns: 1fr; }
}
`
