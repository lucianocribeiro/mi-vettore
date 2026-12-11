import { Router } from "express";
import { Role, type Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { authenticate, type AuthedRequest } from "../middleware/auth.js";
import { isInternalOpsRole } from "../lib/roles.js";
import { syncAllAdelantosTallerDesdeOts } from "../lib/sync-adelanto-taller-ot.js";

const router = Router();

function requireOps(req: AuthedRequest, res: import("express").Response): boolean {
  if (!isInternalOpsRole(req.user?.rol)) {
    res.status(403).json({ error: "Solo Administración u Operaciones" });
    return false;
  }
  return true;
}

/** Datos base del módulo (histórico): se cargan con scripts/cargar-seed-liquidaciones.ts y la app sólo los lee. */
const SEED_PATH = "cfg/seed";

function normalizePath(raw: unknown): string | null {
  const path = decodeURIComponent(String(raw ?? "")).replace(/^\/+/, "").trim();
  if (!path || path.includes("..") || path.length > 240) return null;
  const i = path.indexOf("/");
  if (i <= 0 || i === path.length - 1) return null;
  return path;
}

/** Lista documentos de una colección (adel, prest, fact, nmeta, nafta, liq). */
router.get(
  "/collections/:name",
  authenticate,
  async (req: AuthedRequest, res) => {
    try {
      if (!requireOps(req, res)) return;
      const name = String(req.params.name || "").trim();
      if (!name || name.includes("/") || name.length > 40) {
        res.status(400).json({ error: "Colección inválida" });
        return;
      }
      const prefix = `${name}/`;
      const rows = await prisma.liquidacionDoc.findMany({
        where: { path: { startsWith: prefix } },
        take: 5000,
        orderBy: { path: "asc" },
      });
      res.json({
        docs: rows.map((r) => ({
          id: r.path.slice(prefix.length),
          data: r.data,
          // Momento en que se creó el documento (para liq/: cuándo se cerró la liquidación).
          creado: r.createdAt.getTime(),
        })),
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al listar liquidaciones" });
    }
  }
);

router.get("/doc", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const path = normalizePath(req.query.path);
    if (!path) {
      res.status(400).json({ error: "Path inválido" });
      return;
    }
    const row = await prisma.liquidacionDoc.findUnique({ where: { path } });
    res.json({ exists: !!row, data: row?.data ?? null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al leer documento" });
  }
});

router.put("/doc", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const path = normalizePath(req.body?.path ?? req.query.path);
    if (!path) {
      res.status(400).json({ error: "Path inválido" });
      return;
    }
    if (path === SEED_PATH) {
      res.status(403).json({ error: "Los datos base no se modifican desde la app" });
      return;
    }
    const data = (req.body?.data ?? null) as Prisma.InputJsonValue;
    await prisma.liquidacionDoc.upsert({
      where: { path },
      create: {
        path,
        data,
        updatedById: req.user!.id,
      },
      update: {
        data,
        updatedById: req.user!.id,
      },
    });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al guardar documento" });
  }
});

router.delete("/doc", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const path = normalizePath(req.query.path ?? req.body?.path);
    if (!path) {
      res.status(400).json({ error: "Path inválido" });
      return;
    }
    if (path === SEED_PATH) {
      res.status(403).json({ error: "Los datos base no se modifican desde la app" });
      return;
    }
    await prisma.liquidacionDoc.deleteMany({ where: { path } });
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al borrar documento" });
  }
});

router.get("/me", authenticate, async (req: AuthedRequest, res) => {
  if (!requireOps(req, res)) return;
  res.json({
    rol: req.user!.rol,
    roleUi: req.user!.rol === Role.ADMINISTRADOR ? "admin" : "operador",
  });
});

const CATALOGOS_DEFAULT = {
  divisiones: ["Frio", "Frio Low", "Seco", "Seco Low"],
  tiposTransferencia: ["Honorarios", "Haberes", "Clasica"],
};

