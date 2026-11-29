"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Info,
  Search as SearchIcon,
  X,
} from "lucide-react";

import { getBrands } from "@/lib/productIntel/api.js";
import { formatAge, formatLkr, plural, stockLabel } from "@/lib/productIntel/format.js";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

/**
 * CHECKPOINT 15 A2–A5: Brand Presence, rebuilt.
 *
 * WHAT WAS WRONG, from the owner's real screenshot:
 *
 *   1. four rows named "Cosmetics.lk" with "we carry it, 0 offers, 0 stores". The
 *      read-time exclusion was correct but never reached the page: the route served
 *      a stale snapshot, and the viewer sorted those zero rows to the TOP.
 *   2. many rows were all dashes with 0 offers and 0 stores. Same sort: a brand no
 *      competitor carries was as prominent as one carried by twelve.
 *   3. the matrix was clipped at the right edge with no scroll affordance.
 *   4. our-store column was a solid red block.
 *   5. store headers were long uppercase domains.
 *   6. the legend and the paragraph above the table were cluttered.
 *
 * The default view is now "carried by at least one COMPETITOR", sorted by how many
 * competitors carry it, and everything with no competitor presence sits in ONE
 * collapsed group at the bottom.
 */

/** A store domain as a short readable column label: "libertystore.lk" -> "Liberty". */
export function shortStoreLabel(domain) {
  const host = String(domain || "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
  const labels = host.split(".").filter(Boolean);
  // Drop the public suffixes, keep the name labels.
  const suffix = new Set(["lk", "com", "net", "org", "co", "shop", "store", "www"]);
  const name = labels.filter((label) => !suffix.has(label));
  const joined = (name.length ? name : labels).join(" ");
  if (!joined) return String(domain || "");
  return joined.replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

/** The single-hue intensity bucket for a cell, by its in-stock share. */
function shareBucket(cell) {
  if (!cell || cell.state !== "products_found") return "0";
  const total = Number(cell.count || 0);
  const available = Number(cell.available_count || 0);
  if (!total) return "0";
  const share = available / total;
  if (share <= 0) return "0";
  if (share <= 0.25) return "1";
  if (share <= 0.5) return "2";
  if (share <= 0.75) return "3";
  return "4";
}

function cellText(cell) {
  if (!cell || cell.state === "not_detected") return "–";
  if (cell.state === "products_found") return `${cell.available_count ?? 0} / ${cell.count ?? 0}`;
  if (cell.state === "brand_page_only") return "Page only";
  return "–";
}

function cellTitle(cell, store, partial) {
  const name = store.domain;
  if (!cell) return `${name}: not listed, or not scanned yet`;
  if (cell.state === "products_found") {
    return `${name}: ${cell.available_count} in stock of ${cell.count} products${
      partial ? " (last scan incomplete)" : ""
    }`;
  }
  if (cell.state === "brand_page_only") {
    return `${name}: the brand has a page but no product listings in the last complete scan`;
  }
  if (cell.state === "not_detected") return `${name}: not listed or not scanned`;
  return `${name}: no complete scan, so presence is unknown`;
}

/** A sortable column header with an arrow and keyboard support. */
function SortHeader({ label, column, sort, dir, onSort, className, style, title }) {
  const active = sort === column;
  return (
    <th className={className} style={style} title={title} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className="pi-matrix-sort"
        data-active={active ? "true" : "false"}
        onClick={() => onSort(column)}
        aria-label={`Sort by ${label}${active ? (dir === "asc" ? ", ascending" : ", descending") : ""}`}
        title={`Sort by ${label}`}
      >
        {label}
        {active ? (
          <span aria-hidden="true" style={{ display: "inline-flex" }}>
            {dir === "asc" ? <ArrowUp size={10} /> : <ArrowDown size={10} />}
          </span>
        ) : null}
      </button>
    </th>
  );
}

export default function BrandPresenceTab({ params, setParams, refreshKey, skeleton }) {
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showAll, setShowAll] = useState(params.get("group") === "all");
  const [scrolled, setScrolled] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const scrollRef = useRef(null);

  const loadBrands = useCallback((options = {}) => getBrands(params, options), [params]);
  const { data, loading, error, reload } = useCachedResource(
    `brands?${params.toString()}#${refreshKey}`,
    loadBrands,
    { initial: null },
  );

  const stores = data?.filter_options?.stores || [];
  const ownStore = stores.find((store) => store.is_own) || null;
  const competitorStores = stores.filter((store) => !store.is_own);

  // Our store is pinned first, then the competitors alphabetically, so the columns
  // never reshuffle between loads.
  const columns = useMemo(() => {
    const ordered = [...competitorStores].sort((left, right) =>
      String(left.domain).localeCompare(String(right.domain)),
    );
    return ownStore ? [ownStore, ...ordered] : ordered;
  }, [ownStore, competitorStores]);

  const rows = data?.rows || [];
  const group = params.get("group") || (showAll ? "all" : "competitor");
  const sort = params.get("sort") || "";
  const dir = params.get("dir") || "desc";
  const counts = data?.group_counts || { competitor: 0, none: 0, all: 0 };
  const priorityKeys = useMemo(() => new Set(data?.priority_brands || []), [data]);

  async function openBrand(brandKey) {
    setDetailLoading(true);
    setDetail({ brand_key: brandKey, label: brandKey, stores: [] });
    try {
      const result = await getBrands({ brand: brandKey });
      const payload = result?.data ?? result;
      const known = rows.find((row) => row.brand_key === brandKey);
      setDetail({ ...payload, label: known?.label || payload.label || brandKey });
    } catch (failure) {
      setDetail({ brand_key: brandKey, label: brandKey, stores: [], error: failure.message });
    } finally {
      setDetailLoading(false);
    }
  }

  function update(next) {
    setParams({ ...next, page: "1" });
  }

  function onSort(column) {
    const nextDir = sort === column && dir === "desc" ? "asc" : "desc";
    // A sort is a view of the whole set, so it drops the group filter and searches
    // everything; otherwise sorting "stores" would only reorder one group.
    setParams({ sort: column, dir: nextDir, page: "1" });
  }

  if (loading && !data) {
    return skeleton || <div className="pi-muted" style={{ padding: 24 }}>Loading brands…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 16 }}>
        {error.message}{" "}
        <button type="button" className="pi-link-button" onClick={reload}>
          Retry
        </button>
      </div>
    );
  }

  const exclusion = data?.store_brand_exclusions;
  const hasFilters = Boolean(
    params.get("q") || params.get("carried") || params.get("store") || params.get("state"),
  );

  return (
    <div data-testid="brands-tab">
      {/* A5 / A4: one compact legend line, with the long explanation behind an info
          icon. The paragraph and the three-part legend that used to sit here are
          gone; the detail is one click away and the counts stay quiet. */}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <div className="pi-legend" data-testid="brands-legend">
          <span>
            <strong style={{ color: "#fff" }}>in stock / total</strong> in that store
          </span>
          <span aria-hidden="true">·</span>
          <span>– not listed</span>
          <span aria-hidden="true">·</span>
          <span>
            <span className="pi-tag pi-tag-warn" style={{ fontSize: 9, padding: "0 5px" }}>Partial</span>{" "}
            latest scan incomplete
          </span>
          <button
            type="button"
            onClick={() => setLegendOpen((value) => !value)}
            aria-expanded={legendOpen}
            aria-label="How to read this table"
            title="How to read this table"
            className="pi-icon-action"
            style={{ width: 20, height: 20, borderColor: "transparent", background: "transparent" }}
            data-testid="brands-legend-info"
          >
            <Info size={13} />
          </button>
          {legendOpen ? (
            <div className="pi-legend-pop" role="dialog" aria-label="How to read this table">
              <p>
                Each cell is <strong style={{ color: "#fff" }}>in stock / total products</strong> for
                that brand in that store, from the last complete scan.
              </p>
              <p style={{ marginTop: 6 }}>
                A dash means the store does not list the brand, or has not been scanned yet — hover a
                cell to see which.
              </p>
              <p style={{ marginTop: 6 }}>
                A cell tinted darker means a larger share of that brand is in stock. Our store column
                is pinned and marked.
              </p>
              <button
                type="button"
                className="pi-link-button"
                onClick={() => setLegendOpen(false)}
                style={{ marginTop: 8 }}
              >
                Close
              </button>
            </div>
          ) : null}
        </div>
        <span className="pi-small" data-testid="brands-quiet-counts">
          {priorityKeys.size} priority brands, {(data?.rows || []).filter((row) => row.carried).length} we carry
        </span>
      </div>

      {/* A1: the footnote, only when something was excluded. */}
      {exclusion?.products > 0 ? (
        <p className="pi-small" style={{ marginTop: 4 }} data-testid="brands-exclusion-note">
          {exclusion.products} product{exclusion.products === 1 ? "" : "s"} have no brand (the store
          name is used as the vendor).
        </p>
      ) : null}

      {/* A2: ONE aligned control row at 40px, the same tokens as Price Comparison. */}
      <div className="pi-filter-row" style={{ marginTop: 12, marginBottom: 12 }}>
        <label className="pi-filter-field pi-filter-field-grow">
          <span className="pi-field-label">Search brands</span>
          <SearchInput
            value={params.get("q") || ""}
            onCommit={(next) => update({ q: next })}
            placeholder="Brand name"
            icon={<SearchIcon size={14} />}
          />
        </label>
        <label className="pi-filter-field">
          <span className="pi-field-label">Brands we carry</span>
          <select
            value={params.get("carried") || "all"}
            onChange={(event) => update({ carried: event.target.value })}
            className="pi-control"
            aria-label="Brands we carry"
          >
            <option value="all">All brands</option>
            <option value="yes">Brands we carry</option>
            <option value="no">Brands we don&rsquo;t carry</option>
          </select>
        </label>
        <label className="pi-filter-field">
          <span className="pi-field-label">Store</span>
          <select
            value={params.get("store") || ""}
            onChange={(event) => update({ store: event.target.value })}
            className="pi-control"
            aria-label="Store"
          >
            <option value="">All stores</option>
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.domain}
              </option>
            ))}
          </select>
        </label>
        {hasFilters ? (
          <button
            type="button"
            className="pi-ghost-button"
            onClick={() =>
              setParams({
                q: "",
                carried: "",
                store: "",
                state: "",
                group: "",
                page: "1",
              })
            }
          >
            Clear all
          </button>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 24, textAlign: "center" }}>
          <div style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>No brands match these filters</div>
          <p className="pi-muted" style={{ marginTop: 6 }}>Clear the search, or choose all brands.</p>
        </div>
      ) : (
        <>
          <div className="pi-brands-matrix pi-matrix-wrap" data-testid="brands-matrix">
            <div
              className="pi-matrix-scroll"
              ref={scrollRef}
              data-scrolled={scrolled ? "true" : "false"}
              onScroll={(event) => {
                const element = event.currentTarget;
                const next = element.scrollLeft > 2;
                if (next !== scrolled) setScrolled(next);
              }}
            >
              <table className="pi-matrix">
                <thead>
                  <tr>
                    <SortHeader
                      label="Brand"
                      column="brand"
                      sort={sort}
                      dir={dir}
                      onSort={onSort}
                      className="pi-col-brand"
                    />
                    <SortHeader
                      label="Stores"
                      column="stores"
                      sort={sort}
                      dir={dir}
                      onSort={onSort}
                      style={{ width: 78, minWidth: 78 }}
                    />
                    {columns.map((store) => {
                      const label = shortStoreLabel(store.domain);
                      return (
                        <SortHeader
                          key={store.id}
                          label={label}
                          column={`cell:${store.id}`}
                          sort={sort}
                          dir={dir}
                          onSort={onSort}
                          title={store.domain}
                          className={store.is_own ? "pi-col-own" : undefined}
                          style={{ width: 96, minWidth: 96 }}
                        />
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <BrandRow
                      key={row.brand_key}
                      row={row}
                      columns={columns}
                      onOpen={openBrand}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* A5: mobile cards. One card per brand; stores as chips, and the ones that
              do not list it behind a count so nothing scrolls sideways. */}
          <div className="pi-brand-cards" data-testid="brands-cards">
            {rows.map((row) => (
              <BrandCard key={row.brand_key} row={row} columns={columns} onOpen={openBrand} />
            ))}
          </div>

          {/* A2: the collapsed group. It appears ONLY on the default page, so a
              search or a sort never has a group toggle competing with the results. */}
          {group === "competitor" && counts.none > 0 && !hasFilters ? (
            <button
              type="button"
              className="pi-matrix-group"
              onClick={() => {
                setShowAll(true);
                update({ group: "none", sort: "", dir: "" });
              }}
              data-testid="brands-none-group"
            >
              <span>
                Not found at any competitor ({counts.none})
              </span>              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                Show
                <ChevronRight size={14} />
              </span>
            </button>
          ) : null}

          {group === "none" ? (
            <button
              type="button"
              className="pi-matrix-group"
              onClick={() => {
                setShowAll(false);
                setParams({ group: "", sort: "", dir: "", page: "1" });
              }}
              data-testid="brands-back-group"
            >
              <span>Back to brands with competitor presence ({counts.competitor})</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                Back
                <ChevronRight size={14} style={{ transform: "rotate(180deg)" }} />
              </span>
            </button>
          ) : null}
        </>
      )}

      {/* The existing "show all brands" behaviour for non-priority brands. */}
      {data && data.total > 0 ? (
        <div className="pi-table-footer">
          <span className="pi-muted" data-testid="brands-range">
            {group === "none"
              ? `Not found at any competitor: ${data.total}`
              : `Showing ${data.rows.length} of ${data.total}`}
            {group === "competitor" && counts.none > 0 ? ` · ${counts.none} with no competitor presence` : ""}
          </span>
          {data.pages > 1 ? (
            <div className="pi-pagination">
              <button
                type="button"
                className="pi-page-button"
                disabled={data.page <= 1}
                onClick={() => setParams({ page: String(data.page - 1) })}
              >
                Previous
              </button>
              <span className="pi-muted" style={{ fontVariantNumeric: "tabular-nums" }}>
                Page {data.page} of {data.pages}
              </span>
              <button
                type="button"
                className="pi-page-button"
                disabled={data.page >= data.pages}
                onClick={() => setParams({ page: String(data.page + 1) })}
              >
                Next
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {detail ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 16 }} data-testid="brand-detail">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 15, fontWeight: 600, color: "#fff" }}>{detail.label || detail.brand_key}</h2>
              <p className="pi-small" style={{ marginTop: 3 }}>
                Stores ranked by how many products they list, with stock split.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDetail(null)}
              aria-label="Close brand detail"
              className="pi-icon-action"
            >
              <X size={13} />
            </button>
          </div>
          {detailLoading ? <div className="pi-muted" style={{ marginTop: 12 }}>Loading…</div> : null}
          {detail.error ? (
            <div style={{ marginTop: 12, fontSize: 12, color: "#fca5a5" }}>{detail.error}</div>
          ) : null}
          <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
            {(detail.stores || []).map((store, index) => {
              const inStock = store.products.filter((product) => product.stock_state === "in_stock").length;
              return (
                <div key={store.store_id}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 600, color: store.is_own ? "#fff" : "var(--text-secondary)" }}>
                      #{index + 1} {store.store_domain}
                      {store.is_own ? " (us)" : ""}
                    </span>
                    <span className="pi-small">
                      {store.products.length} products · {inStock} in stock · {store.products.length - inStock} out of stock
                    </span>
                    {store.marker ? <span className="pi-tag pi-tag-warn">{store.marker}</span> : null}
                  </div>
                  <div style={{ display: "grid", gap: 5, marginTop: 5 }}>
                    {store.products.map((product) => (
                      <div
                        key={product.id}
                        className="pi-card"
                        style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 8px" }}
                      >
                        <span style={{ minWidth: 0 }}>
                          <span style={{ color: "#fff" }}>{product.title}</span>
                          <span className="pi-small"> {product.variant_text || ""}</span>
                        </span>
                        <span className="pi-small" style={{ whiteSpace: "nowrap" }}>
                          {formatLkr(product.effective_price_lkr)} · {stockLabel(product.stock_state)} ·{" "}
                          {formatAge(product.observed_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            {!detailLoading && (detail.stores || []).length === 0 && !detail.error ? (
              <div className="pi-muted">No products found for this brand in the current data.</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BrandRow({ row, columns, onOpen }) {
  return (
    <tr data-testid={`brand-row-${row.brand_key}`}>
      <td className="pi-col-brand">
        <button
          type="button"
          className="pi-matrix-brand"
          onClick={() => onOpen(row.brand_key)}
          title={row.label}
          aria-label={`Open ${row.label} detail`}
        >
          <span className="pi-matrix-brand-name">{row.label}</span>
          {/* ONE muted line. "we carry it" is gone: the Our-store column already
              shows whether we carry it, so repeating it was noise. */}
          <span className="pi-matrix-brand-sub">
            {plural(row.stores_carrying || 0, "store")} · {plural(row.total_products || 0, "offer")}
            {row.carried ? " · we carry it" : ""}
          </span>
        </button>
      </td>
      <td className="pi-matrix-cell" style={{ textAlign: "center" }} data-testid={`brand-stores-${row.brand_key}`}>
        {row.stores_carrying || 0}
      </td>
      {columns.map((store) => {
        const cell = row.cells?.[store.id];
        const bucket = shareBucket(cell);
        // CHECKPOINT 15 A3: "partial" is a property of the CELL, not the row.
        // `could_not_verify` is what buildBrandMatrix writes when that store's last
        // scan was not a complete full catalogue, so it is the only honest marker.
        // A row-level flag I invented marked EVERY cell partial, which is why the
        // first screenshot showed a yellow dot on all of them.
        const partial = cell?.state === "could_not_verify";
        return (
          <td
            key={store.id}
            className={`pi-matrix-cell${store.is_own ? " pi-col-own" : ""}`}
            data-share={bucket}
            data-testid={`brand-cell-${row.brand_key}-${store.id}`}
            title={cellTitle(cell, store, partial)}
          >
            {partial ? (
              <span
                title={`${store.domain}: latest scan incomplete, so a dash here is not proof`}
                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    display: "inline-block",
                    width: 4,
                    height: 4,
                    borderRadius: 999,
                    background: "#fcd34d",
                  }}
                />
                <span className="pi-matrix-missing">–</span>
              </span>
            ) : bucket === "0" ? (
              <span className="pi-matrix-missing">–</span>
            ) : (
              cellText(cell)
            )}
          </td>
        );
      })}
    </tr>
  );
}

function BrandCard({ row, columns, onOpen }) {
  const [showMissing, setShowMissing] = useState(false);
  const listing = columns.filter((store) => {
    const cell = row.cells?.[store.id];
    return cell?.state === "products_found";
  });
  const missing = columns.filter((store) => {
    const cell = row.cells?.[store.id];
    return cell?.state !== "products_found";
  });
  return (
    <div className="pi-card" style={{ padding: 13 }}>
      <button
        type="button"
        className="pi-matrix-brand"
        onClick={() => onOpen(row.brand_key)}
        title={row.label}
        aria-label={`Open ${row.label} detail`}
      >
        <span className="pi-matrix-brand-name">{row.label}</span>
        <span className="pi-matrix-brand-sub">
          {plural(row.stores_carrying || 0, "store")} · {plural(row.total_products || 0, "offer")}
        </span>
      </button>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 9 }}>
        {listing.slice(0, 8).map((store) => {
          const cell = row.cells?.[store.id];
          return (
            <span key={store.id} className="pi-brand-chip" data-own={store.is_own ? "true" : "false"}>
              {shortStoreLabel(store.domain)}{" "}
              <strong style={{ color: "#fff" }}>
                {cell.available_count ?? 0}/{cell.count ?? 0}
              </strong>
            </span>
          );
        })}
      </div>
      {missing.length > 0 ? (
        <>
          <button
            type="button"
            className="pi-link-button"
            onClick={() => setShowMissing((value) => !value)}
            aria-expanded={showMissing}
            style={{ marginTop: 8, padding: 0 }}
          >
            {showMissing ? "Hide" : `${missing.length} ${missing.length === 1 ? "store" : "stores"} don't list it`}
          </button>
          {showMissing ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
              {missing.map((store) => (
                <span key={store.id} className="pi-brand-chip" style={{ opacity: 0.6 }}>
                  {shortStoreLabel(store.domain)} –
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
