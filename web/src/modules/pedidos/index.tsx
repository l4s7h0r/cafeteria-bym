import { useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import type { Api, ClientModule, ModuleProps } from "../../core/types";
import { clp, makeApi } from "../../core/api";
import PlanoSvg, { usePlanoPublico, type EstadoVisual } from "../../core/PlanoSvg";
import "./pedidos.css";

// Isla "pedidos": una pantalla por rol.
//   Garzón  /c/:slug/m/pedidos/garzon   mesas, tomar pedido, llevar lo listo, ver llamados
//   Cocina  /c/:slug/m/pedidos/cocina   comandas de cocina (pantalla grande)
//   Barra   /c/:slug/m/pedidos/barra    comandas de barra
//   Cliente /p/:slug/pedir/:mesa        pide desde el QR de su mesa y sigue el estado
// Los llamados de mesa se atienden con la API pública de la isla llamado (no se importa su código).

type Estacion = "cocina" | "barra";
type EstadoItem = "pendiente" | "preparando" | "listo" | "entregado" | "anulado";
interface ItemMenu { id: number; categoria: string; nombre: string; descripcion: string | null; precio: number }
interface CategoriaMenu { categoria: string; estacion?: Estacion; items: ItemMenu[] }
interface Item {
  id: number; tanda: number; nombre: string; precio: number; cantidad: number; nota: string | null; estacion: Estacion;
  estado: EstadoItem; origen: string; creado_en: string; espera_seg: number; mesa_nombre?: string; mesa_codigo?: string;
}
interface PedidoMesa { id: number; mesa_nombre: string; creado_en: string; items: Item[]; total: number; por_estado: Record<EstadoItem, number> }
interface MesaG { codigo: string; nombre: string; zona: string; pedido_id: number | null; total: number; por_estado: Record<EstadoItem, number> | null; desde: string | null; llamando: string[] }
interface Llamado { id: number; mesa_codigo: string; mesa_nombre: string; tipo: string; nota: string | null; estado: string; espera_seg: number }
interface DatosGarzon { ahora: string; mesas: MesaG[]; listos: Item[]; llamados: Llamado[] }
interface Comanda { tanda: number; mesa_nombre: string; mesa_codigo: string; origen: string; creado_en: string; espera_seg: number; estado: EstadoItem; items: Item[] }
interface DatosComandas { ahora: string; estacion: Estacion; comandas: Comanda[]; hoy: { despachadas: number; promedio_seg: number | null } }

const ESTADO_LABEL: Record<EstadoItem, string> = { pendiente: "En cola", preparando: "Preparando", listo: "Listo", entregado: "Entregado", anulado: "Anulado" };
const LLAMADO_LABEL: Record<string, string> = { garzon: "🙋 Llama al garzón", cuenta: "🧾 Pide la cuenta", otro: "💬 Necesita algo" };
const tiempo = (seg: number) => (seg < 60 ? `${seg}s` : seg < 3600 ? `${Math.floor(seg / 60)} min` : `${Math.floor(seg / 3600)} h ${Math.floor((seg % 3600) / 60)} min`);
const hora = (s: string) => s.slice(11, 16);

/** Polling simple: recarga cada `ms` y expone el error. */
function usePolling<T>(cargar: () => Promise<T>, ms = 3000) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  const refrescar = useCallback(async () => {
    try { setData(await cargar()); setErr(""); } catch (e: any) { setErr(e.message); }
  }, [cargar]);
  useEffect(() => { void refrescar(); const id = setInterval(refrescar, ms); return () => clearInterval(id); }, [refrescar, ms]);
  return { data, err, refrescar, setErr };
}
/** Segundos transcurridos desde la última respuesta, para que los relojes avancen entre consultas. */
function useDesfase(ahoraServidor?: string) {
  const [, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick((t) => t + 1), 1000); return () => clearInterval(id); }, []);
  return ahoraServidor ? Math.max(0, Math.round((Date.now() - new Date(ahoraServidor.replace(" ", "T")).getTime()) / 1000)) : 0;
}

