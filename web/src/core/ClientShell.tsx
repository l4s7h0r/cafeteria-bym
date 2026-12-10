import { useEffect, useMemo, useState } from "react";
import { NavLink, Navigate, Route, Routes, useParams } from "react-router-dom";
import { clientModules } from "../modules";
import { makeApi } from "./api";
import type { TenantInfo } from "./types";
import { CuadraLogo } from "./marca";
import { BotonSalir, ConSesion } from "./sesion";

// Contenedor del cliente: pide sesión con acceso a este local y solo muestra las islas que su plan habilita.
export default function ClientShell() {
  const { slug = "" } = useParams();
  return <ConSesion slug={slug}>{(s) => <Panel slug={slug} puesto={s.puesto ?? null} nombre={s.nombre} />}</ConSesion>;
}

function Panel({ slug, puesto, nombre }: { slug: string; puesto: string | null; nombre: string }) {
  const personal = !!puesto && puesto !== "dueno"; // garzón, cocina o barra: solo su pantalla
  const [me, setMe] = useState<{ tenant: TenantInfo; modulos: string[] } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch(`/api/me?t=${slug}`).then(async (r) => (r.ok ? setMe(await r.json()) : setErr((await r.json().catch(() => ({}))).error ?? "Cliente no encontrado")));
  }, [slug]);
  const mods = useMemo(() => clientModules.filter((m) => me?.modulos.includes(m.id)), [me]);
  const apis = useMemo(() => Object.fromEntries(clientModules.map((m) => [m.id, makeApi(`/api/m/${m.id}`, slug)])), [slug]);
  if (err) return <div className="page">{err}</div>;
  if (!me) return <div className="page muted">Cargando…</div>;
  return (
    <div className="app">
      <header className="top">
        <CuadraLogo color="#F5F5F0" size={30} className="cq" />
        <span className="sep" />
        <div className="logo">{me.tenant.nombre.split(" ").map((w) => w[0]).join("").slice(0, 2)}</div>
        <div className="brand"><b className="display">{me.tenant.nombre}</b><span className="tiza">{personal ? nombre : `Cuadra · Plan ${me.tenant.plan_id}`}</span></div>
        <BotonSalir />
      </header>
      {!personal && <nav className="tabs">
        {mods.map((m) => <NavLink key={m.id} to={`/c/${slug}/m/${m.id}`}>{m.icon} {m.label}</NavLink>)}
      </nav>}
      <main className="page">
        <Routes>
          {mods.map((m) => (
            <Route key={m.id} path={`m/${m.id}/*`} element={<m.Component tenant={me.tenant} api={apis[m.id]} puesto={puesto} />} />
          ))}
          <Route path="*" element={mods[0] ? <Navigate to={`/c/${slug}/m/${mods[0].id}`} replace /> : <p>Sin módulos activos.</p>} />
        </Routes>
      </main>
    </div>
  );
}
