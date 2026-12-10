// Sesión de Cuadra. Credenciales de demo fijas (admin/admin, invitado/invitado).
// La sesión es un token firmado con HMAC en una cookie HttpOnly: el servidor la valida en cada
// request, así que el front no puede "inventarse" un rol. Es sin estado para que funcione en
// Vercel, donde cada función puede correr en una instancia distinta.
import { createHmac, timingSafeEqual } from "node:crypto";

export type Rol = "admin" | "tienda";
/** Puesto dentro del local. El dueño ve todo; garzón, cocina y barra solo su pantalla de la isla pedidos. */
export type Puesto = "dueno" | "garzon" | "cocina" | "barra";
export interface Sesion { usuario: string; nombre: string; rol: Rol; tenant: string | null; puesto: Puesto | null; exp: number }

interface Usuario { clave: string; nombre: string; rol: Rol; tenant: string | null; puesto: Puesto | null }

// TODO: reemplazar por usuarios en base de datos con claves hasheadas antes de salir de demo.
const USUARIOS: Record<string, Usuario> = {
  admin: { clave: "admin", nombre: "Administración B&M", rol: "admin", tenant: null, puesto: null },
  invitado: { clave: "invitado", nombre: "Dueño Papa Kike", rol: "tienda", tenant: "papa-kike", puesto: "dueno" },
  garzon: { clave: "garzon", nombre: "Garzón Papa Kike", rol: "tienda", tenant: "papa-kike", puesto: "garzon" },
  cocina: { clave: "cocina", nombre: "Cocina Papa Kike", rol: "tienda", tenant: "papa-kike", puesto: "cocina" },
  barra: { clave: "barra", nombre: "Barra Papa Kike", rol: "tienda", tenant: "papa-kike", puesto: "barra" },
};

// Qué puede hacer cada puesto en la API de las islas (el dueño y el admin pueden todo).
// [isla, método, ruta relativa a /api/m/<isla>]
type Permiso = [string, string, RegExp];
const PERMISOS: Record<Exclude<Puesto, "dueno">, Permiso[]> = {
  garzon: [
    ["pedidos", "GET", /^\/(garzon|menu|mesa\/[^/]+)$/],
    ["pedidos", "POST", /^\/mesa\/[^/]+(\/entregar|\/cerrar)?$/],
    ["pedidos", "PATCH", /^\/items\/\d+$/],
    ["llamado", "PATCH", /^\/llamados\/\d+$/],   // atender los llamados de mesa desde su pantalla
  ],
  cocina: [["pedidos", "GET", /^\/comandas\/cocina$/], ["pedidos", "PATCH", /^\/comandas\/cocina\/\d+$/]],
  barra: [["pedidos", "GET", /^\/comandas\/barra$/], ["pedidos", "PATCH", /^\/comandas\/barra\/\d+$/]],
};

/** Islas que se muestran en el menú según el puesto (null = todas las del plan). */
export const islasDelPuesto = (s: Sesion): string[] | null => (!s.puesto || s.puesto === "dueno" ? null : ["pedidos"]);

export function puedeUsarRuta(s: Sesion, modulo: string, metodo: string, ruta: string) {
  if (s.rol === "admin" || !s.puesto || s.puesto === "dueno") return true;
  return PERMISOS[s.puesto].some(([m, met, re]) => m === modulo && met === metodo && re.test(ruta));
}

const COOKIE = "cuadra_sesion";
const DURACION_S = 12 * 60 * 60; // 12 horas
// En producción hay que definir SESSION_SECRET (Vercel → Settings → Environment Variables).
const SECRETO = process.env.SESSION_SECRET ?? "cuadra-demo-secreto-cambiar";

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const firmar = (datos: string) => createHmac("sha256", SECRETO).update(datos).digest("base64url");

function igual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function verificarCredenciales(usuario: string, clave: string): Omit<Sesion, "exp"> | null {
  const u = USUARIOS[usuario.trim().toLowerCase()];
  // Compara igual aunque el usuario no exista, para no revelar cuáles existen por tiempo de respuesta.
  const ok = igual(clave, u?.clave ?? "\u0000no-existe");
  if (!u || !ok) return null;
  return { usuario: usuario.trim().toLowerCase(), nombre: u.nombre, rol: u.rol, tenant: u.tenant, puesto: u.puesto };
}

export function crearCookie(s: Omit<Sesion, "exp">, seguro: boolean): string {
  const datos = b64(JSON.stringify({ ...s, exp: Math.floor(Date.now() / 1000) + DURACION_S }));
  const token = `${datos}.${firmar(datos)}`;
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DURACION_S}${seguro ? "; Secure" : ""}`;
}

export const borrarCookie = (seguro: boolean) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${seguro ? "; Secure" : ""}`;

export function leerSesion(req: Request): Sesion | null {
  const raw = req.headers.get("cookie") ?? "";
  const token = raw.split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
  if (!token) return null;
  const [datos, firma] = token.split(".");
  if (!datos || !firma || !igual(firma, firmar(datos))) return null;
  try {
    const s = JSON.parse(Buffer.from(datos, "base64url").toString()) as Sesion;
    if (!s.exp || s.exp < Date.now() / 1000) return null;
    // El usuario tiene que seguir existiendo con el mismo rol.
    const u = USUARIOS[s.usuario];
    if (!u || u.rol !== s.rol || u.tenant !== s.tenant || u.puesto !== (s.puesto ?? null)) return null;
    return s;
  } catch { return null; }
}

// ¿Esta sesión puede operar el panel de este cliente? El admin entra a todos; la tienda solo al suyo.
export const puedeVerTenant = (s: Sesion, slug: string) => s.rol === "admin" || s.tenant === slug;

// Destino tras iniciar sesión
export const inicioDe = (s: Pick<Sesion, "rol" | "tenant" | "puesto">) =>
  s.rol === "admin" ? "/admin" : !s.puesto || s.puesto === "dueno" ? `/c/${s.tenant}` : `/c/${s.tenant}/m/pedidos/${s.puesto}`;

export const esHttps = (req: Request) =>
  new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
