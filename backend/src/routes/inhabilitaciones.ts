import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { MASTER_WRITE_ROLES } from "../lib/roles.js";
import { parseDateOnly } from "../lib/date-only.js";
import { sendExcel } from "../lib/excel-export.js";
import {
  esInhabilitacionFutura,
  hoyDateOnly,
  procesarInhabilitacionesProgramadas,
  runReporteInhabilitadosManana,
  sincronizarDependientesDeEmpresa,
} from "../lib/inhabilitaciones.js";
import { authenticate, authorize, type AuthedRequest } from "../middleware/auth.js";

const router = Router();
const ops = [authenticate, authorize(...MASTER_WRITE_ROLES)] as const;

const persona = { select: { id: true, nombre: true, email: true } } as const;

const includeInh = {
  empresa: { select: { id: true, nombre: true, cuit: true } },
  chofer: {
    select: {
      id: true,
      nombre: true,
      apellido: true,
      dni: true,
      empresa: { select: { id: true, nombre: true } },
    },
  },
  camioneta: {
    select: {
      id: true,
      patente: true,
      marca: true,
      modelo: true,
      empresa: { select: { id: true, nombre: true } },
    },
  },
  motivoCat: { select: { id: true, nombre: true } },
  creadoPor: persona,
  cerradaPor: persona,
} as const;

/** Catálogo ABM de motivos (compartido). */
router.get("/motivos", ...ops, async (req, res) => {
  try {
    const todas = String(req.query.todas ?? "") === "1";
    const items = await prisma.motivoInhabilitacion.findMany({
      where: todas ? undefined : { activo: true },
      orderBy: [{ orden: "asc" }, { nombre: "asc" }],
    });
    res.json(items);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar motivos" });
  }
});

router.post("/motivos", ...ops, async (req, res) => {
  try {
    const nombre = String(req.body?.nombre ?? "").trim();
    if (!nombre) {
      res.status(400).json({ error: "Indicá el nombre del motivo" });
      return;
    }
    const orden =
      Number.isInteger(req.body?.orden) && req.body.orden >= 0
        ? Number(req.body.orden)
        : await prisma.motivoInhabilitacion.count();
    const item = await prisma.motivoInhabilitacion.create({
      data: { nombre, orden, activo: true },
    });
    res.status(201).json(item);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo crear el motivo" });
  }
});

router.put("/motivos/:id", ...ops, async (req, res) => {
  try {
    const data: Prisma.MotivoInhabilitacionUpdateInput = {};
    if (req.body?.nombre !== undefined) {
      const nombre = String(req.body.nombre).trim();
      if (!nombre) {
        res.status(400).json({ error: "Indicá el nombre" });
        return;
      }
      data.nombre = nombre;
    }
    if (typeof req.body?.activo === "boolean") data.activo = req.body.activo;
    if (Number.isInteger(req.body?.orden)) data.orden = req.body.orden;
    const item = await prisma.motivoInhabilitacion.update({
      where: { id: req.params.id },
      data,
    });
    res.json(item);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo actualizar el motivo" });
  }
});

router.delete("/motivos/:id", ...ops, async (req, res) => {
  try {
    const usos = await prisma.inhabilitacion.count({
      where: { motivoId: req.params.id },
    });
    if (usos > 0) {
      await prisma.motivoInhabilitacion.update({
        where: { id: req.params.id },
        data: { activo: false },
      });
      res.json({ ok: true, desactivado: true });
      return;
    }
    await prisma.motivoInhabilitacion.delete({ where: { id: req.params.id } });
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo eliminar el motivo" });
  }
});

/** Disparo manual del job (ops) o cron. */
router.post("/procesar-programadas", ...ops, async (_req, res) => {
  try {
    const result = await procesarInhabilitacionesProgramadas();
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al procesar inhabilitaciones" });
  }
});

/** Disparo manual del mail/campanita de inhabilitados del día siguiente. */
router.post("/reporte-manana", ...ops, async (_req, res) => {
  try {
    const result = await runReporteInhabilitadosManana();
    res.status(201).json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al generar reporte de mañana" });
  }
});

