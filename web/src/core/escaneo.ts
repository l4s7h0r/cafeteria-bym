// Utilidades compartidas para escanear documentos de gasto (las usan las islas facturas y contabilidad).

// Achica la foto antes de subirla (las del celular pesan 3-8 MB): lado mayor 1800 px, JPEG 85%.
// Así entra en el límite del servidor y el OCR responde más rápido. Los PDF se suben tal cual.
export async function prepararArchivo(f: File): Promise<File> {
  if (!f.type.startsWith("image/") || f.type === "image/gif") return f;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const escala = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    if (escala === 1 && f.size < 1_500_000 && f.type === "image/jpeg") return f;
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * escala); c.height = Math.round(bmp.height * escala);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
    if (!blob) return f;
    return new File([blob], f.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch { return f; }
}

export const esTactil = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

export const MOTOR_LABEL: Record<string, string> = { gemini: "Gemini", claude: "Claude" };

// Sube el archivo (ya preparado) a la isla facturas y devuelve lo leído. No guarda nada.
export async function escanearDocumento<T = any>(slug: string, archivo: File, tipo?: string): Promise<T> {
  const fd = new FormData();
  fd.append("archivo", archivo);
  if (tipo) fd.append("tipo", tipo);
  const res = await fetch("/api/m/facturas/escanear", { method: "POST", headers: { "x-tenant": slug }, body: fd });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? "No se pudo leer el archivo");
  return j as T;
}
