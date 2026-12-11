"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";
import {
  getPriceCheck,
  getProductOffers,
  startPriceCheck,
  unwrapCached,
} from "@/lib/productIntel/api.js";
import { invalidate } from "@/lib/productIntel/cache.js";
import { formatAge, formatLkr } from "@/lib/productIntel/format.js";

const POLL_MS = 2000;
/** A stopped worker takes well under this to start and claim a check. */
const QUEUED_TOO_LONG_SEC = 120;
const ACTIVE = new Set(["queued", "running"]);

const STATUS = {
  queued: { label: "Waiting", tone: "" },
  price_read: { label: "Price read", tone: "pi-tag-ok" },
  listing_gone: { label: "Listing gone", tone: "pi-tag-warn" },
  blocked: { label: "Blocked, try later", tone: "pi-tag-warn" },
  failed: { label: "Failed", tone: "pi-tag-bad" },
  unverified_currency: { label: "Unverified currency", tone: "pi-tag-warn" },
  not_matched: { label: "Not matched", tone: "" },
  added: { label: "Added", tone: "pi-tag-ok" },
  matched: { label: "Matched", tone: "pi-tag-ok" },
};

function StatusTag({ status, running }) {
  if (status === "queued" && running) return <span className="pi-tag pi-tag-live">Reading…</span>;
  const view = STATUS[status] || { label: status, tone: "" };
  return <span className={`pi-tag ${view.tone}`}>{view.label}</span>;
}

function when(iso) {
  if (!iso) return "time unknown";
  return `${new Date(iso).toLocaleString()} (${formatAge(iso)})`;
}

function comparison(price, ours) {
  if (price == null || ours == null) return null;
  const difference = Math.round(price - ours);
  if (difference === 0) return "Same as ours";
  return `${formatLkr(Math.abs(difference))} ${difference < 0 ? "cheaper than" : "dearer than"} ours`;
}

/** The worker's short codes, in words. Sentences it wrote are shown as they are. */
function reason(listing) {
  const message = listing.message || "";
  if (/^http_429/.test(message)) return "The store limits how often it can be read.";
  if (/^HTTP (404|410)$/.test(message)) return "The page is no longer on the store.";
  if (/^[a-z0-9_]+$/.test(message)) return "The store could not be read.";
  return message;
}

function Listing({ listing, isOwn, ours, running, storeStatus }) {
  const read = listing.status === "price_read";
  const moved =
    read && listing.previous_price_lkr != null && listing.previous_price_lkr !== listing.price_lkr;
  return (
    <li style={{ padding: "8px 0", borderTop: "1px solid var(--border-subtle)" }} data-testid="check-listing">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <span style={{ color: "#fff", flex: "1 1 220px", minWidth: 0, overflowWrap: "anywhere" }}>
          {listing.title || "Untitled listing"}
          {listing.variant_label ? <span className="pi-small"> · {listing.variant_label}</span> : null}
        </span>
        <span style={{ color: "#fff", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
          {formatLkr(listing.price_lkr)}
        </span>
        {listing.status !== storeStatus && listing.status !== "saved" ? (
          <StatusTag status={listing.status} running={running} />
        ) : null}
        {listing.url ? (
          <a href={listing.url} target="_blank" rel="noreferrer" className="pi-link-button" aria-label="Open listing">
            <ExternalLink size={13} />
          </a>
        ) : null}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4, alignItems: "center" }}>
        <span className="pi-small">
          {read ? `Read ${when(listing.observed_at)}` : `Last saved price, observed ${when(listing.observed_at)}`}
          {moved ? ` · was ${formatLkr(listing.previous_price_lkr)}` : ""}
          {listing.stock_state === "out_of_stock" ? " · out of stock" : ""}
          {!isOwn && comparison(listing.price_lkr, ours) ? ` · ${comparison(listing.price_lkr, ours)}` : ""}
          {listing.unverified_price != null ? ` · the store showed ${listing.unverified_price}` : ""}
          {listing.method === "brightdata_fallback" ? " · via Bright Data" : ""}
        </span>
        {listing.match_state === "pending" ? <span className="pi-tag">Unreviewed match</span> : null}
        {(listing.flags || []).map((flag) => (
          <span className="pi-tag pi-tag-warn" key={flag.code} data-testid="check-flag">
            {flag.label}
          </span>
        ))}
      </div>
      {listing.status !== "price_read" && listing.status !== "queued" && listing.message ? (
        <div className="pi-small" style={{ marginTop: 3 }}>
          {reason(listing)}
          {listing.retry_after_sec ? ` (retry after ${Math.ceil(listing.retry_after_sec)} s)` : ""}
        </div>
      ) : null}
    </li>
  );
}

