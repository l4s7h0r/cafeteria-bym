import type { Database } from "bun:sqlite";
import type { ServerModule, Tenant } from "../../core/types.ts";
import { HttpError } from "../../core/router.ts";

// Isla "pedidos" (comandas): el cliente pide desde el QR o el garzón toma el pedido en la mesa,
// cada producto llega a la pantalla de su estación (cocina o barra) y el garzón entrega lo que está listo.
//
// Depende de la isla "llamado" (requiere): lee SOLO EN MODO LECTURA sus tablas llamado_mesas, llamado_menu
// y llamado_llamados (para mostrarle al garzón quién está llamando). Nunca escribe en ellas.
//
// Tablas propias:
//   pedidos_estaciones  categoría del menú → estación (cocina | barra), editable por el local
//   pedidos_pedidos     la cuenta abierta de una mesa (una por mesa mientras no se cierre)
//   pedidos_items       cada producto pedido, con su estado en cocina/barra
// Una "comanda" es una tanda (envío) de una mesa para una estación: lo que la cocina ve como un ticket.

export const ESTACIONES = ["cocina", "barra"] as const;
export type Estacion = (typeof ESTACIONES)[number];
export const ESTADOS_ITEM = ["pendiente", "preparando", "listo", "entregado", "anulado"] as const;
export type EstadoItem = (typeof ESTADOS_ITEM)[number];

// Categorías que por defecto van a la barra; todo lo demás va a cocina.
const BARRA_POR_DEFECTO = ["cafés", "cafes", "bebidas", "jugos", "tés", "tes", "tragos", "cervezas", "vinos"];
const estacionPorDefecto = (categoria: string): Estacion => (BARRA_POR_DEFECTO.includes(categoria.trim().toLowerCase()) ? "barra" : "cocina");

const MAX_LINEAS = 25, MAX_CANTIDAD = 20;

const pad = (n: number) => String(n).padStart(2, "0");
const fmtLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const ahora = () => fmtLocal(new Date());
const segundos = (desde: string, hasta?: string | null) =>
  Math.max(0, Math.round((new Date((hasta ?? ahora()).replace(" ", "T")).getTime() - new Date(desde.replace(" ", "T")).getTime()) / 1000));

interface Mesa { codigo: string; nombre: string; zona: string }
interface ItemMenu { id: number; categoria: string; nombre: string; descripcion: string | null; precio: number; disponible: number }
interface Pedido { id: number; mesa_codigo: string; mesa_nombre: string; estado: string; creado_en: string; cerrado_en: string | null }
interface Item {
  id: number; pedido_id: number; tanda: number; menu_id: number | null; nombre: string; categoria: string; precio: number; cantidad: number;
  nota: string | null; estacion: Estacion; estado: EstadoItem; origen: string; creado_en: string; iniciado_en: string | null; listo_en: string | null; entregado_en: string | null;
}

// ---------- lectura de la isla llamado (solo lectura) ----------
const mesas = (db: Database, tid: number) =>
  db.query("SELECT codigo, nombre, zona FROM llamado_mesas WHERE tenant_id = ? AND activa = 1 ORDER BY zona, id").all(tid) as Mesa[];
const mesaPorCodigo = (db: Database, tid: number, codigo: string) =>
  db.query("SELECT codigo, nombre, zona FROM llamado_mesas WHERE tenant_id = ? AND codigo = ? AND activa = 1").get(tid, String(codigo).trim().toLowerCase()) as Mesa | null;
const menu = (db: Database, tid: number) =>
  db.query("SELECT id, categoria, nombre, descripcion, precio, disponible FROM llamado_menu WHERE tenant_id = ? AND disponible = 1 ORDER BY orden, id").all(tid) as ItemMenu[];
const llamadosAbiertos = (db: Database, tid: number) =>
  db.query(`SELECT id, mesa_codigo, mesa_nombre, tipo, nota, estado, creado_en FROM llamado_llamados
    WHERE tenant_id = ? AND estado IN ('pendiente','atendiendo') ORDER BY creado_en`).all(tid) as
    { id: number; mesa_codigo: string; mesa_nombre: string; tipo: string; nota: string | null; estado: string; creado_en: string }[];

