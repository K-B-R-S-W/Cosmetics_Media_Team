"use client";

import { useEffect, useState } from "react";
import { ImageOff } from "lucide-react";

/**
 * The card cover, with an honest empty state.
 *
 * `cover_url` is a short-lived presigned link, so it can legitimately be null
 * (storage not configured, a presign that failed, an item scanned before the
 * cover was cached) and it can also expire while the page is open. In both cases
 * the card shows a neutral "No preview" tile with an icon — never a dark box with
 * a lone play triangle, which reads as a broken player.
 *
 * `overlay` (likes, play badge) is only rendered over a real image.
 */
export default function TrendCover({ url, alt = "", className, overlay = null, testId }) {
  const [failed, setFailed] = useState(false);

  // A different item reusing this component must get a fresh chance at loading.
  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!url || failed) {
    return (
      <div
        className={`${className || ""} tr-cover-empty`}
        data-testid={testId ? `${testId}-placeholder` : "trend-cover-placeholder"}
        aria-label="No preview available"
      >
        <ImageOff size={20} aria-hidden="true" />
        <span>No preview</span>
      </div>
    );
  }

  return (
    <>
      <img
        className={className}
        src={url}
        alt={alt}
        loading="lazy"
        data-testid={testId}
        onError={() => setFailed(true)}
      />
      {overlay}
    </>
  );
}
