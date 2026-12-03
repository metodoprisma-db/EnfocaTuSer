"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import {
  BellRing,
  CalendarClock,
  CheckCircle2,
  Gift,
  LogOut,
  PauseCircle,
  Plus,
  Search,
  ShieldCheck,
  UsersRound,
} from "lucide-react";

import { ASSETS } from "@/lib/constants";
import { getBrowserSupabaseClient } from "@/lib/supabase/client";
import { AdminMfa } from "@/components/admin/admin-mfa";
import { adminRequestKey, completeAdminRequest, pendingAdminRequest } from "@/lib/admin-request";
import { clearGuestAccess } from "@/lib/session-browser";

interface DashboardStats {
  total_users: number;
  active_last_7_days: number;
  gift_unlocked_count: number;
  completed_path_count: number;
  total_pauses: number;
}

interface AdminUser {
  id: string;
  display_name: string | null;
  email: string;
  billing_email: string | null;
  role: "user" | "admin";
  completed_steps: number;
  current_step: number;
  presence_days_count: number;
  current_rhythm_count: number;
  plan_type: string;
  subscription_status: string;
  access_until: string;
  last_active_date: string | null;
  created_at: string;
}

interface AdminAnnouncement {
  id: string;
  title: string;
  message: string;
  cta_label: string | null;
  cta_url: string | null;
  variant: "warm" | "butterfly" | "deep";
  is_active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  created_at: string | null;
}

const emptyStats: DashboardStats = {
  total_users: 0,
  active_last_7_days: 0,
  gift_unlocked_count: 0,
  completed_path_count: 0,
  total_pauses: 0,
};