// ---------------- Selector de productos (lo usan el garzón y el cliente) ----------------
type Carro = Record<number, number>;
function SelectorMenu({ menu, carro, setCarro, mostrarEstacion }: { menu: CategoriaMenu[]; carro: Carro; setCarro: (c: Carro) => void; mostrarEstacion?: boolean }) {
  const [cat, setCat] = useState("");
  const visibles = cat ? menu.filter((c) => c.categoria === cat) : menu;
  const cambiar = (id: number, d: number) => {
    const n = Math.max(0, Math.min(20, (carro[id] ?? 0) + d));
    const c = { ...carro }; if (n) c[id] = n; else delete c[id];
    setCarro(c);
  };
  return (
    <div className="stack">
      <div className="row" style={{ overflowX: "auto", flexWrap: "nowrap", paddingBottom: 4 }}>
        <button className={!cat ? "btn alt" : "btn ghost"} onClick={() => setCat("")}>Todo</button>
        {menu.map((c) => <button key={c.categoria} className={cat === c.categoria ? "btn alt" : "btn ghost"} style={{ whiteSpace: "nowrap" }} onClick={() => setCat(c.categoria)}>{c.categoria}</button>)}
      </div>
      {visibles.map((c) => (
        <div key={c.categoria} className="card">
          <div className="between"><h3>{c.categoria}</h3>{mostrarEstacion && c.estacion && <span className="chip off">{c.estacion === "barra" ? "☕ barra" : "🍳 cocina"}</span>}</div>
          <div style={{ marginTop: 4 }}>
            {c.items.map((it) => (
              <div key={it.id} className="ped-linea">
                <div style={{ flex: 1 }}>
                  <b>{it.nombre}</b> <span className="muted">{clp(it.precio)}</span>
                  {it.descripcion && <div className="muted">{it.descripcion}</div>}
                </div>
                <div className="ped-step">
                  {carro[it.id] ? <><button aria-label={`Quitar ${it.nombre}`} onClick={() => cambiar(it.id, -1)}>−</button><span>{carro[it.id]}</span></> : null}
                  <button className="mas" aria-label={`Agregar ${it.nombre}`} onClick={() => cambiar(it.id, 1)}>+</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
const totalCarro = (menu: CategoriaMenu[], carro: Carro) => {
  const precios = new Map(menu.flatMap((c) => c.items.map((i) => [i.id, i.precio] as const)));
  return Object.entries(carro).reduce((a, [id, n]) => ({ n: a.n + n, total: a.total + (precios.get(Number(id)) ?? 0) * n }), { n: 0, total: 0 });
};

function ChipEstado({ e }: { e: EstadoItem }) { return <span className={`chip est-${e}`}>{ESTADO_LABEL[e]}</span>; }

// ---------------- Inicio: elegir rol ----------------
function Inicio({ slug }: { slug: string }) {
  const [mesa, setMesa] = useState<string>("");
  const api = useMemo(() => makeApi("/api/m/pedidos", slug), [slug]);
  useEffect(() => { api.get<DatosGarzon>("/garzon").then((d) => setMesa(d.mesas[0]?.codigo ?? "")).catch(() => {}); }, [api]);
  const base = `/c/${slug}/m/pedidos`;
  return (
    <div className="stack">
      <div className="card dark">
        <h2 className="display">¿Quién eres hoy?</h2>
        <p className="tiza" style={{ marginTop: 4 }}>Cada rol tiene su pantalla. Ábrelas en distintos dispositivos para probar el flujo completo.</p>
      </div>
      <div className="ped-roles">
        <NavLink className="ped-rol" to={`${base}/garzon`}><span className="ico">🧑‍🍳</span><b>Garzón</b><span className="muted">Mesas, tomar pedidos, llevar lo listo y atender llamados.</span></NavLink>
        <NavLink className="ped-rol" to={`${base}/cocina`}><span className="ico">🍳</span><b>Cocina</b><span className="muted">Comandas de sándwiches, completos y postres.</span></NavLink>
        <NavLink className="ped-rol" to={`${base}/barra`}><span className="ico">☕</span><b>Barra</b><span className="muted">Comandas de cafés, jugos y bebidas.</span></NavLink>
        <a className="ped-rol" href={mesa ? `/p/${slug}/pedir/${encodeURIComponent(mesa)}` : undefined} target="_blank" rel="noreferrer">
          <span className="ico">📱</span><b>Cliente ↗</b><span className="muted">Lo que ve el comensal al escanear el QR de su mesa.</span></a>
      </div>
      <div className="card">
        <h3>Cómo funciona</h3>
        <p className="muted" style={{ marginTop: 6 }}>Usuarios de prueba: <b>garzon</b>, <b>cocina</b> y <b>barra</b> (clave igual al usuario). Cada uno entra directo a su pantalla. </p>
        <p className="muted" style={{ marginTop: 6 }}>1. El cliente pide desde el QR, o el garzón toma el pedido en la mesa. 2. Cada producto llega solo a su estación: cafés y bebidas a la barra, comida a la cocina (se cambia en Ajustes). 3. Cocina y barra marcan “Empezar” y “Listo”. 4. El garzón ve qué está listo, lo lleva y al final cierra la cuenta.</p>
      </div>
    </div>
  );
}

// ---------------- Garzón ----------------
function Garzon({ api, slug }: { api: Api; slug: string }) {
  const cargar = useCallback(() => api.get<DatosGarzon>("/garzon"), [api]);
  const { data, err, refrescar, setErr } = usePolling(cargar, 3000);
  const desfase = useDesfase(data?.ahora);
  const [mesaSel, setMesaSel] = useState<string | null>(null);
  const llamadoApi = useMemo(() => makeApi("/api/m/llamado", slug), [slug]);
  // Plano del local (isla plano, ruta pública): si existe, las mesas se ven en su ubicación real
  const plano = usePlanoPublico(slug);
  const [verLista, setVerLista] = useState(false);

  const entregar = async (mesa: string) => { try { await api.post(`/mesa/${encodeURIComponent(mesa)}/entregar`); await refrescar(); } catch (e: any) { setErr(e.message); } };
  const atenderLlamado = async (l: Llamado) => {
    try { await llamadoApi.patch(`/llamados/${l.id}`, { accion: l.estado === "pendiente" ? "atender" : "cerrar" }); await refrescar(); } catch (e: any) { setErr(e.message); }
  };

  if (mesaSel) return <MesaDetalle api={api} codigo={mesaSel} onVolver={() => { setMesaSel(null); void refrescar(); }} />;
  if (!data) return <p className="muted">{err || "Cargando…"}</p>;

  // Lo listo agrupado por mesa
  const listosPorMesa: { mesa_codigo: string; mesa_nombre: string; items: Item[] }[] = [];
  for (const i of data.listos) {
    const g = listosPorMesa.find((x) => x.mesa_codigo === i.mesa_codigo) ?? (listosPorMesa.push({ mesa_codigo: i.mesa_codigo!, mesa_nombre: i.mesa_nombre!, items: [] }), listosPorMesa[listosPorMesa.length - 1]);
    g.items.push(i);
  }
  const ocupadas = data.mesas.filter((m) => m.pedido_id);
  const estadoMesa = (m: MesaG): EstadoVisual => (m.llamando.length ? "llamando" : m.por_estado?.listo ? "seleccionada" : m.pedido_id ? "ocupada" : "libre");
  const porCodigo = new Map(data.mesas.map((m) => [m.codigo, m]));
  const mesasPlano = plano?.elementos.filter((e) => e.tipo === "mesa" && e.qr_codigo && porCodigo.has(e.qr_codigo)) ?? [];
  const conPlano = !!plano && mesasPlano.length > 0 && !verLista;
  const enCocina = ocupadas.reduce((a, m) => a + (m.por_estado?.pendiente ?? 0) + (m.por_estado?.preparando ?? 0), 0);

  return (
    <div className="stack">
      {err && <div className="card" style={{ borderColor: "var(--rojo)", color: "var(--rojo)" }}>{err}</div>}
      <div className="grid">
        <div className="card" style={data.listos.length ? { background: "var(--verdeClaro)", borderColor: "var(--verde)" } : undefined}>
          <p className="muted">Listo para llevar</p><p className="kpi">{data.listos.reduce((a, i) => a + i.cantidad, 0)}</p><p className="muted">productos en el pase</p></div>
        <div className="card" style={data.llamados.length ? { background: "var(--naranjoClaro)", borderColor: "var(--naranjo)" } : undefined}>
          <p className="muted">Mesas llamando</p><p className="kpi">{data.llamados.length}</p><p className="muted">desde el QR</p></div>
        <div className="card"><p className="muted">Mesas ocupadas</p><p className="kpi">{ocupadas.length}/{data.mesas.length}</p><p className="muted">{enCocina} productos en preparación</p></div>
        <div className="card"><p className="muted">Cuentas abiertas</p><p className="kpi">{clp(ocupadas.reduce((a, m) => a + m.total, 0))}</p><p className="muted">● en vivo, cada 3 s</p></div>
      </div>

      {!!listosPorMesa.length && (
        <div className="card" style={{ borderColor: "var(--verde)" }}>
          <h3>✅ Listo para llevar</h3>
          <div className="stack" style={{ marginTop: 10 }}>
            {listosPorMesa.map((g) => (
              <div key={g.mesa_codigo} className="between" style={{ background: "var(--verdeClaro)", borderRadius: 12, padding: 12 }}>
                <div>
                  <b style={{ fontSize: 17 }}>{g.mesa_nombre}</b>
                  <div>{g.items.map((i) => `${i.cantidad}× ${i.nombre}`).join(" · ")}</div>
                  <div className="muted">esperando hace {tiempo(Math.max(...g.items.map((i) => i.espera_seg)) + desfase)}</div>
                </div>
                <button className="btn" style={{ background: "var(--verde)" }} onClick={() => entregar(g.mesa_codigo)}>Entregado</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!!data.llamados.length && (
        <div className="card" style={{ borderColor: "var(--naranjo)" }}>
          <h3>🔔 Mesas llamando</h3>
          <div className="stack" style={{ marginTop: 10 }}>
            {data.llamados.map((l) => (
              <div key={l.id} className="between" style={{ background: l.estado === "pendiente" ? "var(--naranjoClaro)" : "#fff", border: "1px solid var(--borde)", borderRadius: 12, padding: 12 }}>
                <div>
                  <b>{l.mesa_nombre}</b> · {LLAMADO_LABEL[l.tipo] ?? l.tipo}{l.nota ? ` — “${l.nota}”` : ""}
                  <div className="muted">hace {tiempo(l.espera_seg + desfase)} · {l.estado === "pendiente" ? "nadie ha ido" : "en atención"}</div>
                </div>
                <button className={l.estado === "pendiente" ? "btn alt" : "btn"} onClick={() => atenderLlamado(l)}>{l.estado === "pendiente" ? "Voy" : "Atendido"}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <div className="between">
          <h3>Mesas</h3>
          {plano && mesasPlano.length > 0
            ? <button className="btn ghost" style={{ padding: "6px 10px" }} onClick={() => setVerLista(!verLista)}>{verLista ? "🗺️ Ver plano" : "☰ Ver lista"}</button>
            : <span className="muted">Toca una mesa para tomar el pedido</span>}
        </div>
        {conPlano && (
          <div style={{ marginTop: 10 }}>
            <PlanoSvg plano={plano!} maxAltura={520}
              estados={Object.fromEntries(plano!.elementos.filter((e) => e.tipo === "mesa").map((e) => {
                const m = e.qr_codigo ? porCodigo.get(e.qr_codigo) : undefined;
                return [e.id, m ? estadoMesa(m) : "no_disponible"];
              }))}
              onTapMesa={(e) => e.qr_codigo && porCodigo.has(e.qr_codigo) && setMesaSel(e.qr_codigo)} />
            <div className="row" style={{ marginTop: 8, gap: 6 }}>
              <span className="chip" style={{ background: "#E3F2EA" }}>Libre</span>
              <span className="chip off" style={{ background: "#D9DED9", color: "#1E2B26" }}>Ocupada</span>
              <span className="chip" style={{ background: "#F2B632", color: "#1E2B26" }}>Algo listo para llevar</span>
              <span className="chip bad">Llamando</span>
              <span className="muted">Toca una mesa para tomar el pedido</span>
            </div>
          </div>
        )}
        {!conPlano && <div className="ped-mesas" style={{ marginTop: 10 }}>
          {data.mesas.map((m) => {
            const listos = m.por_estado?.listo ?? 0, enCurso = (m.por_estado?.pendiente ?? 0) + (m.por_estado?.preparando ?? 0);
            const clase = m.llamando.length ? "llamando" : listos ? "listo" : m.pedido_id ? "ocupada" : "";
            return (
              <button key={m.codigo} className={`ped-mesa ${clase}`} onClick={() => setMesaSel(m.codigo)}>
                <span className="nom">{m.nombre}</span>
                <span className="muted">{m.zona}</span>
                {m.pedido_id ? <span><b>{clp(m.total)}</b>{m.desde ? <span className="muted"> · desde {hora(m.desde)}</span> : null}</span> : <span className="muted">Libre</span>}
                <span className="row" style={{ gap: 4 }}>
                  {m.llamando.length ? <span className="chip warn">🔔 llamando</span> : null}
                  {listos ? <span className="chip">{listos} listo</span> : null}
                  {enCurso ? <span className="chip est-preparando">{enCurso} en prep.</span> : null}
                </span>
              </button>
            );
          })}
        </div>}
      </div>
    </div>
  );
}

function MesaDetalle({ api, codigo, onVolver }: { api: Api; codigo: string; onVolver: () => void }) {
  const cargar = useCallback(() => api.get<{ mesa: { codigo: string; nombre: string; zona: string }; pedido: PedidoMesa | null }>(`/mesa/${encodeURIComponent(codigo)}`), [api, codigo]);
  const { data, err, refrescar, setErr } = usePolling(cargar, 4000);
  const [menu, setMenu] = useState<CategoriaMenu[]>([]);
  const [carro, setCarro] = useState<Carro>({});
  const [tomando, setTomando] = useState(false);
  const [aviso, setAviso] = useState("");
  useEffect(() => { api.get<CategoriaMenu[]>("/menu").then(setMenu).catch((e) => setErr(e.message)); }, [api, setErr]);
  const { n, total } = totalCarro(menu, carro);

  const enviar = async () => {
    try {
      await api.post(`/mesa/${encodeURIComponent(codigo)}`, { items: Object.entries(carro).map(([menu_id, cantidad]) => ({ menu_id: Number(menu_id), cantidad })) });
      setCarro({}); setTomando(false); setAviso("Pedido enviado a cocina y barra."); await refrescar();
    } catch (e: any) { setErr(e.message); }
  };
  const item = async (i: Item, estado: EstadoItem) => { try { await api.patch(`/items/${i.id}`, { estado }); await refrescar(); } catch (e: any) { setErr(e.message); } };
  const cerrar = async () => {
    try { const r = await api.post<{ total: number }>(`/mesa/${encodeURIComponent(codigo)}/cerrar`); setAviso(`Cuenta cerrada por ${clp(r.total)}. La mesa quedó libre.`); await refrescar(); }
    catch (e: any) { setErr(e.message); }
  };

  const p = data?.pedido;
  return (
    <div className="stack">
      <div className="card dark">
        <div className="between">
          <div><p className="tiza">{data?.mesa.zona ?? ""}</p><h2 className="display">{data?.mesa.nombre ?? codigo}</h2></div>
          <button className="btn alt" onClick={onVolver}>← Mesas</button>
        </div>
      </div>
      {aviso && <div className="card" style={{ background: "var(--verdeClaro)", borderColor: "var(--verde)" }}>{aviso}</div>}
      {err && <div className="card" style={{ borderColor: "var(--rojo)", color: "var(--rojo)" }}>{err}</div>}

      {!tomando && (
        <div className="card">
          <div className="between">
            <h3>Cuenta de la mesa</h3>
            {p && <b className="kpi" style={{ fontSize: 20 }}>{clp(p.total)}</b>}
          </div>
          {!p && <p className="muted" style={{ marginTop: 8 }}>Mesa libre, sin pedidos.</p>}
          {p && (
            <div style={{ marginTop: 6 }}>
              {p.items.map((i) => (
                <div key={i.id} className="ped-linea" style={{ opacity: i.estado === "anulado" ? 0.5 : 1 }}>
                  <div style={{ flex: 1 }}>
                    <b>{i.cantidad}× {i.nombre}</b> <span className="muted">{clp(i.precio * i.cantidad)}</span>
                    <div className="muted">{i.estacion === "barra" ? "☕ barra" : "🍳 cocina"} · {hora(i.creado_en)} · {i.origen === "cliente" ? "pidió el cliente por QR" : "tomado por garzón"}{i.nota ? ` · “${i.nota}”` : ""}</div>
                  </div>
                  <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                    <ChipEstado e={i.estado} />
                    {i.estado === "listo" && <button className="btn" style={{ padding: "6px 10px" }} onClick={() => item(i, "entregado")}>Entregar</button>}
                    {i.estado === "pendiente" && <button className="btn ghost" style={{ padding: "6px 10px" }} onClick={() => item(i, "anulado")}>Anular</button>}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn alt" onClick={() => { setTomando(true); setAviso(""); }}>＋ Tomar pedido</button>
            {p && <button className="btn" onClick={cerrar}>🧾 Cerrar cuenta</button>}
          </div>
        </div>
      )}

      {tomando && (
        <>
          <SelectorMenu menu={menu} carro={carro} setCarro={setCarro} mostrarEstacion />
          <div className="ped-carro">
            <div><b>{n} productos · {clp(total)}</b><div className="tiza">{data?.mesa.nombre}</div></div>
            <div className="row">
              <button className="btn ghost" style={{ color: "var(--tiza)", borderColor: "var(--linea)" }} onClick={() => { setTomando(false); setCarro({}); }}>Cancelar</button>
              <button className="btn alt" disabled={!n} onClick={enviar}>Enviar a cocina</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------- Cocina / Barra ----------------
const ATRASO_SEG: Record<Estacion, number> = { cocina: 15 * 60, barra: 6 * 60 };
function PantallaEstacion({ api, estacion }: { api: Api; estacion: Estacion }) {
  const cargar = useCallback(() => api.get<DatosComandas>(`/comandas/${estacion}`), [api, estacion]);
  const { data, err, refrescar, setErr } = usePolling(cargar, 3000);
  const desfase = useDesfase(data?.ahora);
  const mover = async (c: Comanda, estado: EstadoItem) => { try { await api.patch(`/comandas/${estacion}/${c.tanda}`, { estado }); await refrescar(); } catch (e: any) { setErr(e.message); } };

  const cols: { estado: EstadoItem; titulo: string }[] = [
    { estado: "pendiente", titulo: "Nuevas" }, { estado: "preparando", titulo: "En preparación" }, { estado: "listo", titulo: "Listas · esperando garzón" },
  ];
  const lista = data?.comandas ?? [];
  return (
    <div className="kds">
      <div className="between">
        <div>
          <h2 className="display" style={{ fontSize: 26 }}>{estacion === "cocina" ? "🍳 Cocina" : "☕ Barra"}</h2>
          <p className="tiza">{lista.filter((c) => c.estado !== "listo").length} comandas en curso · {data?.hoy.despachadas ?? 0} despachadas hoy{data?.hoy.promedio_seg != null ? ` · promedio ${tiempo(data.hoy.promedio_seg)}` : ""}</p>
        </div>
        <span className="tiza">● en vivo</span>
      </div>
      {err && <p style={{ color: "#FFB4A9" }}>{err}</p>}
      <div className="kds-cols">
        {cols.map((col) => (
          <div key={col.estado} className="kds-col">
            <h3>{col.titulo} ({lista.filter((c) => c.estado === col.estado).length})</h3>
            {lista.filter((c) => c.estado === col.estado).map((c) => {
              const seg = c.espera_seg + desfase;
              const atrasado = c.estado !== "listo" && seg > ATRASO_SEG[estacion];
              return (
                <div key={c.tanda} className={`kds-ticket ${c.estado}${atrasado ? " atrasado" : ""}`}>
                  <div className="between">
                    <span className="mesa">{c.mesa_nombre}</span>
                    <b style={{ color: atrasado ? "var(--rojo)" : undefined }}>{tiempo(seg)}</b>
                  </div>
                  <span className="muted">#{c.tanda} · {hora(c.creado_en)} · {c.origen === "cliente" ? "📱 QR" : "🧑‍🍳 garzón"}</span>
                  <div>
                    {c.items.map((i) => (
                      <div key={i.id} style={{ padding: "4px 0" }}>
                        <div className="it">{i.cantidad}× {i.nombre}</div>
                        {i.nota && <div className="nota">→ {i.nota}</div>}
                      </div>
                    ))}
                  </div>
                  {c.estado === "pendiente" && <button className="btn alt" onClick={() => mover(c, "preparando")}>Empezar</button>}
                  {c.estado === "preparando" && <button className="btn" style={{ background: "var(--verde)" }} onClick={() => mover(c, "listo")}>✓ Listo</button>}
                  {c.estado === "listo" && <button className="btn ghost" onClick={() => mover(c, "preparando")}>Deshacer</button>}
                </div>
              );
            })}
            {!lista.some((c) => c.estado === col.estado) && <p className="tiza" style={{ opacity: 0.6 }}>—</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------- Ajustes: qué categoría va a qué estación ----------------
function Ajustes({ api }: { api: Api }) {
  const [rows, setRows] = useState<{ categoria: string; estacion: Estacion; productos: number }[]>([]);
  const [err, setErr] = useState("");
  const cargar = useCallback(() => { api.get<typeof rows>("/estaciones").then(setRows).catch((e) => setErr(e.message)); }, [api]);
  useEffect(() => { cargar(); }, [cargar]);
  const cambiar = async (categoria: string, estacion: Estacion) => {
    setRows((xs) => xs.map((x) => (x.categoria === categoria ? { ...x, estacion } : x)));
    try { await api.put("/estaciones", { categoria, estacion }); } catch (e: any) { setErr(e.message); cargar(); }
  };
  return (
    <div className="card">
      <h3>¿A dónde va cada categoría del menú?</h3>
      <p className="muted">El menú se edita en Llamado a mesa → Menú. Aquí decides qué pantalla recibe cada categoría.</p>
      {err && <p style={{ color: "var(--rojo)" }}>{err}</p>}
      <div style={{ marginTop: 8 }}>
        {rows.map((r) => (
          <div key={r.categoria} className="ped-linea">
            <div><b>{r.categoria}</b> <span className="muted">{r.productos} productos</span></div>
            <div className="row" style={{ gap: 6 }}>
              <button className={r.estacion === "cocina" ? "btn" : "btn ghost"} onClick={() => cambiar(r.categoria, "cocina")}>🍳 Cocina</button>
              <button className={r.estacion === "barra" ? "btn" : "btn ghost"} onClick={() => cambiar(r.categoria, "barra")}>☕ Barra</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------- Pantalla interna con sub-rutas por rol ----------------
function Pantalla({ tenant, api, puesto }: ModuleProps) {
  const base = `/c/${tenant.slug}/m/pedidos`;
  // Personal del local: entra directo a su pantalla y no ve las otras (la API también lo restringe).
  if (puesto === "garzon" || puesto === "cocina" || puesto === "barra") return (
    <Routes>
      <Route path="garzon" element={puesto === "garzon" ? <Garzon api={api} slug={tenant.slug} /> : <Navigate to={`${base}/${puesto}`} replace />} />
      <Route path="cocina" element={puesto === "cocina" ? <PantallaEstacion key="cocina" api={api} estacion="cocina" /> : <Navigate to={`${base}/${puesto}`} replace />} />
      <Route path="barra" element={puesto === "barra" ? <PantallaEstacion key="barra" api={api} estacion="barra" /> : <Navigate to={`${base}/${puesto}`} replace />} />
      <Route path="*" element={<Navigate to={`${base}/${puesto}`} replace />} />
    </Routes>
  );
  return (
    <div className="stack">
      <nav className="ped-sub">
        <NavLink end to={base}>Inicio</NavLink>
        <NavLink to={`${base}/garzon`}>🧑‍🍳 Garzón</NavLink>
        <NavLink to={`${base}/cocina`}>🍳 Cocina</NavLink>
        <NavLink to={`${base}/barra`}>☕ Barra</NavLink>
        <NavLink to={`${base}/ajustes`}>⚙️ Ajustes</NavLink>
      </nav>
      <Routes>
        <Route index element={<Inicio slug={tenant.slug} />} />
        <Route path="garzon" element={<Garzon api={api} slug={tenant.slug} />} />
        <Route path="cocina" element={<PantallaEstacion key="cocina" api={api} estacion="cocina" />} />
        <Route path="barra" element={<PantallaEstacion key="barra" api={api} estacion="barra" />} />
        <Route path="ajustes" element={<Ajustes api={api} />} />
        <Route path="*" element={<Navigate to={base} replace />} />
      </Routes>
    </div>
  );
}

// ---------------- Cliente: /p/:slug/pedir/:mesa ----------------
interface DatosCliente {
  local: string; mesa: { codigo: string; nombre: string; zona: string }; menu: CategoriaMenu[];
  pedido: { total: number; items: { id: number; nombre: string; cantidad: number; nota: string | null; precio: number; estado: EstadoItem }[] } | null;
}
function PaginaPedir({ slug, params }: { slug: string; params: Record<string, string> }) {
  const api = useMemo(() => makeApi("/api/m/pedidos", slug), [slug]);
  const mesa = params.mesa ?? "";
  const cargar = useCallback(() => api.get<DatosCliente>(`/public/mesa/${encodeURIComponent(mesa)}`), [api, mesa]);
  const { data, err, refrescar, setErr } = usePolling(cargar, 5000);
  const [carro, setCarro] = useState<Carro>({});
  const [vista, setVista] = useState<"menu" | "revisar" | "seguimiento">("menu");
  const [enviando, setEnviando] = useState(false);
  const [mensaje, setMensaje] = useState("");

  useEffect(() => { if (data?.pedido?.items.length && vista === "menu" && !Object.keys(carro).length && !mensaje) setVista("seguimiento"); }, [data]); // eslint-disable-line

  if (!data) return (
    <div className="page" style={{ maxWidth: 440 }}>
      <div className="card">{err ? <><h2 className="display">{/plan/i.test(err) ? "Pedidos no disponibles" : "Mesa no encontrada"}</h2><p className="muted">{/plan/i.test(err) ? "Este local todavía no recibe pedidos desde la mesa. Llama al garzón." : err}</p></> : <p className="muted">Cargando…</p>}</div>
    </div>
  );
  const { n, total } = totalCarro(data.menu, carro);
  const porId = new Map(data.menu.flatMap((c) => c.items.map((i) => [i.id, i] as const)));
  const enviar = async () => {
    setEnviando(true);
    try {
      const r = await api.post<{ mensaje: string }>(`/public/mesa/${encodeURIComponent(mesa)}`, { items: Object.entries(carro).map(([menu_id, cantidad]) => ({ menu_id: Number(menu_id), cantidad })) });
      setCarro({}); setMensaje(r.mensaje); setVista("seguimiento"); await refrescar();
    } catch (e: any) { setErr(e.message); } finally { setEnviando(false); }
  };
  const items = data.pedido?.items ?? [];
  const pendientes = items.filter((i) => i.estado === "pendiente" || i.estado === "preparando").length;

  return (
    <div className="page" style={{ maxWidth: 440, paddingBottom: 90 }}>
      <div className="card dark">
        <div className="between">
          <div><p className="tiza">{data.local}</p><h1 className="display" style={{ fontSize: 26 }}>{data.mesa.nombre}</h1></div>
          {items.length > 0 && vista !== "seguimiento" && <button className="btn alt" onClick={() => setVista("seguimiento")}>Mi pedido</button>}
          {vista === "seguimiento" && <button className="btn alt" onClick={() => { setVista("menu"); setMensaje(""); }}>＋ Pedir más</button>}
        </div>
      </div>
      {err && <p style={{ color: "var(--rojo)" }}>{err}</p>}

      {vista === "menu" && <SelectorMenu menu={data.menu} carro={carro} setCarro={setCarro} />}

      {vista === "revisar" && (
        <div className="card">
          <h3>Revisa tu pedido</h3>
          {Object.entries(carro).map(([id, c]) => { const it = porId.get(Number(id)); return it && (
            <div key={id} className="ped-linea"><span>{c}× {it.nombre}</span><b>{clp(it.precio * c)}</b></div>
          ); })}
          <div className="between" style={{ marginTop: 10 }}><b>Total</b><b className="kpi" style={{ fontSize: 20 }}>{clp(total)}</b></div>
          <p className="muted" style={{ marginTop: 6 }}>Se paga al final, con el garzón.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn alt" style={{ flex: 1, padding: 16, fontSize: 17 }} disabled={enviando || !n} onClick={enviar}>Confirmar pedido</button>
            <button className="btn ghost" onClick={() => setVista("menu")}>Editar</button>
          </div>
        </div>
      )}

      {vista === "seguimiento" && (
        <>
          {mensaje && <div className="card" style={{ background: "var(--verdeClaro)", borderColor: "var(--verde)", textAlign: "center" }}><div style={{ fontSize: 40 }}>🎉</div><b>{mensaje}</b></div>}
          <div className="card">
            <div className="between"><h3>Tu pedido</h3><span className="muted">se actualiza solo</span></div>
            {!items.length && <p className="muted" style={{ marginTop: 6 }}>Todavía no pides nada.</p>}
            {items.map((i) => (
              <div key={i.id} className="ped-linea">
                <span>{i.cantidad}× {i.nombre}</span>
                <ChipEstado e={i.estado} />
              </div>
            ))}
            {!!items.length && <div className="between" style={{ marginTop: 10 }}><b>Total a la fecha</b><b>{clp(data.pedido!.total)}</b></div>}
            {!!items.length && <p className="muted" style={{ marginTop: 6 }}>{pendientes ? `${pendientes} ${pendientes === 1 ? "producto" : "productos"} en preparación.` : "¡Todo listo! Que lo disfrutes."}</p>}
          </div>
          <a className="btn ghost" style={{ textAlign: "center", textDecoration: "none", padding: 16 }} href={`/p/${slug}/mesa/${encodeURIComponent(mesa)}?llamar=1`}>🙋 Llamar al garzón o pedir la cuenta</a>
        </>
      )}

      {vista !== "seguimiento" && n > 0 && (
        <div className="ped-carro" style={{ position: "fixed", left: 12, right: 12, bottom: 12, maxWidth: 416, margin: "0 auto" }}>
          <b>{n} productos · {clp(total)}</b>
          {vista === "menu" ? <button className="btn alt" onClick={() => setVista("revisar")}>Ver pedido →</button> : <span className="tiza">Revisa y confirma</span>}
        </div>
      )}
    </div>
  );
}

const mod: ClientModule = {
  id: "pedidos",
  label: "Pedidos",
  icon: "🍽️",
  Component: Pantalla,
  publicPages: [{ path: "pedir/:mesa", Component: PaginaPedir }],
};
export default mod;
