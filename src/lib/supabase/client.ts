import { createBrowserClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

import { hasSupabaseEnvironment } from "@/lib/constants";
import { remembersSession, REMEMBER_SESSION_COOKIE, sessionCookieOptions } from "@/lib/session-policy";

let browserClient: SupabaseClient | null = null;

export function getBrowserSupabaseClient() {
  if (!hasSupabaseEnvironment || typeof window === "undefined") {
    return null;
  }

  if (!browserClient) {
    browserClient = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL as string,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
      {
        cookies: {
          getAll: () => parseCookieHeader(document.cookie),
          setAll(cookiesToSet) {
            const preference = parseCookieHeader(document.cookie).find(({ name }) => name === REMEMBER_SESSION_COOKIE)?.value;
            for (const { name, value, options } of cookiesToSet) {
              document.cookie = serializeCookieHeader(name, value, sessionCookieOptions(
                options, remembersSession(preference), window.location.protocol === "https:", value,
              ));
            }
          },
        },
      },
    );
  }

  return browserClient;
}
