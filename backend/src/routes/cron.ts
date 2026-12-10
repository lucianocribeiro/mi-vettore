import { Router } from "express";
import { timingSafeEqual } from "crypto";
import { TipoComunicacion } from "@prisma/client";
import {
  procesarInhabilitacionesProgramadas,
  runReporteInhabilitadosManana,
} from "../lib/inhabilitaciones.js";
import { runComunicacion } from "../lib/comunicaciones.js";
import {
  runAlertasDocumentos,
  runAlertasVencimientos,
  runAlertaServicioKm,
  runRecordatorioKm,
  runRecordatorioKm10Dias,
} from "../lib/recordatorios.js";
import { autoEnviosActivos } from "../lib/comunicaciones-auto.js";

/**
 * Jobs diarios disparados por Vercel Cron (ver "crons" en vercel.json).
 * En Vercel no corre node-cron (startComunicacionesScheduler solo arranca
 * con app.listen local), así que estos endpoints lo reemplazan.
 * Si CRON_SECRET está definido, Vercel manda `Authorization: Bearer <CRON_SECRET>`
 * y se exige. Sin CRON_SECRET queda abierto: el job es idempotente (solo aplica
 * lo que ya corresponde por fecha), así que dispararlo de más no cambia nada.
 */
const router = Router();

function autorizado(header: string | undefined): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  if (!header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Aplica inhabilitaciones programadas (desde ≤ hoy) y reactiva las vencidas (hasta < hoy). */
router.get("/inhabilitaciones", async (req, res) => {
  if (!autorizado(req.headers.authorization)) {
    res.status(401).json({ error: "No autorizado" });
    return;
  }
  try {
    const result = await procesarInhabilitacionesProgramadas();
    console.log(
      `[cron] inhabilitaciones aplicadas=${result.aplicadas} vencidas=${result.vencidas}`
    );
    res.json(result);
  } catch (err) {
    console.error("[cron] error inhabilitaciones", err);
    res.status(500).json({ error: "Error al procesar inhabilitaciones" });
  }
});

/**
 * Envíos automáticos de Comunicaciones (reemplazan a node-cron en Vercel).
 * Horarios en vercel.json (UTC; Argentina = UTC-3). Solo envían si Vettore
 * activó "Envíos automáticos" en Comunicaciones → Agenda ops.
 */
const JOBS_COMUNICACIONES: Record<string, () => Promise<unknown>> = {
  resumen: () => runComunicacion(TipoComunicacion.RESUMEN_09),
  oferta: () => runComunicacion(TipoComunicacion.OFERTA_12),
  confirmacion: () => runComunicacion(TipoComunicacion.CONFIRMACION_15),
  km: async () => ({
    km: await runRecordatorioKm(),
    km10: await runRecordatorioKm10Dias(),
    servicio: await runAlertaServicioKm(),
  }),
  vencimientos: async () => ({
    vencimientos: await runAlertasVencimientos(),
    documentos: await runAlertasDocumentos(),
  }),
  "inhabilitados-manana": () => runReporteInhabilitadosManana(),
};

router.get("/comunicaciones/:job", async (req, res) => {
  if (!autorizado(req.headers.authorization)) {
    res.status(401).json({ error: "No autorizado" });
    return;
  }
  const job = JOBS_COMUNICACIONES[req.params.job];
  if (!job) {
    res.status(404).json({ error: "Job desconocido" });
    return;
  }
  try {
    if (!(await autoEnviosActivos())) {
      console.log(`[cron] comunicaciones/${req.params.job} omitido: envíos automáticos apagados`);
      res.json({ omitido: true, motivo: "Envíos automáticos apagados" });
      return;
    }
    const result = await job();
    console.log(`[cron] comunicaciones/${req.params.job} ok`);
    res.json({ ok: true, result });
  } catch (err) {
    console.error(`[cron] error comunicaciones/${req.params.job}`, err);
    res.status(500).json({ error: "Error en envío automático" });
  }
});

export { router as cronRouter };
