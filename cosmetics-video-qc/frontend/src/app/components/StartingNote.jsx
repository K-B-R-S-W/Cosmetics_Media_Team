"use client";

import { useEffect, useState } from "react";
import {
  STARTING_NOTE_DELAY_MS,
  STARTING_NOTE_TEXT,
  shouldShowStartingNote,
} from "@/lib/onDemandWorker";

export default function StartingNote({
  enabled = false,
  queued = false,
  since = null,
  testId = "starting-note",
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!enabled || !queued || !since) {
      setVisible(false);
      return undefined;
    }
    if (shouldShowStartingNote({ enabled, queued, since })) {
      setVisible(true);
      return undefined;
    }
    const started = new Date(since).getTime();
    if (!Number.isFinite(started)) {
      setVisible(false);
      return undefined;
    }
    setVisible(false);
    const remaining = Math.max(0, STARTING_NOTE_DELAY_MS - (Date.now() - started)) + 10;
    const timer = setTimeout(() => setVisible(true), remaining);
    return () => clearTimeout(timer);
  }, [enabled, queued, since]);

  if (!visible || !enabled || !queued) return null;

  return (
    <div
      role="status"
      data-testid={testId}
      style={{
        marginBottom: "20px",
        padding: "12px 16px",
        borderRadius: "10px",
        background: "rgba(148,163,184,0.10)",
        border: "1px solid rgba(148,163,184,0.28)",
        color: "var(--text-secondary)",
        fontSize: "12px",
        fontWeight: "600",
      }}
    >
      {STARTING_NOTE_TEXT}
    </div>
  );
}
