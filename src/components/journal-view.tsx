"use client";

import { useMemo, useRef, useState } from "react";
import { Download, FileHeart, LoaderCircle, Save, Trash2 } from "lucide-react";

import { useAppState } from "@/context/app-state";
import { journalDraftKey, parseJournalDraft } from "@/lib/draft-storage";
import { conserveDraft, downloadDraft } from "@/lib/draft-io";
import { useDeviceDraft } from "@/components/use-device-draft";

const emptyDraft = JSON.stringify({ title: "", content: "" });

export function JournalView() {
  const { actions, meta, state } = useAppState();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const savingRef = useRef(false);
  const draftKey = useMemo(
    () => journalDraftKey(state.user?.id),
    [state.user?.id],
  );
  const draft = useDeviceDraft(draftKey, emptyDraft);
  const { title, content } = parseJournalDraft(draft.value);
  const setTitle = (value: string) => { draft.update(JSON.stringify({ title: value, content })); setMessage(""); };
  const setContent = (value: string) => { draft.update(JSON.stringify({ title, content: value })); setMessage(""); };

  const save = async () => {
    const cleanContent = content.trim();
    if (!cleanContent || savingRef.current || !draft.ready) return;
    if (cleanContent.length > 20000 || title.length > 200) {
      setMessage("La nota admite hasta 20.000 caracteres y el título hasta 200. Puedes descargar el texto completo antes de acortarlo.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const result = await conserveDraft(() => actions.addJournalEntry({
      entryType: "free", title: title.trim() || "Una nota para mí", content: cleanContent,
    }), () => draft.clear(draft.value));
    if (!draft.isCurrent()) { savingRef.current = false; setSaving(false); return; }
    setMessage(result.saved
      ? result.draftRemoved ? "Tu nota está guardada en este dispositivo. El estado de sincronización indica si llegó a tu cuenta." : "Tu nota se guardó, pero no pudimos retirar el borrador. Descarga una copia antes de volver a guardarlo."
      : "No pudimos conservar la nota. Tu texto sigue aquí; puedes reintentar o descargarlo antes de salir.");
    savingRef.current = false;
    setSaving(false);
  };

  const clearAll = async () => {
    const confirmation = window.prompt(
      "Esta acción borrará el progreso, las prácticas, las evaluaciones y las notas. Se borran los campos personales del perfil y los borradores de este navegador. La cuenta y su acceso se conservan. No elimina la cuenta. Escribe BORRAR para confirmar.",
    );
    if (confirmation === "BORRAR") {
      try { await actions.clearData(); setMessage("El contenido personal se borró. Tu cuenta se conserva."); }
      catch (error) { setMessage(error instanceof Error ? error.message : "No pudimos completar el borrado."); }
    }
  };

  const deleteEntry = async (id: string, entryTitle: string) => {
    if (window.confirm(`¿Borrar “${entryTitle}” y su pausa asociada, si corresponde? El estado de sincronización indica cuándo el borrado llega a tu cuenta.`)) {
      if (!await actions.deleteJournalEntry(id)) setMessage("No pudimos conservar el borrado en este navegador. La nota sigue disponible; puedes reintentar.");
    }
  };

  const loadOlder = async () => {
    setLoading(true);
    await actions.loadOlder();
    setLoading(false);
  };

  return (
    <div className="journal-layout">
      <aside className="surface-card journal-compose">
        <span className="eyebrow"><FileHeart size={15} /> Nota libre</span>
        <h2 style={{ fontSize: "2rem", color: "var(--etq-azul)" }}>Escribe solo si te ayuda</h2>
        <p className="helper-text">Puedes empezar con «Hoy me siento...» o «Quiero recordar...». Después pulsa «Conservar en Mi diario» para leer tu nota en la lista.</p>
        <div className="field">
          <label htmlFor="journal-title">Título (opcional)</label>
          <input id="journal-title" value={title} maxLength={200} disabled={!draft.ready || saving} onChange={(event) => setTitle(event.target.value)} placeholder="Algo que deseo recordar" />
        </div>
        <div className="field">
          <label htmlFor="journal-content">Tu nota</label>
          <textarea id="journal-content" value={content} maxLength={20000} disabled={!draft.ready || saving} onChange={(event) => setContent(event.target.value)} placeholder="Hoy me siento... / Quiero recordar..." />
        </div>
        <button className="button button-primary" style={{ width: "100%", marginTop: 18 }} type="button" onClick={save} disabled={!draft.ready || !content.trim() || saving}>
          <Save size={17} /> {saving ? "Conservando..." : "Conservar en Mi diario"}
        </button>
        {title.trim() || content.trim() ? <p className="draft-status" role="status">{draft.durable ? draft.conflicted ? "Otra pestaña cambió este borrador. Conservamos tu versión por separado en este dispositivo; también se incluirá en la exportación." : "Borrador guardado en este dispositivo" : "El borrador solo está en pantalla: no pudimos guardarlo en este dispositivo. Descárgalo antes de salir."}</p> : null}
        {message ? <p role="status" className="helper-text">{message}</p> : null}
        {title.trim() || content.trim() ? <button className="button button-quiet" type="button" onClick={() => downloadDraft(`${title}\n\n${content}`)}><Download size={16} /> Descargar este borrador</button> : null}
        <div className="button-row">
          <button className="button button-secondary" type="button" onClick={() => void actions.exportData().catch((error: unknown) => setMessage(error instanceof Error ? error.message : "No pudimos completar la exportación."))}><Download size={16} /> Descargar una copia de mi diario</button>
          <button className="button button-danger" type="button" onClick={clearAll}><Trash2 size={16} /> Borrar contenido personal</button>
        </div>
        <p className="helper-text">Al pulsar «Descargar», se guardará un archivo con tus notas en este dispositivo. El formato se llama JSON. También puedes seguir leyendo tus notas aquí.</p>
      </aside>

      <section>
        {meta.visibleJournalEntries.length === 0 ? (
          <div className="empty-state">
            <FileHeart size={32} style={{ marginBottom: 14 }} />
            <h3>Aquí aparecerán tus notas</h3>
            <p>Cuando escribas una nota y pulses «Conservar en Mi diario», podrás leerla aquí. También aparecerán las pausas que conserves desde «Soltar ahora».</p>
          </div>
        ) : (
          <div className="journal-list">
            {meta.visibleJournalEntries.map((entry) => (
              <article className="journal-entry" key={entry.id}>
                <div className="journal-entry-header">
                  <div>
                    <span className="info-badge">{entry.entryType === "practice" ? "Pausa para soltar" : entry.entryType === "free" ? "Nota libre" : "Mi camino"}</span>
                    <h3 style={{ marginTop: 12 }}>{entry.title}</h3>
                    <time className="journal-date" dateTime={entry.createdAt}>
                      {new Intl.DateTimeFormat("es", { dateStyle: "long", timeStyle: "short" }).format(new Date(entry.createdAt))}
                    </time>
                  </div>
                  <button className="icon-button" type="button" aria-label={`Borrar ${entry.title}`} onClick={() => deleteEntry(entry.id, entry.title)}>
                    <Trash2 size={18} />
                  </button>
                </div>
                <p className="journal-entry-content">{entry.content}</p>
              </article>
            ))}
            {meta.hasMoreJournalEntries ? (
              <button className="button button-secondary" type="button" onClick={loadOlder} disabled={loading}>
                {loading ? <LoaderCircle size={17} /> : null} Ver notas anteriores
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
