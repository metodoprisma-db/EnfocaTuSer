import { NextResponse } from "next/server";

import { isRestrictedInternalPilot } from "@/lib/internal-access";
import { authOrigin, authResponseHeaders, GUEST_ACCESS_COOKIE, sameOriginAuthPost } from "@/lib/session-policy";

export async function POST(request: Request) {
  const url = new URL(request.url);
  if (!sameOriginAuthPost(request.url, request.headers.get("origin"), process.env.NODE_ENV === "development", process.env.ENFOCA_SITE_URL) || isRestrictedInternalPilot(process.env.ENFOCA_INTERNAL_ACCESS_MODE)) {
    return new NextResponse("No pudimos abrir el acceso invitado.", { status: 403, headers: authResponseHeaders() });
  }
  const response = NextResponse.redirect(new URL("/", authOrigin(request.url, process.env.ENFOCA_SITE_URL)), 303);
  response.cookies.set(GUEST_ACCESS_COOKIE, "1", { path: "/", sameSite: "lax", secure: url.protocol === "https:" });
  Object.entries(authResponseHeaders()).forEach(([name, value]) => response.headers.set(name, value));
  return response;
}
