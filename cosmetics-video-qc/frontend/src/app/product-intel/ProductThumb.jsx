"use client";

import { useEffect, useState } from "react";

/**
 * A product thumbnail.
 *
 * CHECKPOINT 11C 1.7: when `url` is given the image is loaded BY THE BROWSER
 * straight from the store's CDN — the server never fetches, resizes, caches or
 * proxies it, and no extra request is made to any store. The rules the owner set
 * are all here:
 *
 *   * lazy loading for rows below the fold (`loading="lazy"`)
 *   * explicit `width`/`height` so the layout never shifts
 *   * `referrerPolicy="no-referrer"` so the store sees no referrer from us
 *   * `decoding="async"` so a slow image cannot block the row
 *   * `alt` text
 *
 * On an error, or with no URL at all, it falls back to the initials placeholder
 * and NOT a broken-image icon: the <img> is unmounted on error.
 */
export default function ProductThumb({ name = "", url = null, size = 36 }) {
  const [failed, setFailed] = useState(false);

  // A new URL is a new attempt: without this, a recycled row would keep showing
  // the placeholder from the previous product.
  useEffect(() => {
    setFailed(false);
  }, [url]);

  const initials = String(name)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();

  const frame = {
    display: "inline-grid",
    placeItems: "center",
    width: size,
    height: size,
    flex: `0 0 ${size}px`,
    borderRadius: 9,
    overflow: "hidden",
    background: "linear-gradient(135deg, rgba(6,182,212,0.22), rgba(var(--accent-2-rgb),0.18))",
    border: "1px solid rgba(148,163,184,0.22)",
  };

  if (url && !failed) {
    return (
      <span style={frame}>
        <img
          src={url}
          alt={name ? `Image of ${name}` : "Product image"}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          style={{ width: size, height: size, objectFit: "cover", display: "block" }}
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{
        ...frame,
        color: "#a5f3fc",
        fontSize: Math.max(10, Math.round(size * 0.3)),
        fontWeight: 800,
        letterSpacing: 0.4,
      }}
    >
      {initials || "PI"}
    </span>
  );
}