function Stores({ check, adding }) {
  const running = check.status === "running";
  const stores = check.stores || [];
  const ownPrices = {};
  for (const store of stores) {
    if (!store.is_own) continue;
    for (const listing of store.listings) ownPrices[listing.own_variant_id] = listing.price_lkr;
  }
  const checked = stores.filter((store) => store.status !== "not_matched");
  const unmatched = stores.filter((store) => store.status === "not_matched");
  return (
    <>
      {checked.map((store) => (
        <section key={store.store_id} style={{ marginTop: 14 }} data-testid={`check-store-${store.domain}`}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <strong style={{ color: "#fff" }}>{store.is_own ? `Our price (${store.domain})` : store.domain}</strong>
            <StatusTag status={store.status} running={running} />
          </div>
          <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
            {store.listings.map((listing) => (
              <Listing
                key={listing.key}
                listing={listing}
                isOwn={store.is_own}
                ours={ownPrices[listing.own_variant_id]}
                running={running}
                storeStatus={store.status}
              />
            ))}
          </ul>
        </section>
      ))}
      {checked.every((store) => store.is_own) ? (
        <p style={{ marginTop: 12 }} className="pi-small" data-testid="check-no-matches">
          {adding
            ? "No match found among the saved competitor listings."
            : "No saved competitor match for this product, so only our own price was checked."}
        </p>
      ) : null}
      {unmatched.length ? (
        <p style={{ marginTop: 14 }} className="pi-small" data-testid="check-not-matched">
          {adding ? "No match found" : "Not matched"} (this does not mean they do not sell it):{" "}
          {unmatched.map((store) => store.domain).join(", ")}
        </p>
      ) : null}
    </>
  );
}

/** The matches already saved, shown until the worker has listed the stores. */
function SavedMatches({ saved }) {
  if (!saved) return <p className="pi-small">Loading saved matches…</p>;
  const offers = saved.flatMap((variant) => variant.offers || []);
  if (!offers.length) return <p className="pi-small">No verified saved match for this product.</p>;
  return (
    <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }} data-testid="check-saved">
      {offers.map((offer) => (
        <li key={offer.id} className="pi-small" style={{ padding: "5px 0" }}>
          <span style={{ color: "#fff" }}>{offer.store_domain}</span> · {offer.title} ·{" "}
          {formatLkr(offer.effective_price_lkr)} (saved)
        </li>
      ))}
    </ul>
  );
}

