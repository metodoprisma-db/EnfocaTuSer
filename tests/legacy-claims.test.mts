import assert from "node:assert/strict";
import test from "node:test";

import { legacyClaimsForUser } from "../src/lib/storage-scope.ts";

test("las reclamaciones anteriores solo se recuperan para su identidad y no consumen el origen", () => {
  const a = { notes: ["fixture A"] }, b = { notes: ["fixture B"] }, active = { notes: ["fixture invitada activa"] };
  const guest = { version: 1, active, claims: [{ claimedBy: "account-a", data: a }, { claimedBy: "account-b", data: b }] };
  const original = JSON.stringify(guest);
  assert.deepEqual(legacyClaimsForUser("account-a", guest, undefined), [a]);
  assert.deepEqual(legacyClaimsForUser("account-b", guest, undefined), [b]);
  assert.deepEqual(legacyClaimsForUser("account-c", guest, undefined), []);
  assert.deepEqual(legacyClaimsForUser("guest", guest, undefined), []);
  assert.equal(JSON.stringify(guest), original);
});

test("el formato anterior y la reserva de migración son compatibles sin duplicar una misma copia", () => {
  const data = { notes: ["fixture de migración interrumpida"] };
  const claim = { claimedBy: "account-a", data };
  assert.deepEqual(legacyClaimsForUser("account-a", claim, claim), [data]);
  assert.deepEqual(legacyClaimsForUser("account-a", undefined, claim), [data]);
  assert.deepEqual(legacyClaimsForUser("account-a", undefined, { ...claim, claimedBy: "account-b" }), []);
  assert.deepEqual(legacyClaimsForUser("account-a", { claimedBy: null, data }, undefined), []);
});

test("un registro malformado no se atribuye a otra identidad", () => {
  assert.deepEqual(legacyClaimsForUser("account-a", { claims: [null, false, { data: "sin titular" }, { claimedBy: "account-b", data: "otra cuenta" }] }, "corrupt"), []);
});