// ---------- estaciones ----------
function mapaEstaciones(db: Database, tid: number): Map<string, Estacion> {
  const rows = db.query("SELECT categoria, estacion FROM pedidos_estaciones WHERE tenant_id = ?").all(tid) as { categoria: string; estacion: Estacion }[];
  return new Map(rows.map((r) => [r.categoria, r.estacion]));
}
const estacionDe = (mapa: Map<string, Estacion>, categoria: string) => mapa.get(categoria) ?? estacionPorDefecto(categoria);

function menuConEstacion(db: Database, tid: number) {
  const mapa = mapaEstaciones(db, tid);
  const out: { categoria: string; estacion: Estacion; items: ItemMenu[] }[] = [];
  for (const it of menu(db, tid)) {
    const g = out.find((x) => x.categoria === it.categoria) ?? (out.push({ categoria: it.categoria, estacion: estacionDe(mapa, it.categoria), items: [] }), out[out.length - 1]);
    g.items.push(it);
  }
  return out;
}

// ---------- pedidos ----------
const pedidoAbierto = (db: Database, tid: number, mesa: string) =>
  db.query("SELECT * FROM pedidos_pedidos WHERE tenant_id = ? AND mesa_codigo = ? AND estado = 'abierto' ORDER BY id DESC LIMIT 1").get(tid, mesa) as Pedido | null;
const itemsDe = (db: Database, tid: number, pedidoId: number) =>
  db.query("SELECT * FROM pedidos_items WHERE tenant_id = ? AND pedido_id = ? ORDER BY tanda, id").all(tid, pedidoId) as Item[];

function resumenPedido(db: Database, tid: number, p: Pedido | null) {
  if (!p) return null;
  const items = itemsDe(db, tid, p.id).map((i) => ({ ...i, espera_seg: segundos(i.creado_en, i.entregado_en ?? i.listo_en) }));
  const vivos = items.filter((i) => i.estado !== "anulado");
  return {
    ...p, items,
    total: vivos.reduce((a, i) => a + i.precio * i.cantidad, 0),
    por_estado: Object.fromEntries(ESTADOS_ITEM.map((e) => [e, items.filter((i) => i.estado === e).reduce((a, i) => a + i.cantidad, 0)])),
  };
}

interface LineaIn { menu_id: number; cantidad?: number; nota?: string }

