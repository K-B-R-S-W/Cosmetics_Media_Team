import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { BRAND } from "@/lib/brand";
import { getServerSupabase } from "@/lib/supabaseServer";
import { loadExportData } from "@/lib/productIntel/exportLoad.js";
import { buildWorkbookBuffer, exportFileName } from "@/lib/productIntel/exportWorkbook.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * The purchasing workbook: Brand Presence, Product vs Competitors, Price Changes.
 *
 * Everything is exported (the screen filters do not apply) and only verified matches
 * are used, so the numbers equal what the Price Comparison tab shows. Read-only: it
 * writes nothing and spends nothing.
 */
export async function GET() {
  try {
    const now = Date.now();
    const data = await loadExportData(getServerSupabase(), now);
    const buffer = await buildWorkbookBuffer(data, { brandName: BRAND.name });
    const fileName = exportFileName(BRAND.name, now);

    return new NextResponse(buffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
        // The client reads this to say what it downloaded, without opening the file.
        "X-Export-Rows": [data.meta.counts.brands, data.meta.counts.comparison, data.meta.counts.changes].join(","),
        "Access-Control-Expose-Headers": "Content-Disposition, X-Export-Rows",
      },
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/export" });
  }
}
