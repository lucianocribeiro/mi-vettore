import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { isInternalOpsRole } from "../lib/roles.js";
import { sendExcel } from "../lib/excel-export.js";
import { masNueva, vencimientosDocsValidados } from "../lib/vencimientos-efectivos.js";
import { authenticate, type AuthedRequest } from "../middleware/auth.js";

const router = Router();
const DIAS = 30;

type Alerta = {
  tipo: string;
  referencia: string;
  vencimiento: Date;
  detalle: string;
  estado: string;
};

/**
 * VTV / seguro / licencia vencidos o por vencer en los próximos DIAS días.
 * La fecha es la más nueva entre la ficha y el último documento validado.
 */
async function armarAlertas(): Promise<Alerta[]> {
  const limite = new Date();
  limite.setDate(limite.getDate() + DIAS);

  const [unidades, choferes, docs] = await Promise.all([
    prisma.camioneta.findMany({
      where: { estado: { notIn: ["FUERA_SERVICIO", "INACTIVA"] } },
      include: {
        asignaciones: {
          where: { periodoHasta: null },
          include: { chofer: true, empresa: true },
          take: 1,
        },
      },
      orderBy: { patente: "asc" },
    }),
    prisma.chofer.findMany({
      where: { estado: "ACTIVO" },
      orderBy: { nombre: "asc" },
    }),
    vencimientosDocsValidados(),
  ]);

  const alertas: Alerta[] = [];
  for (const u of unidades) {
    const vtv = masNueva(u.vtbVencimiento, docs.vtv.get(u.id));
    if (vtv && vtv <= limite) {
      alertas.push({
        tipo: "VTV",
        referencia: u.patente,
        vencimiento: vtv,
        detalle: [u.asignaciones[0]?.chofer?.nombre, u.asignaciones[0]?.empresa?.nombre]
          .filter(Boolean)
          .join(" · "),
        estado: u.estado,
      });
    }
    const seguro = masNueva(u.seguroVencimiento, docs.seguro.get(u.id));
    if (seguro && seguro <= limite) {
      alertas.push({
        tipo: "Seguro",
        referencia: u.patente,
        vencimiento: seguro,
        detalle: u.seguroCompania ?? "",
        estado: u.estado,
      });
    }
  }
  for (const c of choferes) {
    const lic = masNueva(c.licenciaVencimiento, docs.licencia.get(c.id));
    if (lic && lic <= limite) {
      alertas.push({
        tipo: "Licencia",
        referencia: c.nombre,
        vencimiento: lic,
        detalle: c.dni,
        estado: c.estado,
      });
    }
  }
  return alertas;
}

router.get("/", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin acceso a alertas" });
      return;
    }
    const alertas = await armarAlertas();
    res.json({
      diasVentana: DIAS,
      alertas: alertas.map((a) => ({ ...a, vencimiento: a.vencimiento.toISOString() })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar alertas" });
  }
});

router.get("/export", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para exportar" });
      return;
    }
    const alertas = await armarAlertas();
    await sendExcel(res, {
      sheetName: "Alertas",
      filename: `alertas_vencimiento_${new Date().toISOString().slice(0, 10)}.xlsx`,
      columns: [
        { header: "Tipo", key: "tipo", width: 12 },
        { header: "Referencia", key: "referencia", width: 22 },
        { header: "Vencimiento", key: "vencimiento", width: 14 },
        { header: "Detalle", key: "detalle", width: 28 },
        { header: "Estado", key: "estado", width: 14 },
      ],
      rows: alertas.map((a) => ({ ...a, vencimiento: a.vencimiento.toISOString().slice(0, 10) })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al exportar Excel" });
  }
});

export { router as alertasRouter };
