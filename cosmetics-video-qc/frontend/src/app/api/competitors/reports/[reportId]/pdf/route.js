import { NextResponse } from "next/server";
import { execFile } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";
import { internalError } from "@/lib/apiError";
import { isUuid } from "@/lib/ids";
import {
  COMPETITOR_PDF_UNAVAILABLE_TEXT,
  competitorReportPdfAvailable,
} from "@/lib/competitorReportPdf";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const run = promisify(execFile);

function backendDir() {
  const candidates = [
    path.resolve(process.cwd(), "../backend"),
    path.resolve(process.cwd(), "backend"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

/**
 * P4.1 A2: the PDF is rendered by the backend from the STORED report JSON (never
 * recomputed here). fpdf2 + the bundled OFL font, so no browser is involved.
 *
 * The output path is derived from a private mkdtemp directory, never from the
 * URL. Only that directory is removed, and only when this request created it.
 */
export async function GET(_request, { params }) {
  const { reportId } = await params;
  if (!isUuid(reportId)) {
    return NextResponse.json({ error: "Invalid report id" }, { status: 400 });
  }
  if (!competitorReportPdfAvailable()) {
    // RUN 11 / F-09: one predicate with the report payload's pdfAvailable flag, so the
    // UI's disabled state and this 503 can never disagree.
    return NextResponse.json(
      { error: COMPETITOR_PDF_UNAVAILABLE_TEXT, pdfAvailable: false },
      { status: 503 },
    );
  }

  let tempDir = null;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "competitor-report-"));
    const out = path.join(tempDir, `${crypto.randomUUID()}.pdf`);
    const python = process.env.BACKEND_PYTHON || "python";
    await run(python, ["-m", "export.competitor_report_pdf", "--report-id", reportId, "--out", out], {
      cwd: backendDir(),
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (!fs.existsSync(out)) {
      return NextResponse.json({ error: "The PDF was not produced" }, { status: 500 });
    }
    const buffer = fs.readFileSync(out);
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="competitor-report-${reportId.slice(0, 8)}.pdf"`,
        "Content-Length": String(buffer.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return internalError(error, { route: "competitors/reports/[reportId]/pdf" });
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (_) {}
    }
  }
}
