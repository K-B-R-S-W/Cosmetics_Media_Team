import crypto from "crypto";
import { NextResponse } from "next/server";

/**
 * The only 500 body the API returns. The real error is logged server-side with
 * the same request id, so an operator can find it without exposing internals
 * (SQL, provider text, paths or stack traces) to the caller.
 */
export function internalError(error, { route = "api", extra = {}, status = 500 } = {}) {
  const requestId = crypto.randomUUID();
  console.error(`[${route}] internal error (request ${requestId}):`, error);
  return NextResponse.json(
    { error: "Internal server error", requestId, ...extra },
    { status },
  );
}
