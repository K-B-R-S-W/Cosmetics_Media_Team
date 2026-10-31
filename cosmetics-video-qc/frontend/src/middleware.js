import { NextResponse } from "next/server";
import { constantTimeEqual, isPublicPath, parseBasicAuthorization } from "@/lib/basicAuth";

export function middleware(request) {
  if (isPublicPath(request.nextUrl.pathname)) return NextResponse.next();

  const expectedUser = process.env.BASIC_AUTH_USERNAME;
  const expectedPassword = process.env.BASIC_AUTH_PASSWORD;
  if (!expectedUser || !expectedPassword) {
    return new NextResponse("Application authentication is not configured", { status: 503 });
  }

  const credentials = parseBasicAuthorization(request.headers.get("authorization"));
  if (credentials
      && constantTimeEqual(credentials.username, expectedUser)
      && constantTimeEqual(credentials.password, expectedPassword)) {
    return NextResponse.next();
  }
  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Cosmetics Video QC", charset="UTF-8"' },
  });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