export default function CheckPricePanel({ target, onClose, onChanged, onCheckProduct }) {
  const open = Boolean(target);
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const [product, setProduct] = useState(null);
  const [check, setCheck] = useState(null);
  const [waitingForScan, setWaitingForScan] = useState(false);
  const [wakeNote, setWakeNote] = useState(null);
  const [queuedForSec, setQueuedForSec] = useState(0);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!target) return undefined;
    let active = true;
    let timer = null;
    setProduct(target.productId ? { id: target.productId, title: target.title } : null);
    setCheck(null);
    setSaved(null);
    setError(null);
    setWaitingForScan(false);
    setWakeNote(null);
    setQueuedForSec(0);

    const finished = (done) => {
      if (!done.changed) return;
      invalidate("/api/product-intel/prices");
      changedRef.current?.(done.own_product_id);
    };

    const poll = async (checkId) => {
      try {
        const result = await getPriceCheck(checkId);
        if (!active) return;
        setError(null);
        setCheck(result.check);
        setWaitingForScan(Boolean(result.waiting_for_scan));
        setQueuedForSec(result.queued_for_sec || 0);
        if (ACTIVE.has(result.check.status)) timer = setTimeout(() => poll(checkId), POLL_MS);
        else finished(result.check);
      } catch (failure) {
        if (active) setError(failure.message);
      }
    };

    (async () => {
      try {
        const started = await startPriceCheck(
          target.productId ? { productId: target.productId } : { url: target.url },
        );
        if (!active) return;
        setProduct(started.product);
        setCheck(started.check);
        if (started.wake && !started.wake.started) setWakeNote(started.wake.message || null);
        // Not awaited: a slow saved list must not delay the live progress.
        // A product being added has no saved matches to list yet.
        if (started.product) {
          getProductOffers(started.product.id, { force: true })
            .then((envelope) => active && setSaved(unwrapCached(envelope)?.variants || []))
            .catch(() => active && setSaved([]));
        }
        poll(started.check.id);
      } catch (failure) {
        if (active) setError(failure.message);
      }
    })();

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [target, attempt]);

  if (!open || typeof document === "undefined") return null;

  const stores = check?.stores || [];
  const done = stores.filter((store) => store.listings?.length && store.status !== "queued").length;
  const total = stores.filter((store) => store.listings?.length).length;
  const adding = Boolean(check?.product_handle);
  const ownTitle = stores.find((store) => store.is_own)?.listings?.[0]?.title;
  let headline = "Starting the check…";
  if (check?.status === "queued") {
    if (waitingForScan) {
      headline = `Waiting for scan: a store is being scanned, and ${adding ? "this" : "the check"} starts when it finishes.`;
    } else if (queuedForSec >= QUEUED_TOO_LONG_SEC) {
      headline =
        `Still queued after ${Math.floor(queuedForSec / 60)} minutes. The worker has not picked this up: ` +
        "it may be off, busy with other work, or not yet updated. Saved prices are unchanged; " +
        "you can close this and open it again later.";
    } else {
      headline = "Queued. Waiting for the worker to start.";
    }
  } else if (adding && check?.status === "running") {
    headline = "Reading the product from our store and matching it with saved listings…";
  } else if (adding && check?.status === "complete") {
    headline = "Added and matched. Competitors were not contacted: their prices below are the saved ones.";
  } else if (adding && check?.status === "failed") {
    // A bare error name means the worker has no code for this job yet.
    headline = /^[A-Za-z]*$/.test(check.error_message || "")
      ? "The worker could not add this product. It may not be updated yet."
      : check.error_message;
  } else if (check?.status === "running") {
    headline = total ? `Reading stores: ${done} of ${total} done` : "Reading saved matches…";
  } else if (check?.status === "complete") headline = "Check complete";
  else if (check?.status === "partial") headline = "Check finished, but some listings were not read";
  else if (check?.status === "failed") headline = check.error_message || "The check could not read any listing";

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 240,
        background: "rgba(0,0,0,0.66)",
        backdropFilter: "blur(2px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="check-price-title"
        tabIndex={-1}
        style={{
          width: "min(860px, 100%)",
          maxHeight: "90vh",
          overflowY: "auto",
          fontFamily: "var(--font-sans)",
          fontSize: 12,
          color: "var(--text-secondary)",
          background: "rgba(11,14,20,0.98)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 14,
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
          padding: 20,
        }}
        data-testid="check-price-panel"
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
          <div style={{ minWidth: 0 }}>
            <h2 id="check-price-title" style={{ fontSize: 17, fontWeight: 800, color: "#fff", margin: 0 }}>
              {adding ? "Add and match" : "Check price"}
            </h2>
            <div style={{ marginTop: 4, color: "#fff", overflowWrap: "anywhere" }}>
              {product?.title || ownTitle || target.url}
            </div>
          </div>
          <button type="button" className="pi-ghost-button" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        {error ? (
          <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 12 }}>
            {error}{" "}
            <button type="button" className="pi-link-button" onClick={retry}>
              Retry
            </button>
          </div>
        ) : (
          <div role="status" className="pi-notice pi-notice-info" style={{ marginTop: 12 }} data-testid="check-headline">
            {headline}
            {wakeNote && check?.status === "queued" ? ` ${wakeNote}` : ""}
          </div>
        )}

        {stores.length ? (
          <Stores check={check} adding={adding} />
        ) : check && !adding ? (
          <SavedMatches saved={saved} />
        ) : null}

        {check && !ACTIVE.has(check.status) ? (
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
            {adding && check.status === "complete" ? (
              <button
                type="button"
                className="pi-ghost-button"
                onClick={() => onCheckProduct({ productId: check.own_product_id, title: ownTitle })}
                data-testid="check-added-price"
              >
                Check price on these stores
              </button>
            ) : (
              <button type="button" className="pi-ghost-button" onClick={retry} data-testid="check-again">
                {adding ? "Try again" : "Check again"}
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
