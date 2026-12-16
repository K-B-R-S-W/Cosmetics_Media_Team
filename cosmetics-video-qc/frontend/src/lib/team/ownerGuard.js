import { NextResponse } from "next/server";
import { accessFromRequest } from "@/lib/access";
import { internalError } from "@/lib/apiError";
import { TeamError } from "@/lib/team/users";

/**
 * The middleware already refuses /api/team/* to everyone but the owner. Each handler
 * checks again, and fails closed when no decision is attached to the request.
 * Returns a 403 response to send, or null when the caller is the owner.
 */
export function refuseUnlessOwner(request) {
  if (accessFromRequest(request)?.owner === true) return null;
  return NextResponse.json({ error: "You do not have access to this area" }, { status: 403 });
}

/** A TeamError carries text written for the owner; anything else stays private. */
export function teamFailure(err, route) {
  if (err instanceof TeamError) return NextResponse.json({ error: err.publicMessage }, { status: err.status });
  return internalError(err, { route });
}
