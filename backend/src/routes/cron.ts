import { Router } from "express";
import { timingSafeEqual } from "crypto";
import { procesarInhabilitacionesProgramadas } from "../lib/inhabilitaciones.js";

/**
 * Jobs diarios disparados por Vercel Cron (ver "crons" en vercel.json).
 * En Vercel no corre node-cron (startComunicacionesScheduler solo arranca
 * con app.listen local), así que estos endpoints lo reemplazan.
 * Vercel manda `Authorization: Bearer <CRON_SECRET>`.
 */
const router = Router();

function autorizado(header: string | undefined): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !header) return false;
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

export { router as cronRouter };
