"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Turnstile } from "@marsidev/react-turnstile";
import { ArrowRight, LockKeyhole } from "lucide-react";

import {
  authErrorFeedback,
  authRouteFeedback,
  safeAuthDiagnostic,
  type AuthOperation,
} from "@/lib/auth-feedback";
import { hasSupabaseEnvironment, SUPPORT_URL } from "@/lib/constants";
import { clearGuestAccess, rememberSession } from "@/lib/session-browser";
import { getBrowserSupabaseClient } from "@/lib/supabase/client";

export function AuthForm({
  mode,
  initialError = "",
  restrictedAccess = false,
}: {
  mode: "login" | "register" | "recovery" | "update";
  initialError?: string;
  restrictedAccess?: boolean;
}) {
  const initialFeedback = authRouteFeedback(initialError);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [remember, setRemember] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [website, setWebsite] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaUnavailable, setCaptchaUnavailable] = useState(false);
  const [captchaCycle, setCaptchaCycle] = useState(0);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(initialFeedback?.message ?? "");
  const [diagnosticCode, setDiagnosticCode] = useState(initialFeedback?.diagnosticCode ?? "");
  const [success, setSuccess] = useState(false);
  const working = useRef(false);
  const turnstileKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() ?? "";
  const captchaRequired = mode !== "update" && (restrictedAccess || Boolean(turnstileKey));
  const canSubmitEmail = hasSupabaseEnvironment &&
    (!captchaRequired || Boolean(captchaToken));

  const resetCaptcha = () => {
    setCaptchaToken("");
    setCaptchaCycle((cycle) => cycle + 1);
  };

  const showAuthError = (error: unknown, operation: AuthOperation) => {
    const safeError = typeof error === "object" && error !== null ? error : {};
    const feedback = authErrorFeedback(safeError, operation);
    console.error("[Enfoca Tu Ser Auth]", safeAuthDiagnostic(safeError, operation));
    setMessage(feedback.message);
    setDiagnosticCode(feedback.diagnosticCode);
    resetCaptcha();
  };

  const validate = () => {
    if (website) {
      setMessage("No pudimos validar el formulario.");
      setDiagnosticCode("AUTH-HONEYPOT-REJECTED");
      return false;
    }
    if (!hasSupabaseEnvironment) {
      setMessage(restrictedAccess ? "El equipo está preparando el acceso con cuenta. Puedes pedir ayuda con la referencia que aparece abajo." : "El acceso con cuenta aún está en preparación. Puedes elegir «Entrar como invitado» y conservar tu recorrido en este dispositivo.");
      setDiagnosticCode("AUTH-SUPABASE-NOT-CONFIGURED");
      return false;
    }
    if (mode !== "update" && restrictedAccess && !turnstileKey) {
      setMessage("El equipo está preparando el acceso del piloto. Puedes pedir ayuda con la referencia que aparece abajo.");
      setDiagnosticCode("AUTH-TURNSTILE-NOT-CONFIGURED");
      return false;
    }
    if (captchaRequired && !captchaToken) {
      setMessage("Completa la verificación de seguridad para continuar.");
      setDiagnosticCode("AUTH-CAPTCHA-REQUIRED");
      return false;
    }
    return true;
  };

  const enterSpace = () => {
    clearGuestAccess();
    // A new document discards the previous identity's in-memory state and
    // avoids retaining private pages in Next's client router cache.
    window.location.replace("/");
  };

  const resendConfirmation = async () => {
    if (working.current) return;
    if (!email.trim() || !validate()) return;
    if (Date.now() - resendAt < 60_000) {
      setMessage("Espera un minuto antes de solicitar otro correo.");
      return;
    }
    const client = getBrowserSupabaseClient();
    if (!client) return;
    working.current = true;
    setLoading(true);
    try {
      const { error } = await client.auth.resend({ type: "signup", email: email.trim(), options: {
        captchaToken, emailRedirectTo: `${window.location.origin}/auth/callback`,
      } });
      if (error) { showAuthError(error, "resend"); return; }
      setResendAt(Date.now());
      setSuccess(true);
      setMessage("Si hay una confirmación pendiente para ese correo, recibirás un enlace. Revisa también el correo no deseado.");
      setDiagnosticCode("");
      resetCaptcha();
    } catch (error) { showAuthError(error, "resend"); }
    finally { working.current = false; setLoading(false); }
  };

  const submitEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working.current) return;
    setMessage("");
    setDiagnosticCode("");
    setSuccess(false);
    if (!validate()) return;
    const client = getBrowserSupabaseClient();
    if (!client) return;

    working.current = true;
    setLoading(true);
    try {
      if (mode === "update") {
        if (password !== confirmation) {
          setMessage("Las contraseñas no coinciden. Revisa ambos campos.");
          return;
        }
        const { data, error: identityError } = await client.auth.getUser();
        if (identityError || !data.user) {
          setMessage("Tu enlace ya no permite actualizar la contraseña. Solicita otro desde Recuperar contraseña.");
          return;
        }
        const { error } = await client.auth.updateUser({ password });
        if (error) { showAuthError(error, "update_password"); return; }
        const { error: revokeError } = await client.auth.signOut({ scope: "others" });
        setSuccess(true);
        setPassword("");
        setConfirmation("");
        setMessage(revokeError
          ? "Tu contraseña fue actualizada. No pudimos cerrar las otras sesiones: vuelve a intentarlo desde tu perfil."
          : "Tu contraseña fue actualizada. Las otras sesiones deberán volver a entrar cuando se renueven. Puedes volver a tu espacio.");
        return;
      }
      rememberSession(remember);
      if (mode === "recovery") {
        const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
          captchaToken,
          redirectTo: `${window.location.origin}/auth/callback?next=/auth/actualizar-contrasena`,
        });
        if (error) { showAuthError(error, "recovery"); return; }
        setSuccess(true);
        setMessage("Si existe una cuenta con ese correo, recibirás un enlace para elegir una nueva contraseña. Revisa también el correo no deseado.");
        resetCaptcha();
        return;
      }
      if (mode === "login") {
        const { error } = await client.auth.signInWithPassword({
          email: email.trim(),
          password,
          options: { captchaToken },
        });
        if (error) {
          showAuthError(error, "sign_in");
          return;
        }
        enterSpace();
        return;
      }

      const { data, error } = await client.auth.signUp({
        email: email.trim(),
        password,
        options: {
          captchaToken,
          data: { display_name: displayName.trim() },
          emailRedirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) {
        showAuthError(error, "sign_up");
        return;
      }

      setSuccess(true);
      setDiagnosticCode("");
      resetCaptcha();
      if (data.session) {
        enterSpace();
        return;
      }
      setMessage("Te enviamos un correo de confirmación. Abre el mensaje y toca el enlace para confirmar tu cuenta. Si no lo encuentras, revisa la carpeta de correo no deseado. Después podrás volver a entrar con tu correo y contraseña.");
    } catch (error) {
      showAuthError(error, mode === "login" ? "sign_in" : mode === "recovery" ? "recovery" : mode === "update" ? "update_password" : "sign_up");
    } finally {
      working.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="auth-card">
      <span className="eyebrow">{mode === "login" ? "Volver a tu espacio" : mode === "register" ? "Conservar tu recorrido" : "Cuidar tu acceso"}</span>
      <h2>{mode === "login" ? "Iniciar sesión" : mode === "register" ? "Crea tu cuenta" : mode === "recovery" ? "Recuperar contraseña" : "Elige una nueva contraseña"}</h2>
      <p>
        {mode === "recovery" ? "Escribe tu correo y te enviaremos las indicaciones para recuperar el acceso."
          : mode === "update" ? "Escribe la nueva contraseña dos veces. Al actualizarla intentaremos cerrar tus otras sesiones."
          : mode === "login"
          ? restrictedAccess
            ? "Entra con el correo habilitado para el piloto y recupera tu recorrido en cualquier dispositivo."
            : "Escribe el correo y la contraseña con los que creaste tu cuenta para recuperar tus notas y avances."
          : restrictedAccess
            ? "Usa el mismo correo al que el equipo envió la invitación."
            : "Escribe cómo quieres que te llamemos, tu correo y una contraseña de al menos ocho caracteres. Así podrás recuperar tus notas y avances al entrar con esta cuenta en otro dispositivo."}
      </p>
      {mode === "register" && !restrictedAccess ? <p className="helper-text">Acceso a la beta sin cobros. Si usaste este navegador como invitado, podrás elegir si quieres importar ese recorrido después de entrar.</p> : null}

      <form onSubmit={submitEmail}>
        <div className="honeypot" aria-hidden="true">
          <label htmlFor="website">Sitio web</label>
          <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} />
        </div>

        {mode === "register" ? (
          <div className="field">
            <label htmlFor="display-name">¿Cómo deseas que te llamemos?</label>
            <input id="display-name" autoComplete="name" maxLength={120} value={displayName} onChange={(event) => setDisplayName(event.target.value)} required />
          </div>
        ) : null}

        {mode !== "update" ? <div className="field">
          <label htmlFor="email">Correo electrónico</label>
          <input id="email" type="email" autoComplete="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} required />
        </div> : null}
        {mode !== "recovery" ? <div className="field">
          <label htmlFor="password">Contraseña</label>
          <input id="password" type="password" minLength={8} maxLength={256} autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(event) => setPassword(event.target.value)} required />
          {mode === "register" ? <p className="helper-text">Elige al menos ocho caracteres. Usa una contraseña que puedas recordar y que no compartas con otras personas.</p> : null}
        </div> : null}
        {mode === "update" ? <div className="field">
          <label htmlFor="confirmation">Repite la nueva contraseña</label>
          <input id="confirmation" type="password" minLength={8} maxLength={256} autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required />
        </div> : null}
        {mode === "login" || mode === "register" ? <div className="field">
          <label className="check-row"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} /><span>Mantener sesión iniciada</span></label>
          <p className="helper-text">Actívalo solo en tu dispositivo personal. Sin marcar, usamos cookies de sesión: algunos navegadores pueden restaurarlas al abrirse. Cierra sesión al terminar en un dispositivo compartido.</p>
        </div> : null}
        {mode === "login" ? <p><Link href="/recuperar-contrasena">Recuperar contraseña</Link></p> : null}

        {turnstileKey && mode !== "update" ? (
          <div style={{ marginTop: 20, overflow: "hidden" }}>
            <Turnstile
              key={captchaCycle}
              siteKey={turnstileKey}
              onSuccess={(token) => {
                setCaptchaToken(token);
                setCaptchaUnavailable(false);
              }}
              onExpire={() => setCaptchaToken("")}
              onError={() => {
                setCaptchaToken("");
                setCaptchaUnavailable(true);
                setMessage(restrictedAccess ? "La verificación de seguridad no pudo cargarse. Puedes recargar la página o pedir ayuda al equipo." : "La verificación de seguridad no pudo cargarse. Puedes recargar la página o elegir «Entrar como invitado».");
              }}
              options={{ theme: "light", language: "es" }}
            />
          </div>
        ) : mode !== "update" ? (
          <p className={`pilot-access-note${restrictedAccess ? " configuration-error" : ""}`}>
            <LockKeyhole size={14} style={{ verticalAlign: "-2px", marginRight: 5 }} />
            {restrictedAccess
              ? "El equipo está preparando la verificación de acceso. Si necesitas ayuda, encontrarás el enlace más abajo."
              : "Puedes probar los ejercicios sin crear una cuenta. Tus notas y avances quedarán en este dispositivo."}
          </p>
        ) : null}

        <button className="button button-primary" style={{ width: "100%", marginTop: 20 }} type="submit" disabled={loading || !canSubmitEmail}>
          {loading ? "Un momento..." : mode === "login" ? "Iniciar sesión" : mode === "register" ? "Crear mi cuenta" : mode === "recovery" ? "Enviar enlace de recuperación" : "Actualizar contraseña"} <ArrowRight size={18} />
        </button>
      </form>

      {mode === "login" ? <p style={{ marginTop: 18 }}><Link className="button button-secondary" href="/registro">Crear cuenta</Link></p> : null}

      {message ? (
        <div className={`form-message${success ? " success" : ""}`} role="status">
          {message}
          {diagnosticCode ? <small>Si pides ayuda al equipo, comparte esta referencia: {diagnosticCode}</small> : null}
        </div>
      ) : null}
      {mode === "login" || mode === "register" ? <button className="button button-ghost" type="button" disabled={loading || !canSubmitEmail || !email.trim()} onClick={resendConfirmation}>Reenviar confirmación de correo</button> : null}
      {mode === "update" && success ? <p><Link className="button button-primary" href="/">Volver a mi espacio</Link></p> : null}

      {!restrictedAccess && mode !== "update" ? (
        <div className={captchaUnavailable ? "helper-text highlighted" : "helper-text"} style={{ marginTop: 24 }}>
          <form action="/auth/guest" method="post"><button className="button button-ghost" type="submit">Entrar como invitado</button></form>
          <p>Los datos invitados se guardan en este navegador entre visitas. Si borras sus datos o cambias de dispositivo, puedes perderlos. Descarga una copia para conservarlos. Una cuenta no los importa sin tu confirmación.</p>
        </div>
      ) : null}

      {mode !== "login" ? <p className="helper-text" style={{ marginTop: 22, textAlign: "center" }}>
        ¿Ya tienes un acceso?{" "}
        <Link href="/login" style={{ color: "var(--etq-azul)", fontWeight: 700 }}>
          Volver a entrar
        </Link>
      </p> : null}
      {SUPPORT_URL ? <a className="support-link" href={SUPPORT_URL} target="_blank" rel="noreferrer">Escribe aquí y nuestro equipo te ayudará con gusto</a> : null}
    </div>
  );
}
