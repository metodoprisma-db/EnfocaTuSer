"use client";

import { useRef, useState } from "react";
import { useModalFocus } from "@/components/use-modal-focus";
import { useAppState } from "@/context/app-state";

export function BetaDataControls() {
  const { state, actions } = useAppState();
  const dialog = useRef<HTMLDialogElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [guestPromptDismissed, setGuestPromptDismissed] = useState(false);
  useModalFocus(dialog, dialogOpen);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const run = async (action: () => Promise<void>, success = "") => {
    setBusy(true); setMessage("");
    try { await action(); setMessage(success); }
    catch (error) { setMessage(error instanceof Error ? error.message : "No pudimos completar la operación. Puedes reintentar."); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" className="auth-link" onClick={() => { setDialogOpen(true); dialog.current?.showModal(); }}>Mis datos y sesión</button>
    {state.guestAvailable && state.user && !guestPromptDismissed ? <aside className="surface-card" aria-label="Recorrido de invitado" style={{margin: "16px 0"}}>
      <h2>Hay un recorrido invitado en este navegador</h2>
      <p>Incorpóralo solo si te pertenece. Se copiarán notas, pausas, progreso, fotografías y borradores, sin sustituir tus borradores actuales. El origen se conserva. Puedes continuar sin importarlo.</p>
      <button type="button" className="button button-quiet" disabled={busy} onClick={() => setGuestPromptDismissed(true)}>Continuar sin importar</button>
      <button type="button" className="button button-secondary" disabled={busy} onClick={() => void run(actions.importGuestData, "El recorrido quedó incorporado. El estado de sincronización indica si llegó al servidor.")}>Confirmo que es mío e importar</button>
    </aside> : null}
    {state.message ? <p className="form-message" role="status">{state.message}</p> : null}
    <dialog ref={dialog} className="modal-card" aria-labelledby="beta-data-title" onClose={() => { setConfirmation(""); setDialogOpen(false); }}>
      <h2 id="beta-data-title">Mis datos y sesión</h2>
      <p>Beta externa sin cobros. El recorrido conserva sus reglas actuales. Los avisos requieren que la aplicación esté abierta; abrirla sin conexión desde cero no está garantizado.</p>
      <p>{state.user
        ? "Al salir, tus operaciones pendientes y borradores quedan separados por cuenta en este navegador. Solo se mostrarán tras volver a iniciar sesión en esa cuenta. La copia local puede ser leída por quien acceda a este perfil del navegador: usa un perfil propio en dispositivos compartidos."
        : "El recorrido invitado se guarda en este navegador. Si borras sus datos o cambias de dispositivo, puedes perderlo. Descarga una copia para conservarlo."}</p>
      <p>{state.pendingCount} operaciones pendientes. {state.conflictCount} cambios conservados para revisión.</p>
      <div className="button-row">
        <button className="button button-secondary" disabled={busy} onClick={() => void run(actions.exportData, "La copia completa se descargó. Incluye borradores, pendientes y versiones que necesitan revisión.")}>Descargar copia completa</button>
        <button className="button button-quiet" disabled={busy} onClick={() => void run(actions.exportDeviceCopy, "Se descargó la copia de este navegador. Puede faltar contenido del servidor.")}>Descargar solo copia de este navegador</button>
        {state.user ? <button className="button button-secondary" disabled={busy} onClick={() => void run(actions.retrySync, "Sincronización comprobada.")}>Reintentar sincronización</button> : null}
      </div>
      {state.guestAvailable && state.user && guestPromptDismissed ? <button className="button button-secondary" disabled={busy} onClick={() => void run(actions.importGuestData)}>Confirmar e importar recorrido invitado</button> : null}
      {state.recoveryAvailable ? <section>
        <p>Conservamos la copia local de la versión anterior. Puede contener cambios sin subir o elementos borrados desde otro dispositivo. Descárgala y revísala antes de reincorporarla.</p>
        <button className="button button-secondary" disabled={busy} onClick={() => { if (window.confirm("¿Incorporar la copia anterior? Puede volver a incluir elementos que habías borrado. La copia descargada permite revisarlos antes.")) void run(actions.importRecovery); }}>Incorporar copia anterior revisada</button>
      </section> : null}
      {state.conflictCount ? <section>
        <p>Descarga las versiones antes de elegir. Aplicar tus cambios de fotografía o perfil reemplaza esos campos en el servidor. Los cambios anteriores a un borrado general permanecen en la copia y nunca se reenvían automáticamente.</p>
        <button className="button button-secondary" disabled={busy} onClick={() => { if (window.confirm("¿Aplicar tus cambios de fotografía o perfil sobre la versión actual? Descarga antes ambas versiones para conservarlas.")) void run(actions.retryConflicts); }}>Aplicar mis cambios revisados</button>
      </section> : null}
      <label className="field">Confirmación para borrar
        <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" placeholder="Escribe la frase de la acción" />
      </label>
      <p>Reiniciar el recorrido conserva notas, pausas y fotografías. Borrar contenido personal borra esos registros y los campos personales del perfil; conserva la cuenta y el acceso. Los borradores de este navegador se retiran después de confirmar el borrado. Otros dispositivos conservarán sus borradores locales hasta que los retires allí.</p>
      <div className="button-row">
        <button className="button button-danger" disabled={busy || confirmation !== "REINICIAR"} onClick={() => void run(actions.resetProgress, "El recorrido se reinició. Tus notas y fotografías se conservan.")}>Reiniciar recorrido</button>
        <button className="button button-danger" disabled={busy || confirmation !== "BORRAR CONTENIDO"} onClick={() => void run(actions.clearData, "El contenido personal se borró. La cuenta sigue activa.")}>Borrar contenido personal</button>
        {state.user ? <button className="button button-danger" disabled={busy || confirmation !== "ELIMINAR MI CUENTA"} onClick={() => void run(actions.deleteAccount)}>Eliminar cuenta y contenido</button> : null}
      </div>
      {state.user ? <div className="button-row">
        <button className="button button-secondary" disabled={busy} onClick={() => void run(() => actions.logout(false))}>Cerrar sesión aquí</button>
        <button className="button button-quiet" disabled={busy} onClick={() => void run(() => actions.logout(true))}>Cerrar todas mis sesiones</button>
      </div> : null}
      <p className="helper-text">Eliminar la cuenta retira tu identidad y contenido activo del servicio. Las copias en otros navegadores y los respaldos del proveedor siguen su propia política de conservación. No cierra instantáneamente un token ya emitido: las operaciones de esta beta comprueban además la sesión vigente.</p>
      {message ? <p className="form-message" role="status">{message}</p> : null}
      <button className="button button-quiet" onClick={() => dialog.current?.close()}>Cerrar</button>
    </dialog>
  </>;
}
