import { EstadoValidacionDoc, type TipoDocumento } from "@prisma/client";
import { prisma } from "./prisma.js";

/**
 * Vencimientos de VTV, seguro y licencia: la ficha (Camioneta / Chofer) puede
 * quedar desactualizada cuando se sube y valida la documentación nueva. Las
 * alertas usan la fecha más nueva entre la ficha y el último documento validado.
 */
const DOC_VTV: TipoDocumento[] = ["VTV"];
const DOC_SEGURO: TipoDocumento[] = ["SEGURO"];
const DOC_LICENCIA: TipoDocumento[] = ["LICENCIA", "LICENCIA_FRENTE", "LICENCIA_DORSO"];

export function masNueva(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

type VencDocs = {
  vtv: Map<string, Date>;
  seguro: Map<string, Date>;
  licencia: Map<string, Date>;
};

/** Último vencimiento validado por unidad (VTV, seguro) y por chofer (licencia). */
export async function vencimientosDocsValidados(): Promise<VencDocs> {
  const docs = await prisma.documentoEntidad.findMany({
    where: {
      estadoValidacion: EstadoValidacionDoc.VALIDADO,
      vencimiento: { not: null },
      tipo: { in: [...DOC_VTV, ...DOC_SEGURO, ...DOC_LICENCIA] },
    },
    select: { tipo: true, camionetaId: true, choferId: true, vencimiento: true },
  });
  const out: VencDocs = { vtv: new Map(), seguro: new Map(), licencia: new Map() };
  const guardar = (m: Map<string, Date>, id: string | null, v: Date) => {
    if (!id) return;
    const prev = m.get(id);
    if (!prev || v > prev) m.set(id, v);
  };
  for (const d of docs) {
    if (DOC_VTV.includes(d.tipo)) guardar(out.vtv, d.camionetaId, d.vencimiento!);
    else if (DOC_SEGURO.includes(d.tipo)) guardar(out.seguro, d.camionetaId, d.vencimiento!);
    else guardar(out.licencia, d.choferId, d.vencimiento!);
  }
  return out;
}

/** Al validar un documento con vencimiento más nuevo, actualiza la ficha. */
export async function actualizarFichaDesdeDocumento(doc: {
  tipo: TipoDocumento;
  camionetaId: string | null;
  choferId: string | null;
  vencimiento: Date | null;
  estadoValidacion: EstadoValidacionDoc;
}): Promise<void> {
  if (doc.estadoValidacion !== EstadoValidacionDoc.VALIDADO || !doc.vencimiento) return;
  const v = doc.vencimiento;
  if (DOC_VTV.includes(doc.tipo) && doc.camionetaId) {
    await prisma.camioneta.updateMany({
      where: { id: doc.camionetaId, OR: [{ vtbVencimiento: null }, { vtbVencimiento: { lt: v } }] },
      data: { vtbVencimiento: v },
    });
  } else if (DOC_SEGURO.includes(doc.tipo) && doc.camionetaId) {
    await prisma.camioneta.updateMany({
      where: { id: doc.camionetaId, OR: [{ seguroVencimiento: null }, { seguroVencimiento: { lt: v } }] },
      data: { seguroVencimiento: v },
    });
  } else if (DOC_LICENCIA.includes(doc.tipo) && doc.choferId) {
    await prisma.chofer.updateMany({
      where: { id: doc.choferId, OR: [{ licenciaVencimiento: null }, { licenciaVencimiento: { lt: v } }] },
      data: { licenciaVencimiento: v },
    });
  }
}