function localDatetimeValue(date = new Date()) {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function AdminDashboard() {
  const [stats, setStats] = useState(emptyStats);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [announcements, setAnnouncements] = useState<AdminAnnouncement[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const [announcementMessage, setAnnouncementMessage] = useState("");
  const [ctaLabel, setCtaLabel] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [variant, setVariant] = useState<AdminAnnouncement["variant"]>("warm");
  const [isActive, setIsActive] = useState(true);
  const [startsAt, setStartsAt] = useState(localDatetimeValue);
  const [endsAt, setEndsAt] = useState("");
  const [mfaVerified, setMfaVerified] = useState(false);
  const [mutating, setMutating] = useState(false);
  const mutationInFlight = useRef(false);
  const actorRef = useRef<string | null>(null);
  const userCursor = useRef<{ createdAt: string; id: string } | null>(null);
  const [hasMoreUsers, setHasMoreUsers] = useState(false);
  const searchApplied = useRef("");

  const verifiedClient = async () => {
    const client = getBrowserSupabaseClient();
    if (!client) throw new Error("ADMIN_NOT_CONFIGURED");
    const identity = await client.auth.getUser();
    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (identity.error || !identity.data.user || identity.data.user.id !== actorRef.current || level.error || level.data.currentLevel !== "aal2") {
      setMfaVerified(false);
      throw new Error("ADMIN_MFA_REQUIRED");
    }
    return { client, actor: identity.data.user.id };
  };

  const loadDashboard = useCallback(async (userSearch = "", append = false) => {
    const client = getBrowserSupabaseClient();
    if (!client) return;
    setLoading(true);
    setMessage("");
    try {
    const auth = await client.auth.getUser();
    if (auth.error || !auth.data.user) throw new Error("ADMIN_SESSION_REQUIRED");
    if (actorRef.current && actorRef.current !== auth.data.user.id) {
      setUsers([]);
      setStats(emptyStats);
      window.location.replace("/admin/login");
      return;
    }
    actorRef.current = auth.data.user.id;
    const cursor = append && searchApplied.current === userSearch ? userCursor.current : null;
    const [statsResult, usersResult, announcementsResult] = await Promise.all([
      client.rpc("admin_get_dashboard_stats"),
      client.rpc("beta_admin_list_users", { p_search: userSearch, p_limit: 50, p_before_created_at: cursor?.createdAt ?? null, p_before_id: cursor?.id ?? null }),
      client
        .from("app_announcements")
        .select("id,title,message,cta_label,cta_url,variant,is_active,starts_at,ends_at,created_at")
        .order("created_at", { ascending: false }),
    ]);

    const error = statsResult.error ?? usersResult.error ?? announcementsResult.error;
    if (error) {
      setMessage("No pudimos cargar el panel. Verifica la sesión administrativa.");
      setLoading(false);
      return;
    }

    setStats((statsResult.data?.[0] as DashboardStats | undefined) ?? emptyStats);
    const page = (usersResult.data as AdminUser[] | null) ?? [];
    setUsers((current) => cursor ? [...current, ...page.filter((item) => !current.some((known) => known.id === item.id))] : page);
    const last = page.at(-1);
    userCursor.current = last ? { createdAt: last.created_at, id: last.id } : null;
    setHasMoreUsers(page.length === 50);
    searchApplied.current = userSearch;
    setAnnouncements((announcementsResult.data as AdminAnnouncement[] | null) ?? []);
    setLoading(false);
    } catch {
      setMessage("No pudimos cargar el panel. Comprueba la conexión y vuelve a iniciar sesión si el acceso terminó.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadDashboard();
    });
    return () => {
      active = false;
    };
  }, [loadDashboard]);

  useEffect(() => {
    const client = getBrowserSupabaseClient();
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (!actorRef.current || event === "INITIAL_SESSION") return;
      if (!session || session.user.id !== actorRef.current) {
        setUsers([]);
        setStats(emptyStats);
        setAnnouncements([]);
        setMfaVerified(false);
        window.location.replace("/admin/login");
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const createAnnouncement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setMutating(true);
    setMessage("");
    try {
    const { client } = await verifiedClient();
    const { error } = await client.from("app_announcements").insert({
      title: title.trim(),
      message: announcementMessage.trim(),
      cta_label: ctaLabel.trim() || null,
      cta_url: ctaUrl.trim() || null,
      variant,
      is_active: isActive,
      starts_at: startsAt ? new Date(startsAt).toISOString() : null,
      ends_at: endsAt ? new Date(endsAt).toISOString() : null,
    });
    if (error) {
      setMessage("No pudimos guardar el anuncio. Comprueba la verificación en dos pasos y vuelve a intentarlo.");
      return;
    }
    setTitle("");
    setAnnouncementMessage("");
    setCtaLabel("");
    setCtaUrl("");
    setEndsAt("");
    setMessage("Anuncio guardado.");
    await loadDashboard(search);
    } catch {
      setMessage("No pudimos verificar la operación. Comprueba tu sesión y el segundo factor.");
    } finally {
      mutationInFlight.current = false;
      setMutating(false);
    }
  };

  const toggleAnnouncement = async (announcement: AdminAnnouncement) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setMutating(true);
    try {
    const { client } = await verifiedClient();
    const { error } = await client
      .from("app_announcements")
      .update({ is_active: !announcement.is_active })
      .eq("id", announcement.id);
    if (error) {
      setMessage("No pudimos actualizar el anuncio. Comprueba tu sesión y el segundo factor.");
      return;
    }
    await loadDashboard(search);
    } catch {
      setMessage("No pudimos verificar la operación. Comprueba tu sesión y el segundo factor.");
    } finally {
      mutationInFlight.current = false;
      setMutating(false);
    }
  };

  const updateAccess = async (
    userId: string,
    values: { plan?: string; days?: number; role?: string },
  ) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setMutating(true);
    setMessage("");
    try {
      const { client, actor } = await verifiedClient();
      if (!navigator.locks) throw new Error("ADMIN_LOCKS_UNAVAILABLE");
      const key = adminRequestKey(actor, { userId, plan: values.plan ?? null, days: values.days ?? null, role: values.role ?? null });
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          setMessage("Otra pestaña está procesando esta misma acción. Espera a que termine.");
          return;
        }
        // A failed or lost response retains this ID across reloads. The RPC
        // returns its stored result when this exact action is retried.
        const requestId = pendingAdminRequest(window.localStorage, key, () => crypto.randomUUID());
        const { error } = await client.rpc("beta_admin_update_user_access", {
          p_target_user_id: userId,
          p_plan_type: values.plan ?? null,
          p_add_days: values.days ?? null,
          p_new_role: values.role ?? null,
          p_request_id: requestId,
          p_actor_id: actor,
        });
        if (error) {
          setMessage("No pudimos confirmar el cambio. Repite la misma acción para reintentar sin sumar días dos veces. Comprueba la sesión y el segundo factor.");
          return;
        }
        completeAdminRequest(window.localStorage, key, requestId);
        await loadDashboard(search);
        setMessage("Acceso actualizado.");
      });
    } catch {
      setMessage("No pudimos conservar o confirmar esta operación. No cambies de navegador: revisa la conexión, el almacenamiento y el segundo factor antes de repetir la misma acción.");
    } finally {
      mutationInFlight.current = false;
      setMutating(false);
    }
  };

  const signOut = async () => {
    const client = getBrowserSupabaseClient();
    const result = await client?.auth.signOut({ scope: "local" });
    if (result?.error) {
      setMessage("No pudimos cerrar la sesión. Revisa la conexión y vuelve a intentarlo.");
      return;
    }
    clearGuestAccess();
    window.location.replace("/admin/login");
  };

  const metricCards = [
    { label: "Usuarias", value: stats.total_users, icon: UsersRound },
    { label: "Activas, 7 días", value: stats.active_last_7_days, icon: CalendarClock },
    { label: "Regalo desbloqueado", value: stats.gift_unlocked_count, icon: Gift },
    { label: "Camino completo", value: stats.completed_path_count, icon: CheckCircle2 },
    { label: "Pausas realizadas", value: stats.total_pauses, icon: PauseCircle },
  ];

  return (
    <main className="admin-shell">
      <header className="admin-header">
        <Image src={ASSETS.logo} width={420} height={130} alt="Enfoca Tu Ser" priority />
        <div>
          <span className="admin-secure"><ShieldCheck size={16} /> Panel aislado</span>
          <button className="button button-quiet" type="button" onClick={signOut}><LogOut size={17} /> Cerrar sesión</button>
        </div>
      </header>

      <div className="admin-content">
        <div className="admin-title-row">
          <div>
            <span className="eyebrow">Administración</span>
            <h1>Vista general</h1>
          </div>
          <p>Datos operativos y accesos. El contenido privado del diario nunca forma parte de este panel.</p>
        </div>

        {message ? <p className="admin-message" role="status">{message}</p> : null}
        <AdminMfa onVerified={setMfaVerified} />

        <section className="admin-metrics" aria-label="Métricas globales">
          {metricCards.map(({ label, value, icon: Icon }) => (
            <article key={label}>
              <Icon size={20} />
              <strong>{value}</strong>
              <span>{label}</span>
            </article>
          ))}
        </section>

        <section className="admin-section" aria-labelledby="announcements-title">
          <div className="admin-section-heading">
            <div>
              <span className="eyebrow"><BellRing size={15} /> Banner de novedades</span>
              <h2 id="announcements-title">Mensajes globales</h2>
            </div>
          </div>
          <div className="admin-two-column">
            <form className="admin-form" onSubmit={createAnnouncement}>
              <div className="field">
                <label htmlFor="announcement-title">Título</label>
                <input id="announcement-title" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="announcement-message">Mensaje</label>
                <textarea id="announcement-message" maxLength={5000} value={announcementMessage} onChange={(event) => setAnnouncementMessage(event.target.value)} required />
              </div>
              <div className="admin-form-grid">
                <div className="field">
                  <label htmlFor="cta-label">Texto del enlace</label>
                  <input id="cta-label" maxLength={120} value={ctaLabel} onChange={(event) => setCtaLabel(event.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="cta-url">URL del enlace</label>
                  <input id="cta-url" type="url" maxLength={2000} value={ctaUrl} onChange={(event) => setCtaUrl(event.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="announcement-variant">Estilo</label>
                  <select id="announcement-variant" value={variant} onChange={(event) => setVariant(event.target.value as AdminAnnouncement["variant"])}>
                    <option value="warm">Cálido</option>
                    <option value="butterfly">Mariposa</option>
                    <option value="deep">Profundo</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="starts-at">Comienza</label>
                  <input id="starts-at" type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ends-at">Finaliza (opcional)</label>
                  <input id="ends-at" type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} />
                </div>
              </div>
              <label className="check-row">
                <input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
                <span>Publicar como activo</span>
              </label>
              <button className="button button-primary" type="submit" disabled={!mfaVerified || mutating}><Plus size={17} /> Crear anuncio</button>
            </form>

            <div className="announcement-admin-list">
              {announcements.length === 0 ? <p className="empty-admin">Todavía no hay anuncios.</p> : announcements.map((announcement) => (
                <article key={announcement.id}>
                  <div>
                    <span className={`status-dot${announcement.is_active ? " active" : ""}`} />
                    <strong>{announcement.title}</strong>
                    <p>{announcement.message}</p>
                    <small>{announcement.variant} · {announcement.starts_at ? new Date(announcement.starts_at).toLocaleString("es") : "Sin fecha inicial"}</small>
                  </div>
                  <button className="button button-secondary" type="button" disabled={!mfaVerified || mutating} onClick={() => toggleAnnouncement(announcement)}>
                    {announcement.is_active ? "Desactivar" : "Activar"}
                  </button>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="admin-section" aria-labelledby="users-title">
          <div className="admin-section-heading">
            <div>
              <span className="eyebrow"><UsersRound size={15} /> Accesos y pases</span>
              <h2 id="users-title">Usuarias</h2>
            </div>
            <form className="admin-search" onSubmit={(event) => { event.preventDefault(); void loadDashboard(search); }}>
              <label className="sr-only" htmlFor="user-search">Buscar por nombre o correo</label>
              <input id="user-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nombre o correo" />
              <button className="button button-secondary" type="submit" disabled={loading}><Search size={17} /> Buscar</button>
            </form>
          </div>

          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Usuaria</th>
                  <th>Camino</th>
                  <th>Presencia</th>
                  <th>Pase</th>
                  <th>Vigencia</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {users.map((item) => (
                  <tr key={item.id}>
                    <td data-label="Usuaria">
                      <strong>{item.display_name || "Sin nombre"}</strong>
                      <span>{item.email}</span>
                      {item.billing_email ? <small>Compra: {item.billing_email}</small> : null}
                      {item.role === "admin" ? <em>admin</em> : null}
                    </td>
                    <td data-label="Camino"><strong>{item.completed_steps}/15</strong><span>Paso actual {item.current_step}</span></td>
                    <td data-label="Presencia"><strong>{item.presence_days_count}</strong><span>Ritmo {item.current_rhythm_count}</span></td>
                    <td data-label="Pase"><strong>{item.plan_type}</strong><span>{item.subscription_status}</span></td>
                    <td data-label="Vigencia"><time dateTime={item.access_until}>{item.plan_type === "lifetime" ? "Vitalicio" : new Date(item.access_until).toLocaleDateString("es")}</time></td>
                    <td data-label="Acciones">
                      <div className="admin-actions">
                        {[7, 30, 60, 90].map((days) => (
                          <button key={days} type="button" disabled={!mfaVerified || mutating} onClick={() => updateAccess(item.id, { plan: "promo_pass", days })}>+{days} días</button>
                        ))}
                        <button type="button" disabled={!mfaVerified || mutating} onClick={() => updateAccess(item.id, { plan: "lifetime" })}>Vitalicio</button>
                        {item.role !== "admin" ? <button type="button" disabled={!mfaVerified || mutating} onClick={() => updateAccess(item.id, { role: "admin" })}>Hacer admin</button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loading ? <p className="admin-loading">Actualizando datos...</p> : null}
            {hasMoreUsers ? <button type="button" className="button button-secondary" disabled={loading} onClick={() => void loadDashboard(searchApplied.current, true)}>Cargar más usuarias</button> : null}
          </div>
        </section>
      </div>
    </main>
  );
}
