export type AuthOperation = "sign_in" | "sign_up" | "recovery" | "update_password" | "resend";

export interface AuthErrorLike {
  code?: string;
  message?: string;
  name?: string;
  status?: number;
}

export interface AuthFeedback {
  message: string;
  diagnosticCode: string;
}

export function authRouteFeedback(code: string | undefined): AuthFeedback | null {
  switch (code) {
    case "pilot_configuration":
      return {
        message: "El equipo está preparando el acceso del piloto. Puedes pedir ayuda y compartir la referencia que aparece debajo.",
        diagnosticCode: "ACCESS-PILOT-CONFIGURATION",
      };
    case "pilot_not_authorized":
      return {
        message: "Este correo no está habilitado para el piloto interno. Usa el correo con el que recibiste la invitación o consulta al equipo.",
        diagnosticCode: "ACCESS-PILOT-NOT-AUTHORIZED",
      };
    case "session_required":
      return {
        message: "Inicia sesión para volver a tu espacio. Tus datos pendientes siguen separados en este navegador.",
        diagnosticCode: "ACCESS-SESSION-REQUIRED",
      };
    case "session_expired":
      return {
        message: "Tu sesión terminó o no pudo verificarse. Vuelve a entrar con la misma cuenta para recuperar tus datos pendientes.",
        diagnosticCode: "AUTH-SESSION-EXPIRED",
      };
    case "local_cleanup":
      return {
        message: "Tu cuenta se eliminó del servicio, pero no pudimos retirar todas sus copias de este navegador. Antes de borrar los datos del sitio, descarga lo pendiente de otras cuentas que uses aquí. Usa un perfil propio del navegador en dispositivos compartidos.",
        diagnosticCode: "ACCOUNT-DELETED-LOCAL-CLEANUP-PENDING",
      };
    case "auth":
      return {
        message: "El enlace no pudo confirmarse o ya venció. Puedes reenviar la confirmación o solicitar otro enlace de recuperación.",
        diagnosticCode: "AUTH-CALLBACK-FAILED",
      };
    default:
      return null;
  }
}

function diagnosticSegment(value: string) {
  return value
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toUpperCase();
}

function messageForCode(code: string, operation: AuthOperation) {
  switch (code) {
    case "captcha_failed":
      return "La verificación de seguridad no pudo validarse. Complétala otra vez antes de continuar.";
    case "email_provider_disabled":
      return "El acceso con correo todavía está en preparación. Puedes consultar al equipo con la referencia que aparece debajo.";
    case "signup_disabled":
      return "La creación de cuentas todavía está en preparación. Puedes consultar al equipo para saber cómo acceder.";
    case "email_address_not_authorized":
      return "El correo de confirmación no pudo enviarse a esta dirección. Consulta al equipo y comparte la referencia que aparece debajo para que podamos ayudarte.";
    case "over_email_send_rate_limit":
      return "Se alcanzó temporalmente el límite de correos de acceso. Espera unos minutos antes de volver a intentarlo.";
    case "over_request_rate_limit":
      return "Hubo varios intentos seguidos. Espera unos minutos antes de volver a intentarlo.";
    case "email_not_confirmed":
      return "Tu correo todavía no está confirmado. Abre el mensaje de confirmación y vuelve a entrar.";
    case "invalid_credentials":
      return "El correo o la contraseña no coinciden. Revisa los datos e inténtalo otra vez.";
    case "weak_password":
      return "La contraseña necesita ser más segura. Usa al menos ocho caracteres y evita datos fáciles de adivinar.";
    case "email_address_invalid":
    case "validation_failed":
      return "Revisa que el correo sea válido y que la contraseña tenga al menos ocho caracteres.";
    case "email_exists":
    case "user_already_exists":
      return "Si ya creaste una cuenta con este correo, vuelve a la pantalla de ingreso.";
    case "unexpected_failure":
      return "El servicio de acceso encontró una dificultad. Puedes volver a intentarlo más tarde o compartir esta referencia con el equipo para recibir ayuda.";
    default:
      if (operation === "recovery" || operation === "resend") return "No pudimos enviar el enlace. Espera unos minutos y vuelve a intentarlo, o consulta al equipo con esta referencia.";
      if (operation === "update_password") return "No pudimos actualizar la contraseña. Solicita un nuevo enlace de recuperación y vuelve a intentarlo.";
      return operation === "sign_in"
        ? "No pudimos abrir tu espacio. Revisa los datos y comparte la referencia con el equipo si vuelve a ocurrir."
        : "No pudimos crear la cuenta. Comparte la referencia con el equipo para revisar la configuración de acceso.";
  }
}

export function authErrorFeedback(
  error: AuthErrorLike,
  operation: AuthOperation,
): AuthFeedback {
  const rawCode = error.code?.trim() ||
    (/fetch|network/i.test(error.message ?? "") ? "network_error" : "unknown");
  const operationCode = diagnosticSegment(operation);
  const errorCode = diagnosticSegment(rawCode) || "UNKNOWN";
  const statusCode = Number.isInteger(error.status) ? `-${error.status}` : "";

  return {
    message: rawCode === "network_error"
      ? "No pudimos comunicarnos con el servicio de acceso. Revisa tu conexión e inténtalo otra vez."
      : messageForCode(rawCode, operation),
    diagnosticCode: `AUTH-${operationCode}-${errorCode}${statusCode}`,
  };
}

export function safeAuthDiagnostic(error: AuthErrorLike, operation: AuthOperation) {
  return {
    operation,
    code: error.code ?? "unknown",
    status: error.status ?? null,
    errorType: error.name ?? "AuthError",
  };
}
