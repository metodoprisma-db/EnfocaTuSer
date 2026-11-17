import assert from "node:assert/strict";
import test from "node:test";
import { createServerClient, type CookieOptions } from "@supabase/ssr";

import { authResponseHeaders, sessionCookieOptions } from "../src/lib/session-policy.ts";

// Exercise the installed SDK's real sign-in, renewal and logout cookie writes.
// Fetch is injected: this test cannot contact an external Auth service.
for (const remember of [false, true]) {
  test(`el SDK conserva la preferencia ${remember ? "persistente" : "de sesión"} en login, refresh y salida`, async () => {
    const writes: { name: string; value: string; options: CookieOptions }[][] = [];
    const jar = new Map<string, string>();
    const headers: Record<string, string>[] = [];
    let tokenRequests = 0;
    const user = { id: "11111111-1111-4111-8111-111111111111", aud: "authenticated", email: "fixture@example.test" };
    const accessToken = `${Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.synthetic`;
    const client = createServerClient("https://auth.example.test", "synthetic-public-key", {
      global: { fetch: async (input) => {
        const url = String(input);
        if (url.includes("/token")) return new Response(JSON.stringify({ access_token: accessToken, refresh_token: `synthetic-refresh-${++tokenRequests}`, token_type: "bearer", expires_in: 3600, user }), { status: 200, headers: { "content-type": "application/json" } });
        if (url.includes("/logout")) return new Response("{}", { status: 200 });
        throw new Error("Unexpected mocked Auth request");
      } },
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll(cookies, sdkHeaders) {
          const applied = cookies.map(({ name, value, options }) => ({ name, value, options: sessionCookieOptions(options, remember, true, value) }));
          writes.push(applied);
          headers.push(authResponseHeaders(sdkHeaders));
          for (const { name, value } of applied) {
            if (value) jar.set(name, value);
            else jar.delete(name);
          }
        },
      },
    });
    assert.equal((await client.auth.signInWithPassword({ email: user.email, password: "SyntheticFixtureOnly" })).error, null);
    assert.equal((await client.auth.refreshSession()).error, null);
    const tokenWrites = writes.flat().filter(({ value }) => value);
    assert.ok(tokenWrites.length >= 2);
    for (const { options } of tokenWrites) {
      assert.equal(options.secure, true);
      assert.equal(options.sameSite, "lax");
      if (remember) assert.ok((options.maxAge ?? 0) > 0);
      else { assert.equal(options.maxAge, undefined); assert.equal(options.expires, undefined); }
    }
    assert.equal((await client.auth.signOut({ scope: "local" })).error, null);
    assert.equal(jar.size, 0);
    assert.ok(writes.flat().some(({ value, options }) => !value && options.maxAge === 0));
    for (const value of headers) assert.match(value["Cache-Control"], /private.*no-store/);
  });
}
