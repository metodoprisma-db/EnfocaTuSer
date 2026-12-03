import assert from "node:assert/strict";
import test from "node:test";

import {
  sessionCookieOptions,
  safeAuthDestination,
  authResponseHeaders,
  accessDestination,
  authOrigin,
  remembersSession,
  sameOriginAuthPost,
} from "../src/lib/session-policy.ts";

test("no recordar elimina expiración también en renovaciones, sin impedir borrados", () => {
  assert.equal(remembersSession(undefined), false);
  assert.equal(remembersSession("session"), false);
  assert.equal(remembersSession("persistent"), true);
  const options = { path: "/", maxAge: 34560000, expires: new Date("2030-01-01") };
  const session = sessionCookieOptions(options, false, true, "token");
  assert.equal(session.maxAge, undefined);
  assert.equal(session.expires, undefined);
  assert.equal(session.secure, true);
  assert.equal(session.sameSite, "lax");
  assert.equal(sessionCookieOptions({ maxAge: 0 }, false, true, "").maxAge, 0);
  assert.equal(sessionCookieOptions(options, true, true, "token").maxAge, options.maxAge);
});

test("el origen de callback puede fijarse por entorno sin aceptar protocolos arbitrarios", () => {
  assert.equal(authOrigin("https://app.example/auth/callback", "https://beta.example"), "https://beta.example");
  assert.equal(authOrigin("http://localhost:3000/auth/callback"), "http://localhost:3000");
  assert.throws(() => authOrigin("https://app.example", "http://untrusted.example"), /AUTH_ORIGIN_CONFIGURATION/);
});

test("POST invitado rechaza otros orígenes y solo equipara loopback en desarrollo", () => {
  assert.equal(sameOriginAuthPost("https://beta.example/auth/guest", "https://beta.example"), true);
  assert.equal(sameOriginAuthPost("https://beta.example/auth/guest", "https://other.example"), false);
  assert.equal(sameOriginAuthPost("https://beta.example/auth/guest", null), false);
  assert.equal(sameOriginAuthPost("http://localhost:3017/auth/guest", "http://127.0.0.1:3017", true), true);
  assert.equal(sameOriginAuthPost("http://localhost:3017/auth/guest", "http://127.0.0.1:3017", false), false);
  assert.equal(sameOriginAuthPost("http://localhost:3017/auth/guest", "http://127.0.0.1:9999", true), false);
});

test("destinos de Auth rechazan esquemas, barras ambiguas y rutas ajenas", () => {
  for (const destination of ["//evil.example", "/\\evil.example", "/%2f%2fevil.example", "https://evil.example", "/admin", "/diario?token=x", "/camino/../admin", "/auth/guest"]) {
    assert.equal(safeAuthDestination(destination), "/");
  }
  assert.equal(safeAuthDestination("/diario"), "/diario");
  assert.equal(safeAuthDestination("/auth/actualizar-contrasena"), "/auth/actualizar-contrasena");
  assert.equal(safeAuthDestination("/camino/discovery/empieza-sin-prisa"), "/camino/discovery/empieza-sin-prisa");
});

test("la puerta de acceso conserva invitado explícito y deriva cuentas válidas al espacio", () => {
  assert.equal(accessDestination("/", false, false), "/login");
  assert.equal(accessDestination("/diario", false, true), null);
  assert.equal(accessDestination("/login", true, false), "/");
  assert.equal(accessDestination("/registro", true, true), "/");
  assert.equal(accessDestination("/recuperar-contrasena", false, false), null);
  assert.equal(accessDestination("/auth/actualizar-contrasena", false, true), "/login");
});

test("la política de caché nunca permite almacenar respuestas con sesión", () => {
  const headers = authResponseHeaders({ "Cache-Control": "public, max-age=3600", "X-Test": "preserved" });
  assert.match(headers["Cache-Control"], /private.*no-store/);
  assert.equal(headers.Expires, "0");
  assert.equal(headers["X-Test"], "preserved");
});
