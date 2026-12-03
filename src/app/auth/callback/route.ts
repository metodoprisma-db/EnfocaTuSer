import { NextResponse } from "next/server";

import { authOrigin, authResponseHeaders, GUEST_ACCESS_COOKIE, safeAuthDestination } from "@/lib/session-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  const url = new URL(request.url);
  let origin: string;
  try {
    origin = authOrigin(request.url, process.env.ENFOCA_SITE_URL);
  } catch {
    return new NextResponse("El origen de acceso necesita revisión del equipo.", { status: 503, headers: authResponseHeaders() });
  }
  const type = url.searchParams.get("type");
  const next = type === "recovery" ? "/auth/actualizar-contrasena" : safeAuthDestination(url.searchParams.get("next"));
  const responseHeaders = new Headers(authResponseHeaders());
  const supabase = await createSupabaseServerClient(responseHeaders);
  let confirmed = false;

  if (supabase) {
    try {
      const code = url.searchParams.get("code");
      const tokenHash = url.searchParams.get("token_hash");
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        confirmed = !error;
      } else if (tokenHash && (type === "email" || type === "signup" || type === "recovery")) {
        // Token-hash email templates also work in another browser. Configure
        // the corresponding templates separately in Supabase.
        const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
        confirmed = !error;
      }
    } catch {
      confirmed = false;
    }
  }
  const response = NextResponse.redirect(new URL(confirmed ? next : "/login?error=auth", origin));
  responseHeaders.forEach((value, name) => response.headers.set(name, value));
  if (confirmed) response.cookies.set(GUEST_ACCESS_COOKIE, "", { path: "/", maxAge: 0 });
  return response;
}
