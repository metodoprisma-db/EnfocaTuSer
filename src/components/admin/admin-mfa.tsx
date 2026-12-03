"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { getBrowserSupabaseClient } from "@/lib/supabase/client";

export function AdminMfa({ onVerified }: { onVerified: (verified: boolean) => void }) {
  const [checking, setChecking] = useState(true);
  const [verified, setVerified] = useState(false);
  const [factorId, setFactorId] = useState("");
  const [enrollment, setEnrollment] = useState<{ qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const working = useRef(false);

  useEffect(() => {
    let active = true;
    const client = getBrowserSupabaseClient();
    if (!client) return;
    void (async () => {
      try {
        const [assurance, factors] = await Promise.all([
          client.auth.mfa.getAuthenticatorAssuranceLevel(), client.auth.mfa.listFactors(),
        ]);
        if (!active) return;
        if (assurance.error || factors.error) throw new Error("MFA_CHECK_FAILED");
        const isVerified = assurance.data.currentLevel === "aal2";
        setVerified(isVerified);
        onVerified(isVerified);
        setFactorId(factors.data.totp[0]?.id ?? "");
      } catch {
        if (active) setMessage("No pudimos comprobar el segundo factor. Recarga el panel o vuelve a entrar.");
      } finally {
        if (active) setChecking(false);
      }
    })();
    return () => { active = false; };
  }, [onVerified]);

  const enroll = async () => {
    if (working.current) return;
    const client = getBrowserSupabaseClient();
    if (!client) return;
    working.current = true;
    setBusy(true);
    setMessage("");
    try {
      const factors = await client.auth.mfa.listFactors();
      if (factors.error) throw factors.error;
      if (factors.data.totp.length) {
        setFactorId(factors.data.totp[0].id);
        return;
      }
      // Only unfinished enrollments owned by this UI are replaced, never an
      // established factor or an authenticator configured elsewhere.
      for (const factor of factors.data.all) {
        if (factor.factor_type === "totp" && factor.status === "unverified" && factor.friendly_name === "Enfoca Tu Ser administración") {
          const result = await client.auth.mfa.unenroll({ factorId: factor.id });
          if (result.error) throw result.error;
        }
      }
      const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Enfoca Tu Ser administración", issuer: "Enfoca Tu Ser" });
      if (error) throw error;
      setFactorId(data.id);
      setEnrollment({ qr: data.totp.qr_code, secret: data.totp.secret });
    } catch {
      setMessage("No pudimos preparar el autenticador. Revisa tu conexión o pide ayuda al equipo.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const verify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working.current || !/^\d{6}$/.test(code)) return;
    const client = getBrowserSupabaseClient();
    if (!client) return;
    working.current = true;
    setBusy(true);
    setMessage("");
    try {
      const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code });
      if (error) throw error;
      const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel();
      if (assurance.error || assurance.data.currentLevel !== "aal2") throw new Error("MFA_LEVEL_NOT_CONFIRMED");
      setVerified(true);
      onVerified(true);
      setEnrollment(null);
      setCode("");
    } catch {
      setMessage("No pudimos validar el código. Usa el código actual de tu autenticador y comprueba la hora de tu dispositivo.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  return <section className="admin-section" aria-labelledby="admin-mfa-title">
    <h2 id="admin-mfa-title">Verificación en dos pasos</h2>
    {checking ? <p role="status">Comprobando la sesión...</p> : verified ? <p role="status">Segundo factor verificado para esta sesión. Las operaciones administrativas también se validan en el servidor.</p> : <>
      <p>Antes de modificar accesos o anuncios, confirma un código de tu aplicación autenticadora.</p>
      {!factorId ? <>
        <p>Configura el autenticador una vez. Al empezar de nuevo, se sustituirá una configuración anterior de este panel que haya quedado sin confirmar.</p>
        <button className="button button-secondary" type="button" disabled={busy} onClick={enroll}>Configurar autenticador</button>
      </> : null}
      {enrollment ? <div>
        <p>Escanea este código en tu aplicación autenticadora. Conserva la clave en un lugar privado si necesitas configurarla manualmente.</p>
        {/* Supabase returns a data URL. An image context does not execute SVG scripts. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={enrollment.qr} alt="Código para configurar tu autenticador" width={200} height={200} />
        <details><summary>Mostrar clave para configuración manual</summary><code>{enrollment.secret}</code></details>
      </div> : null}
      {factorId ? <form onSubmit={verify}>
        <div className="field"><label htmlFor="admin-mfa-code">Código de seis dígitos</label><input id="admin-mfa-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} required /></div>
        <button className="button button-primary" type="submit" disabled={busy || code.length !== 6}>{busy ? "Verificando..." : "Verificar código"}</button>
      </form> : null}
    </>}
    {message ? <p role="alert">{message}</p> : null}
  </section>;
}
