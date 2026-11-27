/**
 * The Product Intel design scope.
 *
 * Everything here lives under `.pi-shell`, so the rest of the application is
 * untouched. Two problems this fixes that a page-local style object could not:
 *
 *  1. Form controls do not inherit a font in this app (globals.css sets the font
 *     on `body` only and browsers default `button`/`input`/`select`/`textarea` to
 *     Arial), so every control inside Product Intel looked foreign.
 *  2. A handful of old buttons used `text-decoration: underline`, which is not
 *     the application's style for an in-page action.
 *
 * It also defines the shared visual vocabulary the tabs use: quiet text buttons,
 * tabular numbers, 11 px minimum labels and the status colours with text.
 */
export const PI_THEME = `
  .pi-shell {
    max-width: 1560px;
    margin: 0 auto;
    padding: 24px 24px 56px;
    font-family: var(--font-sans);
  }
  .pi-shell h1, .pi-shell h2, .pi-shell h3, .pi-shell p, .pi-shell span,
  .pi-shell div, .pi-shell label, .pi-shell td, .pi-shell th {
    font-family: var(--font-sans);
  }
  /* Controls inherit the application font, scoped to Product Intel only. */
  .pi-shell button,
  .pi-shell input,
  .pi-shell select,
  .pi-shell textarea,
  .pi-shell option {
    font-family: var(--font-sans);
    font-size: inherit;
  }
  /* No underlined actions anywhere in Product Intel. */
  .pi-shell button,
  .pi-shell a {
    text-decoration: none;
  }
  .pi-shell button:hover,
  .pi-shell a:hover {
    text-decoration: none;
  }

  .pi-link-button {
    border: 0;
    background: transparent;
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
    padding: 2px 4px;
    border-radius: 6px;
    cursor: pointer;
  }
  .pi-link-button:hover { color: #fff; }
  .pi-link-button:focus-visible,
  .pi-icon-button:focus-visible,
  .pi-shell button:focus-visible,
  .pi-shell a:focus-visible,
  .pi-shell select:focus-visible,
  .pi-shell input:focus-visible,
  .pi-shell textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .pi-label {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-muted);
  }
  .pi-muted { color: var(--text-secondary); font-size: 12px; }
  .pi-small { font-size: 11px; color: var(--text-muted); }

  /* Numbers line up in a column and never jump while they load. */
  .pi-num {
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum" 1;
    text-align: right;
  }
  .pi-num-left {
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum" 1;
  }

  .pi-notice {
    padding: 10px 12px;
    border-radius: 10px;
    font-size: 12px;
    line-height: 1.6;
    border: 1px solid var(--border-subtle);
    background: rgba(148, 163, 184, 0.08);
    color: var(--text-secondary);
  }
  .pi-notice-warn {
    border-color: rgba(245, 158, 11, 0.35);
    background: rgba(245, 158, 11, 0.09);
    color: #fcd34d;
  }
  .pi-notice-error {
    border-color: rgba(239, 68, 68, 0.35);
    background: rgba(239, 68, 68, 0.10);
    color: #fca5a5;
  }
  .pi-notice-info {
    border-color: rgba(56, 189, 248, 0.28);
    background: rgba(56, 189, 248, 0.07);
    color: #bae6fd;
  }

  .pi-toast {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 80;
    display: flex;
    align-items: center;
    gap: 12px;
    max-width: 420px;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--border-subtle);
    background: rgba(11, 14, 20, 0.97);
    color: var(--text-primary);
    font-size: 12px;
    box-shadow: var(--glass-shadow);
  }
  .pi-toast-ok { border-color: rgba(34, 197, 94, 0.35); }
  .pi-toast-error { border-color: rgba(239, 68, 68, 0.4); }

  .pi-tabs-wrap { position: relative; margin-top: 16px; }
  .pi-tabs { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: none; }
  .pi-tabs::-webkit-scrollbar { display: none; }
  .pi-tabs-wrap::after {
    content: "";
    position: absolute;
    top: 0;
    right: 0;
    width: 42px;
    height: 100%;
    pointer-events: none;
    background: linear-gradient(to right, rgba(8,10,15,0), rgba(8,10,15,0.95));
  }
  .pi-tabs-wrap[data-at-end="true"]::after { display: none; }
  .pi-tab {
    flex: 0 0 auto;
    padding: 8px 14px;
    border-radius: 9px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .pi-tab[aria-selected="true"] {
    color: #fff;
    background: rgba(244, 63, 94, 0.12);
    border-color: rgba(244, 63, 94, 0.32);
  }
  .pi-tab:hover { color: #fff; }
  .pi-tab .pi-tab-count {
    margin-left: 6px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
  }

  .pi-content { margin-top: 16px; }

  .pi-card {
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    background: rgba(148, 163, 184, 0.05);
  }

  .pi-chip-row { display: flex; gap: 6px; flex-wrap: wrap; }
  .pi-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .pi-chip[aria-pressed="true"] {
    color: #fff;
    border-color: rgba(244, 63, 94, 0.35);
    background: rgba(244, 63, 94, 0.12);
  }
  .pi-chip .pi-chip-count { font-variant-numeric: tabular-nums; color: inherit; opacity: 0.75; }

  .pi-control {
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: rgba(8, 10, 15, 0.6);
    color: var(--text-primary);
    padding: 7px 9px;
    font-size: 12px;
    min-height: 34px;
  }
  .pi-table { width: 100%; border-collapse: collapse; }
  .pi-table th {
    text-align: left;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-muted);
    padding: 9px 10px;
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
  }
  .pi-table th.pi-num { text-align: right; }
  .pi-table td {
    padding: 10px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.10);
    font-size: 12px;
    color: var(--text-primary);
    vertical-align: top;
  }
  .pi-table tbody tr:hover { background: rgba(148, 163, 184, 0.05); }
  .pi-table-sort {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    padding: 0;
  }
  .pi-table-sort[data-active="true"] { color: #fff; }

  .pi-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .pi-tag-ok { border-color: rgba(34, 197, 94, 0.35); color: #86efac; }
  .pi-tag-warn { border-color: rgba(245, 158, 11, 0.35); color: #fcd34d; }
  .pi-tag-bad { border-color: rgba(239, 68, 68, 0.35); color: #fca5a5; }

  .pi-price-cards,
  .pi-changes-cards,
  .pi-brand-cards { display: none; }
  .pi-filters-toggle { display: none; }

  /* Scan popup: one row per store, checkbox, status and actions. */
  .pi-scan-list { display: grid; gap: 4px; }
  .pi-scan-row {
    display: grid;
    grid-template-columns: 18px 1fr auto;
    gap: 10px;
    align-items: start;
    border-radius: 9px;
  }
  .pi-scan-list .pi-scan-row { padding: 8px 10px; border-bottom: 1px solid rgba(148, 163, 184, 0.08); }
  .pi-scan-list .pi-scan-row:hover { background: rgba(148, 163, 184, 0.05); }
  /* Our own catalogue sits above the competitors and has no checkbox. */
  .pi-own-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  @keyframes pi-spin { to { transform: rotate(360deg); } }

  @media (max-width: 900px) {
    .pi-shell { padding: 18px 14px 40px; }
    .pi-tab { padding: 7px 10px; font-size: 12px; }
    .pi-price-table { display: none; }
    .pi-price-cards { display: grid; gap: 10px; margin-top: 14px; }
    .pi-filters-toggle { display: inline-flex; align-items: center; }
    .pi-filters-panel[data-open="false"] { display: none; }
  }
  @media (max-width: 700px) {
    .pi-changes-table, .pi-brands-matrix { display: none; }
    .pi-changes-cards, .pi-brand-cards { display: grid; gap: 10px; margin-top: 12px; }
    .pi-brands-hint { display: none; }
    .pi-scan-row { grid-template-columns: 18px 1fr; }
    .pi-scan-row > div:last-child { grid-column: 2; justify-content: flex-start; }
  }
  @media (max-width: 640px) {
    .pi-evidence { max-width: 100%; overflow-x: auto; }
    .pi-evidence table { min-width: 0; width: 100%; table-layout: fixed; }
    .pi-evidence td, .pi-evidence th { word-break: break-word; font-size: 11px; }
    .pi-review-grid { grid-template-columns: 1fr !important; }
    .pi-shell h1 { font-size: 20px !important; }
  }
`;
