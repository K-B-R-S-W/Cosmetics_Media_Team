import { PRIORITY_LABELS, shortDate, statusText } from "@/lib/productIntel/offerStatus.js";

const PRIORITY_TONE = { restock: "pi-tag-bad", opportunity: "pi-tag-ok", scarce: "pi-tag-warn" };
const STATUS_TONE = {
  in_stock: "pi-tag-ok",
  low_stock: "pi-tag-warn",
  preorder: "pi-tag-warn",
  out_of_stock: "pi-tag-bad",
  out_30: "pi-tag-bad",
  not_listed: "pi-tag-bad",
  gone_30: "pi-tag-bad",
};

/** What to do about one of our products. `value` is a priority key, or nothing. */
export function PriorityTag({ value, testId }) {
  if (!value) return null; // not one of our products
  return (
    <span className={`pi-tag ${PRIORITY_TONE[value] || ""}`} data-testid={testId} style={{ whiteSpace: "nowrap" }}>
      {PRIORITY_LABELS[value] || value}
    </span>
  );
}

/** One competitor listing's status, with the date it is counted from. */
export function OfferStatusTag({ status, testId }) {
  if (!status) return <span className="pi-small" data-testid={testId}>—</span>;
  return (
    <span
      className={`pi-tag ${STATUS_TONE[status.key] || ""}`}
      data-testid={testId}
      title={status.since ? `${status.label} since ${shortDate(status.since)}` : status.label}
      style={{ whiteSpace: "nowrap" }}
    >
      {statusText(status)}
    </span>
  );
}
