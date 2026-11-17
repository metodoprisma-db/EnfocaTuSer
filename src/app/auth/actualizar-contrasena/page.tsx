import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AuthPage } from "@/components/auth/auth-page";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Actualizar contraseña" };

export default async function UpdatePasswordPage() {
  const client = await createSupabaseServerClient();
  if (!client) redirect("/login?error=session_required");
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) redirect("/login?error=session_expired");
  return <AuthPage mode="update" />;
}
