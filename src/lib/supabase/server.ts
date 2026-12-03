import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { hasSupabaseEnvironment } from "@/lib/constants";
import { authResponseHeaders, remembersSession, REMEMBER_SESSION_COOKIE, sessionCookieOptions } from "@/lib/session-policy";

export async function createSupabaseServerClient(responseHeaders?: Headers) {
  if (!hasSupabaseEnvironment) {
    return null;
  }

  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet, headers) {
          Object.entries(authResponseHeaders(headers)).forEach(([name, value]) => responseHeaders?.set(name, value));
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, sessionCookieOptions(
                options,
                remembersSession(cookieStore.get(REMEMBER_SESSION_COOKIE)?.value),
                process.env.NODE_ENV === "production",
                value,
              ));
            });
          } catch {
            // Un Server Component no puede escribir cookies.
          }
        },
      },
    },
  );
}
