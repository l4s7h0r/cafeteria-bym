import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CuadraLogo, FIRMA } from "./marca";
import { pedirSesion, type Sesion } from "./sesion";
import "./login.css";

// La intro se ve una vez por sesión del navegador (o siempre, si el navegador no deja guardar).
function introVista() {
  try { return sessionStorage.getItem("cuadra_intro") === "1"; } catch { return false; }
}
function marcarIntro() {
  try { sessionStorage.setItem("cuadra_intro", "1"); } catch { /* sin almacenamiento */ }
}

export function Intro({ onFin }: { onFin: () => void }) {
  useEffect(() => { const t = setTimeout(onFin, 2600); return () => clearTimeout(t); }, [onFin]);
  return (
    <div className="intro" onClick={onFin} role="button" aria-label="Saltar intro">
      <div className="intro-marca">
        <svg viewBox="0 0 100 100" className="intro-logo" aria-hidden="true">
          <rect className="b b1" x="22" y="10" width="56" height="13" rx="6.5" />
          <rect className="b b2" x="77" y="22" width="13" height="56" rx="6.5" />
          <rect className="b b3" x="22" y="77" width="56" height="13" rx="6.5" />
          <rect className="b b4" x="10" y="22" width="13" height="56" rx="6.5" />
          <circle className="pt" cx="50" cy="50" r="12" />
        </svg>
        <div className="intro-txt">
          <b>Cuadra</b>
          <small>Gestión para cafeterías</small>
        </div>
      </div>
      <p className="intro-firma">{FIRMA}</p>
    </div>
  );
}

export default function Login() {
  const nav = useNavigate();
  const volver = (useLocation().state as { volver?: string } | null)?.volver;
  const [intro, setIntro] = useState(() => !introVista());
  const [revisando, setRevisando] = useState(true);
  const [usuario, setUsuario] = useState("");
  const [clave, setClave] = useState("");
  const [err, setErr] = useState("");
  const [enviando, setEnviando] = useState(false);

  // Si ya hay sesión válida, directo a su panel.
  useEffect(() => {
    pedirSesion().then((s) => (s ? nav(destino(s, volver), { replace: true }) : setRevisando(false))).catch(() => setRevisando(false));
  }, [nav, volver]);

  const finIntro = () => { marcarIntro(); setIntro(false); };

  async function entrar(e: FormEvent) {
    e.preventDefault();
    setErr(""); setEnviando(true);
    try {
      const r = await fetch("/api/login", {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ usuario, clave }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error ?? "No se pudo iniciar sesión");
      nav(destino(data as Sesion, volver), { replace: true });
    } catch (e: any) {
      setErr(e.message); setEnviando(false);
    }
  }

  if (intro) return <Intro onFin={finIntro} />;

  return (
    <div className="login">
      <div className="login-marca">
        <CuadraLogo color="#F5F5F0" size={64} />
        <div>
          <b>Cuadra</b>
          <small>Gestión para cafeterías</small>
        </div>
      </div>

      <form className="login-card" onSubmit={entrar}>
        <h1>Ingresa a tu cuenta</h1>
        <label>
          <span>Usuario</span>
          <input className="input" value={usuario} onChange={(e) => setUsuario(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus required />
        </label>
        <label>
          <span>Clave</span>
          <input className="input" type="password" value={clave} onChange={(e) => setClave(e.target.value)} autoComplete="current-password" required />
        </label>
        {err && <p className="login-err" role="alert">{err}</p>}
        <button className="btn alt login-btn" disabled={enviando || revisando}>{enviando ? "Entrando…" : "Entrar"}</button>
        <p className="login-demo">Demo: <b>admin</b> / admin para administración · <b>invitado</b> / invitado para el dueño de Papa Kike · <b>garzon</b>, <b>cocina</b> y <b>barra</b> (clave igual al usuario) para el personal</p>
      </form>

      <p className="login-firma">{FIRMA}</p>
    </div>
  );
}

// Respeta la página a la que se quería ir, si la sesión puede verla.
function destino(s: Sesion, volver?: string) {
  if (!volver) return s.inicio;
  if (s.rol === "admin") return volver;
  return volver.startsWith(s.inicio) ? volver : s.inicio; // el personal solo vuelve a su propia pantalla
}
