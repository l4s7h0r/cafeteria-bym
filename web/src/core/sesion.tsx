import { useEffect, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";

export interface Sesion { usuario: string; nombre: string; rol: "admin" | "tienda"; tenant: string | null; inicio: string;
  /** Puesto en el local: dueno ve todo; garzon, cocina y barra solo su pantalla. */
  puesto?: "dueno" | "garzon" | "cocina" | "barra" | null }

export async function pedirSesion(): Promise<Sesion | null> {
  const r = await fetch("/api/sesion", { credentials: "same-origin" });
  return r.ok ? r.json() : null;
}

export async function cerrarSesion() {
  await fetch("/api/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
  window.location.assign("/");
}

// Guardia del front. Es solo para la navegación: la API valida la misma cookie en cada llamada.
// rol="admin" exige administración; slug exige poder ver ese local.
export function ConSesion({ rol, slug, children }: { rol?: "admin"; slug?: string; children: (s: Sesion) => ReactNode }) {
  const [s, setS] = useState<Sesion | null | undefined>(undefined);
  const loc = useLocation();
  useEffect(() => { pedirSesion().then(setS).catch(() => setS(null)); }, []);
  if (s === undefined) return <div className="page muted">Cargando…</div>;
  if (!s) return <Navigate to="/" replace state={{ volver: loc.pathname }} />;
  if (rol === "admin" && s.rol !== "admin") return <Navigate to={s.inicio} replace />;
  if (slug && s.rol !== "admin" && s.tenant !== slug) return <Navigate to={s.inicio} replace />;
  return <>{children(s)}</>;
}

export function BotonSalir() {
  return <button className="salir" onClick={cerrarSesion} title="Cerrar sesión">Salir</button>;
}
