import assert from "node:assert/strict";
import test from "node:test";

import { adminRequestKey, pendingAdminRequest, completeAdminRequest } from "../src/lib/admin-request.ts";

test("un reintento tras respuesta perdida conserva el UUID y aplica días una sola vez", async () => {
  const memory = new Map<string, string>();
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); } };
  const key = adminRequestKey("admin-A", { userId: "user-A", plan: "promo_pass", days: 7, role: null });
  let issued = 0;
  const makeId = () => `11111111-1111-4111-8111-${String(++issued).padStart(12, "0")}`;
  const serverResults = new Map<string, number>();
  let days = 0;
  const server = (request: string) => {
    if (!serverResults.has(request)) { days += 7; serverResults.set(request, days); }
    return serverResults.get(request);
  };
  const first = pendingAdminRequest(storage, key, makeId);
  server(first); // Commit happened, but the response was lost.
  const retry = pendingAdminRequest(storage, key, makeId);
  assert.equal(first, retry);
  assert.equal(server(retry), 7);
  assert.equal(days, 7);
  completeAdminRequest(storage, key, retry);
  assert.notEqual(pendingAdminRequest(storage, key, makeId), first);
});

test("los cambios de actor o parámetros no comparten operación pendiente", () => {
  const change = { userId: "A", plan: "promo_pass", days: 7, role: null };
  assert.notEqual(adminRequestKey("admin-A", change), adminRequestKey("admin-B", change));
  assert.notEqual(adminRequestKey("admin-A", change), adminRequestKey("admin-A", { ...change, days: 30 }));
});

test("almacenamiento bloqueado o un identificador corrupto impiden crear otra operación", () => {
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() {}, removeItem() {} };
  assert.throws(() => pendingAdminRequest(blocked, "key", () => "unused"), /blocked/);
  const corrupted = { getItem() { return "corrupt"; }, setItem() {}, removeItem() {} };
  assert.throws(() => pendingAdminRequest(corrupted, "key", () => "unused"), /ADMIN_REQUEST_STORAGE_INVALID/);
});
