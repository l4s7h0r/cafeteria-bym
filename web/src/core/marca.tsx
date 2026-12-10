// Marca Cuadra: caja de cuatro trazos redondeados (la caja que cuadra) con el punto mostaza al centro.
export function CuadraLogo({ color = "#13503F", punto = "#F2B632", size = 40, className }: { color?: string; punto?: string; size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={className} role="img" aria-label="Cuadra">
      <rect x="22" y="10" width="56" height="13" rx="6.5" fill={color} />
      <rect x="22" y="77" width="56" height="13" rx="6.5" fill={color} />
      <rect x="10" y="22" width="13" height="56" rx="6.5" fill={color} />
      <rect x="77" y="22" width="13" height="56" rx="6.5" fill={color} />
      <circle cx="50" cy="50" r="12" fill={punto} />
    </svg>
  );
}

export const FIRMA = "by B&M Ingeniería e Innovación";