function normalizeCatalogoLista(raw: unknown, fallback: string[]): string[] {
  const arr = Array.isArray(raw) ? raw : fallback;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of arr) {
    const n = String(x ?? "").trim();
    if (!n || n.length > 60) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n === "Clásica" ? "Clasica" : n);
  }
  return out.length ? out : [...fallback];
}

/** Catálogo editable: divisiones de facturación + tipos de transferencia. */
router.get("/catalogos", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const row = await prisma.liquidacionDoc.findUnique({
      where: { path: "cfg/catalogos" },
    });
    const data = (row?.data as Record<string, unknown> | null) || {};
    res.json({
      divisiones: normalizeCatalogoLista(
        data.divisiones,
        CATALOGOS_DEFAULT.divisiones
      ),
      tiposTransferencia: normalizeCatalogoLista(
        data.tiposTransferencia,
        CATALOGOS_DEFAULT.tiposTransferencia
      ),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al leer catálogos" });
  }
});

router.put("/catalogos", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const divisiones = normalizeCatalogoLista(
      req.body?.divisiones,
      CATALOGOS_DEFAULT.divisiones
    );
    const tiposTransferencia = normalizeCatalogoLista(
      req.body?.tiposTransferencia,
      CATALOGOS_DEFAULT.tiposTransferencia
    );
    const payload = { divisiones, tiposTransferencia };
    await prisma.liquidacionDoc.upsert({
      where: { path: "cfg/catalogos" },
      create: {
        path: "cfg/catalogos",
        data: payload,
        updatedById: req.user!.id,
      },
      update: {
        data: payload,
        updatedById: req.user!.id,
      },
    });
    const renDiv = Array.isArray(req.body?.renombresDivision)
      ? req.body.renombresDivision
      : [];
    for (const r of renDiv) {
      const from = String(r?.from ?? "").trim();
      const to = String(r?.to ?? "").trim();
      if (!from || !to || from === to) continue;
      await prisma.empresaTransporte.updateMany({
        where: { divisionFacturacion: from },
        data: { divisionFacturacion: to },
      });
    }
    const renTipo = Array.isArray(req.body?.renombresTipo)
      ? req.body.renombresTipo
      : [];
    for (const r of renTipo) {
      let from = String(r?.from ?? "").trim();
      let to = String(r?.to ?? "").trim();
      if (from === "Clásica") from = "Clasica";
      if (to === "Clásica") to = "Clasica";
      if (!from || !to || from === to) continue;
      await prisma.empresaTransporte.updateMany({
        where: { tipoTransferencia: from },
        data: { tipoTransferencia: to },
      });
    }
    res.json(payload);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al guardar catálogos" });
  }
});

/**
 * Sincroniza OT cerradas de Talleres → adelantos tipo Taller en liquidaciones.
 * Idempotente: no duplica si ya existe por id u OT en la descripción.
 */
router.post("/sync-talleres", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const result = await syncAllAdelantosTallerDesdeOts(req.user!.id);
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al sincronizar OT de talleres" });
  }
});

/**
 * Empresas del ABM para liquidaciones / adelantos:
 * habilitadas + inhabilitadas (activo=true). NO inactivas (activo=false).
 */
