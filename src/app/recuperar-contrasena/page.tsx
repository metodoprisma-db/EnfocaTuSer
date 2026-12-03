import type { Metadata } from "next";

import { AuthPage } from "@/components/auth/auth-page";
import { isRestrictedInternalPilot } from "@/lib/internal-access";

export const metadata: Metadata = { title: "Recuperar contraseña" };

export default function RecoveryPage() {
  return <AuthPage mode="recovery" restrictedAccess={isRestrictedInternalPilot(process.env.ENFOCA_INTERNAL_ACCESS_MODE)} />;
}
