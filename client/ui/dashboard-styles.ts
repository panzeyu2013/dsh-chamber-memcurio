// Scoped to the conversation utility and its top-layer popover.
export const DASHBOARD_CSS = `
.memcurio-board-button, .memcurio-board button {
  appearance:none; display:inline-flex; align-items:center; justify-content:center; gap:5px;
  padding:4px 8px; border:0; border-radius:7px; background:transparent; cursor:pointer;
  font:inherit; color:var(--dsw-alias-label-secondary); white-space:nowrap;
}
.memcurio-board-button, .memcurio-board .mc-icon { width:28px; height:28px; padding:0; flex:none; }
.memcurio-board-button:is(:hover,[aria-expanded=true]), .memcurio-board button:enabled:hover {
  background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary);
}
.memcurio-board-button:focus-visible, .memcurio-board button:focus-visible {
  outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px;
}
.memcurio-board {
  --mc-line:var(--dsw-alias-border-l3); --mc-muted:var(--dsw-alias-label-tertiary);
  --mc-text:var(--dsw-alias-label-primary); --mc-sub:var(--dsw-alias-label-secondary);
  position:fixed; z-index:100; inset:auto; margin:0; width:min(448px, calc(100vw - 24px)); padding:0;
  display:flex; flex-direction:column; overflow:auto; overscroll-behavior:contain;
  border:1px solid var(--mc-line); border-radius:16px; box-shadow:var(--dsw-shadow-lv3);
  background:var(--dsw-alias-bg-layer-3); color:var(--mc-text); outline:none;
  font:400 13px/1.55 var(--dsw-font-family, system-ui, sans-serif); font-variant-numeric:tabular-nums;
  text-align:start; white-space:normal; letter-spacing:normal; overflow-wrap:anywhere; cursor:default;
}
.memcurio-board, .memcurio-board * { box-sizing:border-box; }
.memcurio-board :is(h2,h3,p,dl,dd,dt,pre) { margin:0; }
.memcurio-board :is(button, input) { font-family:inherit; }
.memcurio-board button:disabled { color:var(--dsw-alias-label-dimmed); cursor:default; }
.memcurio-board .mc-line { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.memcurio-board header.mc-line { padding:14px 12px 0 18px; gap:2px; }
.memcurio-board h2 { display:flex; align-items:center; gap:8px; font-size:15px; font-weight:600; margin-right:auto; }
.memcurio-board time { font-size:11px; color:var(--mc-muted); white-space:nowrap; }
.memcurio-board header time { margin-right:6px; }
.memcurio-board .mc-ellipsis { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.memcurio-board .mc-scope { padding:4px 18px 14px; color:var(--mc-muted); font-size:12px; }
.memcurio-board .mc-health { color:var(--mc-sub); gap:6px; flex:none; padding:2px 6px; margin:-2px -6px -2px 0; }
.memcurio-board .mc-health::before { content:""; width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-state-warn-primary); }
.memcurio-board .mc-health[data-health="boardHealthy"]::before { background:var(--dsw-alias-state-success-primary); }
.memcurio-board .mc-health:is([data-health="boardWaiting"],[data-health="boardWorking"],[data-health="boardAwaitingMerge"])::before { background:var(--dsw-alias-state-info-primary, var(--mc-sub)); }
.memcurio-board .mc-stats {
  margin:0 16px; padding:12px 0; display:grid; grid-template-columns:repeat(3,1fr);
  background:var(--dsw-alias-bg-layer-2); border-radius:11px;
}
.memcurio-board .mc-stats > div { display:flex; flex-direction:column-reverse; align-items:center; gap:2px; }
.memcurio-board .mc-stats > div + div { border-left:1px solid var(--mc-line); }
.memcurio-board .mc-stats dd { font-size:21px; font-weight:600; line-height:1.25; }
.memcurio-board .mc-stats dt { font-size:12px; color:var(--mc-sub); }
.memcurio-board .mc-alert { margin:12px 18px 0; padding-left:9px; border-left:2px solid var(--dsw-alias-state-warn-primary); font-size:12px; color:var(--mc-sub); }
.memcurio-board .mc-tabs { display:flex; gap:22px; padding:6px 18px 0; border-bottom:1px solid var(--mc-line); }
.memcurio-board .mc-tabs button { padding:9px 0 8px; border-bottom:2px solid transparent; border-radius:0; }
.memcurio-board .mc-tabs button[aria-pressed=true] { color:var(--mc-text); font-weight:600; border-color:currentColor; }
.memcurio-board .mc-scroll { min-height:104px; padding:14px 18px 18px; overflow-y:auto; overscroll-behavior:contain; }
.memcurio-board, .memcurio-board .mc-scroll { scrollbar-width:thin; scrollbar-color:var(--dsw-alias-border-l4) transparent; }
.memcurio-board form {
  display:flex; align-items:center; border:1px solid var(--mc-line); border-radius:9px;
  margin:0 0 12px; padding:3px; gap:4px;
}
.memcurio-board form:focus-within { border-color:var(--mc-muted); }
.memcurio-board input {
  flex:1; width:0; min-width:0; border:0; padding:4px 8px; background:transparent; color:inherit;
  font:inherit; outline:none; box-shadow:none;
}
.memcurio-board input::placeholder { color:var(--mc-muted); }
.memcurio-board .mc-choice { display:flex; gap:4px; margin-bottom:9px; }
.memcurio-board .mc-choice button { padding:4px 10px; font-size:12px; }
.memcurio-board .mc-choice button[aria-pressed=true] { background:var(--dsw-alias-interactive-bg-active); color:var(--mc-text); font-weight:600; }
.memcurio-board .mc-count { font-size:11px; color:var(--mc-muted); }
.memcurio-board .mc-file, .memcurio-board .mc-meta, .memcurio-board .mc-hint { font-size:12px; color:var(--mc-muted); }
.memcurio-board .mc-file { margin-bottom:6px; }
.memcurio-board .mc-file span { font:11px/1.5 var(--ds-font-family-code, monospace); }
.memcurio-board .mc-empty { padding:24px 8px; text-align:center; color:var(--mc-muted); }
.memcurio-board pre { padding:10px; border-radius:8px; background:var(--dsw-alias-bg-layer-2); font:12px/1.65 var(--ds-font-family-code, monospace); white-space:pre-wrap; }
.memcurio-board .mc-document { line-height:1.7; }
.memcurio-board .mc-heading { margin:12px 0 4px; font-size:13px; font-weight:600; }
.memcurio-board .mc-heading:first-child { margin-top:0; }
.memcurio-board h3.mc-heading { font-size:15px; }
.memcurio-board .mc-bullet { position:relative; padding-left:14px; margin:5px 0; }
.memcurio-board .mc-ref + .mc-bullet { padding-top:11px; border-top:1px solid var(--mc-line); }
.memcurio-board .mc-ref + .mc-bullet::before { margin-top:11px; }
.memcurio-board .mc-bullet::before { content:""; position:absolute; top:0.7em; left:2px; width:4px; height:4px; border-radius:50%; background:var(--mc-muted); }
.memcurio-board :is(.mc-back, .mc-ref, .mc-next) { margin:2px 0 5px -5px; padding:3px 5px; font-size:12px; color:var(--mc-muted); }
.memcurio-board .mc-back svg { transform:rotate(90deg); }
.memcurio-board :is(.mc-next,.mc-ref,.mc-result) svg { transform:rotate(-90deg); }
.memcurio-board .mc-next { width:100%; margin:10px 0 0; padding:6px; background:var(--dsw-alias-bg-layer-2); }
.memcurio-board .mc-result {
  display:grid; width:100%; grid-template-columns:minmax(0,1fr) auto; gap:3px 8px;
  margin-top:6px; padding:9px; white-space:normal; text-align:left; color:var(--mc-text); overflow-wrap:anywhere;
}
.memcurio-board .mc-result svg { grid-column:2; grid-row:1 / 3; color:var(--mc-muted); }
.memcurio-board .mc-status :is(dt,.mc-event) { color:var(--mc-sub); }
.memcurio-board .mc-status dd { text-align:right; }
.memcurio-board .mc-status dt { flex-shrink:0; }
.memcurio-board .mc-status dl { display:grid; gap:7px 24px; }
.memcurio-board .mc-grid { grid-template-columns:1fr 1fr; }
.memcurio-board .mc-grid + .mc-hint { margin-top:8px; }
.memcurio-board .mc-status h3 { font-size:13px; margin:14px 0 9px; border-top:1px solid var(--mc-line); padding-top:12px; font-weight:600; }
.memcurio-board [data-warn=true] { color:var(--dsw-alias-state-warn-primary); }
.memcurio-board progress { appearance:none; display:block; width:100%; height:6px; border:0; border-radius:4px; margin:0 0 8px; overflow:hidden; background:var(--mc-line); color:var(--mc-sub); }
.memcurio-board progress::-webkit-progress-bar { background:transparent; }
.memcurio-board progress::-webkit-progress-value { background:currentColor; }
.memcurio-board progress::-moz-progress-bar { background:currentColor; }
.memcurio-board .mc-event { margin-top:8px; }
@media (max-width:390px) {
  .memcurio-board .mc-grid { grid-template-columns:1fr; }
  .memcurio-board .mc-stats dt { font-size:11px; text-align:center; }
  .memcurio-board header time { margin-right:0; font-size:10px; }
  .memcurio-board .mc-tabs { gap:14px; }
}
@media (max-height:480px) {
  .memcurio-board .mc-scroll { flex:none; overflow:visible; }
}
`;
