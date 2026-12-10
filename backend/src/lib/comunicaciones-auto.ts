import { prisma } from "./prisma.js";

/**
 * Interruptor de los envíos automáticos de Comunicaciones (resúmenes, recordatorios
 * de km, alertas de vencimientos/documentación, reporte de inhabilitados).
 * Lo prende/apaga Vettore desde Comunicaciones → Agenda ops. Por defecto APAGADO.
 * Se guarda en LiquidacionDoc (cfg/…), como los catálogos: no requiere migración.
 */
const PATH = "cfg/comunicaciones-auto";

export type EstadoAutoEnvios = {
  activo: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
};

export async function getAutoEnvios(): Promise<EstadoAutoEnvios> {
  const row = await prisma.liquidacionDoc.findUnique({ where: { path: PATH } });
  const data = (row?.data ?? {}) as Partial<EstadoAutoEnvios>;
  return {
    activo: data.activo === true,
    updatedAt: data.updatedAt ?? null,
    updatedBy: data.updatedBy ?? null,
  };
}

export async function autoEnviosActivos(): Promise<boolean> {
  if (process.env.COMUNICACIONES_CRON_ENABLED === "false") return false;
  return (await getAutoEnvios()).activo;
}

export async function setAutoEnvios(
  activo: boolean,
  user: { id: string; nombre?: string | null; email?: string | null }
): Promise<EstadoAutoEnvios> {
  const estado: EstadoAutoEnvios = {
    activo,
    updatedAt: new Date().toISOString(),
    updatedBy: user.nombre || user.email || user.id,
  };
  await prisma.liquidacionDoc.upsert({
    where: { path: PATH },
    create: { path: PATH, data: estado, updatedById: user.id },
    update: { data: estado, updatedById: user.id },
  });
  return estado;
}
