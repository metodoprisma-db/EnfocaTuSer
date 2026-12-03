import type { CookieOptions } from "@supabase/ssr";

export const REMEMBER_SESSION_COOKIE = "enfoca-remember-session";
export const GUEST_ACCESS_COOKIE = "enfoca-guest";
export const PERSISTENT_SESSION_SECONDS = 400 * 24 * 60 * 60;

// The preference is not an authorization claim. A confirmation link opened
// in a different browser defaults to a session cookie, never a lasting login.
export function remembersSession(value: string | null | undefined) {
  return value === "persistent";
}

export function sessionCookieOptions(
  options: CookieOptions,
  remember: boolean,
  secure: boolean,
  value: string,
): CookieOptions {
  const next = { ...options, path: "/", sameSite: "lax" as const, secure };
  if (!remember && value && options.maxAge !== 0) {
    delete next.maxAge;
    delete next.expires;
  }
  return next;
}

export function safeAuthDestination(value: string | null | undefined) {
  if (!value || /[\\%?#\u0000-\u0020]/.test(value)) return "/";
  const exact = new Set(["/", "/camino", "/soltar", "/diario", "/brujula", "/sobre", "/auth/actualizar-contrasena"]);
  if (exact.has(value)) return value;
  if (/^\/camino\/(discovery|extra)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return value;
  return "/";
}

export function authResponseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
    Expires: "0",
    Pragma: "no-cache",
  };
}

const PUBLIC_ACCESS_PATHS = new Set([
  "/login", "/registro", "/recuperar-contrasena", "/auth/callback", "/auth/guest", "/admin/login",
]);

export function accessDestination(pathname: string, hasUser: boolean, guest: boolean) {
  if (hasUser && (pathname === "/login" || pathname === "/registro")) return "/";
  if (PUBLIC_ACCESS_PATHS.has(pathname)) return null;
  if (pathname.startsWith("/admin")) return hasUser ? null : "/admin/login";
  if (pathname === "/auth/actualizar-contrasena") return hasUser ? null : "/login";
  return hasUser || guest ? null : "/login";
}

// URL comes from the framework request, never from x-forwarded-host.
// A canonical deployment origin can be pinned independently in each environment.
export function authOrigin(requestUrl: string, canonical?: string) {
  const requested = new URL(requestUrl);
  if (!canonical) return requested.origin;
  const configured = new URL(canonical);
  if (configured.protocol !== "https:" && configured.hostname !== "localhost") {
    throw new Error("AUTH_ORIGIN_CONFIGURATION");
  }
  return configured.origin;
}

export function sameOriginAuthPost(requestUrl: string, origin: string | null, development = false, canonical?: string) {
  if (!origin) return false;
  try {
    const expected = new URL(authOrigin(requestUrl, canonical));
    const actual = new URL(origin);
    if (actual.origin === expected.origin) return true;
    // Next's development server can normalize 127.0.0.1 to localhost in
    // Request.url. Only these loopback aliases, with equal port/protocol,
    // are equivalent; production and forwarded headers get no exception.
    const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return development && !canonical && loopback.has(actual.hostname) && loopback.has(expected.hostname)
      && actual.protocol === expected.protocol && actual.port === expected.port;
  } catch { return false; }
}
