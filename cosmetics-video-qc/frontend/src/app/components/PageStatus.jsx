/**
 * RUN 15 / F2-12: one page-level live region.
 *
 * The four main pages had no always-present announcement area: their `role="alert"`
 * and `role="status"` nodes only exist while an error or notice is on screen, so a
 * screen-reader user got no page-level "ready" / "saving" / "updated" cue at all.
 *
 * This is ONE visually hidden polite region per page. The caller passes a short,
 * stable state word derived from state the page ALREADY tracks (loading, ready, saved,
 * failed) - never a value that changes on every poll, so the analyzer's 5 s refresh
 * and the competitors' 4 s refresh do not narrate themselves.
 *
 * Visually hidden, not `display:none`: an element that is not rendered is not
 * announced either.
 */
export default function PageStatus({ message }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="page-status"
      style={{
        position: "absolute",
        width: "1px",
        height: "1px",
        padding: 0,
        margin: "-1px",
        overflow: "hidden",
        clip: "rect(0 0 0 0)",
        whiteSpace: "nowrap",
        border: 0,
      }}
    >
      {message}
    </div>
  );
}
