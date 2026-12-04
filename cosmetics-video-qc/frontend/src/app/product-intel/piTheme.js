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
  /* Scoped aliases, so nothing shared has to change. globals.css has no --accent;
   * Product Intel needs one, and defining it HERE keeps the change inside the
   * Product Intel scope the owner permits. */
  .pi-shell {
    --accent: var(--accent-pink, #f43f5e);
  }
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

  /* ---- CHECKPOINT 13 D15.5/D15.6: the control scale ------------------------
   *
   * Sub-level controls (chips, dropdowns, search) must be SMALLER than the tabs,
   * which are 13px/700 with 10px 20px padding. Before this they were 12px/600 at
   * three different heights (34, 34 and 35px), which is why the filter row looked
   * unrelated to the tab strip above it.
   *
   * One height (40px), one radius (10px), one font (13px/600, line-height 1.2),
   * one count pill with tabular numerals. The chips, the dropdowns, the search
   * box and the "More filters" toggle all take these classes, so they line up by
   * construction rather than by four separate inline guesses.
   */
  /* A FORM control also matches the browser's own UA rule for input elements,
   * which is more specific than a bare class selector. Naming the element keeps
   * the shared 13px/600/40px geometry on inputs and selects as well as buttons. */
  .pi-shell input.pi-control,
  .pi-shell select.pi-control,
  .pi-shell textarea.pi-control,
  .pi-control,
  .pi-control-sm {
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    background: rgba(8, 10, 15, 0.6);
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 600;
    line-height: 1.2;
    height: 40px;
    padding: 0 12px;
    min-height: 40px;
    box-sizing: border-box;
  }
  .pi-shell select.pi-control {
    cursor: pointer;
    appearance: none;
    -webkit-appearance: none;
    background-image: linear-gradient(45deg, transparent 50%, var(--text-muted) 50%),
      linear-gradient(135deg, var(--text-muted) 50%, transparent 50%);
    background-position: calc(100% - 16px) 17px, calc(100% - 11px) 17px;
    background-size: 5px 5px, 5px 5px;
    background-repeat: no-repeat;
    padding-right: 30px;
  }
  .pi-control:hover { border-color: rgba(148, 163, 184, 0.42); }

  /* The label above a control: one style everywhere. */
  .pi-field-label {
    display: block;
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--text-muted);
    margin-bottom: 6px;
    white-space: nowrap;
  }

  /* The filter row: one aligned line on desktop, wrapping only between fields. */
  .pi-filter-row {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: flex-end;
  }
  .pi-filter-field { display: grid; min-width: 0; }
  .pi-filter-field-grow { flex: 1 1 240px; min-width: 200px; }
  /* CHECKPOINT 15 A6: at 640px the row becomes a COLUMN, and a flex basis of
   * 240px then applies to the HEIGHT, not the width — which opened a ~200px vertical
   * gap between the labels and the first control. Resetting both axes keeps the
   * stacked layout tight. */
  @media (max-width: 640px) {
    .pi-filter-field-grow { flex: 0 0 auto; width: 100%; min-width: 0; }
    .pi-filter-field { flex: 0 0 auto; width: 100%; }
  }

  /* Active-filter chips: removable, and they wrap under the controls. */
  .pi-active-filters {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .pi-active-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 6px 0 10px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: rgba(148, 163, 184, 0.10);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
  }
  .pi-active-chip button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    padding: 0;
  }
  .pi-active-chip button:hover { background: rgba(255, 255, 255, 0.10); color: #fff; }

  /* ---- CHECKPOINT 17 Step 5: ONE button set for the Scan popup footer ------
   *
   * Clear used the .pi-link-button class (12px, no box, 22px tall), Stop /
   * Scan all / Rescan failed or partial used an inline object (34px,
   * 12px/600, radius 8) and Scan selected used PRIMARY_BUTTON_STYLE (34px,
   * 12px/700, 10px 18px, radius 10). Three sizes, two weights and two paddings
   * in one footer.
   *
   * These four classes share the Competitor Intel geometry — 34px tall,
   * 12px/600, radius 10, same family — and differ ONLY in colour. The element
   * qualifier is required: the .pi-shell button rule sets font-size: inherit
   * at specificity 0,1,1, which would beat a bare class.
   */
  .pi-shell button.pi-btn-primary,
  .pi-shell button.pi-btn-secondary,
  .pi-shell button.pi-btn-ghost,
  .pi-shell button.pi-btn-warn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 34px;
    padding: 0 16px;
    border-radius: 10px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    line-height: 14px;
    white-space: nowrap;
    cursor: pointer;
    box-sizing: border-box;
  }
  .pi-shell button.pi-btn-primary {
    border: none;
    background: linear-gradient(135deg, #a855f7, #9333ea);
    color: #fff;
    box-shadow: 0 4px 14px rgba(168, 85, 247, 0.35);
  }
  .pi-shell button.pi-btn-secondary {
    border-color: var(--border-subtle);
    color: #fff;
  }
  .pi-shell button.pi-btn-ghost {
    border-color: transparent;
    color: var(--text-secondary);
  }
  .pi-shell button.pi-btn-warn {
    border-color: rgba(245, 158, 11, 0.4);
    color: #fcd34d;
  }
  .pi-shell button.pi-btn-primary:hover:not(:disabled) { filter: brightness(1.07); }
  .pi-shell button.pi-btn-secondary:hover:not(:disabled) {
    border-color: rgba(148, 163, 184, 0.42);
    color: #fff;
  }
  .pi-shell button.pi-btn-ghost:hover:not(:disabled) { color: #fff; }
  .pi-shell button.pi-btn-warn:hover:not(:disabled) { background: rgba(245, 158, 11, 0.10); }
  .pi-shell button.pi-btn-primary:disabled,
  .pi-shell button.pi-btn-secondary:disabled,
  .pi-shell button.pi-btn-ghost:disabled,
  .pi-shell button.pi-btn-warn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    box-shadow: none;
  }

  /* A ghost button: bordered, quiet, never an underlined link. */
  .pi-ghost-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 40px;
    padding: 0 14px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 600;
    line-height: 1.2;
    cursor: pointer;
    white-space: nowrap;
  }
  .pi-ghost-button:hover { color: #fff; border-color: rgba(148, 163, 184, 0.42); }

  /* The "More filters" panel: 4 columns desktop, 2 tablet, 1 mobile. */
  .pi-more-filters {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
    padding: 16px;
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    background: rgba(148, 163, 184, 0.04);
  }
  @media (max-width: 1100px) {
    .pi-more-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 640px) {
    .pi-more-filters { grid-template-columns: minmax(0, 1fr); }
  }

  .pi-link-button {
    border: 0;
    background: transparent;
    /* CHECKPOINT 13 D15.6/D15.8: these are quiet CONTROLS, not links. The pink
     * accent made "Select all", "Clear" and "Rescan" read as links competing with
     * the primary action, which is what the owner rejected. They are now the
     * secondary text colour and brighten on hover, with no underline ever. */
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    padding: 2px 4px;
    border-radius: 6px;
    cursor: pointer;
    text-decoration: none;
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

  .pi-chip-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  /* Element-qualified on purpose: the ".pi-shell button" rule above has
   * specificity 0,1,1, which would otherwise beat a bare ".pi-chip" and make every
   * chip inherit 16px instead of the 12px sub-level size. */
  .pi-shell button.pi-chip,
  .pi-chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    /* Smaller than the 13px/700 tabs above them, per the sub-level rule. */
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
    cursor: pointer;
  }
  .pi-chip:hover { color: #fff; border-color: rgba(148, 163, 184, 0.42); }
  .pi-chip[aria-pressed="true"] {
    color: #fff;
    border-color: rgba(244, 63, 94, 0.35);
    background: rgba(244, 63, 94, 0.12);
  }

  /* ---- CHECKPOINT 14 D14.5: every segmented control shows its selection -----
   *
   * The owner reported that "All / Needs attention / Never scanned / Running" and
   * "Full catalogue / Tracked / Our brands only / All brands" looked identical
   * before and after a click. Several of those controls were plain buttons with no
   * selected style at all, so aria-pressed changed and nothing looked different.
   *
   * This is the shared segmented-control token: the same accent as the selected
   * chip above and the selected platform chip in Competitor Intel
   * (rgba(244,63,94,0.18) fill, #fda4af text), a 1px accent border, weight 600, a
   * distinct hover and a visible focus ring. Every segmented control and toggle in
   * Product Intel takes this class, so a new one cannot ship unstyled.
   */
  .pi-shell button.pi-segment,
  .pi-segment {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 11px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    white-space: nowrap;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
  }
  .pi-segment:hover:not([aria-pressed="true"]):not([aria-checked="true"]) {
    background: rgba(148, 163, 184, 0.10);
    border-color: rgba(148, 163, 184, 0.42);
    color: #fff;
  }
  /* The SELECTED state must out-rank the base rule above.
   *
   * The base selector .pi-shell button.pi-segment is two classes plus one element,
   * which is MORE specific than a bare .pi-segment[aria-pressed="true"] (two
   * classes). So the base rule's background:transparent and its border won every
   * time, and the selected option rendered identically to the others. That is
   * exactly the defect the owner reported. Qualifying the selected selectors with
   * the same shell + element keeps them strictly stronger, so the tint paints.
   */
  .pi-shell button.pi-segment[aria-pressed="true"],
  .pi-shell button.pi-segment[aria-checked="true"],
  .pi-segment[aria-pressed="true"],
  .pi-segment[aria-checked="true"] {
    background: rgba(244, 63, 94, 0.18);
    border-color: rgba(244, 63, 94, 0.55);
    color: #fda4af;
    font-weight: 600;
  }
  .pi-shell button.pi-segment[aria-pressed="true"]:hover,
  .pi-shell button.pi-segment[aria-checked="true"]:hover,
  .pi-segment[aria-pressed="true"]:hover,
  .pi-segment[aria-checked="true"]:hover {
    background: rgba(244, 63, 94, 0.24);
    color: #fecdd3;
  }
  .pi-shell button.pi-segment:focus-visible,
  .pi-segment:focus-visible,
  .pi-shell button.pi-segment[aria-pressed="true"]:focus-visible,
  .pi-segment[aria-pressed="true"]:focus-visible {
    outline: 2px solid rgba(244, 63, 94, 0.75);
    outline-offset: 2px;
  }
  .pi-segment:disabled { opacity: 0.45; cursor: not-allowed; }
  /* The count pill: tabular numerals so two chips never shift when a count loads. */
  .pi-chip .pi-chip-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 22px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.07);
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum" 1;
    color: inherit;
  }

  .pi-control {
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: rgba(8, 10, 15, 0.6);
    color: var(--text-primary);
    padding: 7px 9px;
    font-size: 12px;
    min-height: 34px;
  }
  /* ---- CHECKPOINT 13 D15.9: the professional price table -------------------
   *
   * Sticky header, uppercase 12px muted labels with letter spacing, 60px rows,
   * a hover highlight and subtle dividers. No zebra striping and no red/amber/
   * green bars: the tint on a gap is a small pill, not a row-wide signal.
   */
  .pi-table-wrap {
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    overflow: hidden;
    background: rgba(148, 163, 184, 0.03);
  }
  .pi-table-scroll { overflow-x: auto; max-height: 72vh; overflow-y: auto; }
  .pi-table { width: 100%; border-collapse: separate; border-spacing: 0; }
  .pi-table thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    text-align: left;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
    padding: 12px 10px;
    background: rgba(11, 14, 20, 0.98);
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
  }
  .pi-table thead th.pi-num { text-align: right; }
  .pi-table tbody td {
    padding: 10px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.10);
    font-size: 13px;
    color: var(--text-primary);
    vertical-align: middle;
    height: 60px;
    box-sizing: border-box;
  }
  .pi-table tbody tr:last-child td { border-bottom: 0; }
  .pi-table tbody tr.pi-row:hover td { background: rgba(148, 163, 184, 0.05); }
  .pi-table tbody tr.pi-row { cursor: pointer; }
  /* D1: the row is a click target now, so it also gets a keyboard-visible focus ring.
     :focus-visible on a table row needs the row to be focusable, which the chevron
     button already provides, so the ring is drawn on the row while the button holds
     focus. Only the background and an inset ring change: nothing that affects layout. */
  .pi-table tbody tr.pi-row:focus-within td {
    background: rgba(148, 163, 184, 0.07);
    box-shadow: inset 0 0 0 1px rgba(244, 63, 94, 0.35);
  }
  /* D1: the mobile card is the same click target. A pointer cursor plus a hover tint;
     no padding, margin or border-width change, so toggling never shifts the layout. */
  .pi-clickable { cursor: pointer; }
  .pi-clickable:hover { border-color: rgba(148, 163, 184, 0.32); }
  .pi-clickable:focus-within {
    border-color: rgba(244, 63, 94, 0.35);
    box-shadow: 0 0 0 1px rgba(244, 63, 94, 0.25);
  }
  .pi-table-sort {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    cursor: pointer;
    padding: 0;
  }
  .pi-table-sort[data-active="true"] { color: #fff; }
  .pi-table-sort .pi-sort-arrow { font-size: 10px; opacity: 0.9; }

  /* The product cell: a 40px thumb, a one-line name, a muted brand · size line. */
  .pi-product-cell { display: flex; gap: 12px; align-items: center; min-width: 0; }
  .pi-product-name {
    color: #fff;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 340px;
  }
  .pi-product-sub { font-size: 12px; color: var(--text-muted); margin-top: 2px; white-space: nowrap; }

  /* The gap pill: arrow + amount, subtle tint, never a full-row bar. */
  .pi-gap-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    border-radius: 999px;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum" 1;
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    border: 1px solid transparent;
  }
  .pi-gap-pill[data-tone="cheaper"] {
    color: #fca5a5;
    background: rgba(239, 68, 68, 0.10);
    border-color: rgba(239, 68, 68, 0.28);
  }
  .pi-gap-pill[data-tone="tie"] {
    color: #e2e8f0;
    background: rgba(148, 163, 184, 0.12);
    border-color: rgba(148, 163, 184, 0.30);
  }
  .pi-gap-pill[data-tone="cheapest"] {
    color: #86efac;
    background: rgba(34, 197, 94, 0.10);
    border-color: rgba(34, 197, 94, 0.28);
  }
  .pi-gap-pill[data-tone="none"] {
    color: var(--text-muted);
    background: rgba(148, 163, 184, 0.08);
    border-color: rgba(148, 163, 184, 0.22);
  }

  /* The expanded row: one card per variant with its own small offers table. */
  .pi-expanded {
    background: rgba(8, 10, 15, 0.55);
    padding: 14px 16px 18px 52px;
    display: grid;
    gap: 12px;
  }
  .pi-variant-card {
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.015);
  }
  .pi-variant-head {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    align-items: baseline;
    padding: 10px 12px;
    background: rgba(148, 163, 184, 0.06);
    font-size: 12px;
    color: var(--text-secondary);
  }
  /* D3: the small variant badge that keeps multi-variant cards distinguishable now
     that the title, size and SKU are no longer repeated in the header. */
  .pi-variant-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 8px;
    border-radius: 999px;
    border: 1px solid rgba(148, 163, 184, 0.28);
    background: rgba(148, 163, 184, 0.10);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
  }
  .pi-offers-table { width: 100%; border-collapse: collapse; }
  .pi-offers-table th {
    text-align: left;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-muted);
    padding: 8px 12px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    white-space: nowrap;
  }
  .pi-offers-table td {
    padding: 9px 12px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.08);
    font-size: 12px;
    vertical-align: middle;
  }
  .pi-offers-table tr:last-child td { border-bottom: 0; }

  .pi-table-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .pi-pagination { display: flex; align-items: center; gap: 8px; }
  .pi-page-button {
    height: 34px;
    min-width: 34px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    font-variant-numeric: tabular-nums;
  }
  .pi-page-button:hover:not(:disabled) { color: #fff; border-color: rgba(148, 163, 184, 0.42); }
  .pi-page-button:disabled { opacity: 0.4; cursor: not-allowed; }
  .pi-page-button[aria-current="page"] {
    color: #fff;
    background: rgba(255, 255, 255, 0.08);
    border-color: var(--border-subtle);
  }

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
  .pi-tag-live { border-color: rgba(56, 189, 248, 0.40); background: rgba(56, 189, 248, 0.10); color: #7dd3fc; }

  .pi-progress-overall-track {
    height: 4px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    overflow: hidden;
  }
  .pi-progress-overall-fill {
    height: 100%;
    border-radius: 999px;
    background: #34d399;
    transition: width 220ms ease;
  }
  .pi-progress-current {
    padding: 10px 12px;
    border-radius: 10px;
    background: rgba(8, 10, 15, 0.55);
    border: 1px solid rgba(148, 163, 184, 0.14);
  }
  .pi-disclosure {
    border-radius: 8px;
  }
  .pi-disclosure-summary {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    list-style: none;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
    padding: 4px 2px;
    user-select: none;
  }
  .pi-disclosure-summary::-webkit-details-marker { display: none; }
  .pi-disclosure-summary:hover { color: #fff; }
  .pi-disclosure-chevron { transition: transform 150ms ease; }
  .pi-disclosure[open] .pi-disclosure-chevron { transform: rotate(180deg); }

  .pi-price-cards,
  .pi-changes-cards,
  .pi-brand-cards { display: none; }
  .pi-filters-toggle { display: none; }

  /* Scan popup: one 56px row per store with a custom checkbox and ONE icon
   * action. CHECKPOINT 13 D15.8. */
  .pi-scan-list { display: grid; gap: 2px; }
  .pi-scan-row {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    gap: 12px;
    align-items: center;
    min-height: 58px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid transparent;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease;
  }
  .pi-scan-row[data-disabled="true"] { cursor: default; }
  .pi-scan-row:hover { background: rgba(148, 163, 184, 0.06); }
  .pi-scan-row[data-selected="true"] {
    background: rgba(148, 163, 184, 0.08);
    border-color: rgba(148, 163, 184, 0.24);
    box-shadow: inset 3px 0 0 #a855f7;
  }
  .pi-scan-row:focus-within { outline: 2px solid rgba(168, 85, 247, 0.75); outline-offset: 2px; }
  .pi-scan-meta {
    margin-top: 4px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 0;
    font-size: 12px;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .pi-scan-meta > span:not(:last-child)::after {
    content: "·";
    margin: 0 8px;
    opacity: 0.55;
  }
  /* The custom checkbox: a real button with aria-checked, so it carries the app
   * style instead of the browser's native white box. */
  .pi-checkbox {
    width: 18px;
    height: 18px;
    border-radius: 5px;
    border: 1px solid rgba(148, 163, 184, 0.55);
    background: rgba(8, 10, 15, 0.7);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    cursor: pointer;
    padding: 0;
    flex-shrink: 0;
  }
  .pi-checkbox[aria-checked="true"] {
    background: linear-gradient(135deg, #a855f7, #9333ea);
    border-color: transparent;
  }
  .pi-checkbox:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .pi-shell button.pi-details-button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid rgba(148, 163, 184, 0.28);
    background: rgba(148, 163, 184, 0.06);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .pi-shell button.pi-details-button:hover {
    color: #fff;
    border-color: rgba(148, 163, 184, 0.48);
    background: rgba(148, 163, 184, 0.14);
  }
  .pi-details-panel {
    flex-basis: 100%;
    margin-top: 8px;
    padding: 12px;
    border-radius: 10px;
    border: 1px solid rgba(148, 163, 184, 0.20);
    background: rgba(8, 10, 15, 0.78);
    color: var(--text-secondary);
    white-space: normal;
  }
  .pi-details-header {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .pi-details-summary {
    margin: 8px 0 0;
    font-size: 12px;
    line-height: 1.55;
    color: var(--text-primary);
  }
  .pi-details-facts {
    margin: 10px 0 0;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 8px 14px;
    padding-top: 8px;
    border-top: 1px solid rgba(148, 163, 184, 0.12);
  }
  .pi-details-fact dt {
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }
  .pi-details-fact dd {
    margin: 2px 0 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
  }
  .pi-details-tech {
    margin-top: 6px;
    padding: 8px 10px;
    border-radius: 8px;
    background: rgba(148, 163, 184, 0.06);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11px;
    color: var(--text-muted);
    overflow-wrap: anywhere;
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }
  .pi-scan-row-actions { display: flex; align-items: center; gap: 4px; }
  .pi-icon-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    border: 1px solid rgba(148, 163, 184, 0.34);
    background: rgba(148, 163, 184, 0.08);
    color: #e2e8f0;
    cursor: pointer;
    padding: 0;
    transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
  }
  .pi-icon-action:hover:not(:disabled) {
    color: #fff;
    background: rgba(148, 163, 184, 0.16);
    border-color: rgba(148, 163, 184, 0.55);
  }
  .pi-icon-action:disabled {
    opacity: 0.45;
    border-color: rgba(148, 163, 184, 0.22);
    background: rgba(148, 163, 184, 0.04);
    cursor: not-allowed;
  }
  .pi-icon-action[data-tone="stop"] {
    color: #fcd34d;
    border-color: rgba(245, 158, 11, 0.48);
    background: rgba(245, 158, 11, 0.10);
  }

  /* The dialog: header and footer fixed, the middle scrolls, and the footer is
   * OPAQUE so rows can never show through it. */
  .pi-scan-dialog {
    display: flex;
    flex-direction: column;
    width: min(880px, 100%);
    max-height: calc(100vh - 40px);
    background: rgba(11, 14, 20, 0.99);
    border: 1px solid var(--border-subtle);
    border-radius: 16px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.58);
    overflow: hidden;
  }
  .pi-scan-dialog-header {
    padding: 20px 20px 14px;
    flex: 0 0 auto;
    border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  }
  .pi-shell.pi-scan-dialog button.pi-segment[aria-pressed="true"],
  .pi-shell.pi-scan-dialog button.pi-segment[aria-checked="true"] {
    background: rgba(168, 85, 247, 0.18);
    border-color: rgba(168, 85, 247, 0.55);
    color: #e9d5ff;
  }
  .pi-shell.pi-scan-dialog button.pi-segment[aria-pressed="true"]:hover,
  .pi-shell.pi-scan-dialog button.pi-segment[aria-checked="true"]:hover {
    background: rgba(168, 85, 247, 0.24);
    color: #f3e8ff;
  }
  .pi-shell.pi-scan-dialog button.pi-segment:focus-visible {
    outline: 2px solid rgba(168, 85, 247, 0.75);
    outline-offset: 2px;
  }
  .pi-scope-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
    padding: 12px;
    border-radius: 10px;
    border: 1px solid rgba(148, 163, 184, 0.14);
    background: rgba(148, 163, 184, 0.04);
  }
  .pi-scope-block { min-width: 0; }
  .pi-scan-bottom-group {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid rgba(148, 163, 184, 0.12);
    display: grid;
    gap: 10px;
  }
  .pi-tracked-list {
    margin-top: 8px;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 6px 16px;
    padding: 10px 12px;
    border-radius: 8px;
    background: rgba(8, 10, 15, 0.55);
    border: 1px solid rgba(148, 163, 184, 0.12);
  }
  .pi-tracked-item {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    color: var(--text-muted);
  }
  .pi-scan-helper-line {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding-top: 4px;
  }
  .pi-details-link {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border-radius: 7px;
    border: 1px solid rgba(148, 163, 184, 0.26);
    background: rgba(148, 163, 184, 0.06);
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 600;
    text-decoration: none;
    white-space: nowrap;
  }
  .pi-details-link:hover {
    color: #fff;
    border-color: rgba(148, 163, 184, 0.45);
    background: rgba(148, 163, 184, 0.14);
  }
  .pi-scan-skeletons { display: grid; gap: 6px; padding: 4px 0; }
  .pi-scan-skeleton {
    height: 58px;
    border-radius: 10px;
    background: rgba(148, 163, 184, 0.08);
    border: 1px solid rgba(148, 163, 184, 0.10);
  }
  .pi-scan-empty {
    padding: 24px 16px;
    text-align: center;
    font-size: 12px;
    color: var(--text-muted);
    border-radius: 10px;
    border: 1px dashed rgba(148, 163, 184, 0.22);
  }
  .pi-scan-dialog-body {
    padding: 14px 20px 18px;
    scroll-padding-top: 14px;
    overflow-y: auto;
    overflow-x: hidden;
    flex: 1 1 auto;
    min-height: 0;
  }
  .pi-scan-dialog-footer {
    flex: 0 0 auto;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 14px 20px;
    border-top: 1px solid rgba(148, 163, 184, 0.18);
    /* Opaque, not a gradient: the previous footer let row text show through. */
    background: rgba(11, 14, 20, 0.995);
    backdrop-filter: blur(8px);
  }
  .pi-shell .pi-scan-dialog-footer button.pi-btn-primary,
  .pi-shell .pi-scan-dialog-footer button.pi-btn-secondary,
  .pi-shell .pi-scan-dialog-footer button.pi-btn-ghost,
  .pi-shell .pi-scan-dialog-footer button.pi-btn-warn {
    min-height: 44px;
    height: auto;
    padding: 0 16px;
  }
  .pi-shell .pi-scan-dialog-footer button.pi-btn-warn {
    border-color: transparent;
    background: linear-gradient(135deg, #f59e0b, #d97706);
    color: #111827;
    font-weight: 700;
    box-shadow: 0 4px 14px rgba(245, 158, 11, 0.28);
  }
  .pi-shell .pi-scan-dialog-footer button.pi-btn-warn:hover:not(:disabled) {
    filter: brightness(1.06);
    background: linear-gradient(135deg, #f59e0b, #d97706);
  }
  /* Our own catalogue sits above the competitors and has no checkbox. */
  .pi-own-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  /* ---- CHECKPOINT 15 A3: the Brand Presence matrix -------------------------
   *
   * The table is wide (one column per store), so it scrolls INSIDE its own
   * container and never the page. Brand and our-store columns are pinned while the
   * store columns scroll, and a soft shadow at the pinned edge is the affordance
   * that tells a reader more columns exist — the previous version clipped the last
   * column with no sign at all.
   */
  .pi-matrix-wrap {
    position: relative;
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    overflow: hidden;
    background: rgba(148, 163, 184, 0.03);
  }
  .pi-matrix-scroll {
    overflow: auto;
    max-height: 74vh;
    /* Keeps the scrollbar visible on a wide table instead of hiding it. */
    scrollbar-width: thin;
  }
  .pi-matrix-scroll::-webkit-scrollbar { height: 10px; width: 10px; }
  .pi-matrix-scroll::-webkit-scrollbar-thumb {
    background: rgba(148, 163, 184, 0.30);
    border-radius: 999px;
  }
  .pi-matrix { border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%; }
  .pi-matrix th,
  .pi-matrix td {
    box-sizing: border-box;
    border-bottom: 1px solid rgba(148, 163, 184, 0.10);
    padding: 0 10px;
    height: 56px;
    vertical-align: middle;
  }
  .pi-matrix thead th {
    position: sticky;
    top: 0;
    z-index: 3;
    background: rgba(11, 14, 20, 0.99);
    border-bottom: 1px solid var(--border-subtle);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    text-transform: uppercase;
    white-space: nowrap;
    text-align: center;
  }
  /* The pinned brand column. Its z-index is above the store columns and below the
   * header, so it stays put while the body scrolls in both directions. */
  .pi-matrix .pi-col-brand {
    position: sticky;
    left: 0;
    z-index: 2;
    min-width: 232px;
    max-width: 232px;
    background: #0b0e14;
    text-align: left;
  }
  .pi-matrix thead .pi-col-brand { z-index: 4; }
  /* Our store is pinned next to the brand, with an accent edge and a very light
   * tint — never the solid red block the owner rejected. */
  .pi-matrix .pi-col-own {
    position: sticky;
    left: 232px;
    z-index: 2;
    background: rgba(244, 63, 94, 0.045);
    box-shadow: inset 1px 0 0 rgba(244, 63, 94, 0.28), inset -1px 0 0 rgba(244, 63, 94, 0.28);
  }
  .pi-matrix thead .pi-col-own { z-index: 4; background: #0f1118; }
  /* The shadow that appears once the pinned columns are over scrolled content. */
  .pi-matrix .pi-col-own::after {
    content: "";
    position: absolute;
    top: 0;
    right: -10px;
    width: 10px;
    height: 100%;
    pointer-events: none;
    background: linear-gradient(to right, rgba(0, 0, 0, 0.42), rgba(0, 0, 0, 0));
    opacity: 0;
    transition: opacity 120ms ease;
  }
  .pi-matrix-scroll[data-scrolled="true"] .pi-matrix .pi-col-own::after { opacity: 1; }
  .pi-matrix tbody tr:hover td { background: rgba(148, 163, 184, 0.05); }
  .pi-matrix tbody tr:hover .pi-col-brand { background: #0e1119; }
  .pi-matrix tbody tr:hover .pi-col-own { background: rgba(244, 63, 94, 0.075); }

  /* A store cell: "in stock / total" centred, tabular, on a single-hue intensity
   * by the in-stock share. No red/amber/green traffic lights. */
  .pi-matrix-cell {
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum" 1;
    text-align: center;
    font-size: 12px;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .pi-matrix-cell[data-share="0"] { color: var(--text-muted); }
  .pi-matrix-cell[data-share="1"] { background: rgba(148, 163, 184, 0.07); }
  .pi-matrix-cell[data-share="2"] { background: rgba(148, 163, 184, 0.11); }
  .pi-matrix-cell[data-share="3"] { background: rgba(148, 163, 184, 0.16); }
  .pi-matrix-cell[data-share="4"] { background: rgba(148, 163, 184, 0.22); color: #fff; }
  /* CHECKPOINT 15 A3: our store keeps its ACCENT tint even when the intensity rule
   * also matches. Both selectors are .pi-matrix-cell[data-share], so the later rule
   * used to win and our column turned grey — the column lost the one thing that
   * identifies it. Qualified with the column class so the accent always applies. */
  .pi-matrix-cell.pi-col-own[data-share="0"],
  .pi-matrix-cell.pi-col-own[data-share="1"],
  .pi-matrix-cell.pi-col-own[data-share="2"],
  .pi-matrix-cell.pi-col-own[data-share="3"],
  .pi-matrix-cell.pi-col-own[data-share="4"] {
    background: rgba(244, 63, 94, 0.075);
    color: var(--text-secondary);
  }
  .pi-matrix tbody tr:hover .pi-matrix-cell.pi-col-own { background: rgba(244, 63, 94, 0.105); }
  .pi-matrix-missing { color: var(--text-muted); }

  /* The pinned brand cell: a 15px name and ONE muted line. */
  .pi-matrix-brand {
    display: grid;
    gap: 2px;
    min-width: 0;
    border: 0;
    background: transparent;
    color: #fff;
    text-align: left;
    padding: 0;
    cursor: pointer;
    font-family: var(--font-sans);
    width: 100%;
  }
  .pi-matrix-brand-name {
    font-size: 15px;
    font-weight: 600;
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pi-matrix-brand-sub {
    font-size: 11px;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pi-matrix-sort {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    cursor: pointer;
    padding: 2px;
  }
  .pi-matrix-sort[data-active="true"] { color: #fff; }

  /* The collapsed "Not found at any competitor" group. */
  .pi-matrix-group {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 12px;
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    background: rgba(148, 163, 184, 0.04);
    padding: 0 14px;
    height: 44px;
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    width: 100%;
  }
  .pi-matrix-group:hover { background: rgba(148, 163, 184, 0.08); color: #fff; }

  /* The compact legend: one line, with the detail in a popover. */
  .pi-legend {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--text-muted);
  }
  .pi-legend-pop {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 20;
    width: min(380px, 84vw);
    padding: 12px 14px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: rgba(11, 14, 20, 0.99);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
    font-size: 12px;
    line-height: 1.55;
    color: var(--text-secondary);
  }

  /* Mobile brand card: store chips, and the missing stores behind a toggle. */
  .pi-brand-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: rgba(148, 163, 184, 0.08);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .pi-brand-chip[data-own="true"] {
    border-color: rgba(244, 63, 94, 0.38);
    background: rgba(244, 63, 94, 0.10);
    color: #fff;
  }

  @keyframes pi-spin { to { transform: rotate(360deg); } }

  /* Scan progress: a determinate bar when the expected page count is known,
   * and an indeterminate shimmer when it is not. One geometry for both. */
  .pi-progress-track {
    position: relative;
    height: 8px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.06);
    overflow: hidden;
  }
  .pi-progress-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #06b6d4, #a855f7);
    transition: width 220ms ease;
  }
  .pi-progress-indeterminate {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 35%;
    border-radius: 999px;
    background: linear-gradient(90deg, rgba(168, 85, 247, 0.10), #a855f7, rgba(6, 182, 212, 0.30));
    animation: pi-shimmer 1.4s ease-in-out infinite;
  }
  @keyframes pi-shimmer {
    0% { left: -35%; }
    100% { left: 100%; }
  }
  @media (prefers-reduced-motion: reduce) {
    .pi-progress-indeterminate {
      animation: none;
      left: 0;
      width: 100%;
      opacity: 0.45;
    }
    .pi-progress-fill,
    .pi-progress-overall-fill,
    .pi-disclosure-chevron,
    .pi-segment,
    .pi-icon-action,
    .pi-scan-row {
      transition: none;
    }
  }
  .pi-store-chip { white-space: nowrap; }
  .pi-banner { font-family: var(--font-sans); }
  .pi-banner button.pi-btn-primary,
  .pi-banner button.pi-btn-secondary,
  .pi-banner button.pi-btn-ghost { height: 28px; padding: 0 10px; font-size: 11px; }

  @media (max-width: 900px) {
    .pi-shell { padding: 18px 14px 40px; }
    .pi-tab { padding: 7px 10px; font-size: 12px; }
    .pi-price-table { display: none; }
    .pi-price-cards { display: grid; gap: 12px; margin-top: 14px; }
    .pi-filters-toggle { display: inline-flex; align-items: center; }
    .pi-filters-panel[data-open="false"] { display: none; }
    /* The status card stacks: stat blocks wrap under the status pill, and the
     * actions go full width beneath them. */
    .pi-status-card { flex-direction: column; align-items: stretch; gap: 16px !important; }
    .pi-status-main { flex-direction: column; align-items: stretch; gap: 16px !important; }
    .pi-status-stats { display: grid !important; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px !important; }
    .pi-status-stats > div { padding-left: 0 !important; border-left: 0 !important; border-top: 1px solid var(--border-subtle); padding-top: 12px; }
    .pi-status-actions { justify-content: flex-start; }
    .pi-expanded { padding: 12px; }
  }
  @media (max-width: 700px) {
    .pi-changes-table, .pi-brands-matrix { display: none; }
    .pi-changes-cards, .pi-brand-cards { display: grid; gap: 10px; margin-top: 12px; }
    .pi-brands-hint { display: none; }
    /* The scan row keeps its action on the same line; the columns shrink. */
    .pi-scan-row { grid-template-columns: 20px minmax(0, 1fr) auto; }
  }
  @media (max-width: 640px) {
    .pi-evidence { max-width: 100%; overflow-x: auto; }
    .pi-evidence table { min-width: 0; width: 100%; table-layout: fixed; }
    .pi-evidence td, .pi-evidence th { word-break: break-word; font-size: 11px; }
    .pi-review-grid { grid-template-columns: 1fr !important; }
    .pi-shell h1 { font-size: 20px !important; }
    .pi-product-name { max-width: 100%; }
    .pi-status-stats { grid-template-columns: minmax(0, 1fr); }
    /* The tab strip scrolls horizontally at 390px, which clipped the third tab
     * with no sign that more existed. Give it a visible scrollbar and a fade so the
     * strip reads as scrollable rather than truncated. */
    .pi-tabs {
      scrollbar-width: thin;
      -webkit-overflow-scrolling: touch;
    }
    .pi-tabs::-webkit-scrollbar { height: 3px; }
    .pi-tabs::-webkit-scrollbar-thumb {
      background: rgba(148, 163, 184, 0.35);
      border-radius: 999px;
    }
    /* Tabs shrink so all four fit where they can, and stay readable where they
     * cannot. */
    .pi-shell [role="tab"] {
      padding: 7px 9px !important;
      font-size: 11.5px !important;
      flex: 0 0 auto;
    }
    .pi-shell [role="tab"] span:not([class]) { white-space: nowrap; }
    .pi-filter-row { flex-direction: column; align-items: stretch; }
    .pi-filter-row .pi-filter-field,
    .pi-filter-row .pi-ghost-button { width: 100%; }
    .pi-filter-row .pi-control,
    .pi-filter-row select.pi-control { width: 100%; }
    /* Scan popup becomes a full-height sheet on a phone. */
    .pi-scan-dialog {
      width: 100%;
      max-height: 100vh;
      height: 100vh;
      border-radius: 0;
    }
    .pi-scan-dialog-footer { flex-direction: column; align-items: stretch; }
    .pi-scan-dialog-footer > div { width: 100%; }
    .pi-scan-dialog-footer button { width: 100%; justify-content: center; }
  }
`;
