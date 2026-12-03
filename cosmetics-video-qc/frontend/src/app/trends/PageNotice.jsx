"use client";

import { Info } from "lucide-react";

/**
 * The one inline notice used by the Trends page.
 *
 * A tinted icon + aligned text, never a hand-rolled flex row. `compact` is for a
 * notice nested inside the progress card; the default is the full-width page row.
 */
export default function PageNotice({
  tone = "info",
  icon: Icon = Info,
  children,
  testId,
  role = "status",
  compact = false,
}) {
  return (
    <div
      className={`tr-page-notice${compact ? " tr-page-notice-compact" : ""}`}
      data-tone={tone}
      role={role}
      data-testid={testId}
    >
      <span className="tr-page-notice-icon" aria-hidden="true">
        <Icon size={compact ? 14 : 16} />
      </span>
      <span className="tr-page-notice-text">{children}</span>
    </div>
  );
}
