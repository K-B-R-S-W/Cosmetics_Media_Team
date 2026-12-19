// Browser side of the Excel export: ask the route for the workbook, then hand the
// bytes to the browser as a download. No spreadsheet code lives here, so the client
// bundle never pulls in exceljs.

export const EXPORT_URL = "/api/product-intel/export";

/** The file name the server chose, from its Content-Disposition header. */
export function fileNameFrom(disposition, fallback = "product-intel-export.xlsx") {
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(String(disposition || ""));
  if (!match) return fallback;
  try {
    return decodeURIComponent(match[1]).replace(/[\\/]/g, "_");
  } catch {
    return match[1].replace(/[\\/]/g, "_");
  }
}

/** "12,340,56" from X-Export-Rows (brands, comparison rows, changes), or null. */
export function rowCountsFrom(header) {
  const parts = String(header || "")
    .split(",")
    .map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return null;
  const [brands, comparison, changes] = parts;
  return { brands, comparison, changes };
}

/** A sentence for the toast after a successful download. */
export function exportSummary(fileName, counts) {
  if (!counts) return `Downloaded ${fileName}`;
  const n = (value) => value.toLocaleString("en-US");
  return `Downloaded ${fileName}: ${n(counts.brands)} brands, ${n(counts.comparison)} comparison rows, ${n(counts.changes)} price changes.`;
}

/**
 * Download the workbook. Resolves to `{ fileName, counts }`; rejects with a readable
 * Error when the server could not build it.
 */
export async function downloadExport({ fetchImpl = fetch, documentRef = document } = {}) {
  const response = await fetchImpl(EXPORT_URL, { cache: "no-store" });
  if (!response.ok) {
    let message = "";
    try {
      message = (await response.json())?.error || "";
    } catch {
      // not JSON: fall through to the generic message
    }
    throw new Error(message || `The export could not be built (HTTP ${response.status}).`);
  }
  const fileName = fileNameFrom(response.headers.get("content-disposition"));
  const counts = rowCountsFrom(response.headers.get("x-export-rows"));
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = documentRef.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  documentRef.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before the URL is released.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { fileName, counts };
}