/**
 * Antes de listar, aplica lo que ya corresponde por fecha (programadas que
 * empiezan y vencidas que terminaron), así la pantalla nunca muestra
 * inhabilitaciones "Vencidas" esperando al cron nocturno.
 */
async function ponerAlDia(): Promise<void> {
  try {
    await procesarInhabilitacionesProgramadas();
  } catch (err) {
    console.error("[inhabilitaciones] no se pudo poner al día", err);
  }
}

router.get("/", ...ops, async (_req, res) => {
  try {
    await ponerAlDia();
    const items = await prisma.inhabilitacion.findMany({
      include: includeInh,
      orderBy: [{ desde: "desc" }, { createdAt: "desc" }],
      take: 2000,
    });
    res.json(items);
  } catch (err) {
    console.error(err);
    const msg = err instanceof Error ? err.message : String(err);
    const faltaMigracion =
      /motivoId|aplicadaAt|MotivoInhabilitacion|does not exist|column/i.test(msg);
    res.status(500).json({
      error: faltaMigracion
        ? "Falta migrar la base: ejecutá npx prisma migrate deploy en el backend (motivos / aplicadaAt)."
        : "Error al listar inhabilitaciones",
    });
  }
});

const ENTIDAD_LABEL: Record<string, string> = {
  EMPRESA: "Empresa",
  CHOFER: "Chofer",
  UNIDAD: "Unidad",
};
const TIPO_LABEL: Record<string, string> = {
  DE_VACACIONES: "De vacaciones",
  FUERA_SERVICIO: "Fuera de servicio",
};
const SITUACION_LABEL = {
  PROGRAMADA: "Programada",
  VIGENTE: "Vigente",
  VENCIDA: "Vencida",
  CERRADA: "Reactivado",
} as const;
type Situacion = keyof typeof SITUACION_LABEL;

function ymd(d: Date | null | undefined): string {
  return d ? d.toISOString().slice(0, 10) : "";
}

/** Misma regla que la pantalla (InhabilitacionesPage → situacion). */
function situacionDe(
  i: { cerradaAt: Date | null; aplicadaAt: Date | null; desde: Date; hasta: Date | null },
  hoy: string
): Situacion {
  if (i.cerradaAt) return "CERRADA";
  if (!i.aplicadaAt) return ymd(i.desde) > hoy ? "PROGRAMADA" : "VIGENTE";
  if (i.hasta && ymd(i.hasta) < hoy) return "VENCIDA";
  return "VIGENTE";
}

/**
 * Excel de inhabilitaciones. Filtros (query, todos opcionales):
 * - desde / hasta (YYYY-MM-DD): inhabilitaciones cuyo período se cruza con el rango.
 * - vista: PROGRAMADA | VIGENTE | VENCIDA | CERRADA (sin valor o TODAS = todas).
 * - entidad: FLOTA (choferes + unidades) | CHOFER | UNIDAD | EMPRESA (sin valor = todas).
 * - q: texto libre (nombre, patente, DNI/CUIT, empresa o motivo).
 */
/** Texto libre del motivo sin repetir el nombre del motivo elegido en el listado. */
function detalleMotivo(texto: string, motivoCat: string | undefined): string {
  if (!motivoCat) return texto;
  for (const prefijo of ["", "Empresa inhabilitada: "]) {
    if (texto === `${prefijo}${motivoCat}`) return prefijo.replace(/: $/, "");
    if (texto.startsWith(`${prefijo}${motivoCat}: `)) {
      return `${prefijo}${texto.slice(prefijo.length + motivoCat.length + 2)}`;
    }
  }
  return texto;
}