/** Agrega una tanda de productos a la cuenta abierta de la mesa (la crea si no existe). */
function agregarTanda(db: Database, tenant: Tenant, mesa: Mesa, lineas: LineaIn[], origen: "cliente" | "garzon", cuando = ahora()) {
  if (!Array.isArray(lineas) || !lineas.length) throw new HttpError(400, "El pedido está vacío");
  if (lineas.length > MAX_LINEAS) throw new HttpError(400, `Máximo ${MAX_LINEAS} productos distintos por envío`);
  const mapa = mapaEstaciones(db, tenant.id);
  const carta = new Map(menu(db, tenant.id).map((m) => [m.id, m]));
  const limpias = lineas.map((l) => {
    const m = carta.get(Number(l.menu_id));
    if (!m) throw new HttpError(400, "Uno de los productos ya no está disponible. Actualiza el menú.");
    const cantidad = Math.round(Number(l.cantidad ?? 1));
    if (!Number.isFinite(cantidad) || cantidad < 1 || cantidad > MAX_CANTIDAD) throw new HttpError(400, `Cantidad inválida para ${m.nombre}`);
    return { m, cantidad, nota: l.nota ? String(l.nota).trim().slice(0, 140) || null : null };
  });
  return db.transaction(() => {
    let p = pedidoAbierto(db, tenant.id, mesa.codigo);
    if (!p) p = db.query("INSERT INTO pedidos_pedidos (tenant_id, mesa_codigo, mesa_nombre, creado_en) VALUES (?, ?, ?, ?) RETURNING *")
      .get(tenant.id, mesa.codigo, mesa.nombre, cuando) as Pedido;
    const tanda = (db.query("SELECT COALESCE(MAX(tanda), 0) + 1 AS t FROM pedidos_items WHERE tenant_id = ?").get(tenant.id) as { t: number }).t;
    const ins = db.query(`INSERT INTO pedidos_items (tenant_id, pedido_id, tanda, menu_id, nombre, categoria, precio, cantidad, nota, estacion, origen, creado_en)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const l of limpias) ins.run(tenant.id, p.id, tanda, l.m.id, l.m.nombre, l.m.categoria, l.m.precio, l.cantidad, l.nota, estacionDe(mapa, l.m.categoria), origen, cuando);
    return { pedido_id: p.id, tanda };
  })();
}

/** Comandas de una estación: tandas con productos pendientes, en preparación o listos (aún no entregados). */
function comandas(db: Database, tid: number, estacion: Estacion) {
  const rows = db.query(`SELECT i.*, p.mesa_nombre, p.mesa_codigo FROM pedidos_items i JOIN pedidos_pedidos p ON p.id = i.pedido_id
    WHERE i.tenant_id = ? AND i.estacion = ? AND i.estado IN ('pendiente','preparando','listo') ORDER BY i.creado_en, i.tanda, i.id`)
    .all(tid, estacion) as (Item & { mesa_nombre: string; mesa_codigo: string })[];
  const out: { tanda: number; mesa_nombre: string; mesa_codigo: string; origen: string; creado_en: string; espera_seg: number; estado: EstadoItem; items: typeof rows }[] = [];
  for (const r of rows) {
    let c = out.find((x) => x.tanda === r.tanda);
    if (!c) { c = { tanda: r.tanda, mesa_nombre: r.mesa_nombre, mesa_codigo: r.mesa_codigo, origen: r.origen, creado_en: r.creado_en, espera_seg: segundos(r.creado_en), estado: "listo", items: [] }; out.push(c); }
    c.items.push(r);
  }
  // Estado de la comanda = el más atrasado de sus productos
  const orden: EstadoItem[] = ["pendiente", "preparando", "listo"];
  for (const c of out) c.estado = orden[Math.min(...c.items.map((i) => orden.indexOf(i.estado)))];
  const listosHoy = db.query(`SELECT COUNT(DISTINCT tanda) AS n, AVG((julianday(listo_en) - julianday(creado_en)) * 86400) AS prom FROM pedidos_items
    WHERE tenant_id = ? AND estacion = ? AND listo_en IS NOT NULL AND date(creado_en) = date('now','localtime')`).get(tid, estacion) as { n: number; prom: number | null };
  return { ahora: ahora(), estacion, comandas: out, hoy: { despachadas: listosHoy.n, promedio_seg: listosHoy.prom === null ? null : Math.round(listosHoy.prom) } };
}

function cambiarEstado(db: Database, tid: number, where: string, args: (string | number)[], estado: EstadoItem, t = ahora()) {
  const set =
    estado === "preparando" ? "estado = 'preparando', iniciado_en = COALESCE(iniciado_en, ?)" :
    estado === "listo" ? "estado = 'listo', iniciado_en = COALESCE(iniciado_en, ?), listo_en = ?" :
    estado === "entregado" ? "estado = 'entregado', listo_en = COALESCE(listo_en, ?), entregado_en = ?" :
    estado === "pendiente" ? "estado = 'pendiente', iniciado_en = NULL, listo_en = NULL, entregado_en = NULL" :
    "estado = 'anulado'";
  const setArgs = estado === "preparando" ? [t] : estado === "listo" || estado === "entregado" ? [t, t] : [];
  return db.query(`UPDATE pedidos_items SET ${set} WHERE tenant_id = ? AND ${where}`).run(...setArgs, tid, ...args).changes;
}

// ---------- seed: algunas mesas con pedidos en curso para que las pantallas no partan vacías ----------
function seed(db: Database, tenant: Tenant) {
  const ms = mesas(db, tenant.id), carta = menu(db, tenant.id);
  if (ms.length < 4 || carta.length < 4) return;
  const porNombre = (n: string) => carta.find((m) => m.nombre === n) ?? carta[0];
  const hace = (min: number) => fmtLocal(new Date(Date.now() - min * 60000));
  const plan: { mesa: number; min: number; origen: "cliente" | "garzon"; lineas: [string, number, string?][]; estado?: EstadoItem }[] = [
    { mesa: 1, min: 14, origen: "garzon", lineas: [["Churrasco italiano", 2, "Uno sin mayo"], ["Capuchino", 2]], estado: "listo" },
    { mesa: 2, min: 9, origen: "cliente", lineas: [["Barros Luco", 1], ["Jugo natural", 1, "Frutilla"], ["Café cortado", 1]], estado: "preparando" },
    { mesa: 3, min: 3, origen: "cliente", lineas: [["Completo italiano", 2], ["Bebida en lata", 2]] },
    { mesa: 0, min: 1, origen: "garzon", lineas: [["Kuchen de manzana", 1], ["Latte vainilla", 1]] },
  ];
  for (const p of plan) {
    const mesa = ms[p.mesa % ms.length];
    const r = agregarTanda(db, tenant, mesa, p.lineas.map(([n, c, nota]) => ({ menu_id: porNombre(n).id, cantidad: c, nota })), p.origen, hace(p.min));
    if (p.estado) {
      // la barra va más rápido: en la mesa "preparando" los cafés ya están listos
      cambiarEstado(db, tenant.id, "tanda = ?", [r.tanda], p.estado, hace(p.min - 4));
      if (p.estado === "preparando") cambiarEstado(db, tenant.id, "tanda = ? AND estacion = 'barra'", [r.tanda], "listo", hace(p.min - 3));
    }
  }
}

// ---------- módulo ----------
const mod: ServerModule = {
  id: "pedidos",
  migrate(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pedidos_estaciones (
        tenant_id INTEGER NOT NULL, categoria TEXT NOT NULL, estacion TEXT NOT NULL,  -- cocina | barra
        PRIMARY KEY (tenant_id, categoria)
      );
      CREATE TABLE IF NOT EXISTS pedidos_pedidos (
        id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id INTEGER NOT NULL,
        mesa_codigo TEXT NOT NULL, mesa_nombre TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'abierto',   -- abierto | cerrado
        creado_en TEXT NOT NULL DEFAULT (datetime('now','localtime')), cerrado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS pedidos_pedidos_t ON pedidos_pedidos(tenant_id, estado, mesa_codigo);
      CREATE TABLE IF NOT EXISTS pedidos_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id INTEGER NOT NULL, pedido_id INTEGER NOT NULL,
        tanda INTEGER NOT NULL,                    -- un envío = una comanda por estación
        menu_id INTEGER, nombre TEXT NOT NULL, categoria TEXT NOT NULL, precio INTEGER NOT NULL, cantidad INTEGER NOT NULL,
        nota TEXT, estacion TEXT NOT NULL,         -- cocina | barra
        estado TEXT NOT NULL DEFAULT 'pendiente',  -- pendiente | preparando | listo | entregado | anulado
        origen TEXT NOT NULL DEFAULT 'garzon',     -- cliente (QR) | garzon
        creado_en TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        iniciado_en TEXT, listo_en TEXT, entregado_en TEXT
      );
      CREATE INDEX IF NOT EXISTS pedidos_items_t ON pedidos_items(tenant_id, estacion, estado);
      CREATE INDEX IF NOT EXISTS pedidos_items_p ON pedidos_items(tenant_id, pedido_id);
    `);
  },
  seed,
  routes: [
    // ----- garzón -----
    {
      // Vista del garzón: mesas con su cuenta, lo que está listo para llevar y quién está llamando (polling cada 3 s)
      method: "GET", path: "/garzon", handler: ({ db, tenant }) => {
        const abiertos = db.query("SELECT * FROM pedidos_pedidos WHERE tenant_id = ? AND estado = 'abierto'").all(tenant.id) as Pedido[];
        const porMesa = new Map(abiertos.map((p) => [p.mesa_codigo, resumenPedido(db, tenant.id, p)!]));
        const llamados = llamadosAbiertos(db, tenant.id);
        const listos = db.query(`SELECT i.*, p.mesa_nombre, p.mesa_codigo FROM pedidos_items i JOIN pedidos_pedidos p ON p.id = i.pedido_id
          WHERE i.tenant_id = ? AND i.estado = 'listo' ORDER BY i.listo_en`).all(tenant.id) as (Item & { mesa_nombre: string; mesa_codigo: string })[];
        return {
          ahora: ahora(),
          mesas: mesas(db, tenant.id).map((m) => {
            const p = porMesa.get(m.codigo);
            return {
              ...m, pedido_id: p?.id ?? null, total: p?.total ?? 0, por_estado: p?.por_estado ?? null,
              desde: p?.creado_en ?? null, llamando: llamados.filter((l) => l.mesa_codigo === m.codigo).map((l) => l.tipo),
            };
          }),
          listos: listos.map((i) => ({ ...i, espera_seg: segundos(i.listo_en ?? i.creado_en) })),
          llamados: llamados.map((l) => ({ ...l, espera_seg: segundos(l.creado_en) })),
        };
      },
    },
    { method: "GET", path: "/menu", handler: ({ db, tenant }) => menuConEstacion(db, tenant.id) },
    {
      method: "GET", path: "/mesa/:mesa", handler: ({ db, tenant, params }) => {
        const mesa = mesaPorCodigo(db, tenant.id, params.mesa);
        if (!mesa) throw new HttpError(404, "Mesa no existe");
        return { mesa, pedido: resumenPedido(db, tenant.id, pedidoAbierto(db, tenant.id, mesa.codigo)) };
      },
    },
    {
      // El garzón toma el pedido en la mesa
      method: "POST", path: "/mesa/:mesa", handler: async (ctx) => {
        const mesa = mesaPorCodigo(ctx.db, ctx.tenant.id, ctx.params.mesa);
        if (!mesa) throw new HttpError(404, "Mesa no existe");
        const b = await ctx.body();
        return { ok: true, ...agregarTanda(ctx.db, ctx.tenant, mesa, b?.items, "garzon") };
      },
    },
    {
      // Entregar todo lo listo de una mesa
      method: "POST", path: "/mesa/:mesa/entregar", handler: ({ db, tenant, params }) => {
        const p = pedidoAbierto(db, tenant.id, String(params.mesa).toLowerCase());
        if (!p) throw new HttpError(404, "La mesa no tiene pedidos abiertos");
        return { ok: true, entregados: cambiarEstado(db, tenant.id, "pedido_id = ? AND estado = 'listo'", [p.id], "entregado") };
      },
    },
    {
      // Cerrar la cuenta de la mesa (el cobro se registra en contabilidad; esta isla no escribe allá)
      method: "POST", path: "/mesa/:mesa/cerrar", handler: ({ db, tenant, params }) => {
        const p = pedidoAbierto(db, tenant.id, String(params.mesa).toLowerCase());
        if (!p) throw new HttpError(404, "La mesa no tiene pedidos abiertos");
        const r = resumenPedido(db, tenant.id, p)!;
        const enCurso = (r.por_estado.pendiente ?? 0) + (r.por_estado.preparando ?? 0);
        if (enCurso) throw new HttpError(409, `Quedan ${enCurso} ${enCurso === 1 ? "producto" : "productos"} en preparación. Entrégalos o anúlalos antes de cerrar.`);
        db.query("UPDATE pedidos_pedidos SET estado = 'cerrado', cerrado_en = ? WHERE id = ?").run(ahora(), p.id);
        cambiarEstado(db, tenant.id, "pedido_id = ? AND estado = 'listo'", [p.id], "entregado");
        return { ok: true, total: r.total };
      },
    },
    {
      // Cambiar un producto: entregar, anular o devolver a cocina
      method: "PATCH", path: "/items/:id", handler: async (ctx) => {
        const b = await ctx.body();
        const estado = String(b?.estado ?? "") as EstadoItem;
        if (!ESTADOS_ITEM.includes(estado)) throw new HttpError(400, "Estado inválido");
        const n = cambiarEstado(ctx.db, ctx.tenant.id, "id = ?", [Number(ctx.params.id)], estado);
        if (!n) throw new HttpError(404, "Producto no existe");
        return { ok: true };
      },
    },

    // ----- cocina / barra -----
    {
      method: "GET", path: "/comandas/:estacion", handler: ({ db, tenant, params }) => {
        const est = params.estacion as Estacion;
        if (!ESTACIONES.includes(est)) throw new HttpError(400, "Estación inválida (cocina | barra)");
        return comandas(db, tenant.id, est);
      },
    },
    {
      // Avanzar una comanda completa: preparando | listo | pendiente (deshacer)
      method: "PATCH", path: "/comandas/:estacion/:tanda", handler: async (ctx) => {
        const est = ctx.params.estacion as Estacion;
        if (!ESTACIONES.includes(est)) throw new HttpError(400, "Estación inválida");
        const b = await ctx.body();
        const estado = String(b?.estado ?? "") as EstadoItem;
        if (!["preparando", "listo", "pendiente"].includes(estado)) throw new HttpError(400, "Estado inválido (preparando | listo | pendiente)");
        const n = cambiarEstado(ctx.db, ctx.tenant.id, "tanda = ? AND estacion = ? AND estado IN ('pendiente','preparando','listo')", [Number(ctx.params.tanda), est], estado);
        if (!n) throw new HttpError(404, "Comanda no existe o ya se entregó");
        return { ok: true };
      },
    },

    // ----- ajustes -----
    { method: "GET", path: "/estaciones", handler: ({ db, tenant }) => menuConEstacion(db, tenant.id).map(({ categoria, estacion, items }) => ({ categoria, estacion, productos: items.length })) },
    {
      method: "PUT", path: "/estaciones", handler: async (ctx) => {
        const b = await ctx.body();
        const categoria = String(b?.categoria ?? "").trim();
        const estacion = String(b?.estacion ?? "") as Estacion;
        if (!categoria || !ESTACIONES.includes(estacion)) throw new HttpError(400, "Falta categoría o estación");
        ctx.db.query("INSERT INTO pedidos_estaciones (tenant_id, categoria, estacion) VALUES (?, ?, ?) ON CONFLICT (tenant_id, categoria) DO UPDATE SET estacion = excluded.estacion")
          .run(ctx.tenant.id, categoria, estacion);
        return { ok: true };
      },
    },

    // ----- público: el cliente pide desde el QR (/p/:slug/pedir/:mesa) -----
    {
      method: "GET", path: "/public/mesa/:mesa", public: true, handler: ({ db, tenant, params }) => {
        const mesa = mesaPorCodigo(db, tenant.id, params.mesa);
        if (!mesa) throw new HttpError(404, "Esta mesa no existe. Revisa el código del QR.");
        const p = resumenPedido(db, tenant.id, pedidoAbierto(db, tenant.id, mesa.codigo));
        return {
          local: tenant.nombre, mesa,
          menu: menuConEstacion(db, tenant.id).map(({ categoria, items }) => ({ categoria, items })),
          // Al cliente solo le mostramos nombre, cantidad y estado (sin tiempos internos)
          pedido: p && { total: p.total, items: p.items.filter((i) => i.estado !== "anulado").map((i) => ({ id: i.id, nombre: i.nombre, cantidad: i.cantidad, nota: i.nota, precio: i.precio, estado: i.estado })) },
        };
      },
    },
    {
      method: "POST", path: "/public/mesa/:mesa", public: true, handler: async (ctx) => {
        const mesa = mesaPorCodigo(ctx.db, ctx.tenant.id, ctx.params.mesa);
        if (!mesa) throw new HttpError(404, "Esta mesa no existe. Revisa el código del QR.");
        const b = await ctx.body();
        // Freno simple contra envíos repetidos: máximo 1 envío cada 10 s por mesa
        const ultimo = ctx.db.query(`SELECT 1 FROM pedidos_items i JOIN pedidos_pedidos p ON p.id = i.pedido_id WHERE i.tenant_id = ? AND p.mesa_codigo = ?
          AND i.origen = 'cliente' AND i.creado_en >= datetime('now','localtime','-10 seconds') LIMIT 1`).get(ctx.tenant.id, mesa.codigo);
        if (ultimo) throw new HttpError(429, "Recibimos tu pedido recién. Espera unos segundos antes de enviar otro.");
        agregarTanda(ctx.db, ctx.tenant, mesa, b?.items, "cliente");
        return { ok: true, mensaje: "¡Listo! Tu pedido llegó a cocina y barra." };
      },
    },
  ],
};
export default mod;
