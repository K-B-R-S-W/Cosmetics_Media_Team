"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";

import { decideSuggestion, getStoreSearch, startStoreSearch } from "@/lib/productIntel/api.js";
import { invalidate } from "@/lib/productIntel/cache.js";
import { formatLkr } from "@/lib/productIntel/format.js";

import PanelShell from "./PanelShell.jsx";
import ProductThumb from "./ProductThumb.jsx";

const POLL_MS = 2000;
const QUEUED_TOO_LONG_SEC = 120;
const ACTIVE = new Set(["queued", "running"]);

function storeView(store, running) {
  if (store.status === "queued") return { label: running ? "Searching…" : "Waiting", tone: "pi-tag-live" };
  if (store.status === "found") return { label: `${store.found} found`, tone: "pi-tag-ok" };
  if (store.status === "none") return { label: "No new listings found", tone: "" };
  if (store.status === "already_matched") return { label: "Already matched, not searched", tone: "" };
  if (store.status === "skipped") return { label: "Skipped", tone: "pi-tag-warn" };
  if (store.status === "blocked") return { label: "Blocked, try later", tone: "pi-tag-warn" };
  return { label: "Failed", tone: "pi-tag-bad" };
}

function Suggestion({ item, busy, onDecide }) {
  return (
    <li
      style={{ display: "flex", gap: 10, padding: "9px 0", borderTop: "1px solid var(--border-subtle)" }}
      data-testid="suggestion"
    >
      <ProductThumb name={item.title} url={item.image_url} size={44} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <span style={{ color: "#fff", flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere" }}>
            {item.title}
          </span>
          <span style={{ color: "#fff", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
            {formatLkr(item.price)}
          </span>
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer" className="pi-link-button" aria-label="Open listing">
              <ExternalLink size={13} />
            </a>
          ) : null}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4, alignItems: "center" }}>
          <span className="pi-small">
            Size: {item.size_text || "not stated"}
            {item.for_size ? ` · compared with our ${item.for_size}` : ""}
            {item.stock_state === "out_of_stock" ? " · out of stock" : ""}
          </span>
          {item.flags.map((flag) => (
            <span className="pi-tag pi-tag-warn" key={flag.code} data-testid="suggestion-flag">
              {flag.label}
            </span>
          ))}
          {!item.can_accept ? <span className="pi-tag pi-tag-bad">Different barcode</span> : null}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 8, justifyContent: "flex-end" }}>
          <button
            type="button"
            className="pi-ghost-button"
            disabled={busy || !item.can_accept}
            style={item.can_accept ? undefined : { opacity: 0.4, cursor: "not-allowed" }}
            onClick={() => onDecide(item, "confirm")}
          >
            Accept
          </button>
          <button type="button" className="pi-ghost-button" disabled={busy} onClick={() => onDecide(item, "reject")}>
            Reject
          </button>
        </div>
      </div>
    </li>
  );
}

export default function SearchStoresPanel({ target, onClose, onChanged }) {
  const [product, setProduct] = useState(null);
  const [result, setResult] = useState(null);
  const [wakeNote, setWakeNote] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [decided, setDecided] = useState([]);
  const [attempt, setAttempt] = useState(0);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!target) return undefined;
    let active = true;
    let timer = null;
    setProduct({ id: target.productId, title: target.title });
    setResult(null);
    setWakeNote(null);
    setError(null);
    setDecided([]);

    const poll = async (searchId) => {
      try {
        const next = await getStoreSearch(searchId);
        if (!active) return;
        setError(null);
        setResult(next);
        if (ACTIVE.has(next.search.status)) timer = setTimeout(() => poll(searchId), POLL_MS);
      } catch (failure) {
        if (active) setError(failure.message);
      }
    };

    (async () => {
      try {
        const started = await startStoreSearch({ productId: target.productId });
        if (!active) return;
        setProduct(started.product);
        if (started.wake && !started.wake.started) setWakeNote(started.wake.message || null);
        poll(started.search.id);
      } catch (failure) {
        if (active) setError(failure.message);
      }
    })();

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [target, attempt]);

  if (!target) return null;

  const decide = async (item, decision) => {
    setBusy(item.id);
    setError(null);
    try {
      const answer = await decideSuggestion(item.id, decision);
      setDecided((current) => [...current, { id: item.id, title: item.title, status: answer.status }]);
      invalidate("/api/product-intel/prices");
      changedRef.current?.(target.productId);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(null);
    }
  };

  const search = result?.search;
  const stores = search?.stores || [];
  const gone = new Set(decided.map((entry) => entry.id));
  const suggestions = (result?.suggestions || []).filter((item) => !gone.has(item.id));
  const done = stores.filter((store) => store.status !== "queued").length;
  let headline = "Starting the search…";
  if (search?.status === "queued") {
    if (result.waiting_for_scan) {
      headline = "Waiting for scan: a store is being scanned, and the search starts when it finishes.";
    } else if ((result.queued_for_sec || 0) >= QUEUED_TOO_LONG_SEC) {
      headline =
        `Still queued after ${Math.floor(result.queued_for_sec / 60)} minutes. The worker has not picked this up: ` +
        "it may be off, busy with other work, or not yet updated. You can close this and open it again later.";
    } else {
      headline = "Queued. Waiting for the worker to start.";
    }
  } else if (search?.status === "running") {
    headline = stores.length ? `Searching stores: ${done} of ${stores.length} done` : "Preparing the search…";
  } else if (search?.status === "complete") headline = "Search complete. Nothing is matched until you accept it.";
  else if (search?.status === "partial") headline = "Search finished, but some stores could not be searched";
  else if (search?.status === "failed") headline = search.error_message || "No store could be searched";

  return (
    <PanelShell
      title="Search stores"
      subtitle={product?.title || ""}
      onClose={onClose}
      testId="search-stores-panel"
      labelId="search-stores-title"
    >
      {error ? (
        <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 12 }}>
          {error}{" "}
          <button type="button" className="pi-link-button" onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}
      <div role="status" className={`pi-notice ${search?.status === "failed" ? "pi-notice-error" : "pi-notice-info"}`} style={{ marginTop: 12 }} data-testid="search-headline">
        {headline}
        {wakeNote && search?.status === "queued" ? ` ${wakeNote}` : ""}
      </div>

      {decided.length ? (
        <p className="pi-small" style={{ marginTop: 10, overflowWrap: "anywhere" }} data-testid="search-decided">
          {decided
            .map((entry) => `${entry.status === "accepted" ? "Accepted" : "Rejected"}: ${entry.title}`)
            .join(" · ")}
        </p>
      ) : null}

      {stores.map((store) => {
        const view = storeView(store, search.status === "running");
        const items = suggestions.filter((item) => item.store_id === store.store_id);
        return (
          <section key={store.store_id} style={{ marginTop: 12 }} data-testid={`search-store-${store.domain}`}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <strong style={{ color: "#fff" }}>{store.domain}</strong>
              <span className={`pi-tag ${view.tone}`}>{view.label}</span>
              {store.message ? <span className="pi-small">{store.message}</span> : null}
            </div>
            {items.length ? (
              <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
                {items.map((item) => (
                  <Suggestion key={item.id} item={item} busy={busy === item.id} onDecide={decide} />
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}

      {search && !ACTIVE.has(search.status) ? (
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, marginTop: 16 }}>
          <span className="pi-small" data-testid="search-credits">
            Bright Data credits used: {search.credits_used || 0}
          </span>
          <button type="button" className="pi-ghost-button" onClick={retry}>
            Search again
          </button>
        </div>
      ) : null}
    </PanelShell>
  );
}
