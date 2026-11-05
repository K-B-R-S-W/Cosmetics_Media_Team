import { NextResponse } from "next/server";
import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "util";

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
 */
export async function GET(_request, { params }) {
  const { reportId } = await params;
  const out = path.join(os.tmpdir(), `competitor-report-${reportId}.pdf`);
  try {
    if (process.env.VERCEL) {
      return NextResponse.json(
        { error: "PDF generation runs on the backend host, not on Vercel" },
        { status: 503 },
      );
    }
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
    fs.unlinkSync(out);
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
    const detail = error?.stderr ? String(error.stderr).slice(-400) : error.message;
    return NextResponse.json({ error: `PDF generation failed: ${detail}` }, { status: 500 });
  } finally {
    if (fs.existsSync(out)) {
      try {
        fs.unlinkSync(out);
      } catch (_) {}
    }
  }
}
