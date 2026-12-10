// Lógica HTTP de la API, sin servidor. La usan server/index.ts (Bun.serve) y api/index.ts (Vercel).
import { migrateCore, db } from "./core/db.ts";
import { serverModules } from "./modules/index.ts";
import { adminRoutes } from "./admin/index.ts";
import { compile, match, run, json, error } from "./core/router.ts";
import { enabledModules, getTenantBySlug } from "./core/tenancy.ts";
import { MODULES } from "../shared/modules.ts";
import { verificarCredenciales, crearCookie, borrarCookie, leerSesion, puedeVerTenant, inicioDe, esHttps, puedeUsarRuta, islasDelPuesto } from "./core/auth.ts";

// Freno simple a la fuerza bruta en el login: 10 intentos fallidos por IP cada 10 minutos.
const fallos = new Map<string, { n: number; desde: number }>();
const ipDe = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
function bloqueado(ip: string) {
  const f = fallos.get(ip);
  if (f && Date.now() - f.desde > 10 * 60_000) fallos.delete(ip);
  return (fallos.get(ip)?.n ?? 0) >= 10;
}

migrateCore();
for (const m of serverModules) m.migrate(db);

const moduleRoutes = serverModules.flatMap((m) => m.routes.map((r) => ({ moduleId: m.id, ...compile(`/api/m/${m.id}`, r) })));
const admin = adminRoutes.map((r) => compile("/api/admin", r));

export async function handleApi(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  // Catálogo y sesión del cliente (el cliente activo viaja en el header x-tenant o ?t=slug)
  const slug = req.headers.get("x-tenant") ?? url.searchParams.get("t");
  const tenant = slug ? getTenantBySlug(slug) : null;

  // Sesión: login, logout y quién soy. Todo lo demás se valida contra la cookie firmada.
  if (path === "/api/login" && req.method === "POST") {
    const ip = ipDe(req);
    if (bloqueado(ip)) return error(429, "Demasiados intentos. Espera unos minutos.");
    const { usuario = "", clave = "" } = (await req.json().catch(() => ({}))) as { usuario?: string; clave?: string };
    const s = verificarCredenciales(String(usuario), String(clave));
    if (!s) {
      const f = fallos.get(ip) ?? { n: 0, desde: Date.now() };
      fallos.set(ip, { ...f, n: f.n + 1 });
      return error(401, "Usuario o clave incorrectos");
    }
    fallos.delete(ip);
    const res = json({ usuario: s.usuario, nombre: s.nombre, rol: s.rol, tenant: s.tenant, puesto: s.puesto, inicio: inicioDe(s) });
    res.headers.append("set-cookie", crearCookie(s, esHttps(req)));
    return res;
  }
  if (path === "/api/logout" && req.method === "POST") {
    const res = json({ ok: true });
    res.headers.append("set-cookie", borrarCookie(esHttps(req)));
    return res;
  }
  if (path === "/health") return new Response("ok");

  const sesion = leerSesion(req);
  if (path === "/api/sesion") {
    if (!sesion) return error(401, "Sin sesión");
    return json({ usuario: sesion.usuario, nombre: sesion.nombre, rol: sesion.rol, tenant: sesion.tenant, puesto: sesion.puesto ?? null, inicio: inicioDe(sesion) });
  }

  if (path === "/api/catalogo") return json(MODULES);
  if (path === "/api/tenants") {
    if (sesion?.rol !== "admin") return error(sesion ? 403 : 401, "Solo administración");
    return json(db.query("SELECT slug, nombre FROM tenants ORDER BY nombre").all());
  }
  if (path === "/api/me") {
    if (!sesion) return error(401, "Inicia sesión");
    if (!tenant) return error(404, "Cliente no encontrado");
    if (!puedeVerTenant(sesion, tenant.slug)) return error(403, "No tienes acceso a este local");
    const solo = islasDelPuesto(sesion);
    const modulos = enabledModules(tenant).filter((m) => !solo || solo.includes(m));
    return json({ tenant, modulos, puesto: sesion.puesto ?? null });
  }

  if (path.startsWith("/api/admin")) {
    if (!sesion) return error(401, "Inicia sesión");
    if (sesion.rol !== "admin") return error(403, "Solo administración");
    const hit = match(admin, req.method, path);
    return hit ? run(hit.route, hit.params, req, url, null) : error(404, "No existe");
  }

  if (path.startsWith("/api/m/")) {
    const hit = match(moduleRoutes, req.method, path);
    if (!hit) return error(404, "No existe");
    if (!tenant) return error(400, "Falta cliente (x-tenant)");
    // Las rutas públicas (QR de mesa, reservar) no piden sesión; el resto sí, y del mismo local.
    if (!(hit.route as any).public) {
      if (!sesion) return error(401, "Inicia sesión");
      if (!puedeVerTenant(sesion, tenant.slug)) return error(403, "No tienes acceso a este local");
      const rel = path.slice(`/api/m/${(hit.route as any).moduleId}`.length) || "/";
      if (!puedeUsarRuta(sesion, (hit.route as any).moduleId, req.method, rel.replace(/\/$/, "") || "/")) return error(403, "Tu puesto no tiene acceso a esta pantalla");
    }
    // Guardia de islas: si el plan del cliente no incluye el módulo, no pasa.
    const moduleId = (hit.route as any).moduleId;
    if (!enabledModules(tenant).includes(moduleId)) return error(403, `El plan de ${tenant.nombre} no incluye el módulo "${moduleId}"`);
    return run(hit.route, hit.params, req, url, tenant);
  }
  return error(404, "No existe");
}