router.get("/empresas", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const rows = await prisma.empresaTransporte.findMany({
      where: { activo: true },
      select: {
        id: true,
        nombre: true,
        cbuAlias: true,
        divisionFacturacion: true,
        tipoTransferencia: true,
        inhabilitada: true,
        esVettore: true,
      },
      orderBy: { nombre: "asc" },
      take: 5000,
    });
    const labelTipo = (t: string | null) => {
      if (!t) return "";
      if (t === "Clasica") return "Clásica";
      return t;
    };
    res.json({
      items: rows.map((e) => ({
        id: e.id,
        nombre: e.nombre,
        /** CBU/alias (legado "banco" en plantilla). */
        banco: e.cbuAlias || "",
        division: e.divisionFacturacion || "",
        tipoTransferencia: labelTipo(e.tipoTransferencia),
        /** true = inhabilitada (sigue listable); false = habilitada */
        inhabilitada: e.inhabilitada,
        /** Chofer de Vettore: se liquida sin nafta ni taller (costo de Vettore). */
        esVettore: e.esVettore,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar empresas" });
  }
});

/**
 * Patentes reales del ABM con su empresa por período (para asignar la nafta).
 * Por unidad: un período por empresa según las asignaciones de flota y, al final,
 * la empresa actual de la unidad sin fechas (cubre el resto). Liquidaciones toma
 * el primer período que contiene la fecha, así que el orden importa.
 */
router.get("/patentes", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
    const cams = await prisma.camioneta.findMany({
      select: {
        patente: true,
        empresa: { select: { nombre: true } },
        asignaciones: {
          select: { periodoDesde: true, periodoHasta: true, empresa: { select: { nombre: true } } },
        },
      },
      take: 10000,
    });
    const items: Array<{ patente: string; empresa: string; desde: string | null; hasta: string | null }> = [];
    for (const c of cams) {
      const patente = String(c.patente || "").toUpperCase().trim();
      if (!patente) continue;
      const porEmpresa = new Map<string, { desde: Date; hasta: Date | null }>();
      for (const a of c.asignaciones) {
        const nombre = a.empresa?.nombre;
        if (!nombre) continue;
        const prev = porEmpresa.get(nombre);
        if (!prev) {
          porEmpresa.set(nombre, { desde: a.periodoDesde, hasta: a.periodoHasta });
        } else {
          if (a.periodoDesde < prev.desde) prev.desde = a.periodoDesde;
          prev.hasta = !prev.hasta || !a.periodoHasta ? null : a.periodoHasta > prev.hasta ? a.periodoHasta : prev.hasta;
        }
      }
      const actual = c.empresa?.nombre ?? "";
      // Períodos de otras empresas primero (históricos), después el de la actual.
      const orden = [...porEmpresa.entries()].sort(([a], [b]) => (a === actual ? 1 : 0) - (b === actual ? 1 : 0));
      for (const [empresa, p] of orden) {
        // Otra empresa con período abierto: la unidad cambió de empresa; se corta en la fecha actual.
        items.push({ patente, empresa, desde: ymd(p.desde), hasta: empresa !== actual ? ymd(p.hasta) ?? ymd(new Date()) : ymd(p.hasta) });
      }
      if (actual) items.push({ patente, empresa: actual, desde: null, hasta: null });
    }
    res.json({ items });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar patentes" });
  }
});

/**
 * Choferes del ABM por empresa y qué chofer tuvo cada patente (asignaciones de flota).
 * Lo usa "Liquidar por chofer": la facturación de Rukas viene por nombre de chofer y
 * la nafta/talleres se reparten por la patente que tenía asignada el chofer.
 */
router.get("/choferes", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!requireOps(req, res)) return;
    const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
    const full = (c: { nombre: string; apellido: string }) => `${c.nombre || ""} ${c.apellido || ""}`.replace(/\s+/g, " ").trim();
    const [chs, asig] = await Promise.all([
      prisma.chofer.findMany({
        select: { nombre: true, apellido: true, estado: true, esDuenoFlota: true, empresa: { select: { nombre: true } } },
        take: 10000,
      }),
      prisma.asignacionFlota.findMany({
        select: {
          periodoDesde: true,
          periodoHasta: true,
          camioneta: { select: { patente: true } },
          chofer: { select: { nombre: true, apellido: true } },
          empresa: { select: { nombre: true } },
        },
        take: 50000,
      }),
    ]);
    res.json({
      choferes: chs
        .filter((c) => full(c) && c.empresa?.nombre)
        .map((c) => ({ nombre: full(c), empresa: c.empresa.nombre, activo: c.estado === "ACTIVO", titular: c.esDuenoFlota })),
      asignaciones: asig
        .filter((a) => a.camioneta?.patente && a.chofer && a.empresa?.nombre)
        .map((a) => ({
          patente: String(a.camioneta.patente).toUpperCase().trim(),
          chofer: full(a.chofer),
          empresa: a.empresa.nombre,
          desde: ymd(a.periodoDesde),
          hasta: ymd(a.periodoHasta),
        })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar choferes" });
  }
});

function normNombre(s: unknown): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const arr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? (v as Record<string, unknown>[]) : [];

/**
 * Portal de la empresa de transporte: sus liquidaciones cerradas (solo lectura).
 * Solo usuarios EMPRESA con el módulo "Liquidación" habilitado en el ABM; nunca ve otras empresas.
 */
router.get("/mis-liquidaciones", authenticate, async (req: AuthedRequest, res) => {
  try {
    const u = await prisma.usuario.findUnique({
      where: { id: req.user!.id },
      select: { rol: true, empresa: { select: { nombre: true, verLiquidacion: true } } },
    });
    if (!u || u.rol !== Role.EMPRESA || !u.empresa) {
      res.status(403).json({ error: "Solo para empresas de transporte" });
      return;
    }
    if (!u.empresa.verLiquidacion) {
      res.status(403).json({ error: "La liquidación no está habilitada para tu empresa" });
      return;
    }
    const mia = normNombre(u.empresa.nombre);
    const rows = await prisma.liquidacionDoc.findMany({
      where: { path: { startsWith: "liq/" } },
      take: 5000,
    });
    const items = rows
      .map((r) => (r.data || {}) as Record<string, unknown>)
      .filter((d) => {
        const k = String(d.k || "");
        const base = k.includes("::") ? k.slice(0, k.indexOf("::")) : k;
        return base === mia || normNombre(d.empresa) === mia;
      })
      .map((d) => ({
        periodo: String(d.periodo || ""),
        empresa: String(d.empresa || ""),
        cerrada: String(d.cerrada || ""),
        fact: num(d.fact),
        viajes: num(d.viajes),
        horas: num(d.horas),
        valorHora: num(d.vh),
        facturacion: arr(d.factRows).map((f) => ({
          tipo: f.manual ? "Adicional / ajuste" : "Rukas",
          concepto: String(f.manual ? f.concepto || "" : ""),
          viajes: f.manual ? null : num(f.viajes),
          importe: num(f.importe),
        })),
        nafta: arr(d.nafta).map((n) => ({
          patente: String(n.patente || ""),
          tipo: String(n.tipo || ""),
          periodos: Array.isArray(n.periodos) ? (n.periodos as unknown[]).map(String) : [],
          cargas: num(n.cargas),
          litros: num(n.litros),
          importe: num(n.importe),
        })),
        adelantos: arr(d.adel).map((a) => ({
          fecha: String(a.fecha || ""),
          concepto: String(a.tipo || ""),
          descripcion: String(a.desc || ""),
          cuota: `${num(a.n)}/${num(a.de)}`,
          importe: num(a.importe),
        })),
        descuentos: arr(d.prest).map((x) => ({
          concepto: String(x.tipo || ""),
          descripcion: String(x.concepto || ""),
          horas: num(x.horas),
          valorHora: num(x.vh),
          importe: num(x.importe),
        })),
        naftaT: num(d.naftaT),
        adelT: num(d.adelT),
        prestT: num(d.prestT),
        saldo: num(d.saldo),
        saldoBruto: d.saldoConvertido ? num(d.saldoBruto) : null,
        saldoConvertido: num(d.saldoConvertido),
        pagado: d.pagado === true,
        fechaPago: String(d.fechaPago || ""),
        efectivo: num(d.ef),
        transferencia: num(d.tr),
      }))
      .sort((a, b) => b.periodo.localeCompare(a.periodo) || a.empresa.localeCompare(b.empresa));
    res.json({ empresa: u.empresa.nombre, items });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al cargar tus liquidaciones" });
  }
});

export { router as liquidacionesRouter };
