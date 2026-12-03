import type { SupabaseClient } from "@supabase/supabase-js";
import { readSyncStatus } from "./sync.ts";

// Auth can still recognize an unexpired JWT after its session is revoked.
// The SQL guard checks auth.sessions before private browser data is shown.
export async function verifyAccountSession(client: SupabaseClient, identity: string) {
  const { data, error } = await client.auth.getUser();
  if (error || data.user?.id !== identity) {
    throw Object.assign(new Error("Tu sesión necesita volver a validarse. Inicia sesión para continuar."), { code: "28000" });
  }
  await readSyncStatus(client, identity);
}
