/**
 * Page-scoped styles for the watch page (all classes prefixed `watch-`).
 * Shipped as a <style> element because index.css is shared/frozen.
 */

const css = `
.watch-page{display:flex;align-items:flex-start;gap:24px;max-width:1720px;margin:0 auto;}
.watch-main{flex:1;min-width:0;}
.watch-sidebar{width:380px;flex-shrink:0;display:flex;flex-direction:column;gap:12px;}
@media (max-width:1020px){.watch-page{flex-direction:column;}.watch-sidebar{width:100%;}}

.watch-player{width:100%;aspect-ratio:16/9;background:#000;border-radius:var(--radius);overflow:hidden;}
.watch-player video{width:100%;height:100%;outline:none;}

.watch-title{font-size:20px;font-weight:700;line-height:1.3;margin:14px 0 10px;}

.watch-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px 16px;}
.watch-owner{display:flex;align-items:center;gap:12px;margin-right:auto;min-width:0;}
.watch-owner__text{min-width:0;margin-right:8px;}
.watch-owner__name{display:block;font-size:15px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.watch-owner__subs{font-size:12px;color:var(--text-2);}
.watch-buttons{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}

.watch-pill{display:inline-flex;align-items:stretch;height:36px;background:var(--chip);border-radius:18px;overflow:hidden;}
.watch-pill > button{display:inline-flex;align-items:center;gap:6px;padding:0 14px;color:var(--text);font-size:14px;font-weight:500;transition:background .15s ease;}
.watch-pill > button:hover{background:var(--bg-hover);}
.watch-pill__sep{width:1px;background:var(--border);margin:6px 0;}

.watch-desc{position:relative;margin-top:16px;padding:12px;background:var(--bg-raised);border-radius:var(--radius);font-size:14px;}
.watch-desc--collapsed{cursor:pointer;}
.watch-desc--collapsed:hover{background:var(--bg-hover);}
/* Collapsed: stretch the toggle's hit area over the whole box; tags stay clickable above it. */
.watch-desc--collapsed .watch-desc__toggle::after{content:"";position:absolute;inset:0;}
.watch-desc__meta{font-weight:500;margin-bottom:6px;}
.watch-desc__tag{position:relative;z-index:1;color:var(--link);margin-left:8px;}
.watch-desc__tag:hover{text-decoration:underline;}
.watch-desc__tag--plain{color:var(--text-2);}
.watch-desc__tag--plain:hover{text-decoration:none;}
.watch-desc__text{white-space:pre-wrap;overflow-wrap:anywhere;}
.watch-desc__text--clamped{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
.watch-desc__toggle{display:block;margin-top:8px;font-weight:500;color:var(--text);}
.watch-desc__toggle:hover{color:var(--text-2);}
.watch-study-progress{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-top:16px;padding:14px;border:1px solid var(--border);border-radius:8px;background:var(--bg-raised);}
.watch-study-progress strong{display:block;font-size:14px;}
.watch-study-progress span{display:block;margin-top:3px;color:var(--text-2);font-size:12px;}
@media (max-width:640px){.watch-study-progress{align-items:stretch;flex-direction:column;}.watch-study-progress .btn{width:100%;}}

.watch-comments{margin-top:24px;}
.watch-comments__header{display:flex;align-items:center;gap:24px;flex-wrap:wrap;margin-bottom:20px;}
.watch-comments__count{font-size:18px;font-weight:700;}

.watch-composer{display:flex;gap:12px;margin-bottom:28px;}
.watch-composer__body{flex:1;min-width:0;}
.watch-composer__input{display:block;width:100%;background:transparent;border:none;border-bottom:1px solid var(--border);padding:4px 0 6px;resize:none;overflow:hidden;font-size:14px;color:var(--text);}
.watch-composer__input:focus{outline:none;border-bottom-color:var(--text);box-shadow:0 1px 0 0 var(--text);}
.watch-composer__input::placeholder{color:var(--text-2);}
.watch-composer__actions{display:flex;justify-content:flex-end;gap:8px;margin-top:10px;}
.watch-composer__error{color:var(--danger);font-size:13px;margin-top:6px;}
.watch-composer__signin{flex:1;text-align:left;color:var(--text-2);border-bottom:1px solid var(--border);padding:4px 0 6px;font-size:14px;cursor:text;}

.watch-comment{display:flex;gap:12px;margin-bottom:18px;}
.watch-comment--reply{margin-bottom:12px;}
.watch-comment__body{flex:1;min-width:0;}
.watch-comment__head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;}
.watch-comment__author{font-size:13px;font-weight:500;}
.watch-comment__author:hover{color:var(--text-2);}
.watch-comment__time{font-size:12px;color:var(--text-2);}
.watch-comment__text{margin-top:2px;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere;}
.watch-comment__actions{display:flex;align-items:center;gap:4px;margin-top:6px;margin-left:-10px;}
.watch-comment__action{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:14px;color:var(--text-2);font-size:12px;font-weight:500;transition:background .15s ease;}
.watch-comment__action:hover{background:var(--chip);color:var(--text);}
.watch-comment__action.liked{color:var(--link);}
.watch-comment__menu .icon-btn{color:var(--text-2);}
.watch-replies-toggle{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;margin-top:4px;border-radius:16px;color:var(--link);font-size:13px;font-weight:500;}
.watch-replies-toggle:hover{background:rgba(62,166,255,0.15);}
.watch-replies{margin-top:8px;}
.watch-reply-composer{margin-top:8px;}
.watch-more{display:flex;justify-content:center;padding:12px 0;}
.watch-error{display:flex;flex-direction:column;align-items:center;gap:10px;padding:16px;color:var(--text-2);text-align:center;}
`

export default function WatchStyles() {
  return <style>{css}</style>
}
