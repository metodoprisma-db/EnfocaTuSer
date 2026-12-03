import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { verifyAccountSession } from "../src/lib/supabase/account-session.ts";

const owner = "10000000-0000-4000-8000-000000000001";

function client(options: { userId?: string; authError?: boolean; revoked?: boolean; unavailable?: boolean } = {}) {
  const calls: string[] = [];
  return {
    calls,
    supabase: {
      auth: { getUser: async () => {
        calls.push("auth");
        return { data: { user: { id: options.userId ?? owner } }, error: options.authError ? new Error("expired") : null };
      } },
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push(name);
        assert.equal(args.p_owner_id, owner);
        if (options.unavailable) throw new Error("network unavailable");
        return options.revoked
          ? { data: null, error: { code: "28000", message: "session revoked" } }
          : { data: { epoch: 0, revision: 3 }, error: null };
      },
    } as unknown as SupabaseClient,
  };
}

test("una identidad válida exige además una sesión vigente en SQL antes de abrir la copia privada", async () => {
  const mock = client();
  await verifyAccountSession(mock.supabase, owner);
  assert.deepEqual(mock.calls, ["auth", "beta_sync_status"]);
});

test("un JWT reconocido por Auth no abre la copia si su sesión fue revocada", async () => {
  const mock = client({ revoked: true });
  await assert.rejects(verifyAccountSession(mock.supabase, owner), { code: "28000" });
  assert.deepEqual(mock.calls, ["auth", "beta_sync_status"]);
});

test("otra identidad o una sesión vencida no llegan a consultar datos de la cuenta", async () => {
  for (const options of [{ userId: crypto.randomUUID() }, { authError: true }]) {
    const mock = client(options);
    await assert.rejects(verifyAccountSession(mock.supabase, owner), { code: "28000" });
    assert.deepEqual(mock.calls, ["auth"]);
  }
});

test("sin red no se confirma la apertura de la copia privada", async () => {
  const mock = client({ unavailable: true });
  await assert.rejects(verifyAccountSession(mock.supabase, owner), /network unavailable/);
});

test("la apertura sigue pendiente mientras SQL no haya confirmado la sesión", async () => {
  const mock = client();
  let confirm!: (result: { data: { epoch: number; revision: number }; error: null }) => void;
  const response = new Promise<{ data: { epoch: number; revision: number }; error: null }>((resolve) => { confirm = resolve; });
  mock.supabase.rpc = (() => response) as unknown as SupabaseClient["rpc"];
  let opened = false;
  const verification = verifyAccountSession(mock.supabase, owner).then(() => { opened = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(opened, false);
  confirm({ data: { epoch: 0, revision: 3 }, error: null });
  await verification;
  assert.equal(opened, true);
});
