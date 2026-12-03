import { parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";

import {
  GUEST_ACCESS_COOKIE,
  PERSISTENT_SESSION_SECONDS,
  REMEMBER_SESSION_COOKIE,
} from "@/lib/session-policy";

export function rememberSession(remember: boolean) {
  const secure = window.location.protocol === "https:";
  document.cookie = serializeCookieHeader(REMEMBER_SESSION_COOKIE, remember ? "persistent" : "session", {
    path: "/", sameSite: "lax", secure,
    ...(remember ? { maxAge: PERSISTENT_SESSION_SECONDS } : {}),
  });
}

export function clearGuestAccess() {
  document.cookie = serializeCookieHeader(GUEST_ACCESS_COOKIE, "", {
    path: "/", sameSite: "lax", secure: window.location.protocol === "https:", maxAge: 0,
  });
}

export function hasGuestAccess() {
  return parseCookieHeader(document.cookie).some(({ name, value }) => name === GUEST_ACCESS_COOKIE && value === "1");
}
