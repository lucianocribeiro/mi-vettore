/**
 * "Falla" unificada de una OT: el texto con el que se describió el problema.
 * - OT normales: el chofer/empresa escribe un solo texto que se guarda en
 *   falla y detalle (son el mismo campo).
 * - Taller externo: falla guarda la ruta del concepto (Nivel 1 > 2 > 3, que ya
 *   tiene sus columnas) y el texto escrito está en detalle (comentario).
 */
export function fallaOt(ot: {
  externo?: boolean | null;
  solicitud: { falla: string; detalle?: string | null };
}): string {
  const falla = (ot.solicitud.falla ?? "").trim();
  const detalle = (ot.solicitud.detalle ?? "").trim();
  if (ot.externo) return detalle || falla;
  return falla || detalle;
}
