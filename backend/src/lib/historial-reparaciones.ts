import { prisma } from "./prisma.js";
import { fallaOt } from "./falla-ot.js";
import {
  categoriaEnRama,
  diagnosticoPathFromId,
} from "./diagnostico-path.js";

export type HistorialReparacionRow = {
  id: string;
  otId: string;
  numeroOT: string;
  externo: boolean;
  patente: string;
  empresa: string | null;
  chofer: string | null;
  falla: string;
  descripcion: string;
  importe: number;
  tipo: string;
  taller: string;
  fecha: Date;
  cerradaAt: Date | null;
  kmAlMomento: number | null;
  reparacion: string | null;
  reparacionNivel1: string | null;
  reparacionNivel2: string | null;
  reparacionNivel3: string | null;
  categoriaId: string | null | undefined;
};

export type ResumenHistorial = {
  nombre: string;
  count: number;
  total: number;
};

export async function queryHistorialReparaciones(opts: {
  q?: string;
  nivel1?: string;
  nivel2?: string;
  nivel3?: string;
  taller?: string;
  empresa?: string;
  patente?: string;
  desde?: string;
  hasta?: string;
}) {
  const q = String(opts.q ?? "").trim().toLowerCase();
  const tallerQ = String(opts.taller ?? "").trim().toLowerCase();
  const empresaQ = String(opts.empresa ?? "").trim().toLowerCase();
  const patenteQ = String(opts.patente ?? "").trim().toLowerCase();
  const filtro = {
    nivel1: String(opts.nivel1 ?? "").trim(),
    nivel2: String(opts.nivel2 ?? "").trim(),
    nivel3: String(opts.nivel3 ?? "").trim(),
  };
  const desde = opts.desde ? new Date(String(opts.desde)) : null;
  const hasta = opts.hasta ? new Date(String(opts.hasta)) : null;
  const desdeOk = desde && !Number.isNaN(desde.getTime()) ? desde : null;
  const hastaOk = hasta && !Number.isNaN(hasta.getTime()) ? hasta : null;
  if (hastaOk) {
    hastaOk.setHours(23, 59, 59, 999);
  }

  const [cats, items] = await Promise.all([
    prisma.categoriaDiagnostico.findMany({
      where: { activo: true },
      select: { id: true, nombre: true, padreId: true, nivel: true, orden: true },
      orderBy: [{ nivel: "asc" }, { orden: "asc" }, { nombre: "asc" }],
    }),
    prisma.otItem.findMany({
      where: {
        OR: [
          { tipo: { in: ["FACTURA", "RENDICION"] } },
          { tipo: "PRESUPUESTO", aprobado: true },
        ],
      },
      include: {
        categoriaDiagnostico: true,
        tallerProveedor: true,
        ot: {
          include: {
            solicitud: {
              include: {
                camioneta: {
                  include: {
                    empresa: true,
                    asignaciones: {
                      select: { periodoDesde: true, periodoHasta: true, chofer: { select: { nombre: true } } },
                      orderBy: { periodoDesde: "desc" },
                    },
                  },
                },
                chofer: true,
              },
            },
            tallerProveedor: true,
            diagnosticos: {
              select: { categoriaId: true },
              orderBy: { createdAt: "asc" },
              take: 1,
            },
          },
        },
      },
      orderBy: [{ ot: { cerradaAt: "desc" } }, { createdAt: "desc" }],
      take: 5000,
    }),
  ]);

  // Una sola fuente por OT: gasto real (factura/rendición) si existe; si no, presupuesto aprobado.
  const otsConGasto = new Set(
    items.filter((i) => i.tipo !== "PRESUPUESTO").map((i) => i.otId)
  );
  const itemsFuente = items.filter((i) =>
    otsConGasto.has(i.otId) ? i.tipo !== "PRESUPUESTO" : true
  );

  // Si la OT no tiene arbolito ni el ítem concepto, se usa el de otro ítem de la misma OT.
  const catPorOt = new Map<string, string>();
  // Ídem taller: si el ítem no lo tiene, el de otro ítem de la OT (p. ej. el presupuesto).
  const tallerPorOt = new Map<string, string>();
  for (const i of items) {
    if (i.categoriaDiagnosticoId && !catPorOt.has(i.otId)) catPorOt.set(i.otId, i.categoriaDiagnosticoId);
    const t = i.tallerNombre || i.tallerProveedor?.razonSocial || "";
    if (t && !tallerPorOt.has(i.otId)) tallerPorOt.set(i.otId, t);
  }

  // 1 renglón por OT (varias facturas/líneas del mismo OT no deben repetirse en el historial).
  const porOt = new Map<string, typeof itemsFuente>();
  for (const i of itemsFuente) {
    const list = porOt.get(i.otId);
    if (list) list.push(i);
    else porOt.set(i.otId, [i]);
  }

  const rows: HistorialReparacionRow[] = [...porOt.values()].map((grupo) => {
    const i = grupo[0]!;
    const ot = i.ot;
    const catId =
      ot.diagnosticos?.[0]?.categoriaId ??
      i.categoriaDiagnosticoId ??
      i.categoriaDiagnostico?.id ??
      catPorOt.get(i.otId);
    const diag = diagnosticoPathFromId(cats, catId);
    const fecha =
      ot.fechaSiniestro ??
      grupo.map((g) => g.fecha).find((f) => !!f) ??
      ot.cerradaAt ??
      ot.createdAt;
    const taller =
      grupo
        .map(
          (g) =>
            g.tallerNombre ||
            g.tallerProveedor?.razonSocial ||
            ""
        )
        .find((t) => t.trim().length > 0) ||
      ot.tallerProveedor?.razonSocial ||
      ot.tallerAsignado ||
      tallerPorOt.get(i.otId) ||
      "";

    const sumaItems = grupo.reduce((acc, g) => acc + (g.importe || 0), 0);
    // OTE: el monto puede estar solo en valorFinal si los ítems quedaron en 0.
    const importe =
      sumaItems > 0
        ? sumaItems
        : ot.externo && ot.valorFinal != null && ot.valorFinal > 0
          ? ot.valorFinal
          : sumaItems;

    const descripciones = [
      ...new Set(
        grupo
          .map((g) => (g.descripcion || "").trim())
          .filter((d) => d.length > 0)
      ),
    ];

    return {
      id: ot.id,
      otId: ot.id,
      numeroOT: ot.numeroOT,
      externo: ot.externo,
      patente: ot.solicitud.camioneta.patente,
      empresa: ot.solicitud.camioneta.empresa?.nombre ?? null,
      // Sin chofer en la solicitud (la cargó Vettore o la empresa): el asignado a la unidad en esa fecha.
      chofer:
        ot.solicitud.chofer?.nombre ??
        ot.solicitud.camioneta.asignaciones.find(
          (a) => a.periodoDesde <= fecha && (!a.periodoHasta || a.periodoHasta >= fecha)
        )?.chofer.nombre ??
        ot.solicitud.camioneta.asignaciones[0]?.chofer.nombre ??
        null,
      falla: fallaOt(ot),
      descripcion: descripciones.join(" · "),
      importe,
      tipo: i.tipo,
      taller,
      fecha,
      cerradaAt: ot.cerradaAt,
      kmAlMomento: ot.kmAlMomento,
      reparacion: diag.path,
      reparacionNivel1: diag.nivel1,
      reparacionNivel2: diag.nivel2,
      reparacionNivel3: diag.nivel3,
      categoriaId: catId,
    };
  });

  const ramas = [
    ...new Set(
      rows
        .map((r) => r.reparacionNivel1)
        .filter((n): n is string => !!n && n.trim().length > 0)
    ),
  ].sort((a, b) => a.localeCompare(b, "es"));
  const talleres = [
    ...new Set(
      rows
        .map((r) => r.taller)
        .filter((n) => !!n && n.trim().length > 0)
    ),
  ].sort((a, b) => a.localeCompare(b, "es"));

  const filtered = rows.filter((r) => {
    if (!categoriaEnRama(cats, r.categoriaId, filtro)) return false;
    if (tallerQ && !r.taller.toLowerCase().includes(tallerQ)) return false;
    if (empresaQ && !(r.empresa ?? "").toLowerCase().includes(empresaQ)) return false;
    if (patenteQ && !r.patente.toLowerCase().includes(patenteQ)) return false;
    if (desdeOk && r.fecha < desdeOk) return false;
    if (hastaOk && r.fecha > hastaOk) return false;
    if (q) {
      const hay = [
        r.numeroOT,
        r.patente,
        r.empresa ?? "",
        r.falla,
        r.descripcion,
        r.taller,
        r.chofer ?? "",
        r.reparacion ?? "",
        r.reparacionNivel1 ?? "",
        r.reparacionNivel2 ?? "",
        r.reparacionNivel3 ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const resumenMap = new Map<string, ResumenHistorial>();
  const resumenTallerMap = new Map<string, ResumenHistorial>();

  for (const r of filtered) {
    const keyN1 = r.reparacionNivel1 ?? "Sin clasificar";
    const prevN1 = resumenMap.get(keyN1) ?? {
      nombre: keyN1,
      count: 0,
      total: 0,
    };
    prevN1.count += 1;
    prevN1.total += r.importe;
    resumenMap.set(keyN1, prevN1);

    const keyT = r.taller || "Sin taller";
    const prevT = resumenTallerMap.get(keyT) ?? {
      nombre: keyT,
      count: 0,
      total: 0,
    };
    prevT.count += 1;
    prevT.total += r.importe;
    resumenTallerMap.set(keyT, prevT);
  }

  return {
    items: filtered,
    resumen: [...resumenMap.values()].sort((a, b) => b.total - a.total),
    resumenTaller: [...resumenTallerMap.values()].sort((a, b) => b.total - a.total),
    opciones: {
      ramas,
      talleres,
      arbol: cats.map((c) => ({
        id: c.id,
        nombre: c.nombre,
        nivel: c.nivel,
        padreId: c.padreId,
      })),
    },
  };
}
