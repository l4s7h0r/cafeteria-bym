import { NavLink, Route, Routes } from "react-router-dom";
import ResumenView from "./Resumen";
import ClientesView from "./Clientes";
import ClienteDetalle from "./ClienteDetalle";
import NuevoCliente from "./NuevoCliente";
import PlanesView from "./Planes";
import "./admin.css";
import { CuadraLogo } from "../core/marca";
import { BotonSalir, ConSesion } from "../core/sesion";


// Dashboard de administración interna: lo usa el equipo que vende el software, no la cafetería.
export default function AdminApp() {
  return <ConSesion rol="admin">{() => <Panel />}</ConSesion>;
}

function Panel() {
  return (
    <div className="app admin">
      <header className="top">
        <NavLink to="/admin" aria-label="Inicio" style={{ display: "flex" }}><CuadraLogo color="#F5F5F0" size={34} className="cq" /></NavLink>
        <div className="brand"><b className="display">Cuadra · Administración</b><span className="tiza">B&amp;M · uso interno</span></div>
        <BotonSalir />
      </header>
      <nav className="tabs">
        <NavLink to="/admin" end>📊 Resumen</NavLink>
        <NavLink to="/admin/clientes">☕ Clientes</NavLink>
        <NavLink to="/admin/planes">🧾 Planes</NavLink>
      </nav>
      <main className="page">
        <Routes>
          <Route index element={<ResumenView />} />
          <Route path="clientes" element={<ClientesView />} />
          <Route path="clientes/nuevo" element={<NuevoCliente />} />
          <Route path="clientes/:slug" element={<ClienteDetalle />} />
          <Route path="planes" element={<PlanesView />} />
          <Route path="*" element={<p className="muted">Página no encontrada.</p>} />
        </Routes>
      </main>
    </div>
  );
}
