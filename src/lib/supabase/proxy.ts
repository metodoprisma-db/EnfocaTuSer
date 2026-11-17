import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { hasSupabaseEnvironment } from "@/lib/constants";
import { evaluateInternalAccess, isRestrictedInternalPilot, parseAllowedEmails } from "@/lib/internal-access";
import {
  accessDestination, authResponseHeaders, GUEST_ACCESS_COOKIE,
  remembersSession, REMEMBER_SESSION_COOKIE, sessionCookieOptions,
} from "@/lib/session-policy";

function noStore(response: NextResponse) {
  Object.entries(authResponseHeaders()).forEach(([name, value]) => response.headers.set(name, value));
  return response;
}

function redirectWithCookies(response: NextResponse, request: NextRequest, pathname: string, error?: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = "";
  if (error) url.searchParams.set("error", error);
  const redirect = NextResponse.redirect(url);
  response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  response.headers.forEach((value, name) => {
    if (!name.startsWith("x-middleware-") && name !== "set-cookie") redirect.headers.set(name, value);
  });
  return noStore(redirect);
}

export async function updateSupabaseSession(request: NextRequest) {
  let response = noStore(NextResponse.next({ request }));
  const pathname = request.nextUrl.pathname;
  const restricted = isRestrictedInternalPilot(process.env.ENFOCA_INTERNAL_ACCESS_MODE);
  let hasUser = false;
  let userEmail: string | null | undefined;
  let invalidSession = false;

  if (hasSupabaseEnvironment) {
    const hadSession = request.cookies.getAll().some(({ name, value }) => /^sb-.+-auth-token(?:\.\d+)?$/.test(name) && value);
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL as string,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
      { cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = noStore(NextResponse.next({ request }));
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, sessionCookieOptions(
            options, remembersSession(request.cookies.get(REMEMBER_SESSION_COOKIE)?.value),
            request.nextUrl.protocol === "https:", value,
          )));
          Object.entries(authResponseHeaders(headers)).forEach(([name, value]) => response.headers.set(name, value));
        },
      } },
    );
    try {
      const { data, error } = await supabase.auth.getUser();
      hasUser = !error && Boolean(data.user);
      userEmail = hasUser ? data.user?.email : null;
      invalidSession = hadSession && !hasUser;
    } catch {
      invalidSession = hadSession;
    }
  }

  if (hasUser || invalidSession) response.cookies.set(GUEST_ACCESS_COOKIE, "", { path: "/", maxAge: 0 });
  const guest = !restricted && !invalidSession && request.cookies.get(GUEST_ACCESS_COOKIE)?.value === "1";
  const destination = accessDestination(pathname, hasUser, guest);
  if (destination) return redirectWithCookies(response, request, destination, invalidSession ? "session_expired" : undefined);

  if (restricted && !["/login", "/registro", "/recuperar-contrasena", "/auth/callback", "/admin/login"].includes(pathname)) {
    const access = evaluateInternalAccess({ restricted: true, allowedEmails: parseAllowedEmails(process.env.ENFOCA_INTERNAL_ALLOWED_EMAILS), userEmail });
    if (access !== "allowed") {
      return redirectWithCookies(response, request, "/login", access === "configuration_error" ? "pilot_configuration" : "pilot_not_authorized");
    }
  }
  return response;
}