router.get("/export", ...ops, async (req, res) => {
  try {
    await ponerAlDia();
    const desdeQ = parseDateOnly(req.query.desde);
    const hastaQ = parseDateOnly(req.query.hasta);
    const vista = String(req.query.vista ?? "").toUpperCase();
    const entidad = String(req.query.entidad ?? "").toUpperCase();
    const q = String(req.query.q ?? "").trim().toLowerCase();

    const where: Prisma.InhabilitacionWhereInput = {};
    if (entidad === "FLOTA") where.entidad = { in: ["CHOFER", "UNIDAD"] };
    else if (entidad === "CHOFER" || entidad === "UNIDAD" || entidad === "EMPRESA")
      where.entidad = entidad;
    const and: Prisma.InhabilitacionWhereInput[] = [];
    if (hastaQ) and.push({ desde: { lte: hastaQ } });
    if (desdeQ) and.push({ OR: [{ hasta: null }, { hasta: { gte: desdeQ } }] });
    if (and.length) where.AND = and;

    const items = await prisma.inhabilitacion.findMany({
      where,
      include: includeInh,
      orderBy: [{ desde: "desc" }, { createdAt: "desc" }],
    });

    const hoy = ymd(hoyDateOnly());
    const quien = (p: { nombre: string | null; email: string } | null) =>
      p ? p.nombre || p.email : "";

    const rows = items
      .map((i) => {
        const situacion = situacionDe(i, hoy);
        const nombre = i.empresa
          ? i.empresa.nombre
          : i.chofer
            ? `${i.chofer.nombre} ${i.chofer.apellido}`.trim()
            : (i.camioneta?.patente ?? "");
        const documento = i.empresa
          ? i.empresa.cuit
          : i.chofer
            ? i.chofer.dni
            : [i.camioneta?.marca, i.camioneta?.modelo].filter(Boolean).join(" ");
        const empresa = i.chofer?.empresa?.nombre ?? i.camioneta?.empresa?.nombre ?? "";
        const fin = i.cerradaAt ?? new Date();
        const dias = Math.max(0, Math.floor((fin.getTime() - i.desde.getTime()) / 86_400_000));
        return {
          situacion,
          entidad: ENTIDAD_LABEL[i.entidad] ?? i.entidad,
          tipo: (i.tipo && TIPO_LABEL[i.tipo]) || "",
          nombre,
          documento,
          empresa,
          motivo: i.motivoCat?.nombre ?? "Sin motivo del listado",
          detalle: detalleMotivo(i.motivo, i.motivoCat?.nombre),
          desde: ymd(i.desde),
          hasta: i.hasta ? ymd(i.hasta) : "sin fecha",
          dias,
          estado: SITUACION_LABEL[situacion],
          registro: quien(i.creadoPor),
          registroFecha: ymd(i.createdAt),
          cierre: quien(i.cerradaPor),
          cierreFecha: ymd(i.cerradaAt),
        };
      })
      .filter((r) => !vista || vista === "TODAS" || r.situacion === vista)
      .filter(
        (r) =>
          !q ||
          [r.nombre, r.documento, r.empresa, r.motivo, r.detalle]
            .join(" ")
            .toLowerCase()
            .includes(q)
      );

    const rango =
      desdeQ || hastaQ ? `_${ymd(desdeQ) || "inicio"}_a_${ymd(hastaQ) || "hoy"}` : "";
    await sendExcel(res, {
      sheetName: "Inhabilitaciones",
      filename: `inhabilitaciones${rango}.xlsx`,
      columns: [
        { header: "Estado", key: "estado", width: 12 },
        { header: "Entidad", key: "entidad", width: 10 },
        { header: "Tipo", key: "tipo", width: 16 },
        { header: "Nombre / Patente", key: "nombre", width: 26 },
        { header: "DNI / CUIT / Modelo", key: "documento", width: 20 },
        { header: "Empresa", key: "empresa", width: 24 },
        { header: "Motivo", key: "motivo", width: 22 },
        { header: "Detalle", key: "detalle", width: 40 },
        { header: "Desde", key: "desde", width: 12 },
        { header: "Hasta", key: "hasta", width: 12 },
        { header: "Días", key: "dias", width: 7 },
        { header: "Registró", key: "registro", width: 20 },
        { header: "Fecha registro", key: "registroFecha", width: 14 },
        { header: "Reactivó / cerró", key: "cierre", width: 20 },
        { header: "Fecha cierre", key: "cierreFecha", width: 14 },
      ],
      rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo exportar" });
  }
});

/** Editar motivo / fechas de una inhabilitación abierta (vigente o programada). */
router.put("/:id", ...ops, async (req: AuthedRequest, res) => {
  try {
    const actual = await prisma.inhabilitacion.findUnique({
      where: { id: req.params.id },
    });
    if (!actual) {
      res.status(404).json({ error: "Inhabilitación no encontrada" });
      return;
    }
    if (actual.cerradaAt) {
      res.status(400).json({ error: "La inhabilitación ya está cerrada" });
      return;
    }
    const data: Prisma.InhabilitacionUpdateInput = {};
    if (req.body?.motivo !== undefined) {
      const motivo = String(req.body.motivo).trim();
      if (!motivo) {
        res.status(400).json({ error: "El motivo es obligatorio" });
        return;
      }
      data.motivo = motivo;
    }
    if (req.body?.motivoId !== undefined) {
      const mid = req.body.motivoId ? String(req.body.motivoId) : null;
      data.motivoCat = mid ? { connect: { id: mid } } : { disconnect: true };
      if (mid && req.body?.motivo === undefined) {
        const cat = await prisma.motivoInhabilitacion.findUnique({
          where: { id: mid },
        });
        if (cat) data.motivo = cat.nombre;
      }
    }
    if (req.body?.desde !== undefined) {
      const desde = parseDateOnly(req.body.desde);
      if (!desde) {
        res.status(400).json({ error: "Fecha desde inválida" });
        return;
      }
      data.desde = desde;
    }
    if (req.body?.hasta !== undefined) {
      data.hasta = req.body.hasta ? parseDateOnly(req.body.hasta) : null;
    }

    const item = await prisma.$transaction(async (tx) => {
      const saved = await tx.inhabilitacion.update({
        where: { id: actual.id },
        data,
      });
      const desde = saved.desde;
      const futura = esInhabilitacionFutura(desde);
      const hoy = hoyDateOnly();

      if (saved.empresaId) {
        // Empresa: su estado y el de sus choferes/unidades siguen las fechas editadas.
        const aplicadaAt = futura ? null : saved.aplicadaAt ?? new Date();
        const conEstado = await tx.inhabilitacion.update({
          where: { id: saved.id },
          data: { aplicadaAt },
        });
        await sincronizarDependientesDeEmpresa(tx, saved.empresaId, conEstado);
        return tx.inhabilitacion.findUniqueOrThrow({
          where: { id: saved.id },
          include: includeInh,
        });
      }

      if (futura && saved.aplicadaAt) {
        // Pasó a programada: deshacer estado si hace falta.
        if (saved.choferId) {
          await tx.chofer.updateMany({
            where: { id: saved.choferId, estado: "INHABILITADO" },
            data: { estado: "ACTIVO" },
          });
        }
        if (saved.camionetaId) {
          await tx.camioneta.updateMany({
            where: {
              id: saved.camionetaId,
              estado: { in: ["DE_VACACIONES", "FUERA_SERVICIO"] },
            },
            data: { estado: "OPERATIVA", estadoDesde: null, estadoHasta: null },
          });
        }
        return tx.inhabilitacion.update({
          where: { id: saved.id },
          data: { aplicadaAt: null },
          include: includeInh,
        });
      }

      if (!futura && !saved.aplicadaAt && desde.getTime() <= hoy.getTime()) {
        // Quedó en el pasado/hoy: aplicar ahora.
        if (saved.choferId) {
          await tx.chofer.update({
            where: { id: saved.choferId },
            data: { estado: "INHABILITADO" },
          });
        }
        if (saved.camionetaId) {
          const destino =
            saved.tipo === "DE_VACACIONES" ? "DE_VACACIONES" : "FUERA_SERVICIO";
          await tx.camioneta.update({
            where: { id: saved.camionetaId },
            data: {
              estado: destino,
              estadoDesde: saved.desde,
              estadoHasta: saved.hasta,
            },
          });
        }
        return tx.inhabilitacion.update({
          where: { id: saved.id },
          data: { aplicadaAt: new Date() },
          include: includeInh,
        });
      }

      if (saved.camionetaId && saved.aplicadaAt) {
        await tx.camioneta.update({
          where: { id: saved.camionetaId },
          data: { estadoDesde: saved.desde, estadoHasta: saved.hasta },
        });
      }
      return tx.inhabilitacion.findUniqueOrThrow({
        where: { id: saved.id },
        include: includeInh,
      });
    });
    res.json(item);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo actualizar la inhabilitación" });
  }
});

export { router as inhabilitacionesRouter };
