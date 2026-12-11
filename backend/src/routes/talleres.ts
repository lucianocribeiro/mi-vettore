import { Router } from "express";
import type { Request } from "express";
import path from "path";
import multer from "multer";
import ExcelJS from "exceljs";
import {
  EstadoCamioneta,
  EstadoPedido,
  OrigenPedido,
  Prisma,
  SolicitanteTaller,
  TipoPedido,
  type ClasificacionGasto,
  type Role,
  type TipoOtItem,
} from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { parseDateOnly } from "../lib/date-only.js";
import {
  camionetasParaUsuarioChofer,
  choferPuedeEditarCamioneta,
  empresaIdsDeDueno,
} from "../lib/flota.js";
import { contextoAccesoFromReq } from "../lib/contexto-acceso.js";
import { sendOtMail } from "../lib/mailer.js";
import { authenticate, type AuthedRequest } from "../middleware/auth.js";
import { ensureUploadDirs } from "../lib/uploads.js";
import { isInternalOpsRole } from "../lib/roles.js";
import { fallaOt } from "../lib/falla-ot.js";
import {
  categoriaEnRama,
  diagnosticoPathFromId,
} from "../lib/diagnostico-path.js";
import { queryHistorialReparaciones } from "../lib/historial-reparaciones.js";
import {
  resyncMantenimientoDeOt,
  syncMantenimientoDesdeOt,
} from "../lib/sync-mantenimiento-ot.js";
import { syncAdelantoTallerDesdeOt } from "../lib/sync-adelanto-taller-ot.js";
import { syncMovimientosCcAlCerrarOt } from "../lib/taller-cc-sync.js";
import {
  canAdvanceFromStep,
  canCerrarOt,
  canCreateSolicitud,
  canRetreat,
  CIERRE_AVISO_ROLES,
  FALLAS_COMUNES,
  fechaAplicacionCambio,
  NOTIF_OPS_ROLES,
  OT_STEPS,
  isAsignacionOPresupuestoStep,
  canEditTalleres,
  isGastoStep,
  isSeleccionStep,
  isAjusteStep,
  isFacturaStep,
  isIncrementoStep,
  isCierreStep,
  migrateLegacyOtStep,
  errorConceptosObligatorios,
} from "../lib/talleres.js";
import {
  assertRoleOrOverride,
  canActOnStepAsOps,
  parseOverrideComentario,
} from "../lib/ot-override.js";
import { applyKmUpdate } from "../lib/km.js";
import { canAdminCorregir } from "../lib/correccion-admin.js";
import { avisarChoferReparacion } from "../lib/aviso-chofer.js";
import {
  totalFacturado,
  totalPresupuesto,
  totalPresupuestosCargados,
} from "../lib/ot-totales.js";

const router = Router();

const TIPOS_OT_ITEM = new Set<TipoOtItem>([
  "PRESUPUESTO",
  "FACTURA",
  "RENDICION",
]);

const CLASIFICACIONES = new Set<ClasificacionGasto>([
  "MANO_OBRA",
  "MATERIALES",
  "OTRO",
]);

function parseClasificacion(body: unknown): {
  clasificacion: ClasificacionGasto | null;
  clasificacionOtro: string | null;
  error?: string;
} {
  const raw = String(
    (body as { clasificacion?: unknown } | null)?.clasificacion ?? ""
  )
    .trim()
    .toUpperCase();
  if (!raw) return { clasificacion: null, clasificacionOtro: null };
  if (!CLASIFICACIONES.has(raw as ClasificacionGasto)) {
    return {
      clasificacion: null,
      clasificacionOtro: null,
      error: "Clasificación inválida",
    };
  }
  const clasificacion = raw as ClasificacionGasto;
  const otro = String(
    (body as { clasificacionOtro?: unknown } | null)?.clasificacionOtro ?? ""
  ).trim();
  if (clasificacion === "OTRO" && otro.length < 2) {
    return {
      clasificacion: null,
      clasificacionOtro: null,
      error: "Especificá la clasificación (excepción)",
    };
  }
  return {
    clasificacion,
    clasificacionOtro: clasificacion === "OTRO" ? otro : null,
  };
}

function otNotifyEmails(userEmails: string[]): string[] {
  const extra = String(process.env.OT_NOTIFY_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...userEmails, ...extra])];
}

const uploadsRoot = ensureUploadDirs("presupuestos", "facturas");
const presupuestosDir = path.join(uploadsRoot, "presupuestos");
const facturasDir = path.join(uploadsRoot, "facturas");

function pdfOnly(
  _req: Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) {
  const ok =
    file.mimetype === "application/pdf" ||
    file.originalname.toLowerCase().endsWith(".pdf");
  if (!ok) {
    cb(new Error("Solo se aceptan archivos PDF"));
    return;
  }
  cb(null, true);
}

function pdfOrImage(
  _req: Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) {
  const name = file.originalname.toLowerCase();
  const ok =
    file.mimetype === "application/pdf" ||
    file.mimetype.startsWith("image/") ||
    name.endsWith(".pdf") ||
    /\.(jpe?g|png|webp|heic)$/.test(name);
  if (!ok) {
    cb(new Error("Solo PDF o imagen"));
    return;
  }
  cb(null, true);
}

const uploadPresupuesto = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, presupuestosDir),
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
      cb(null, `${Date.now()}_${safe}`);
    },
  }),
  fileFilter: pdfOnly,
  limits: { fileSize: 15 * 1024 * 1024 },
});

const uploadFactura = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, facturasDir),
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
      cb(null, `${Date.now()}_${safe}`);
    },
  }),
  fileFilter: pdfOrImage,
  limits: { fileSize: 15 * 1024 * 1024 },
});

function includeOTFor(_viewerUserId?: string) {
  return {
    solicitud: {
      include: {
        camioneta: {
          include: {
            asignaciones: {
              where: { periodoHasta: null },
              include: { chofer: true, empresa: true },
              take: 1,
            },
          },
        },
        chofer: true,
      },
    },
    tallerProveedor: { include: { tipos: true } },
    presupuestos: { orderBy: { createdAt: "asc" as const } },
    presupuestoElegido: true,
    items: {
      orderBy: { createdAt: "asc" as const },
      include: { categoriaDiagnostico: true },
    },
    facturas: { orderBy: { createdAt: "asc" as const } },
    comentarios: {
      orderBy: { createdAt: "desc" as const },
      take: 50,
      include: {
        user: { select: { id: true, nombre: true, email: true, rol: true } },
      },
    },
    diagnosticos: {
      include: { categoria: true },
      orderBy: { createdAt: "asc" as const },
    },
    movimientos: {
      where: { estado: "PAGADO" as const },
      select: { id: true },
    },
    auditorias: {
      orderBy: { createdAt: "desc" as const },
      take: 30,
      include: {
        user: { select: { id: true, nombre: true, email: true, rol: true } },
      },
    },
  } as const;
}

type OtLoaded = Prisma.OrdenTrabajoGetPayload<{
  include: ReturnType<typeof includeOTFor>;
}>;

function otTotales(ot: {
  items?: {
    tipo: TipoOtItem;
    importe: number;
    aprobado?: boolean;
    sugeridoEmpresa?: boolean;
  }[];
  presupuestos?: { monto: number }[];
  valorAprobado?: number | null;
  montoAutorizado?: number | null;
  valorFinal?: number | null;
}) {
  const items = ot.items ?? [];
  const presupuesto = totalPresupuesto({
    items,
    presupuestos: ot.presupuestos,
    valorAprobado: ot.valorAprobado,
    montoAutorizado: ot.montoAutorizado,
  });
  const facturado = totalFacturado({ items, valorFinal: ot.valorFinal });
  const presupuestoTodos = totalPresupuestosCargados(items);
  return { presupuesto, facturado, presupuestoTodos };
}

/** Chofer: sin montos. Dueño en contexto EMPRESA ve importes completos. */
function sanitizeOtForViewer<T extends OtLoaded>(
  ot: T,
  rol: Role,
  opts?: { esDuenoEmpresa?: boolean }
) {
  const totales = otTotales(ot);
  if (rol !== "CHOFER" || opts?.esDuenoEmpresa) {
    return { ...ot, totales };
  }
  const itemsPresupuesto = (ot.items ?? [])
    .filter((i) => i.tipo === "PRESUPUESTO")
    .map((i) => ({
      ...i,
      importe: 0,
      importeOriginal: null,
      observacion: null,
    }));
  return {
    id: ot.id,
    numeroOT: ot.numeroOT,
    currentStep: ot.currentStep,
    maxStepReached: Math.max(ot.maxStepReached ?? 0, ot.currentStep),
    urgente: ot.urgente,
    cerradaAt: ot.cerradaAt,
    createdAt: ot.createdAt,
    tallerAsignado: ot.tallerAsignado,
    kmAlMomento: ot.kmAlMomento,
    sugerenciaChofer: ot.sugerenciaChofer,
    sugerenciaArchivo: ot.sugerenciaArchivo,
    solicitud: ot.solicitud,
    diagnosticos: ot.diagnosticos,
    comentarios: ot.comentarios,
    totales: { presupuesto: 0, facturado: 0, presupuestoTodos: 0 },
    sinPresupuesto: ot.sinPresupuesto,
    resumenChofer: {
      presupuestoTotal: null as number | null,
      gastoReal: null as number | null,
    },
    items: itemsPresupuesto,
    facturas: [] as T["facturas"],
    presupuestos: [] as T["presupuestos"],
    presupuestoElegido: null,
    auditorias: [] as T["auditorias"],
    incrementoJustificacion: null,
    tallerProveedor: null,
    valorAprobado: null,
    montoAutorizado: null,
    valorFinal: null,
  };
}

async function viewerOpts(userId: string, req: AuthedRequest) {
  const me = await prisma.usuario.findUnique({
    where: { id: userId },
    include: { chofer: true },
  });
  const esDuenoEmpresa =
    me?.rol === "CHOFER" &&
    !!me.chofer?.esDuenoFlota &&
    contextoAccesoFromReq(req) === "EMPRESA";
  return { esDuenoEmpresa };
}

/**
 * Dueño habitual pasa. Otro rol de ops avanza sin fricción (log silencioso).
 * El chofer no opera el flujo después de crear, salvo rendición/sugerencia.
 */
async function gateOrOverride(opts: {
  rol: Role;
  allowed: boolean;
  userId: string;
  otId: string;
  accion: string;
  overrideComentario: string | null;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (opts.allowed) return { ok: true };
  if (!canActOnStepAsOps(opts.rol)) {
    return { ok: false, status: 403, error: "Sin permiso para esta acción" };
  }
  return assertRoleOrOverride(opts);
}

async function choferScope(userId: string): Promise<{
  userId: string;
  choferId: string | null;
} | null> {
  const me = await prisma.usuario.findUnique({ where: { id: userId } });
  if (!me || me.rol !== "CHOFER") return null;
  return { userId: me.id, choferId: me.choferId };
}

function whereOwnSolicitudes(scope: { userId: string; choferId: string | null }) {
  return {
    solicitud: {
      OR: [
        { createdById: scope.userId },
        ...(scope.choferId ? [{ choferId: scope.choferId }] : []),
      ],
    },
  };
}

function choferOwnsOt(
  ot: { solicitud: { createdById: string | null; choferId: string | null } },
  scope: { userId: string; choferId: string | null }
): boolean {
  if (ot.solicitud.createdById === scope.userId) return true;
  if (scope.choferId && ot.solicitud.choferId === scope.choferId) return true;
  return false;
}

/** Filtro OT: solo unidades de la/s empresa/s indicada/s. */
function whereOtDeEmpresas(empresaIds: string[]): Prisma.OrdenTrabajoWhereInput {
  if (empresaIds.length === 0) return { id: "__none__" };
  return {
    solicitud: {
      camioneta: {
        OR: [
          { empresaId: { in: empresaIds } },
          {
            asignaciones: {
              some: {
                empresaId: { in: empresaIds },
                periodoHasta: null,
              },
            },
          },
        ],
      },
    },
  };
}

function camionetaDeEmpresas(
  cam: {
    empresaId?: string | null;
    asignaciones?: Array<{ empresaId: string }>;
  },
  empresaIds: string[]
): boolean {
  if (empresaIds.length === 0) return false;
  if (cam.empresaId && empresaIds.includes(cam.empresaId)) return true;
  return (cam.asignaciones ?? []).some((a) => empresaIds.includes(a.empresaId));
}

async function maxNumeroConPrefijo(prefijo: string): Promise<number> {
  const rows = await prisma.ordenTrabajo.findMany({
    where: { numeroOT: { startsWith: prefijo } },
    select: { numeroOT: true },
  });
  let max = 0;
  for (const r of rows) {
    const n = Number(r.numeroOT.slice(prefijo.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max;
}

/** Hasta OT-1478 del histórico Kairos (oct 2026): no reutilizar. */
const ULTIMO_NUMERO_OT_EMITIDO = 1478;

/** Correlativo por máximo existente (no por cantidad): los números borrados no se reutilizan. */
async function nextNumeroOT(): Promise<string> {
  const n = Math.max(ULTIMO_NUMERO_OT_EMITIDO, await maxNumeroConPrefijo("OT-")) + 1;
  return `OT-${String(n).padStart(4, "0")}`;
}

async function nextNumeroOTE(): Promise<string> {
  const n = (await maxNumeroConPrefijo("OTE-")) + 1;
  return `OTE-${String(n).padStart(4, "0")}`;
}

function totalOriginalAprobado(
  items: Array<{ tipo: string; aprobado: boolean; adicionalAjuste: boolean; importe: number; importeOriginal: number | null }>
): number {
  return items
    .filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado && !i.adicionalAjuste)
    .reduce((a, i) => {
      const v = i.importeOriginal ?? i.importe;
      return a + (Number.isFinite(v) ? v : 0);
    }, 0);
}

async function registrarPedidoBaja(
  otId: string,
  camionetaId: string,
  choferId: string | null,
  patente: string,
  falla: string,
  numeroOT: string
) {
  let cliente = await prisma.cliente.findFirst({
    where: { nombre: "Operación Talleres" },
  });
  if (!cliente) {
    cliente = await prisma.cliente.create({
      data: {
        nombre: "Operación Talleres",
        segmento: "ESTATICO",
        contacto: "talleres@vettore.test",
      },
    });
  }
  const pedido = await prisma.pedido.create({
    data: {
      clienteId: cliente.id,
      fecha: fechaAplicacionCambio(),
      tipo: TipoPedido.BAJA,
      hora: null,
      zona: "—",
      motivo: `${falla} — unidad ${patente} a taller (${numeroOT})`,
      estado: EstadoPedido.PENDIENTE,
      choferId,
      camionetaId,
      origen: OrigenPedido.SISTEMA,
    },
  });
  await prisma.ordenTrabajo.update({
    where: { id: otId },
    data: { pedidoNotificacionId: pedido.id },
  });
}

router.get("/meta", authenticate, (_req, res) => {
  res.json({
    steps: OT_STEPS,
    fallas: FALLAS_COMUNES,
  });
});

router.get("/", authenticate, async (req: AuthedRequest, res) => {
  try {
    const scope = await choferScope(req.user!.id);
    const me = await prisma.usuario.findUnique({
      where: { id: req.user!.id },
      select: { rol: true, empresaId: true },
    });
    let where: Prisma.OrdenTrabajoWhereInput | undefined = scope
      ? whereOwnSolicitudes(scope)
      : undefined;
    if (scope && contextoAccesoFromReq(req) === "EMPRESA") {
      // Dueño de flota en modo empresa: OT de toda su flota.
      where = whereOtDeEmpresas(await empresaIdsDeDueno(req.user!.id));
    } else if (me?.rol === "EMPRESA") {
      // Perfil empresa de transporte: solo OT de su flota (nunca el circuito global).
      where = whereOtDeEmpresas(me.empresaId ? [me.empresaId] : []);
    }
    const items = await prisma.ordenTrabajo.findMany({
      where: where ? { AND: [where, { externo: false }] } : { externo: false },
      include: includeOTFor(req.user!.id),
      orderBy: { createdAt: "desc" },
    });
    const vOpts = await viewerOpts(req.user!.id, req);
    res.json({
      ots: items.map((ot) => sanitizeOtForViewer(ot, req.user!.rol as Role, vOpts)),
      steps: OT_STEPS,
      fallas: FALLAS_COMUNES,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar órdenes de trabajo" });
  }
});

router.get("/export", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para exportar" });
      return;
    }
    const desde = String(req.query?.desde ?? "").trim();
    const hasta = String(req.query?.hasta ?? "").trim();
    const empresaQ = String(req.query?.empresa ?? "").trim().toLowerCase();
    const patenteQ = String(req.query?.patente ?? "").trim().toLowerCase();
    const estadoQ = String(req.query?.estado ?? "").trim().toLowerCase();

    const items = await prisma.ordenTrabajo.findMany({
      where: { externo: false },
      include: includeOTFor(req.user!.id),
      orderBy: { createdAt: "desc" },
    });

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Ordenes de trabajo");
    sheet.columns = [
      { header: "OT", key: "ot", width: 12 },
      { header: "Fecha de reparación", key: "fechaReparacion", width: 16 },
      { header: "Patente", key: "patente", width: 12 },
      { header: "Empresa", key: "empresa", width: 24 },
      { header: "Estado unidad", key: "estadoUnidad", width: 16 },
      { header: "Falla", key: "falla", width: 28 },
      { header: "Etapa", key: "etapa", width: 18 },
      { header: "Paso", key: "paso", width: 8 },
      { header: "Estado OT", key: "estadoOt", width: 12 },
      { header: "Proveedor", key: "taller", width: 22 },
      { header: "Chofer", key: "chofer", width: 22 },
      { header: "Presupuesto", key: "presupuesto", width: 14 },
      { header: "Facturado", key: "facturado", width: 14 },
      { header: "Creada", key: "creada", width: 12 },
      { header: "Cerrada", key: "cerrada", width: 12 },
    ];
    sheet.getRow(1).font = { bold: true };

    for (const ot of items) {
      const cam = ot.solicitud.camioneta;
      const asig = cam.asignaciones?.[0];
      const empresa =
        asig?.empresa?.nombre ??
        (cam as { empresa?: { nombre?: string } }).empresa?.nombre ??
        "";
      const patente = cam.patente;
      if (patenteQ && !patente.toLowerCase().includes(patenteQ)) continue;
      if (empresaQ && !empresa.toLowerCase().includes(empresaQ)) continue;
      if (estadoQ === "abierta" && ot.cerradaAt) continue;
      if (estadoQ === "cerrada" && !ot.cerradaAt) continue;

      // La fecha que importa es la fecha de reparación de la OT (fechaSiniestro); OT viejas: la de sus ítems,
      // si la OT no tiene ninguna, la de cierre o la de creación.
      const fechaReparacion = (
        ot.fechaSiniestro ??
        ot.items
          ?.map((i) => i.fecha)
          .filter((d): d is Date => !!d)
          .sort((a, b) => b.getTime() - a.getTime())[0] ??
        ot.cerradaAt ??
        ot.createdAt
      )
        .toISOString()
        .slice(0, 10);
      if (desde && fechaReparacion < desde) continue;
      if (hasta && fechaReparacion > hasta) continue;

      const stepLabel = OT_STEPS[ot.currentStep]?.label ?? String(ot.currentStep);
      const tot = otTotales(ot);
      sheet.addRow({
        ot: ot.numeroOT,
        fechaReparacion,
        patente,
        empresa,
        estadoUnidad: cam.estado,
        falla: fallaOt(ot),
        etapa: stepLabel,
        paso: `${ot.currentStep + 1}/${OT_STEPS.length}`,
        estadoOt: ot.cerradaAt ? "Cerrada" : "Abierta",
        taller: ot.tallerAsignado ?? ot.tallerProveedor?.razonSocial ?? "",
        chofer: ot.solicitud.chofer?.nombre ?? asig?.chofer?.nombre ?? "",
        presupuesto: tot.presupuesto || "",
        facturado: tot.facturado || "",
        creada: ot.createdAt.toISOString().slice(0, 10),
        cerrada: ot.cerradaAt ? ot.cerradaAt.toISOString().slice(0, 10) : "",
      });
    }

    const filename = `talleres_ot_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al exportar Excel" });
  }
});

/** Historial interno: unidad → taller → repuestos/ítems → facturado. */
router.get("/historial", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para ver el historial" });
      return;
    }
    const q = String(req.query?.q ?? "").trim().toLowerCase();
    const patenteQ = String(req.query?.patente ?? "").trim().toLowerCase();
    const ots = await prisma.ordenTrabajo.findMany({
      include: {
        solicitud: {
          include: {
            camioneta: true,
            chofer: true,
          },
        },
        tallerProveedor: true,
        items: {
          orderBy: { createdAt: "asc" },
          include: { categoriaDiagnostico: true },
        },
        facturas: true,
        movimientos: true,
        diagnosticos: { select: { categoriaId: true } },
      },
      orderBy: [{ cerradaAt: "desc" }, { createdAt: "desc" }],
      take: 300,
      ...(patenteQ
        ? {
            where: {
              solicitud: {
                camioneta: {
                  patente: { contains: patenteQ, mode: "insensitive" as const },
                },
              },
            },
          }
        : {}),
    });

    const cats = await prisma.categoriaDiagnostico.findMany({
      where: { activo: true },
      select: { id: true, nombre: true, padreId: true, nivel: true },
    });

    const rows = ots.map((ot) => {
      const facturaItems = ot.items.filter(
        (i) => i.tipo === "FACTURA" || i.tipo === "RENDICION"
      );
      const presupuestoItems = ot.items.filter((i) => i.tipo === "PRESUPUESTO");
      const repuestos = (facturaItems.length ? facturaItems : presupuestoItems).map(
        (i) => {
          // Un solo arbolito por OT: primero el concepto de la OT, después el del ítem (OT viejas).
          const diag = diagnosticoPathFromId(
            cats,
            ot.diagnosticos?.[0]?.categoriaId ?? i.categoriaDiagnosticoId ?? i.categoriaDiagnostico?.id
          );
          return {
            descripcion: i.descripcion,
            importe: i.importe,
            taller: i.tallerNombre || i.tallerProveedorId || "",
            tipo: i.tipo,
            reparacion: diag.path,
            reparacionNivel1: diag.nivel1,
            reparacionNivel2: diag.nivel2,
            reparacionNivel3: diag.nivel3,
          };
        }
      );
      const tot = otTotales(ot);
      const facturado = tot.facturado > 0 ? tot.facturado : null;

      const talleres = [
        ot.tallerProveedor?.razonSocial,
        ot.tallerAsignado,
        ...repuestos.map((r) => r.taller).filter(Boolean),
      ].filter((v, i, arr) => !!v && arr.indexOf(v) === i) as string[];

      return {
        id: ot.id,
        numeroOT: ot.numeroOT,
        externo: ot.externo,
        patente: ot.solicitud.camioneta.patente,
        falla: fallaOt(ot),
        detalle: ot.solicitud.detalle,
        chofer: ot.solicitud.chofer?.nombre ?? null,
        talleres,
        tallerPrincipal:
          ot.tallerProveedor?.razonSocial ?? ot.tallerAsignado ?? talleres[0] ?? null,
        repuestos,
        facturado,
        kmAlMomento: ot.kmAlMomento,
        currentStep: ot.currentStep,
        cerradaAt: ot.cerradaAt,
        createdAt: ot.createdAt,
        solicitudAt: ot.solicitud.createdAt,
      };
    });

    const filtered = q
      ? rows.filter((r) => {
          const hay = [
            r.numeroOT,
            r.patente,
            r.falla,
            r.detalle,
            r.chofer ?? "",
            r.tallerPrincipal ?? "",
            ...r.talleres,
            ...r.repuestos.map((x) => x.descripcion),
            ...r.repuestos.map((x) => x.reparacion ?? ""),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        })
      : rows;

    res.json({ items: filtered });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al cargar historial de talleres" });
  }
});

/** Columnas comunes de los reportes de historial (orden pedido en la reunión). */
const HIST_COLS_BASE = [
  { header: "OT", key: "ot", width: 12 },
  { header: "Tipo OT", key: "tipoOt", width: 16 },
  { header: "Fecha", key: "fecha", width: 12 },
  { header: "Patente", key: "patente", width: 12 },
  { header: "Empresa de Transporte", key: "empresa", width: 24 },
  { header: "Km", key: "km", width: 10 },
  { header: "Falla", key: "falla", width: 28 },
  { header: "Chofer", key: "chofer", width: 22 },
];
const HIST_COLS_NIVELES = [
  { header: "Nivel 1", key: "n1", width: 18 },
  { header: "Nivel 2", key: "n2", width: 18 },
  { header: "Nivel 3", key: "n3", width: 20 },
];
/** Consolidado: 1 línea por OT (estado / mantenimiento del vehículo). */
const HIST_COLS_CONSOLIDADO = [
  ...HIST_COLS_BASE,
  { header: "Importe", key: "importe", width: 14 },
  ...HIST_COLS_NIVELES,
];
/** Detallado: idem consolidado + Taller + Descripción, con Presupuesto y Factura. */
const HIST_COLS_DETALLADO = [
  ...HIST_COLS_BASE,
  { header: "Taller", key: "taller", width: 24 },
  { header: "Descripción", key: "descripcion", width: 32 },
  { header: "Presupuesto", key: "presupuesto", width: 14 },
  { header: "Factura", key: "factura", width: 14 },
  ...HIST_COLS_NIVELES,
];

const esGasto = (tipo: string) => tipo === "FACTURA" || tipo === "RENDICION";

/**
 * Export del historial en dos formatos (mismos filtros que la pantalla):
 * - formato=consolidado: una fila por OT con el importe total.
 * - formato=detallado (default): una fila por concepto, con Presupuesto
 *   (ítems de presupuesto aprobados) y Factura (facturas y rendiciones).
 *   Presupuesto y factura son renglones separados en la OT: no se emparejan.
 */
router.get("/historial/export", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para exportar" });
      return;
    }
    const consolidado = String(req.query?.formato ?? "").toLowerCase() === "consolidado";
    const q = String(req.query?.q ?? "").trim().toLowerCase();
    const filtroRama = {
      nivel1: String(req.query?.nivel1 ?? "").trim(),
      nivel2: String(req.query?.nivel2 ?? "").trim(),
      nivel3: String(req.query?.nivel3 ?? "").trim(),
    };
    const tallerQ = String(req.query?.taller ?? "").trim().toLowerCase();
    const empresaQ = String(req.query?.empresa ?? "").trim().toLowerCase();
    const patenteQ = String(req.query?.patente ?? "").trim().toLowerCase();
    const desde = req.query?.desde ? String(req.query.desde) : "";
    const hasta = req.query?.hasta ? String(req.query.hasta) : "";
    const [ots, cats] = await Promise.all([
      prisma.ordenTrabajo.findMany({
        include: {
          solicitud: {
            include: {
              camioneta: {
                include: {
                  empresa: true,
                  // Para el chofer cuando la solicitud no lo tiene (la cargó Vettore o la empresa).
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
          items: { orderBy: { createdAt: "asc" }, include: { tallerProveedor: { select: { razonSocial: true } } } },
          diagnosticos: { select: { categoriaId: true } },
        },
        orderBy: [{ cerradaAt: "desc" }, { createdAt: "desc" }],
        take: 1000,
      }),
      prisma.categoriaDiagnostico.findMany({
        select: { id: true, nombre: true, padreId: true, nivel: true },
      }),
    ]);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(consolidado ? "Consolidado" : "Detallado");
    sheet.columns = consolidado ? HIST_COLS_CONSOLIDADO : HIST_COLS_DETALLADO;
    sheet.getRow(1).font = { bold: true };

    for (const ot of ots) {
      const patente = ot.solicitud.camioneta.patente;
      const empresa = ot.solicitud.camioneta.empresa?.nombre ?? "";
      if (patenteQ && !patente.toLowerCase().includes(patenteQ)) continue;
      if (empresaQ && !empresa.toLowerCase().includes(empresaQ)) continue;

      const gastos = ot.items.filter((i) => esGasto(i.tipo));
      const presupuestos = ot.items.filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado);
      // Igual que la cuenta corriente al cerrar: el proveedor sin factura/rendición se factura
      // por su presupuesto aprobado (con el importe ajustado en la etapa de ajuste).
      const provDe = (i: { tallerProveedorId: string | null; tallerNombre: string }) =>
        i.tallerProveedorId || i.tallerNombre || "sin-proveedor";
      const provConFactura = new Set(gastos.map(provDe));
      const facturaDePresupuesto = (i: (typeof presupuestos)[number]) =>
        provConFactura.has(provDe(i)) ? null : Number(i.importe) || 0;
      // Taller de la OT: el del proveedor/asignado, o el de cualquier ítem (presupuestos incluidos).
      const tallerOt =
        ot.tallerProveedor?.razonSocial ||
        ot.tallerAsignado ||
        ot.items.map((x) => x.tallerNombre || x.tallerProveedor?.razonSocial || "").find(Boolean) ||
        "";
      const tallerDe = (it: { tallerNombre?: string | null; tallerProveedor?: { razonSocial: string } | null }) =>
        it.tallerNombre || it.tallerProveedor?.razonSocial || tallerOt;
      // Chofer: el de la solicitud; si no hay, el asignado a la unidad en la fecha de la OT.
      const fechaOt = ot.fechaSiniestro ?? ot.createdAt;
      const asigs = ot.solicitud.camioneta.asignaciones ?? [];
      const choferOt =
        ot.solicitud.chofer?.nombre ??
        asigs.find((a) => a.periodoDesde <= fechaOt && (!a.periodoHasta || a.periodoHasta >= fechaOt))?.chofer.nombre ??
        asigs[0]?.chofer.nombre ??
        "";
      // Un solo arbolito por OT: el concepto está en la OT (ítems viejos pueden traerlo).
      const catId =
        ot.diagnosticos?.[0]?.categoriaId ??
        ot.items.find((x) => x.categoriaDiagnosticoId)?.categoriaDiagnosticoId ??
        null;
      if (!categoriaEnRama(cats, catId, filtroRama)) continue;
      const nivel = diagnosticoPathFromId(cats, catId);
      const niveles = { n1: nivel.nivel1 ?? "", n2: nivel.nivel2 ?? "", n3: nivel.nivel3 ?? "" };
      const base = {
        ot: ot.numeroOT,
        tipoOt: ot.externo ? "Taller externo" : "OT",
        patente,
        empresa,
        km: ot.kmAlMomento ?? "",
        falla: fallaOt(ot),
        chofer: choferOt,
      };
      const textoOt = [patente, empresa, ot.numeroOT, fallaOt(ot), choferOt, niveles.n1, niveles.n2, niveles.n3];
      const enRango = (f: string) => (!desde || f >= desde) && (!hasta || f <= hasta);

      if (consolidado) {
        const fecha = (ot.fechaSiniestro ?? ot.cerradaAt ?? ot.createdAt).toISOString().slice(0, 10);
        if (!enRango(fecha)) continue;
        const talleres = [tallerOt, ...ot.items.map((i) => tallerDe(i))].filter(Boolean);
        if (tallerQ && !talleres.some((t) => t.toLowerCase().includes(tallerQ))) continue;
        if (
          q &&
          ![...textoOt, ...talleres, ...ot.items.map((i) => i.descripcion)].join(" ").toLowerCase().includes(q)
        ) {
          continue;
        }
        // Importe de la OT: lo facturado; si no hay factura, lo presupuestado aprobado; si no, el valor final.
        const facturado =
          gastos.reduce((s, i) => s + (Number(i.importe) || 0), 0) +
          presupuestos.reduce((s, i) => s + (facturaDePresupuesto(i) ?? 0), 0);
        const importe = gastos.length || presupuestos.length ? facturado : Number(ot.valorFinal) || 0;
        sheet.addRow({ ...base, fecha, importe, ...niveles });
        continue;
      }

      const renglones: Array<{ descripcion: string; taller: string; fecha: Date | null; presupuesto: number | ""; factura: number | "" }> = [
        // Presupuesto por presupuesto: original (antes del ajuste); los adicionales no tenían presupuesto.
        ...presupuestos.map((i) => ({
          descripcion: i.adicionalAjuste ? i.descripcion + " (adicional)" : i.descripcion,
          taller: tallerDe(i),
          fecha: i.fecha,
          presupuesto: i.adicionalAjuste ? ("" as const) : Number(i.importeOriginal ?? i.importe) || 0,
          factura: facturaDePresupuesto(i) ?? ("" as const),
        })),
        ...gastos.map((i) => ({
          descripcion: i.descripcion,
          taller: tallerDe(i),
          fecha: i.fecha,
          presupuesto: "" as const,
          factura: Number(i.importe) || 0,
        })),
      ];
      if (!renglones.length) {
        renglones.push({
          descripcion: fallaOt(ot),
          taller: tallerOt,
          fecha: ot.cerradaAt ?? ot.createdAt,
          presupuesto: "",
          factura: Number(ot.valorFinal) || 0,
        });
      }
      for (const r of renglones) {
        // Fecha de reparación: siniestro, ítem o cierre (la más importante para el filtro).
        const fecha = (ot.fechaSiniestro ?? r.fecha ?? ot.cerradaAt ?? ot.createdAt).toISOString().slice(0, 10);
        if (!enRango(fecha)) continue;
        if (tallerQ && !r.taller.toLowerCase().includes(tallerQ)) continue;
        if (q && ![...textoOt, r.taller, r.descripcion].join(" ").toLowerCase().includes(q)) continue;
        sheet.addRow({
          ...base,
          fecha,
          taller: r.taller,
          descripcion: r.descripcion,
          presupuesto: r.presupuesto,
          factura: r.factura,
          ...niveles,
        });
      }
    }

    if (sheet.rowCount <= 1) {
      res.status(404).json({
        error: "No hay reparaciones para exportar con estos filtros.",
      });
      return;
    }
    for (const key of consolidado ? ["importe"] : ["presupuesto", "factura"]) {
      sheet.getColumn(key).numFmt = '"$" #,##0.00';
    }

    const filename = `historial_talleres_${consolidado ? "consolidado" : "detallado"}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al exportar historial" });
  }
});

const uploadHistorial = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

/** Plantilla de carga del historial + hoja con el árbol de conceptos válido. */
router.get("/historial/plantilla", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const cats = await prisma.categoriaDiagnostico.findMany({
      where: { activo: true },
      select: { id: true, nombre: true, padreId: true, nivel: true },
      orderBy: [{ nivel: "asc" }, { orden: "asc" }, { nombre: "asc" }],
    });
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Historial talleres");
    // Mismo formato que el Excel "Consolidado" (una fila por OT): se puede exportar, editar e importar.
    sheet.columns = HIST_COLS_CONSOLIDADO;
    sheet.getRow(1).font = { bold: true };
    const ejemplo = cats.find((c) => c.nivel === 3);
    const ej = diagnosticoPathFromId(cats, ejemplo?.id);
    const hoy = new Date().toISOString().slice(0, 10);
    sheet.addRow({
      ot: "",
      tipoOt: "OT",
      fecha: hoy,
      patente: "AB123CD",
      empresa: "",
      km: 120000,
      falla: "Service (ejemplo: borrar esta fila)",
      chofer: "",
      importe: 85000,
      n1: ej.nivel1 ?? "",
      n2: ej.nivel2 ?? "",
      n3: ej.nivel3 ?? "",
    });
    sheet.getRow(2).font = { italic: true, color: { argb: "FF888888" } };

    const arbol = workbook.addWorksheet("Conceptos");
    arbol.columns = [
      { header: "Nivel 1", key: "n1", width: 24 },
      { header: "Nivel 2", key: "n2", width: 24 },
      { header: "Nivel 3", key: "n3", width: 28 },
    ];
    arbol.getRow(1).font = { bold: true };
    for (const c of cats.filter((x) => x.nivel === 3)) {
      const p = diagnosticoPathFromId(cats, c.id);
      arbol.addRow({ n1: p.nivel1 ?? "", n2: p.nivel2 ?? "", n3: p.nivel3 ?? "" });
    }

    const ayuda = workbook.addWorksheet("Instrucciones");
    ayuda.getColumn(1).width = 110;
    [
      "Mismo formato que el Excel CONSOLIDADO del historial (una fila por OT): podés exportar, editar y volver a importar.",
      "Obligatorias: Patente y Falla. El resto es opcional pero recomendado.",
      "OT: dejar vacío para cargas nuevas. Si tiene número (viene del export), 'Actualizar datos' modifica esa OT.",
      "Tipo OT: 'OT' (taller interno) o 'Taller externo' (OTE: importe $ opcional).",
      "Fecha: AAAA-MM-DD, fecha de la reparación. Km: kilometraje al momento de la reparación.",
      "Importe: total facturado de la OT. Empresa de Transporte y Chofer son solo de referencia (la empresa sale de la patente).",
      "Nivel 1 / 2 / 3: copiar exactamente desde la hoja Conceptos.",
      "Opcional: se pueden agregar columnas 'Taller' y 'Descripción' (las del Excel detallado) y también se importan.",
      "La patente debe existir en la flota; si no, la fila se omite.",
    ].forEach((t) => ayuda.addRow([t]));

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", 'attachment; filename="plantilla_historial_talleres.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al generar la plantilla" });
  }
});

/** Importa historial cerrado desde Excel (Patente, Falla, Taller, Descripcion, Importe, Fecha). */
router.post(
  "/historial/import",
  authenticate,
  uploadHistorial.single("file"),
  async (req: AuthedRequest, res) => {
    try {
      if (!isInternalOpsRole(req.user!.rol)) {
        res.status(403).json({ error: "Sin permiso para importar" });
        return;
      }
      if (!req.file?.buffer) {
        res.status(400).json({ error: "Subí un archivo Excel (.xlsx)" });
        return;
      }
      const modoRaw = String(req.body?.modo ?? req.query?.modo ?? "nuevos")
        .trim()
        .toLowerCase();
      const modoActualizar =
        modoRaw === "actualizar" ||
        modoRaw === "update" ||
        modoRaw === "actualizar datos";
      const workbook = new ExcelJS.Workbook();
      // exceljs tipado estricto vs Buffer de Node 22
      await workbook.xlsx.load(req.file.buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets[0];
      if (!sheet) {
        res.status(400).json({ error: "El Excel no tiene hojas" });
        return;
      }

      const headerRow = sheet.getRow(1);
      const headers: Record<string, number> = {};
      headerRow.eachCell((cell, col) => {
        const key = String(cell.value ?? "")
          .trim()
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        headers[key] = col;
      });
      const col = (...names: string[]) => {
        for (const n of names) {
          const k = n
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "");
          if (headers[k]) return headers[k];
        }
        return 0;
      };
      const cPatente = col("patente", "unidad");
      const cFalla = col("falla");
      const cDetalle = col("detalle");
      const cTaller = col("taller");
      const cDesc = col("descripcion", "descripción");
      const cImporte = col("importe", "monto");
      const cCerrada = col("fecha", "fecha del siniestro / reparacion", "cerrada");
      const cFechaItem = col("fecha item");
      const cFechaSol = col("fecha solicitud");
      const cKm = col("km", "kilometraje");
      const cN1 = col("nivel 1", "nivel1");
      const cN2 = col("nivel 2", "nivel2");
      const cN3 = col("nivel 3", "nivel3");
      const cOT = col("ot");
      const cTipoOt = col("tipo ot", "taller interno/externo");
      const cTipo = col("tipo");
      if (!cPatente || !cFalla) {
        res.status(400).json({
          error: "El Excel debe tener columnas Patente y Falla (mínimo)",
        });
        return;
      }

      let creadas = 0;
      let actualizadas = 0;
      let omitidas = 0;
      let repetidas = 0;
      const errores: string[] = [];

      const catsImport = await prisma.categoriaDiagnostico.findMany({
        where: { activo: true },
        select: { id: true, nombre: true, padreId: true, nivel: true },
      });
      const normCat = (s: string) =>
        s.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const buscarCat = (nombre: string, nivel: number, padreId: string | null) =>
        catsImport.find(
          (c) =>
            c.nivel === nivel &&
            (padreId === null || c.padreId === padreId) &&
            normCat(c.nombre) === normCat(nombre)
        ) ?? null;
      const celda = (c: number, row: ExcelJS.Row) =>
        c ? String(row.getCell(c).value ?? "").trim() : "";
      const fechaDe = (c: number, row: ExcelJS.Row): Date | null => {
        if (!c) return null;
        const v = row.getCell(c).value;
        if (v instanceof Date) return v;
        if (typeof v === "string" || typeof v === "number") {
          const d = new Date(v);
          if (!Number.isNaN(d.getTime())) return d;
        }
        return null;
      };
      /** OT existente → cantidad de filas ya aplicadas (n-ésima fila = n-ésimo ítem). */
      const filasPorOt = new Map<string, number>();

      for (let r = 2; r <= sheet.rowCount; r++) {
        const row = sheet.getRow(r);
        const patente = String(row.getCell(cPatente).value ?? "")
          .trim()
          .toUpperCase();
        if (!patente) continue;
        // Fila de ejemplo de la plantilla (vieja: "Ejemplo" en Detalle; nueva: "(ejemplo: …)" en Falla).
        if (patente === "AB123CD" && /ejemplo/i.test(celda(cDetalle, row) + " " + celda(cFalla, row))) continue;
        const kmRaw = cKm ? Number(row.getCell(cKm).value) : NaN;
        const kmFila = Number.isFinite(kmRaw) && kmRaw >= 0 ? Math.round(kmRaw) : null;
        const tipoItemRaw = celda(cTipo, row).toUpperCase();
        const tipoOtFila = normCat(celda(cTipoOt, row) || tipoItemRaw);
        const esExterno = ["externo", "ote", "taller externo"].includes(tipoOtFila);
        const tipoItem: "FACTURA" | "RENDICION" | "PRESUPUESTO" =
          tipoItemRaw === "RENDICION" || tipoItemRaw === "PRESUPUESTO" ? tipoItemRaw : "FACTURA";
        // OT: si viene solo el número (1179), se completa con el prefijo (OT-1179 / OTE-0016).
        const otCelda = celda(cOT, row).toUpperCase().replace(/\s+/g, "");
        const numeroOtFila = /^\d+$/.test(otCelda)
          ? `${esExterno ? "OTE" : "OT"}-${otCelda.padStart(4, "0")}`
          : otCelda.replace(/^(OTE?)(\d)/, "$1-$2");
        let categoriaFila: string | null = null;
        const n1 = celda(cN1, row);
        if (n1) {
          const c1 = buscarCat(n1, 1, null);
          const n2 = celda(cN2, row);
          const c2 = c1 && n2 ? buscarCat(n2, 2, c1.id) : null;
          const n3 = celda(cN3, row);
          const c3 = c2 && n3 ? buscarCat(n3, 3, c2.id) : null;
          categoriaFila = (c3 ?? c2 ?? c1)?.id ?? null;
          if (!c1 || (n2 && !c2) || (n3 && !c3)) {
            errores.push(`Fila ${r}: concepto "${[n1, n2, n3].filter(Boolean).join(" › ")}" no coincide con el árbol`);
          }
        }
        // El concepto (Nivel 1/2/3) vive en la OT: si no se actualiza ahí, el export lo pisa con el viejo.
        const fijarConcepto = async (tx: Prisma.TransactionClient, otId: string) => {
          if (!categoriaFila) return;
          await tx.ordenTrabajoDiagnostico.deleteMany({ where: { otId } });
          await tx.ordenTrabajoDiagnostico.create({ data: { otId, categoriaId: categoriaFila } });
        };
        const falla = String(row.getCell(cFalla).value ?? "").trim() || "Importación historial";
        const detalle = cDetalle
          ? String(row.getCell(cDetalle).value ?? "").trim()
          : "Importado desde Excel";
        const taller = cTaller ? String(row.getCell(cTaller).value ?? "").trim() : "";
        const descripcion = cDesc
          ? String(row.getCell(cDesc).value ?? "").trim() || falla
          : falla;
        const importeRaw = cImporte ? Number(row.getCell(cImporte).value) : 0;
        const importe = Number.isFinite(importeRaw) ? importeRaw : 0;
        const cerradaFila = fechaDe(cCerrada, row);
        const fechaItemFila = fechaDe(cFechaItem, row);
        const fechaSolicitud = fechaDe(cFechaSol, row);
        const fecha = cerradaFila ?? fechaItemFila ?? fechaSolicitud ?? new Date();
        const fechaItem = fechaItemFila ?? fecha;

        const camioneta = await prisma.camioneta.findFirst({
          where: { patente: { equals: patente, mode: "insensitive" } },
        });
        if (!camioneta) {
          omitidas++;
          errores.push(`Fila ${r}: patente ${patente} no está cargada en Flota`);
          continue;
        }

        if (numeroOtFila) {
          const otNum = await prisma.ordenTrabajo.findUnique({
            where: { numeroOT: numeroOtFila },
            include: {
              solicitud: { select: { camionetaId: true } },
              items: { orderBy: { createdAt: "asc" } },
            },
          });
          if (otNum) {
            if (otNum.solicitud.camionetaId !== camioneta.id) {
              omitidas++;
              errores.push(`Fila ${r}: ${numeroOtFila} es de otra patente`);
              continue;
            }
            if (!modoActualizar) {
              repetidas++;
              continue;
            }
            if (!otNum.cerradaAt) {
              omitidas++;
              errores.push(`Fila ${r}: ${numeroOtFila} está abierta; se edita desde Talleres`);
              continue;
            }
            const idx = filasPorOt.get(otNum.id) ?? 0;
            filasPorOt.set(otNum.id, idx + 1);
            const gasto = otNum.items.filter((i) => i.tipo === "FACTURA" || i.tipo === "RENDICION");
            const fuente = gasto.length
              ? gasto
              : otNum.items.filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado);
            const item = fuente[idx];
            await prisma.$transaction(async (tx) => {
              await tx.ordenTrabajo.update({
                where: { id: otNum.id },
                data: {
                  tallerAsignado: taller || otNum.tallerAsignado,
                  kmAlMomento: kmFila ?? otNum.kmAlMomento,
                  ...(cerradaFila ? { cerradaAt: cerradaFila, fechaSiniestro: cerradaFila } : {}),
                },
              });
              await fijarConcepto(tx, otNum.id);
              if (item) {
                await tx.otItem.update({
                  where: { id: item.id },
                  data: {
                    tallerNombre: taller || item.tallerNombre,
                    descripcion: descripcion || item.descripcion,
                    importe: importe > 0 ? importe : item.importe,
                    ...(fechaItemFila ? { fecha: fechaItemFila } : {}),
                    categoriaDiagnosticoId: categoriaFila ?? item.categoriaDiagnosticoId,
                  },
                });
              } else {
                await tx.otItem.create({
                  data: {
                    otId: otNum.id,
                    tipo: tipoItem,
                    tallerNombre: taller,
                    descripcion,
                    importe,
                    fecha: fechaItem,
                    categoriaDiagnosticoId: categoriaFila,
                    clasificacion: "OTRO",
                    clasificacionOtro: "Importación historial",
                  },
                });
              }
              await resyncMantenimientoDeOt(tx, otNum.id);
            });
            actualizadas++;
            continue;
          }
        }

        const dayStart = new Date(fecha);
        dayStart.setHours(0, 0, 0, 0);
        const dayEnd = new Date(fecha);
        dayEnd.setHours(23, 59, 59, 999);

        const existente = await prisma.ordenTrabajo.findFirst({
          where: {
            cerradaAt: { gte: dayStart, lte: dayEnd },
            solicitud: {
              camionetaId: camioneta.id,
              falla,
            },
          },
          include: { items: true },
          orderBy: { cerradaAt: "desc" },
        });
        if (existente && !modoActualizar) {
          repetidas++;
          continue;
        }
        if (modoActualizar) {
          if (existente) {
            await prisma.$transaction(async (tx) => {
              await tx.ordenTrabajo.update({
                where: { id: existente.id },
                data: {
                  tallerAsignado: taller || existente.tallerAsignado,
                  valorFinal: importe > 0 ? importe : existente.valorFinal,
                  cerradaAt: fecha,
                  fechaSiniestro: fecha,
                  kmAlMomento: kmFila ?? existente.kmAlMomento,
                },
              });
              await fijarConcepto(tx, existente.id);
              if (descripcion || importe > 0 || categoriaFila) {
                const firstItem = existente.items[0];
                if (firstItem) {
                  await tx.otItem.update({
                    where: { id: firstItem.id },
                    data: {
                      tallerNombre: taller || firstItem.tallerNombre,
                      descripcion: descripcion || firstItem.descripcion,
                      importe: importe > 0 ? importe : firstItem.importe,
                      fecha,
                      categoriaDiagnosticoId:
                        categoriaFila ?? firstItem.categoriaDiagnosticoId,
                    },
                  });
                } else {
                  await tx.otItem.create({
                    data: {
                      otId: existente.id,
                      tipo: "FACTURA",
                      tallerNombre: taller,
                      descripcion,
                      importe,
                      fecha,
                      categoriaDiagnosticoId: categoriaFila,
                      clasificacion: "OTRO",
                      clasificacionOtro: "Importación historial",
                    },
                  });
                }
              }
              await resyncMantenimientoDeOt(tx, existente.id);
            });
            actualizadas++;
            continue;
          }
        }

        const numeroOT =
          numeroOtFila ||
          (esExterno ? await nextNumeroOTE() : await nextNumeroOT());
        await prisma.$transaction(async (tx) => {
          const solicitud = await tx.solicitudTaller.create({
            data: {
              camionetaId: camioneta.id,
              solicitante: SolicitanteTaller.ADMINISTRATIVO,
              falla,
              detalle: detalle || "Importado desde Excel",
              habilitadaCircular: true,
              inhabilitado: false,
              createdById: req.user!.id,
              ...(fechaSolicitud ? { createdAt: fechaSolicitud } : {}),
            },
          });
          const ot = await tx.ordenTrabajo.create({
            data: {
              solicitudTallerId: solicitud.id,
              numeroOT,
              externo: esExterno,
              currentStep: 4,
              maxStepReached: 4,
              sinPresupuesto: true,
              tallerAsignado: taller || null,
              valorFinal: importe > 0 ? importe : null,
              cerradaAt: fecha,
              fechaSiniestro: fecha,
              kmAlMomento: kmFila,
            },
          });
          await fijarConcepto(tx, ot.id);
          if (descripcion || importe > 0 || categoriaFila) {
            await tx.otItem.create({
              data: {
                otId: ot.id,
                tipo: tipoItem,
                ...(tipoItem === "PRESUPUESTO" ? { aprobado: true } : {}),
                tallerNombre: taller || (esExterno ? "Taller externo" : ""),
                descripcion,
                importe,
                fecha: fechaItem,
                categoriaDiagnosticoId: categoriaFila,
                clasificacion: "OTRO",
                clasificacionOtro: esExterno ? "Taller externo" : "Importación historial",
              },
            });
          }
          await resyncMantenimientoDeOt(tx, ot.id);
        });
        creadas++;
      }

      res.json({
        creadas,
        actualizadas,
        omitidas,
        repetidas,
        modo: modoActualizar ? "actualizar" : "nuevos",
        errores: errores.slice(0, 20),
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al importar historial" });
    }
  }
);

/** Historial por reparación (árbol de diagnóstico nivel 1/2/3 en ítems de OT). */
router.get("/historial/reparaciones", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para ver el historial" });
      return;
    }
    const data = await queryHistorialReparaciones({
      q: String(req.query?.q ?? ""),
      nivel1: String(req.query?.nivel1 ?? ""),
      nivel2: String(req.query?.nivel2 ?? ""),
      nivel3: String(req.query?.nivel3 ?? ""),
      taller: String(req.query?.taller ?? ""),
      empresa: String(req.query?.empresa ?? ""),
      patente: String(req.query?.patente ?? ""),
      desde: String(req.query?.desde ?? ""),
      hasta: String(req.query?.hasta ?? ""),
    });
    res.json({
      items: data.items,
      resumen: data.resumen,
      resumenTaller: data.resumenTaller,
      opciones: data.opciones,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al cargar historial por reparación" });
  }
});

router.get(
  "/historial/reparaciones/export",
  authenticate,
  async (req: AuthedRequest, res) => {
    try {
      if (!isInternalOpsRole(req.user!.rol)) {
        res.status(403).json({ error: "Sin permiso para exportar" });
        return;
      }
      const data = await queryHistorialReparaciones({
        q: String(req.query?.q ?? ""),
        nivel1: String(req.query?.nivel1 ?? ""),
        nivel2: String(req.query?.nivel2 ?? ""),
        nivel3: String(req.query?.nivel3 ?? ""),
        taller: String(req.query?.taller ?? ""),
        empresa: String(req.query?.empresa ?? ""),
        patente: String(req.query?.patente ?? ""),
        desde: String(req.query?.desde ?? ""),
        hasta: String(req.query?.hasta ?? ""),
      });
      if (data.items.length === 0) {
        res.status(404).json({
          error: "No hay OT para exportar con esos filtros. Para cargar datos nuevos marcá «Datos nuevos» y exportá.",
        });
        return;
      }

      const workbook = new ExcelJS.Workbook();
      const detalle = workbook.addWorksheet("Detalle");
      detalle.columns = [
        { header: "Nivel 1", key: "n1", width: 18 },
        { header: "Nivel 2", key: "n2", width: 18 },
        { header: "Nivel 3", key: "n3", width: 20 },
        { header: "OT", key: "ot", width: 12 },
        { header: "Tipo OT", key: "tipoOt", width: 16 },
        { header: "Patente", key: "patente", width: 12 },
        { header: "Km", key: "km", width: 10 },
        { header: "Fecha", key: "fecha", width: 12 },
        { header: "Taller", key: "taller", width: 24 },
        { header: "Descripción", key: "desc", width: 32 },
        { header: "Importe", key: "importe", width: 14 },
        { header: "Chofer", key: "chofer", width: 20 },
        { header: "Falla OT", key: "falla", width: 28 },
      ];
      detalle.getRow(1).font = { bold: true };
      for (const r of data.items) {
        detalle.addRow({
          n1: r.reparacionNivel1 ?? "",
          n2: r.reparacionNivel2 ?? "",
          n3: r.reparacionNivel3 ?? "",
          ot: r.numeroOT,
          tipoOt: r.externo ? "Taller externo" : "OT",
          patente: r.patente,
          km: r.kmAlMomento ?? "",
          fecha: r.fecha ? new Date(r.fecha).toISOString().slice(0, 10) : "",
          taller: r.taller,
          desc: r.descripcion,
          importe: r.importe,
          chofer: r.chofer ?? "",
          falla: r.falla,
        });
      }

      const porTipo = workbook.addWorksheet("Por tipo reparación");
      porTipo.columns = [
        { header: "Nivel 1", key: "nombre", width: 28 },
        { header: "Ítems", key: "count", width: 10 },
        { header: "Total $", key: "total", width: 16 },
      ];
      porTipo.getRow(1).font = { bold: true };
      for (const r of data.resumen) {
        porTipo.addRow({
          nombre: r.nombre,
          count: r.count,
          total: r.total,
        });
      }

      const porTaller = workbook.addWorksheet("Por taller");
      porTaller.columns = [
        { header: "Taller", key: "nombre", width: 32 },
        { header: "Ítems", key: "count", width: 10 },
        { header: "Total $", key: "total", width: 16 },
      ];
      porTaller.getRow(1).font = { bold: true };
      for (const r of data.resumenTaller) {
        porTaller.addRow({
          nombre: r.nombre,
          count: r.count,
          total: r.total,
        });
      }

      const filename = `historial_reparaciones_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      await workbook.xlsx.write(res);
      res.end();
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al exportar historial por reparación" });
    }
  }
);

const includeOtExterna = {
  solicitud: {
    include: {
      camioneta: { include: { empresa: { select: { id: true, nombre: true } } } },
    },
  },
  items: { include: { categoriaDiagnostico: true } },
} as const;

type OtExternaLoaded = Prisma.OrdenTrabajoGetPayload<{ include: typeof includeOtExterna }>;

function serializeOtExterna(
  ot: OtExternaLoaded,
  cats: { id: string; nombre: string; padreId: string | null; nivel: number }[]
) {
  const item = ot.items[0];
  const diag = diagnosticoPathFromId(cats, item?.categoriaDiagnosticoId);
  const importe = item?.importe != null && item.importe > 0 ? item.importe : null;
  return {
    id: ot.id,
    numeroOT: ot.numeroOT,
    patente: ot.solicitud.camioneta.patente,
    camionetaId: ot.solicitud.camionetaId,
    empresa: ot.solicitud.camioneta.empresa,
    kmAlMomento: ot.kmAlMomento,
    fechaReparacion: ot.cerradaAt ?? ot.createdAt,
    comentario: ot.solicitud.detalle,
    /** Importe opcional; null si no se cargó. */
    importe,
    categoriaId: item?.categoriaDiagnosticoId ?? null,
    reparacion: diag.path,
    reparacionNivel1: diag.nivel1,
    reparacionNivel2: diag.nivel2,
    reparacionNivel3: diag.nivel3,
    createdAt: ot.createdAt,
  };
}

/** Importe opcional de OTE: vacío → 0; inválido → error string. */
function parseImporteExternoOpcional(raw: unknown): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: 0 };
  }
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
  if (!Number.isFinite(n) || n < 0) {
    return { ok: false, error: "Importe inválido" };
  }
  return { ok: true, value: n };
}

/** OTE visibles para el usuario (ops: todas; empresa: las suyas; chofer: sus unidades). null = sin permiso. */
async function listarOtExternas(req: AuthedRequest) {
  const rol = req.user!.rol as Role;
  let alcance: Prisma.OrdenTrabajoWhereInput = {};
  if (rol === "EMPRESA") {
    const me = await prisma.usuario.findUnique({
      where: { id: req.user!.id },
      select: { empresaId: true },
    });
    alcance = whereOtDeEmpresas(me?.empresaId ? [me.empresaId] : []);
  } else if (rol === "CHOFER") {
    const unidades = await camionetasParaUsuarioChofer(
      req.user!.id,
      contextoAccesoFromReq(req)
    );
    alcance = { solicitud: { camionetaId: { in: unidades.map((c) => c.id) } } };
  } else if (!isInternalOpsRole(rol)) {
    return null;
  }
  const [ots, cats] = await Promise.all([
    prisma.ordenTrabajo.findMany({
      where: { AND: [{ externo: true }, alcance] },
      include: includeOtExterna,
      orderBy: [{ cerradaAt: "desc" }, { createdAt: "desc" }],
    }),
    prisma.categoriaDiagnostico.findMany({
      select: { id: true, nombre: true, padreId: true, nivel: true },
    }),
  ]);
  return ots.map((ot) => serializeOtExterna(ot, cats));
}

/** Taller externo (OTE): van directo al historial; importe $ opcional. */
router.get("/externos", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ots = await listarOtExternas(req);
    if (!ots) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    res.json({ ots });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar talleres externos" });
  }
});

/** Chofer o empresa inhabilitados/inactivos no piden taller (ops sí, para cualquier unidad). */
async function solicitanteInhabilitado(userId: string, rol: string): Promise<string | null> {
  if (rol !== "CHOFER" && rol !== "EMPRESA") return null;
  const me = await prisma.usuario.findUnique({
    where: { id: userId },
    select: {
      chofer: { select: { estado: true } },
      empresa: { select: { activo: true, inhabilitada: true } },
    },
  });
  if (rol === "CHOFER" && me?.chofer && me.chofer.estado !== "ACTIVO") {
    return "Tu usuario está inhabilitado: no podés pedir taller. Consultá con Vettore.";
  }
  if (rol === "EMPRESA" && me?.empresa && (!me.empresa.activo || me.empresa.inhabilitada)) {
    return "La empresa está inhabilitada: no puede pedir taller. Consultá con Vettore.";
  }
  return null;
}

/** Excel de talleres externos, con los mismos filtros de la pantalla (patente / empresa). */
router.get("/externos/export", authenticate, async (req: AuthedRequest, res) => {
  try {
    const todas = await listarOtExternas(req);
    if (!todas) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const patenteQ = String(req.query?.patente ?? "").trim().toLowerCase();
    const empresaQ = String(req.query?.empresa ?? "").trim().toLowerCase();
    const ots = todas.filter(
      (o) =>
        (!patenteQ || o.patente.toLowerCase().includes(patenteQ)) &&
        (!empresaQ || (o.empresa?.nombre ?? "").toLowerCase().includes(empresaQ))
    );

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Talleres externos");
    sheet.columns = [
      { header: "OT", key: "ot", width: 12 },
      { header: "Fecha de reparación", key: "fecha", width: 16 },
      { header: "Patente", key: "patente", width: 12 },
      { header: "Empresa", key: "empresa", width: 26 },
      { header: "Km", key: "km", width: 12 },
      { header: "Reparación N1", key: "n1", width: 22 },
      { header: "Reparación N2", key: "n2", width: 22 },
      { header: "Reparación N3", key: "n3", width: 22 },
      { header: "Importe", key: "importe", width: 14 },
      { header: "Comentario", key: "comentario", width: 40 },
      { header: "Cargada", key: "creada", width: 12 },
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.getColumn("km").numFmt = "#,##0";
    sheet.getColumn("importe").numFmt = "#,##0.00";
    for (const o of ots) {
      sheet.addRow({
        ot: o.numeroOT,
        fecha: new Date(o.fechaReparacion).toISOString().slice(0, 10),
        patente: o.patente,
        empresa: o.empresa?.nombre ?? "",
        km: o.kmAlMomento ?? "",
        n1: o.reparacionNivel1 ?? "",
        n2: o.reparacionNivel2 ?? "",
        n3: o.reparacionNivel3 ?? "",
        importe: o.importe ?? "",
        comentario: o.comentario ?? "",
        creada: new Date(o.createdAt).toISOString().slice(0, 10),
      });
    }
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = { from: "A1", to: "K1" };

    const filename = `talleres_externos_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al exportar Excel" });
  }
});

router.post("/externos", authenticate, async (req: AuthedRequest, res) => {
  try {
    const rol = req.user!.rol as Role;
    if (!canCreateSolicitud(rol)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const bloqueo = await solicitanteInhabilitado(req.user!.id, rol);
    if (bloqueo) return void res.status(403).json({ error: bloqueo });
    const body = req.body ?? {};
    const empresaId = String(body.empresaId ?? "").trim();
    const camionetaId = String(body.camionetaId ?? "").trim();
    const categoriaId = String(body.categoriaDiagnosticoId ?? "").trim();
    const comentario = String(body.comentario ?? "").trim();
    const km = Number(body.km);
    const fecha = new Date(String(body.fechaReparacion ?? ""));
    const importeParsed = parseImporteExternoOpcional(body.importe);

    if (!empresaId) return void res.status(400).json({ error: "Elegí la empresa" });
    if (!camionetaId) return void res.status(400).json({ error: "Elegí la patente" });
    if (!Number.isInteger(km) || km < 0) {
      return void res.status(400).json({ error: "Indicá el kilometraje" });
    }
    if (Number.isNaN(fecha.getTime())) {
      return void res.status(400).json({ error: "Indicá la fecha de reparación" });
    }
    if (!importeParsed.ok) {
      return void res.status(400).json({ error: importeParsed.error });
    }
    if (!categoriaId) {
      return void res.status(400).json({ error: "Elegí el concepto (3 niveles)" });
    }
    if (comentario.length < 3) {
      return void res.status(400).json({ error: "El comentario es obligatorio" });
    }

    const camioneta = await prisma.camioneta.findUnique({
      where: { id: camionetaId },
      include: { asignaciones: { where: { periodoHasta: null }, select: { empresaId: true } } },
    });
    if (!camioneta || !camionetaDeEmpresas(camioneta, [empresaId])) {
      return void res.status(400).json({ error: "La patente no pertenece a esa empresa" });
    }
    if (rol === "EMPRESA") {
      const me = await prisma.usuario.findUnique({
        where: { id: req.user!.id },
        select: { empresaId: true },
      });
      if (!me?.empresaId || me.empresaId !== empresaId) {
        return void res.status(403).json({ error: "Solo podés cargar unidades de tu flota" });
      }
    } else if (rol === "CHOFER") {
      const ok = await choferPuedeEditarCamioneta(
        req.user!.id,
        camionetaId,
        contextoAccesoFromReq(req)
      );
      if (!ok) {
        return void res.status(403).json({ error: "Solo podés cargar tu unidad" });
      }
    }
    const [categoria, hijos] = await Promise.all([
      prisma.categoriaDiagnostico.findUnique({ where: { id: categoriaId } }),
      prisma.categoriaDiagnostico.count({ where: { padreId: categoriaId, activo: true } }),
    ]);
    if (!categoria || !categoria.activo) {
      return void res.status(400).json({ error: "Concepto inválido" });
    }
    if (hijos > 0) {
      return void res.status(400).json({ error: "Completá los 3 niveles del concepto" });
    }

    const cats = await prisma.categoriaDiagnostico.findMany({
      select: { id: true, nombre: true, padreId: true, nivel: true },
    });
    const diag = diagnosticoPathFromId(cats, categoriaId);
    const numeroOT = await nextNumeroOTE();
    const importe = importeParsed.value;

    const created = await prisma.$transaction(async (tx) => {
      const solicitud = await tx.solicitudTaller.create({
        data: {
          camionetaId,
          solicitante: SolicitanteTaller.ADMINISTRATIVO,
          falla: diag.path ?? categoria.nombre,
          detalle: comentario,
          habilitadaCircular: true,
          inhabilitado: false,
          createdById: req.user!.id,
        },
      });
      const ot = await tx.ordenTrabajo.create({
        data: {
          solicitudTallerId: solicitud.id,
          numeroOT,
          externo: true,
          currentStep: 4,
          maxStepReached: 4,
          sinPresupuesto: true,
          sinPresupuestoMotivo: "Taller externo",
          kmAlMomento: km,
          cerradaAt: fecha,
          valorFinal: importe > 0 ? importe : null,
        },
      });
      await tx.otItem.create({
        data: {
          otId: ot.id,
          tipo: "FACTURA",
          tallerNombre: "Taller externo",
          descripcion: comentario,
          importe,
          fecha,
          categoriaDiagnosticoId: categoriaId,
          clasificacion: "OTRO",
          clasificacionOtro: "Taller externo",
        },
      });
      if (km > camioneta.km) {
        await applyKmUpdate(tx, {
          camionetaId,
          existingKm: camioneta.km,
          nextKm: km,
          userId: req.user!.id,
          allowDecrease: false,
        });
        await tx.camioneta.update({
          where: { id: camionetaId },
          data: { km, kmActualizadoAt: new Date() },
        });
      }
      await syncMantenimientoDesdeOt(tx, {
        camionetaId,
        otId: ot.id,
        numeroOT,
        tallerNombre: "Taller externo",
        kmActual: km,
        itemCategoriaIds: [categoriaId],
        fecha,
      });
      return tx.ordenTrabajo.findUniqueOrThrow({
        where: { id: ot.id },
        include: includeOtExterna,
      });
    });

    res.status(201).json(serializeOtExterna(created, cats));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al cargar la reparación externa" });
  }
});

/** Edita una reparación externa: fecha, km, concepto (3 niveles) y comentario. */
router.patch("/externos/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const body = req.body ?? {};
    const km = Number(body.km);
    const fecha = new Date(String(body.fechaReparacion ?? ""));
    const categoriaId = String(body.categoriaDiagnosticoId ?? "").trim();
    const comentario = String(body.comentario ?? "").trim();
    const importeParsed = parseImporteExternoOpcional(body.importe);
    if (!Number.isInteger(km) || km < 0) {
      return void res.status(400).json({ error: "Indicá el kilometraje" });
    }
    if (Number.isNaN(fecha.getTime())) {
      return void res.status(400).json({ error: "Indicá la fecha de reparación" });
    }
    if (!importeParsed.ok) {
      return void res.status(400).json({ error: importeParsed.error });
    }
    if (!categoriaId) {
      return void res.status(400).json({ error: "Elegí el concepto (3 niveles)" });
    }
    if (comentario.length < 3) {
      return void res.status(400).json({ error: "El comentario es obligatorio" });
    }
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: { solicitud: { select: { camionetaId: true } }, items: { select: { id: true } } },
    });
    if (!ot || !ot.externo) {
      return void res.status(404).json({ error: "Reparación externa no encontrada" });
    }
    const [categoria, hijos] = await Promise.all([
      prisma.categoriaDiagnostico.findUnique({ where: { id: categoriaId } }),
      prisma.categoriaDiagnostico.count({ where: { padreId: categoriaId, activo: true } }),
    ]);
    if (!categoria || !categoria.activo) {
      return void res.status(400).json({ error: "Concepto inválido" });
    }
    if (hijos > 0) {
      return void res.status(400).json({ error: "Completá los 3 niveles del concepto" });
    }
    const cats = await prisma.categoriaDiagnostico.findMany({
      select: { id: true, nombre: true, padreId: true, nivel: true },
    });
    const diag = diagnosticoPathFromId(cats, categoriaId);
    const camionetaId = ot.solicitud.camionetaId;
    const importe = importeParsed.value;

    const updated = await prisma.$transaction(async (tx) => {
      await tx.ordenTrabajo.update({
        where: { id: ot.id },
        data: {
          kmAlMomento: km,
          cerradaAt: fecha,
          valorFinal: importe > 0 ? importe : null,
        },
      });
      await tx.solicitudTaller.update({
        where: { id: ot.solicitudTallerId },
        data: { falla: diag.path ?? categoria.nombre, detalle: comentario },
      });
      const itemId = ot.items[0]?.id;
      if (itemId) {
        await tx.otItem.update({
          where: { id: itemId },
          data: {
            descripcion: comentario,
            fecha,
            categoriaDiagnosticoId: categoriaId,
            importe,
          },
        });
      }
      await tx.registroMantenimiento.deleteMany({ where: { otId: ot.id } });
      await syncMantenimientoDesdeOt(tx, {
        camionetaId,
        otId: ot.id,
        numeroOT: ot.numeroOT,
        tallerNombre: "Taller externo",
        kmActual: km,
        itemCategoriaIds: [categoriaId],
        fecha,
      });
      const camioneta = await tx.camioneta.findUnique({
        where: { id: camionetaId },
        select: { km: true },
      });
      if (camioneta && km > camioneta.km) {
        await applyKmUpdate(tx, {
          camionetaId,
          existingKm: camioneta.km,
          nextKm: km,
          userId: req.user!.id,
          allowDecrease: false,
        });
        await tx.camioneta.update({
          where: { id: camionetaId },
          data: { km, kmActualizadoAt: new Date() },
        });
      }
      return tx.ordenTrabajo.findUniqueOrThrow({
        where: { id: ot.id },
        include: includeOtExterna,
      });
    });

    res.json(serializeOtExterna(updated, cats));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al editar la reparación externa" });
  }
});

router.delete("/externos/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const ot = await prisma.ordenTrabajo.findUnique({ where: { id: req.params.id } });
    if (!ot || !ot.externo) {
      return void res.status(404).json({ error: "Reparación externa no encontrada" });
    }
    await prisma.$transaction(async (tx) => {
      await tx.registroMantenimiento.deleteMany({ where: { otId: ot.id } });
      await tx.otComentario.deleteMany({ where: { otId: ot.id } });
      await tx.otAuditoria.deleteMany({ where: { otId: ot.id } });
      await tx.ordenTrabajoDiagnostico.deleteMany({ where: { otId: ot.id } });
      await tx.otItem.deleteMany({ where: { otId: ot.id } });
      await tx.ordenTrabajo.delete({ where: { id: ot.id } });
      await tx.solicitudTaller.delete({ where: { id: ot.solicitudTallerId } });
    });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al borrar la reparación externa" });
  }
});

/** Elimina una OT interna (carga errónea). Borra también movimientos de cuenta corriente. */
router.delete("/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para eliminar OT" });
      return;
    }
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
    });
    if (!ot || ot.externo) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    await prisma.$transaction(async (tx) => {
      await tx.tallerMovimiento.deleteMany({ where: { otId: ot.id } });
      await tx.avisoInterno.deleteMany({ where: { otId: ot.id } });
      await tx.registroMantenimiento.deleteMany({ where: { otId: ot.id } });
      await tx.otComentario.deleteMany({ where: { otId: ot.id } });
      await tx.otAuditoria.deleteMany({ where: { otId: ot.id } });
      await tx.ordenTrabajoDiagnostico.deleteMany({ where: { otId: ot.id } });
      await tx.otFactura.deleteMany({ where: { otId: ot.id } });
      await tx.otItem.deleteMany({ where: { otId: ot.id } });
      // Romper FK presupuestoElegido antes de borrar presupuestos.
      await tx.ordenTrabajo.update({
        where: { id: ot.id },
        data: { presupuestoElegidoId: null },
      });
      await tx.presupuestoOt.deleteMany({ where: { otId: ot.id } });
      await tx.ordenTrabajo.delete({ where: { id: ot.id } });
      await tx.solicitudTaller.delete({ where: { id: ot.solicitudTallerId } });
    });
    res.json({ ok: true, numeroOT: ot.numeroOT });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al eliminar la OT" });
  }
});

router.get("/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    const item = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!item) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    const scope = await choferScope(req.user!.id);
    const vOpts = await viewerOpts(req.user!.id, req);
    const me = await prisma.usuario.findUnique({
      where: { id: req.user!.id },
      select: { rol: true, empresaId: true },
    });
    const cam = item.solicitud.camioneta as {
      empresaId?: string | null;
      asignaciones?: Array<{ empresaId: string }>;
    };
    if (scope) {
      if (vOpts.esDuenoEmpresa) {
        const empresas = await empresaIdsDeDueno(req.user!.id);
        if (!camionetaDeEmpresas(cam, empresas)) {
          res.status(403).json({
            error: "Solo podés ver solicitudes de unidades de tu empresa",
          });
          return;
        }
      } else if (!choferOwnsOt(item, scope)) {
        res.status(403).json({ error: "Solo podés ver tus propias solicitudes" });
        return;
      }
    } else if (me?.rol === "EMPRESA") {
      const empresas = me.empresaId ? [me.empresaId] : [];
      if (!camionetaDeEmpresas(cam, empresas)) {
        res.status(403).json({
          error: "Solo podés ver solicitudes de unidades de tu empresa",
        });
        return;
      }
    }
    res.json(sanitizeOtForViewer(item, req.user!.rol as Role, vOpts));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al obtener OT" });
  }
});

router.post("/", authenticate, async (req: AuthedRequest, res) => {
  try {
    const rol = req.user!.rol;
    if (!canCreateSolicitud(rol)) {
      res.status(403).json({ error: "Sin permiso para crear solicitudes" });
      return;
    }
    const bloqueo = await solicitanteInhabilitado(req.user!.id, rol);
    if (bloqueo) {
      res.status(403).json({ error: bloqueo });
      return;
    }

    const camionetaId = String(req.body?.camionetaId ?? "");
    // Chofer: texto libre del problema. Ops pueden seguir usando catálogo FALLAS_COMUNES.
    const falla = String(req.body?.falla ?? req.body?.detalle ?? "").trim();
    let detalle = String(req.body?.detalle ?? "").trim();
    const solicitanteRaw = String(req.body?.solicitante ?? "CHOFER").toUpperCase();
    const habilitadaCircular =
      req.body?.habilitadaCircular !== undefined
        ? Boolean(req.body.habilitadaCircular)
        : req.body?.inhabilitado !== undefined
          ? !Boolean(req.body.inhabilitado)
          : true;
    let choferId = req.body?.choferId ? String(req.body.choferId) : null;

    if (!camionetaId || !falla) {
      res.status(400).json({
        error:
          rol === "CHOFER"
            ? "Patente y descripción del problema son obligatorios"
            : "camionetaId y falla son obligatorios",
      });
      return;
    }
    if (rol !== "CHOFER" && falla === "Otros" && !detalle) {
      res.status(400).json({ error: "Con falla «Otros» el detalle es obligatorio" });
      return;
    }
    if (!detalle) detalle = falla;
    if (!(solicitanteRaw in SolicitanteTaller)) {
      res.status(400).json({ error: "solicitante inválido" });
      return;
    }

    const kmRaw = Number(req.body?.km ?? req.body?.kmAlMomento);
    if (!Number.isFinite(kmRaw) || kmRaw < 0) {
      res.status(400).json({
        error: "El kilometraje de la patente es obligatorio",
      });
      return;
    }
    const kmReportado = Math.floor(kmRaw);

    if (
      habilitadaCircular &&
      req.body?.urgente === undefined &&
      req.body?.esUrgente === undefined
    ) {
      res.status(400).json({
        error: "Si la unidad puede circular, indicá si la reparación es urgente",
      });
      return;
    }
    const urgente =
      !habilitadaCircular || Boolean(req.body?.urgente ?? req.body?.esUrgente);

    const camioneta = await prisma.camioneta.findUnique({
      where: { id: camionetaId },
      include: {
        empresa: { select: { id: true, verTaller: true, nombre: true } },
        asignaciones: {
          where: { periodoHasta: null },
          take: 1,
          include: { chofer: true, empresa: true },
        },
      },
    });
    if (!camioneta) {
      res.status(404).json({ error: "Camioneta no encontrada" });
      return;
    }
    // Empresa/chofer: si el módulo Taller está destildado, no pueden cargar OT.
    if (
      (rol === "CHOFER" || rol === "EMPRESA") &&
      camioneta.empresa &&
      !camioneta.empresa.verTaller
    ) {
      res.status(403).json({
        error:
          "Tu empresa no tiene habilitado el módulo Taller: no podés cargar órdenes de trabajo",
      });
      return;
    }
    const puedeCorregirKm = canAdminCorregir(rol);
    if (kmReportado < camioneta.km && !puedeCorregirKm) {
      res.status(400).json({
        error: `El kilometraje no puede ser menor al actual (${camioneta.km} km)`,
      });
      return;
    }

    const me = await prisma.usuario.findUnique({ where: { id: req.user!.id } });
    if (rol === "CHOFER") {
      if (!me?.choferId) {
        res.status(400).json({ error: "Tu usuario no está vinculado a un chofer" });
        return;
      }
      choferId = me.choferId;
      const ok = await choferPuedeEditarCamioneta(
        me.id,
        camionetaId,
        contextoAccesoFromReq(req)
      );
      if (!ok) {
        res.status(403).json({
          error: "Solo podés solicitar taller para unidades de tu empresa",
        });
        return;
      }
    } else if (rol === "EMPRESA") {
      if (!me?.empresaId || !camionetaDeEmpresas(camioneta, [me.empresaId])) {
        res.status(403).json({
          error: "Solo podés solicitar taller para unidades de tu flota",
        });
        return;
      }
      choferId = camioneta.asignaciones[0]?.choferId ?? null;
    } else {
      // Ops: la OT es por unidad, no exige vínculo con chofer.
      choferId = req.body?.choferId ? String(req.body.choferId) : null;
    }

    const solicitante =
      rol === "CHOFER"
        ? SolicitanteTaller.CHOFER
        : (solicitanteRaw as SolicitanteTaller);

    const numeroOT = await nextNumeroOT();

    const ot = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const solicitud = await tx.solicitudTaller.create({
        data: {
          camionetaId,
          choferId,
          solicitante,
          falla,
          detalle,
          habilitadaCircular,
          inhabilitado: !habilitadaCircular,
          createdById: req.user!.id,
        },
      });

      // Si la unidad no puede circular, se saca de servicio de inmediato
      // (además del pasaje a EN_TALLER que ocurre al avanzar 0→1).
      if (!habilitadaCircular) {
        await tx.camioneta.update({
          where: { id: camionetaId },
          data: { estado: EstadoCamioneta.EN_TALLER },
        });
      }

      if (kmReportado !== camioneta.km) {
        const applied = await applyKmUpdate(tx, {
          camionetaId,
          existingKm: camioneta.km,
          nextKm: kmReportado,
          userId: req.user!.id,
          allowDecrease: puedeCorregirKm,
          motivo:
            kmReportado < camioneta.km
              ? "Corrección al cargar solicitud de taller"
              : null,
        });
        if (!applied.ok) {
          throw Object.assign(new Error(applied.error), {
            status: applied.status,
          });
        }
        await tx.camioneta.update({
          where: { id: camionetaId },
          data: { km: kmReportado, kmActualizadoAt: new Date() },
        });
      }

      return tx.ordenTrabajo.create({
        data: {
          solicitudTallerId: solicitud.id,
          numeroOT,
          urgente,
          kmAlMomento: kmReportado,
          sugerenciaChofer: req.body?.sugerenciaChofer
            ? String(req.body.sugerenciaChofer).trim() || null
            : null,
          // Fecha del siniestro: la que se cargó en la solicitud, o hoy.
          fechaSiniestro: parseDateOnly(req.body?.fechaSiniestro) ?? parseDateOnly(new Date().toISOString().slice(0, 10)),
          // Tras crear, la solicitud (paso 0) quedó cargada → arranca en presupuesto.
          currentStep: 1,
          maxStepReached: 1,
        },
        include: includeOTFor(req.user!.id),
      });
    });

    // Aviso automático a Pablo y Silvina al crear (reemplaza el paso manual de notif).
    const patente = ot.solicitud.camioneta.patente;
    const fuera = !habilitadaCircular;
    const titulo = fuera
      ? `OT ${ot.numeroOT}: unidad fuera de circulación`
      : `Nueva OT ${ot.numeroOT}`;
    const mensaje = fuera
      ? `Unidad ${patente} no puede circular — ${falla}. Camino urgente (rendición 24hs).`
      : urgente
        ? `Solicitud urgente: ${patente} — ${falla}. Puede circular. Facu asigna taller.`
        : `Solicitud nueva: ${patente} — ${falla}. Puede circular. Facu asigna taller.`;
    await prisma.avisoInterno.createMany({
      data: NOTIF_OPS_ROLES.map((rolDestino) => ({
        rolDestino,
        titulo,
        mensaje,
        otId: ot.id,
      })),
    });
    const ops = await prisma.usuario.findMany({
      where: { rol: { in: NOTIF_OPS_ROLES }, estado: "ACTIVO" },
    });
    for (const to of otNotifyEmails(ops.map((u) => u.email))) {
      await sendOtMail({
        to,
        subject: `[Vettore] ${titulo}`,
        text: `${mensaje}\nOT: ${ot.numeroOT}.\nRevisá la app.`,
      });
    }

    if (fuera) {
      await registrarPedidoBaja(ot.id, camionetaId, choferId, patente, falla, ot.numeroOT);
    }

    // Notificar a la empresa de transporte / dueño de flota (reunión 05/8)
    const asignacionActiva = camioneta.asignaciones[0] ?? null;
    if (asignacionActiva) {
      let duenoChoferIds: string[] = [];
      if (asignacionActiva.chofer.esDuenoFlota) {
        duenoChoferIds = [asignacionActiva.chofer.id];
      } else {
        const duenosEmpresa = await prisma.chofer.findMany({
          where: {
            esDuenoFlota: true,
            asignaciones: {
              some: { empresaId: asignacionActiva.empresaId, periodoHasta: null },
            },
          },
          select: { id: true },
        });
        duenoChoferIds = duenosEmpresa.map((c) => c.id);
      }

      if (duenoChoferIds.length > 0) {
        const duenoUsuarios = await prisma.usuario.findMany({
          where: { choferId: { in: duenoChoferIds }, estado: "ACTIVO" },
        });
        const circulacionMsg = !habilitadaCircular
          ? `Unidad ${patente} fuera de circulación por ingreso a taller.`
          : `Unidad ${patente} ingresó a taller (sigue habilitada para circular).`;
        for (const u of duenoUsuarios) {
          await prisma.avisoInterno.create({
            data: {
              usuarioId: u.id,
              titulo: `OT ${ot.numeroOT}: unidad a taller`,
              mensaje: `${circulacionMsg} Falla: ${falla}.`,
              otId: ot.id,
            },
          });
          await sendOtMail({
            to: u.email,
            subject: `[Vettore] ${ot.numeroOT} — unidad a taller`,
            text: `${circulacionMsg}\nFalla: ${falla}\nOT: ${ot.numeroOT}.`,
          });
        }
      }
    }

    if (rol !== "CHOFER") {
      await avisarChoferReparacion({
        choferId,
        otId: ot.id,
        titulo: `OT ${ot.numeroOT}: reparación en tu unidad`,
        mensaje: fuera
          ? `Se registró una reparación para ${patente} (${falla}). La unidad no puede circular.`
          : `Se registró una reparación para ${patente} (${falla}). La unidad puede circular.`,
      });
    }

    res.status(201).json(sanitizeOtForViewer(ot, rol));
  } catch (err: unknown) {
    const status =
      typeof err === "object" &&
      err &&
      "status" in err &&
      typeof (err as { status: unknown }).status === "number"
        ? (err as { status: number }).status
        : null;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({
        error: err instanceof Error ? err.message : "Error al crear solicitud",
      });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Error al crear solicitud" });
  }
});

/**
 * Editar la falla de una OT (texto que cargó el chofer/empresa). Solo Vettore.
 * OT normales: falla y detalle son el mismo texto → se actualizan los dos.
 * Taller externo: falla guarda el concepto → solo se edita el detalle (comentario).
 */
router.patch("/:id/falla", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Solo Vettore puede editar la falla" });
      return;
    }
    const texto = String(req.body?.falla ?? "").trim();
    if (!texto) {
      res.status(400).json({ error: "La falla no puede quedar vacía" });
      return;
    }
    if (texto.length > 2000) {
      res.status(400).json({ error: "La falla es demasiado larga (máx. 2000 caracteres)" });
      return;
    }
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      select: { externo: true, solicitudTallerId: true },
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    await prisma.solicitudTaller.update({
      where: { id: ot.solicitudTallerId },
      data: ot.externo ? { detalle: texto } : { falla: texto, detalle: texto },
    });
    res.json({ ok: true, falla: texto });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo guardar la falla" });
  }
});

/** Km de la OT: Vettore lo puede corregir aunque la OT esté cerrada (como la falla). */
router.patch("/:id/km", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Solo Vettore puede editar el km" });
      return;
    }
    const raw = String(req.body?.km ?? "").replace(/[.\s]/g, "").trim();
    const km = raw === "" ? null : Number(raw);
    if (km !== null && (!Number.isInteger(km) || km < 0 || km > 3_000_000)) {
      res.status(400).json({ error: "Km inválido (número entero entre 0 y 3.000.000)" });
      return;
    }
    const ot = await prisma.ordenTrabajo.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    await prisma.$transaction([
      prisma.ordenTrabajo.update({ where: { id: ot.id }, data: { kmAlMomento: km } }),
      // El historial de mantenimiento generado por esta OT toma el km corregido.
      prisma.registroMantenimiento.updateMany({ where: { otId: ot.id }, data: { km } }),
    ]);
    res.json({ ok: true, km });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo guardar el km" });
  }
});

router.patch("/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }

    const scope = await choferScope(req.user!.id);
    const empresaModo =
      scope &&
      contextoAccesoFromReq(req) === "EMPRESA" &&
      (await empresaIdsDeDueno(req.user!.id)).length > 0;
    if (scope && !empresaModo) {
      res.status(403).json({ error: "Sin permiso para editar esta OT" });
      return;
    }

    const rol = req.user!.rol;
    const overrideComentario = parseOverrideComentario(req.body);
    const data: Record<string, unknown> = {};

    // Facu/Silvina (ops): asigna taller; solo ops puede inhabilitar (paso 1 o 2 unificados)
    if (
      req.body?.tallerProveedorId !== undefined ||
      req.body?.inhabilitar !== undefined
    ) {
      if (!isAsignacionOPresupuestoStep(ot.currentStep)) {
        res.status(400).json({ error: "La asignación de taller es en esa etapa" });
        return;
      }
      const quiereInhabilitar =
        req.body?.inhabilitar === true || req.body?.inhabilitar === "true";
      if (quiereInhabilitar && !isInternalOpsRole(rol)) {
        res.status(403).json({
          error: "Solo Vettore puede inhabilitar la unidad",
        });
        return;
      }
      const gate = await gateOrOverride({
        rol,
        allowed: canEditTalleres(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Asignar taller / inhabilitar unidad",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }
      if (req.body?.tallerProveedorId) {
        const tp = await prisma.tallerProveedor.findFirst({
          where: { id: String(req.body.tallerProveedorId), activo: true },
        });
        if (!tp) {
          res.status(400).json({ error: "Taller inválido" });
          return;
        }
        data.tallerProveedorId = tp.id;
        data.tallerAsignado = tp.razonSocial;
      }
      if (quiereInhabilitar) {
        await prisma.solicitudTaller.update({
          where: { id: ot.solicitudTallerId },
          data: { habilitadaCircular: false, inhabilitado: true },
        });
        await prisma.camioneta.update({
          where: { id: ot.solicitud.camionetaId },
          data: { estado: EstadoCamioneta.EN_TALLER },
        });
        if (!ot.pedidoNotificacionId) {
          await registrarPedidoBaja(
            ot.id,
            ot.solicitud.camionetaId,
            ot.solicitud.choferId,
            ot.solicitud.camioneta.patente,
            ot.solicitud.falla,
            ot.numeroOT
          );
        }
        await prisma.avisoInterno.createMany({
          data: NOTIF_OPS_ROLES.map((rolDestino) => ({
            rolDestino,
            titulo: `OT ${ot.numeroOT}: unidad fuera de circulación`,
            mensaje: `Se inhabilitó ${ot.solicitud.camioneta.patente}.`,
            otId: ot.id,
          })),
        });
      }
    }

    // Silvina puede ajustar montos autorizados en presupuesto/factura
    if (req.body?.montoAutorizado !== undefined) {
      if (!isGastoStep(ot.currentStep)) {
        res.status(400).json({ error: "El monto se edita en presupuesto o factura" });
        return;
      }
      const gate = await gateOrOverride({
        rol,
        allowed: canEditTalleres(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Ajustar monto autorizado",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }
      const monto = Number(req.body.montoAutorizado);
      if (!Number.isFinite(monto) || monto < 0) {
        res.status(400).json({ error: "Monto inválido" });
        return;
      }
      data.montoAutorizado = monto;
      data.valorAprobado = monto;
    }

    if (req.body?.fechaSiniestro !== undefined) {
      const d = parseDateOnly(req.body.fechaSiniestro);
      if (!d) {
        res.status(400).json({ error: "Fecha del siniestro inválida" });
        return;
      }
      if (!canEditTalleres(rol)) {
        res.status(403).json({ error: "Sin permiso para cambiar la fecha del siniestro" });
        return;
      }
      data.fechaSiniestro = d;
    }

    if (req.body?.plazoEntrega !== undefined) {
      const d = new Date(String(req.body.plazoEntrega));
      if (Number.isNaN(d.getTime())) {
        res.status(400).json({ error: "Plazo inválido" });
        return;
      }
      data.plazoEntrega = d;
    }

    if (req.body?.incrementoJustificacion !== undefined) {
      if (!isFacturaStep(ot.currentStep) && !isIncrementoStep(ot.currentStep)) {
        res.status(400).json({ error: "La justificación del incremento va con la factura" });
        return;
      }
      const gate = await gateOrOverride({
        rol,
        allowed: canEditTalleres(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Justificar incremento de taller",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }
      data.incrementoJustificacion = String(req.body.incrementoJustificacion).trim();
    }

    if (req.body?.incrementoAprobado === true || req.body?.incrementoAprobado === "true") {
      if (!isIncrementoStep(ot.currentStep)) {
        res.status(400).json({ error: "El incremento se confirma en esa etapa" });
        return;
      }
      const gate = await gateOrOverride({
        rol,
        allowed: isInternalOpsRole(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Aprobar incremento",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }
      data.incrementoAprobadoAt = new Date();
    }

    if (req.body?.trabajoDescripcion !== undefined) {
      data.trabajoDescripcion = String(req.body.trabajoDescripcion).trim();
    }

    const updated = await prisma.ordenTrabajo.update({
      where: { id: ot.id },
      data,
      include: includeOTFor(req.user!.id),
    });

    if (data.tallerAsignado || data.tallerProveedorId) {
      const patente = ot.solicitud.camioneta.patente;
      const taller = String(updated.tallerAsignado || "taller asignado");
      await avisarChoferReparacion({
        choferId: ot.solicitud.choferId,
        otId: ot.id,
        titulo: `OT ${ot.numeroOT}: taller asignado`,
        mensaje: `Tu unidad ${patente} fue derivada a ${taller}. Seguimos el estado en la app.`,
      });
    }

    res.json(sanitizeOtForViewer(updated, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al actualizar OT" });
  }
});

/** Silvina (u ops con override): presupuestos PDF, sin límite de cantidad. */
router.post(
  "/:id/presupuestos",
  authenticate,
  (req, res, next) => {
    uploadPresupuesto.single("archivo")(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err.message || "Error de archivo" });
        return;
      }
      next();
    });
  },
  async (req: AuthedRequest, res) => {
    try {
      const ot = await prisma.ordenTrabajo.findUnique({
        where: { id: req.params.id },
        include: { presupuestos: true },
      });
      if (!ot || !isAsignacionOPresupuestoStep(ot.currentStep)) {
        res.status(400).json({ error: "Los presupuestos se cargan en la etapa de presupuesto" });
        return;
      }

      const rol = req.user!.rol;
      const overrideComentario = parseOverrideComentario(req.body);
      const gate = await gateOrOverride({
        rol,
        allowed: canEditTalleres(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Cargar presupuesto",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }

      const tallerProveedorId = req.body?.tallerProveedorId
        ? String(req.body.tallerProveedorId)
        : "";
      let taller = String(req.body?.taller ?? "").trim();
      if (tallerProveedorId) {
        const tp = await prisma.tallerProveedor.findFirst({
          where: { id: tallerProveedorId, activo: true },
        });
        if (!tp) {
          res.status(400).json({ error: "Taller inválido" });
          return;
        }
        taller = tp.razonSocial;
      }
      const monto = Number(req.body?.monto);
      const descripcion = String(req.body?.descripcion ?? "").trim();
      if (!taller) {
        res.status(400).json({ error: "Taller obligatorio" });
        return;
      }
      if (!Number.isFinite(monto) || monto <= 0) {
        res.status(400).json({ error: "Monto inválido" });
        return;
      }

      await prisma.presupuestoOt.create({
        data: {
          otId: ot.id,
          taller,
          monto,
          descripcion: descripcion || null,
          archivo: req.file ? req.file.filename : null,
        },
      });
      if (descripcion) {
        await prisma.otItem.create({
          data: {
            otId: ot.id,
            tipo: "PRESUPUESTO" as TipoOtItem,
            tallerProveedorId: tallerProveedorId || null,
            tallerNombre: taller,
            descripcion,
            importe: monto,
            observacion: String(req.body?.observacion ?? "").trim() || null,
            archivo: req.file ? req.file.filename : null,
          },
        });
      }

      const updated = await prisma.ordenTrabajo.findUnique({
        where: { id: ot.id },
        include: includeOTFor(req.user!.id),
      });
      res.json(sanitizeOtForViewer(updated!, req.user!.rol as Role));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al adjuntar presupuesto" });
    }
  }
);

router.delete(
  "/:id/presupuestos/:presupuestoId",
  authenticate,
  async (req: AuthedRequest, res) => {
    try {
      const ot = await prisma.ordenTrabajo.findUnique({
        where: { id: req.params.id },
      });
      if (!ot || !isAsignacionOPresupuestoStep(ot.currentStep)) {
        res.status(400).json({ error: "Solo en etapa de presupuesto" });
        return;
      }

      const rol = req.user!.rol;
      const overrideComentario = parseOverrideComentario(req.body);
      const gate = await gateOrOverride({
        rol,
        allowed: canEditTalleres(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Eliminar presupuesto",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }

      if (ot.presupuestoElegidoId === req.params.presupuestoId) {
        await prisma.ordenTrabajo.update({
          where: { id: ot.id },
          data: { presupuestoElegidoId: null },
        });
      }
      await prisma.presupuestoOt.delete({
        where: { id: req.params.presupuestoId },
      });
      const updated = await prisma.ordenTrabajo.findUnique({
        where: { id: ot.id },
        include: includeOTFor(req.user!.id),
      });
      res.json(sanitizeOtForViewer(updated!, req.user!.rol as Role));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al eliminar presupuesto" });
    }
  }
);

/** Marca la OT como "sin presupuesto" (con motivo) para poder avanzar sin PDF. */
router.post("/:id/sin-presupuesto", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    if (!isAsignacionOPresupuestoStep(ot.currentStep)) {
      res.status(400).json({ error: "Solo aplica en etapa de presupuesto" });
      return;
    }
    if (ot.cerradaAt) {
      res.status(400).json({ error: "La OT ya está cerrada" });
      return;
    }

    const rol = req.user!.rol;
    const overrideComentario = parseOverrideComentario(req.body);
    const gate = await gateOrOverride({
      rol,
      allowed: canEditTalleres(rol),
      userId: req.user!.id,
      otId: ot.id,
      accion: "Marcar sin presupuesto",
      overrideComentario,
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }

    const sinPresupuesto = Boolean(req.body?.sinPresupuesto);
    const motivo = String(req.body?.sinPresupuestoMotivo ?? "").trim();

    const updated = await prisma.ordenTrabajo.update({
      where: { id: ot.id },
      data: {
        sinPresupuesto,
        sinPresupuestoMotivo: sinPresupuesto ? motivo || null : null,
      },
      include: includeOTFor(req.user!.id),
    });
    res.json(sanitizeOtForViewer(updated, req.user!.rol as Role));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al marcar sin presupuesto" });
  }
});

/** Factura PDF: etapa de facturación (4) o cierre (6). */
router.post(
  "/:id/factura",
  authenticate,
  (req, res, next) => {
    uploadFactura.single("archivo")(req, res, (err) => {
      if (err) {
        res.status(400).json({
          error:
            err.message?.includes("PDF") || err.message?.includes("pdf")
              ? "Las facturas solo se aceptan en PDF"
              : err.message || "Error de archivo",
        });
        return;
      }
      next();
    });
  },
  async (req: AuthedRequest, res) => {
    try {
      const ot = await prisma.ordenTrabajo.findUnique({
        where: { id: req.params.id },
      });
      if (!ot || (!isFacturaStep(ot.currentStep) && !isCierreStep(ot.currentStep))) {
        res.status(400).json({ error: "La factura se carga en facturación o al cierre" });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: "Comprobante obligatorio (PDF o foto)" });
        return;
      }

      const rol = req.user!.rol;
      const overrideComentario = parseOverrideComentario(req.body);
      const gate = await gateOrOverride({
        rol,
        allowed: canEditTalleres(rol),
        userId: req.user!.id,
        otId: ot.id,
        accion: "Cargar factura",
        overrideComentario,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error });
        return;
      }

      const tallerProveedorId = req.body?.tallerProveedorId
        ? String(req.body.tallerProveedorId)
        : ot.tallerProveedorId;
      let tallerNombre = String(req.body?.taller ?? ot.tallerAsignado ?? "").trim();
      if (tallerProveedorId) {
        const tp = await prisma.tallerProveedor.findUnique({
          where: { id: tallerProveedorId },
        });
        if (tp) tallerNombre = tp.razonSocial;
      }

      await prisma.otFactura.create({
        data: {
          otId: ot.id,
          tallerProveedorId: tallerProveedorId || null,
          tallerNombre,
          archivo: req.file.filename,
          nombreOriginal: req.file.originalname,
          mimeType: req.file.mimetype,
          monto: req.body?.monto ? Number(req.body.monto) : null,
        },
      });

      const trabajoDescripcion = String(
        req.body?.trabajoDescripcion ?? ot.trabajoDescripcion ?? ""
      ).trim();

      const updated = await prisma.ordenTrabajo.update({
        where: { id: ot.id },
        data: {
          facturaPDF: req.file.filename,
          trabajoDescripcion: trabajoDescripcion || ot.trabajoDescripcion,
        },
        include: includeOTFor(req.user!.id),
      });
      res.json(sanitizeOtForViewer(updated, rol));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al adjuntar factura" });
    }
  }
);

router.post("/:id/avanzar", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }

    const scope = await choferScope(req.user!.id);
    const vOpts = await viewerOpts(req.user!.id, req);
    // Chofer regular no avanza; dueño flota (EMPRESA) sí puede en aprobación empresa.
    if (scope && !vOpts.esDuenoEmpresa) {
      res.status(403).json({ error: "El chofer no avanza etapas de la OT" });
      return;
    }

    if (ot.currentStep >= OT_STEPS.length - 1) {
      res.status(400).json({ error: "Usá «Cerrar OT» en la última etapa" });
      return;
    }
    if (ot.cerradaAt) {
      res.status(400).json({ error: "La OT ya está cerrada" });
      return;
    }

    const rol = req.user!.rol;
    const overrideComentario = parseOverrideComentario(req.body);
    const gate = await gateOrOverride({
      rol,
      allowed: canAdvanceFromStep(rol, ot.currentStep),
      userId: req.user!.id,
      otId: ot.id,
      accion: `Avanzar etapa "${OT_STEPS[ot.currentStep].label}"`,
      overrideComentario,
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }

    const extra: Record<string, unknown> = {};
    let nextStep = ot.currentStep + 1;

    if (ot.currentStep === 0) {
      nextStep = 1;
    }

    // 1 Presupuesto → 2 Selección si hay ítems; si no hay ítems → 3 Ajuste (salta selección).
    if (isAsignacionOPresupuestoStep(ot.currentStep)) {
      const tot = otTotales(ot);
      const hayItems =
        (ot.items ?? []).some((i) => i.tipo === "PRESUPUESTO") ||
        tot.presupuestoTodos > 0;
      extra.sinPresupuesto = !hayItems;
      extra.presupuestoMonto = tot.presupuestoTodos > 0 ? tot.presupuestoTodos : null;
      if (!hayItems) {
        extra.valorAprobado = null;
        extra.montoAutorizado = null;
        nextStep = 3; // ajuste directo: cargar / editar importes
      } else {
        nextStep = 2; // selección de aprobados
      }
    }

    // 2 Selección → 3 Ajuste. Congela "presupuesto original" = suma de tildados.
    if (isSeleccionStep(ot.currentStep)) {
      const seleccionados = (ot.items ?? []).filter(
        (i) => i.tipo === "PRESUPUESTO" && i.aprobado
      );
      const totalSel = seleccionados.reduce((a, i) => {
        const v = i.importeOriginal ?? i.importe;
        return a + (Number.isFinite(v) ? v : 0);
      }, 0);
      if (seleccionados.length > 0) {
        await prisma.otItem.updateMany({
          where: {
            otId: ot.id,
            tipo: "PRESUPUESTO",
            id: { in: seleccionados.map((i) => i.id) },
          },
          data: { aprobado: true },
        });
        await prisma.otItem.updateMany({
          where: {
            otId: ot.id,
            tipo: "PRESUPUESTO",
            id: { notIn: seleccionados.map((i) => i.id) },
          },
          data: { aprobado: false },
        });
      }
      extra.valorAprobado = totalSel > 0 ? totalSel : null;
      extra.montoAutorizado = totalSel > 0 ? totalSel : null;
      extra.sinPresupuesto = false;
      nextStep = 3;
    }

    // 3 Ajuste → 4 Comparación/cierre.
    if (isAjusteStep(ot.currentStep)) {
      const errConcepto = errorConceptosObligatorios(ot);
      if (errConcepto) {
        res.status(400).json({ error: errConcepto });
        return;
      }
      const tot = otTotales(ot);
      if (ot.sinPresupuesto) {
        // Gasto cargado (factura/rendición); sin comparar contra presupuesto 0.
        extra.valorFinal = tot.facturado > 0 ? tot.facturado : ot.valorFinal || null;
        extra.valorAprobado = null;
        extra.montoAutorizado = null;
      } else {
        const editado = tot.presupuesto;
        extra.valorFinal = editado > 0 ? editado : ot.valorFinal || null;
      }
      if (req.body?.incrementoJustificacion) {
        extra.incrementoJustificacion = String(req.body.incrementoJustificacion).trim();
      }
      extra.incrementoAprobadoAt = ot.incrementoAprobadoAt ?? new Date();
      nextStep = 4;
    }

    const updated = await prisma.ordenTrabajo.update({
      where: { id: ot.id },
      data: {
        currentStep: nextStep,
        maxStepReached: Math.max(ot.maxStepReached ?? 0, nextStep),
        ...extra,
      },
      include: includeOTFor(req.user!.id),
    });
    res.json(sanitizeOtForViewer(updated, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al avanzar etapa" });
  }
});

/** Cierra OT y notifica a Silvina + Carla */
router.post("/:id/cerrar", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    if (!isCierreStep(ot.currentStep)) {
      res.status(400).json({ error: "La OT debe estar en etapa de cierre" });
      return;
    }
    if (ot.cerradaAt) {
      res.status(400).json({ error: "La OT ya está cerrada" });
      return;
    }

    const rol = req.user!.rol;
    const overrideComentario = parseOverrideComentario(req.body);
    const gate = await gateOrOverride({
      rol,
      allowed: canCerrarOt(rol),
      userId: req.user!.id,
      otId: ot.id,
      accion: "Cerrar OT",
      overrideComentario,
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }

    const errConcepto = errorConceptosObligatorios(ot);
    if (errConcepto) {
      res.status(400).json({ error: errConcepto });
      return;
    }

    // Toda OT se cierra con factura (con o sin presupuesto): facturas/rendiciones o el
    // presupuesto aprobado con su importe ajustado (lo que va a la cuenta corriente).
    const montoFactura = ot.items
      .filter(
        (i) =>
          i.tipo === "FACTURA" ||
          i.tipo === "RENDICION" ||
          (i.tipo === "PRESUPUESTO" && i.aprobado)
      )
      .reduce((s, i) => s + (Number(i.importe) || 0), 0);
    if (montoFactura <= 0) {
      res.status(400).json({
        error: "Para cerrar la OT cargá la factura (importe mayor a 0), con o sin presupuesto.",
      });
      return;
    }

    const tot = otTotales(ot);
    const patente = ot.solicitud.camioneta.patente;
    const titulo = `${ot.numeroOT}: proceder con el pago`;
    const mensaje = `Reparación de ${patente} lista. Taller: ${
      ot.tallerAsignado ?? "—"
    }. Valor: ${tot.facturado || tot.presupuesto || ot.valorFinal || ot.montoAutorizado || "—"}.`;

    const updated = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.avisoInterno.createMany({
        data: CIERRE_AVISO_ROLES.map((rolDestino) => ({
          rolDestino,
          titulo,
          mensaje,
          otId: ot.id,
        })),
      });

      await tx.camioneta.update({
        where: { id: ot.solicitud.camionetaId },
        data: { estado: EstadoCamioneta.OPERATIVA },
      });

      // CC por proveedor: FACTURA/RENDICION; si un proveedor no tiene factura,
      // se usa su PRESUPUESTO aprobado (incluye adicionales fuera de presupuesto).
      const porProveedor = new Map<
        string,
        { id: string | null; nombre: string; monto: number }
      >();
      const addCc = (
        it: (typeof ot.items)[number],
        monto: number
      ) => {
        if (monto <= 0) return;
        const key = it.tallerProveedorId || it.tallerNombre || "sin-proveedor";
        const prev = porProveedor.get(key);
        porProveedor.set(key, {
          id: it.tallerProveedorId,
          nombre: it.tallerNombre,
          monto: (prev?.monto ?? 0) + monto,
        });
      };
      const itemsFactura = ot.items.filter(
        (i) => i.tipo === "FACTURA" || i.tipo === "RENDICION"
      );
      for (const it of itemsFactura) addCc(it, it.importe);
      const proveedoresConFactura = new Set(
        itemsFactura
          .map((i) => i.tallerProveedorId || i.tallerNombre || "sin-proveedor")
          .filter(Boolean)
      );
      for (const it of ot.items) {
        if (it.tipo !== "PRESUPUESTO" || !it.aprobado) continue;
        const key = it.tallerProveedorId || it.tallerNombre || "sin-proveedor";
        if (proveedoresConFactura.has(key)) continue;
        addCc(it, it.importe);
      }
      if (porProveedor.size === 0 && ot.tallerProveedorId && tot.facturado > 0) {
        porProveedor.set(ot.tallerProveedorId, {
          id: ot.tallerProveedorId,
          nombre: ot.tallerAsignado ?? "",
          monto: tot.facturado,
        });
      }
      // CC: no regenerar lo pagado; un solo pendiente por proveedor (evita dups al reabrir/cerrar).
      await syncMovimientosCcAlCerrarOt(tx, ot.id, porProveedor.values());

      const catOt =
        ot.diagnosticos?.[0]?.categoriaId ??
        ot.items.find((i) => i.categoriaDiagnosticoId)?.categoriaDiagnosticoId ??
        null;
      await syncMantenimientoDesdeOt(tx, {
        camionetaId: ot.solicitud.camionetaId,
        otId: ot.id,
        numeroOT: ot.numeroOT,
        tallerNombre:
          ot.tallerAsignado ?? ot.tallerProveedor?.razonSocial ?? null,
        kmActual: ot.kmAlMomento ?? ot.solicitud.camioneta.km ?? null,
        itemCategoriaIds: catOt
          ? [catOt]
          : ot.items.map((i) => i.categoriaDiagnosticoId),
        fecha: ot.fechaSiniestro ?? new Date(),
      });

      const closed = await tx.ordenTrabajo.update({
        where: { id: ot.id },
        data: {
          cerradaAt: new Date(),
          valorFinal: tot.facturado || ot.valorFinal,
          valorAprobado: ot.valorAprobado ?? (totalOriginalAprobado(ot.items) || null),
        },
        include: includeOTFor(req.user!.id),
      });
      // Liquidaciones: OT cerrada → adelanto tipo Taller (1 cuota).
      try {
        await syncAdelantoTallerDesdeOt(tx, ot.id, req.user!.id);
      } catch (e) {
        console.error("sync adelanto taller desde OT:", e);
      }
      return closed;
    });

    // Mail a Silvina y Carla al cerrar la OT (reunión 05/8)
    const cierreUsuarios = await prisma.usuario.findMany({
      where: { rol: { in: CIERRE_AVISO_ROLES }, estado: "ACTIVO" },
    });
    for (const to of otNotifyEmails(cierreUsuarios.map((u) => u.email))) {
      await sendOtMail({
        to,
        subject: `[Vettore] ${ot.numeroOT} — pago listo para procesar`,
        text: mensaje,
      });
    }

    await avisarChoferReparacion({
      choferId: ot.solicitud.choferId,
      otId: ot.id,
      titulo: `OT ${ot.numeroOT}: reparación lista`,
      mensaje: `La unidad ${patente} ya puede circular. Taller: ${
        ot.tallerAsignado ?? "—"
      }.`,
    });

    res.json(sanitizeOtForViewer(updated, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al cerrar pago" });
  }
});

/** Silvina (u ops) puede reabrir una OT cerrada por error. */
router.post("/:id/reabrir", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    if (!ot.cerradaAt) {
      res.status(400).json({ error: "La OT no está cerrada" });
      return;
    }
    const pagos = await prisma.tallerMovimiento.count({
      where: { otId: ot.id, estado: "PAGADO" },
    });
    if (pagos > 0) {
      res.status(400).json({
        error:
          "La OT ya tiene pagos registrados: no se puede reabrir. Si el pago se cargó mal, revertilo primero en Cuenta corriente.",
      });
      return;
    }
    const scope = await choferScope(req.user!.id);
    if (scope) {
      res.status(403).json({ error: "Sin permiso para reabrir" });
      return;
    }
    const rol = req.user!.rol;
    const gate = await gateOrOverride({
      rol,
      allowed: canEditTalleres(rol),
      userId: req.user!.id,
      otId: ot.id,
      accion: "Reabrir OT",
      overrideComentario: parseOverrideComentario(req.body),
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.tallerMovimiento.deleteMany({
        where: { otId: ot.id, estado: "PENDIENTE" },
      });
      await tx.ordenTrabajo.update({
        where: { id: ot.id },
        data: {
          cerradaAt: null,
          currentStep: 3,
          maxStepReached: Math.max(ot.maxStepReached ?? 0, 4),
        },
      });
      await tx.otAuditoria.create({
        data: {
          otId: ot.id,
          userId: req.user!.id,
          accion: "reabrir",
          comentario: String(req.body?.motivo ?? "").trim() || "Reapertura",
        },
      });
    });

    const updated = await prisma.ordenTrabajo.findUnique({
      where: { id: ot.id },
      include: includeOTFor(req.user!.id),
    });
    res.json(sanitizeOtForViewer(updated!, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al reabrir OT" });
  }
});

/** Comentario libre: chofer, dueño flota u oficina. */
router.post("/:id/comentarios", authenticate, async (req: AuthedRequest, res) => {
  try {
    const texto = String(req.body?.texto ?? "").trim();
    if (!texto) {
      res.status(400).json({ error: "Escribí un comentario" });
      return;
    }
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    const scope = await choferScope(req.user!.id);
    const vOpts = await viewerOpts(req.user!.id, req);
    if (scope && !vOpts.esDuenoEmpresa && !choferOwnsOt(ot, scope)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    await prisma.otComentario.create({
      data: {
        otId: ot.id,
        userId: req.user!.id,
        texto,
      },
    });
    const updated = await prisma.ordenTrabajo.findUnique({
      where: { id: ot.id },
      include: includeOTFor(req.user!.id),
    });
    res.status(201).json(
      sanitizeOtForViewer(updated!, req.user!.rol as Role, vOpts)
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al guardar comentario" });
  }
});

router.post("/:id/retroceder", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    const scope = await choferScope(req.user!.id);
    const vOpts = await viewerOpts(req.user!.id, req);
    // Chofer regular no retrocede; dueño flota (EMPRESA) sí puede volver etapas.
    if (scope && !vOpts.esDuenoEmpresa) {
      res.status(403).json({ error: "El chofer no retrocede etapas de la OT" });
      return;
    }
    if (ot.currentStep === 0) {
      res.status(400).json({ error: "Ya está en la primera etapa" });
      return;
    }
    if (ot.cerradaAt) {
      res.status(400).json({ error: "OT cerrada: no se puede retroceder" });
      return;
    }
    if (isCierreStep(ot.currentStep)) {
      res.status(400).json({
        error: "En comparación y cierre no se puede volver atrás",
      });
      return;
    }

    const rol = req.user!.rol;
    const overrideComentario = parseOverrideComentario(req.body);
    const indicated =
      canAdvanceFromStep(rol, ot.currentStep) ||
      (isCierreStep(ot.currentStep) && canCerrarOt(rol)) ||
      vOpts.esDuenoEmpresa;
    if (!canRetreat(rol) && !vOpts.esDuenoEmpresa) {
      res.status(403).json({ error: "Sin permiso para retroceder" });
      return;
    }
    const gate = await gateOrOverride({
      rol,
      allowed: indicated,
      userId: req.user!.id,
      otId: ot.id,
      accion: `Retroceder desde "${OT_STEPS[ot.currentStep]?.label ?? ot.currentStep}"`,
      overrideComentario,
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }

    let prevStep = ot.currentStep - 1;
    // Sin presupuesto no usa selección: desde ajuste vuelve a presupuesto.
    if (ot.sinPresupuesto && isAjusteStep(ot.currentStep) && prevStep === 2) {
      prevStep = 1;
    }

    const updated = await prisma.ordenTrabajo.update({
      where: { id: ot.id },
      data: { currentStep: prevStep },
      include: includeOTFor(req.user!.id),
    });
    res.json(sanitizeOtForViewer(updated, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al retroceder" });
  }
});

/** Vettore: vuelve la OT a una etapa ya recorrida para editarla. */
router.post("/:id/ir-a-etapa", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({
      where: { id: req.params.id },
      include: includeOTFor(req.user!.id),
    });
    if (!ot) {
      res.status(404).json({ error: "OT no encontrada" });
      return;
    }
    if (await choferScope(req.user!.id)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    if (ot.cerradaAt) {
      res.status(400).json({ error: "OT cerrada: reabrila para editar etapas" });
      return;
    }
    const rol = req.user!.rol;
    if (!canEditTalleres(rol) && !canRetreat(rol)) {
      res.status(403).json({ error: "Sin permiso para editar etapas anteriores" });
      return;
    }

    let target = Number(req.body?.step);
    if (!Number.isInteger(target) || target < 0 || target > OT_STEPS.length - 1) {
      res.status(400).json({ error: "Etapa inválida" });
      return;
    }
    if (target > ot.currentStep) {
      res.status(400).json({ error: "No se puede saltar a una etapa futura" });
      return;
    }
    if (target === ot.currentStep) {
      res.json(sanitizeOtForViewer(ot, rol));
      return;
    }
    // Sin presupuesto: selección no existe; si piden 2, van a presupuesto.
    if (ot.sinPresupuesto && target === 2) {
      target = 1;
    }

    const gate = await gateOrOverride({
      rol,
      allowed: canEditTalleres(rol),
      userId: req.user!.id,
      otId: ot.id,
      accion: `Ir a etapa "${OT_STEPS[target]?.label ?? target}" (desde ${OT_STEPS[ot.currentStep]?.label ?? ot.currentStep})`,
      overrideComentario: parseOverrideComentario(req.body),
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }

    const updated = await prisma.ordenTrabajo.update({
      where: { id: ot.id },
      data: { currentStep: target },
      include: includeOTFor(req.user!.id),
    });
    res.json(sanitizeOtForViewer(updated, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al cambiar de etapa" });
  }
});

async function reloadOt(id: string, userId: string, rol: Role, req?: AuthedRequest) {
  let ot = await prisma.ordenTrabajo.findUnique({
    where: { id },
    include: includeOTFor(userId),
  });
  // Remapeo defensivo si quedó un índice del flujo de 7 pasos.
  if (ot && ot.currentStep > 4) {
    const next = migrateLegacyOtStep(ot.currentStep);
    ot = await prisma.ordenTrabajo.update({
      where: { id },
      data: { currentStep: next },
      include: includeOTFor(userId),
    });
  }
  // Congela suma de todos los presupuestos si ya pasó la carga y aún no estaba guardada.
  if (
    ot &&
    ot.presupuestoMonto == null &&
    !isAsignacionOPresupuestoStep(ot.currentStep) &&
    ot.currentStep >= 2
  ) {
    const todos = totalPresupuestosCargados(ot.items ?? []);
    if (todos > 0) {
      ot = await prisma.ordenTrabajo.update({
        where: { id },
        data: { presupuestoMonto: todos },
        include: includeOTFor(userId),
      });
    }
  }
  const vOpts = req ? await viewerOpts(userId, req) : {};
  return ot ? sanitizeOtForViewer(ot, rol, vOpts) : null;
}

router.post("/:id/items", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({ where: { id: req.params.id } });
    if (!ot || ot.cerradaAt) {
      res.status(400).json({ error: "OT no disponible" });
      return;
    }
    const scope = await choferScope(req.user!.id);
    if (scope) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const rol = req.user!.rol as Role;
    const gate = await gateOrOverride({
      rol,
      allowed: canEditTalleres(rol),
      userId: req.user!.id,
      otId: ot.id,
      accion: "Agregar ítem OT",
      overrideComentario: parseOverrideComentario(req.body),
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }
    const tipoRaw = String(req.body?.tipo ?? "PRESUPUESTO").toUpperCase();
    if (!TIPOS_OT_ITEM.has(tipoRaw as TipoOtItem)) {
      res.status(400).json({ error: "Tipo de ítem inválido" });
      return;
    }
    const adicionalEnAjuste =
      tipoRaw === "PRESUPUESTO" &&
      isAjusteStep(ot.currentStep) &&
      !ot.sinPresupuesto;
    if (
      tipoRaw === "PRESUPUESTO" &&
      !isAsignacionOPresupuestoStep(ot.currentStep) &&
      !(isAjusteStep(ot.currentStep) && ot.sinPresupuesto) &&
      !adicionalEnAjuste
    ) {
      res.status(400).json({ error: "Los presupuestos se cargan en la etapa de presupuesto" });
      return;
    }
    if (
      (tipoRaw === "FACTURA" || tipoRaw === "RENDICION") &&
      !isAjusteStep(ot.currentStep) &&
      !isCierreStep(ot.currentStep)
    ) {
      res.status(400).json({ error: "Las facturas se cargan en el ajuste o cierre" });
      return;
    }
    const descripcion = String(req.body?.descripcion ?? "").trim();
    const importe = Number(req.body?.importe);
    if (!descripcion || !Number.isFinite(importe) || importe < 0) {
      res.status(400).json({ error: "Descripción e importe son obligatorios" });
      return;
    }
    const clasif = parseClasificacion(req.body);
    if (clasif.error) {
      res.status(400).json({ error: clasif.error });
      return;
    }
    if (
      (tipoRaw === "FACTURA" || tipoRaw === "RENDICION") &&
      !clasif.clasificacion
    ) {
      res.status(400).json({
        error: "Clasificá el gasto (mano de obra, materiales u otro)",
      });
      return;
    }
    const tallerProveedorId = req.body?.tallerProveedorId
      ? String(req.body.tallerProveedorId)
      : null;
    if ((tipoRaw === "FACTURA" || tipoRaw === "RENDICION") && !tallerProveedorId) {
      res.status(400).json({ error: "El proveedor es obligatorio al cargar un gasto" });
      return;
    }
    let tallerNombre = String(req.body?.tallerNombre ?? "").trim();
    if (tallerProveedorId) {
      const tp = await prisma.tallerProveedor.findUnique({
        where: { id: tallerProveedorId },
      });
      if (tp) tallerNombre = tp.razonSocial;
    }
    let fecha: Date | null = null;
    if (req.body?.fecha) {
      const d = new Date(String(req.body.fecha));
      if (!Number.isNaN(d.getTime())) fecha = d;
    } else {
      fecha = new Date();
    }
    let categoriaDiagnosticoId: string | null = null;
    if (req.body?.categoriaDiagnosticoId) {
      const catId = String(req.body.categoriaDiagnosticoId);
      const cat = await prisma.categoriaDiagnostico.findUnique({ where: { id: catId } });
      if (!cat || cat.nivel !== 3) {
        res.status(400).json({ error: "El concepto debe ser una hoja (nivel 3) del árbol" });
        return;
      }
      categoriaDiagnosticoId = catId;
    }
    await prisma.otItem.create({
      data: {
        otId: ot.id,
        tipo: tipoRaw as TipoOtItem,
        tallerProveedorId,
        tallerNombre,
        descripcion,
        importe,
        observacion: String(req.body?.observacion ?? "").trim() || null,
        clasificacion: clasif.clasificacion,
        clasificacionOtro: clasif.clasificacionOtro,
        fecha,
        aprobado: adicionalEnAjuste ? true : undefined,
        adicionalAjuste: adicionalEnAjuste,
        categoriaDiagnosticoId: adicionalEnAjuste ? categoriaDiagnosticoId : undefined,
      },
    });
    if (tipoRaw === "PRESUPUESTO" && isAsignacionOPresupuestoStep(ot.currentStep)) {
      const items = await prisma.otItem.findMany({
        where: { otId: ot.id, tipo: "PRESUPUESTO" },
        select: { importe: true },
      });
      const todos = items.reduce(
        (a, i) => a + (Number.isFinite(i.importe) ? i.importe : 0),
        0
      );
      await prisma.ordenTrabajo.update({
        where: { id: ot.id },
        data: { presupuestoMonto: todos > 0 ? todos : null },
      });
    }
    res.json(await reloadOt(ot.id, req.user!.id, rol, req));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al agregar ítem" });
  }
});

router.patch("/:id/items/:itemId", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({ where: { id: req.params.id } });
    if (!ot) {
      res.status(400).json({ error: "OT no disponible" });
      return;
    }
    if (ot.cerradaAt && req.body?.aprobado !== undefined) {
      res.status(400).json({ error: "La OT cerrada no cambia el checklist" });
      return;
    }
    const scope = await choferScope(req.user!.id);
    const vOpts = await viewerOpts(req.user!.id, req);
    if (scope && !vOpts.esDuenoEmpresa) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const rol = req.user!.rol as Role;
    const wantsSugerido = req.body?.sugeridoEmpresa !== undefined;
    const wantsAprobado = req.body?.aprobado !== undefined;
    const wantsCategoria = req.body?.categoriaDiagnosticoId !== undefined;
    const wantsOtherEdit =
      req.body?.descripcion !== undefined ||
      req.body?.importe !== undefined ||
      req.body?.observacion !== undefined ||
      req.body?.clasificacion !== undefined;

    // En selección, ops puede tildar/destildar y alinear sugeridoEmpresa.
    const sugeridoAllowed =
      wantsSugerido &&
      (isAsignacionOPresupuestoStep(ot.currentStep) || isSeleccionStep(ot.currentStep)) &&
      (rol === "CHOFER" || canEditTalleres(rol));
    // Tildar en selección; importe/concepto en ajuste.
    const seleccionAllowed =
      wantsAprobado &&
      isSeleccionStep(ot.currentStep) &&
      (canEditTalleres(rol));
    const ajusteAllowed =
      (wantsCategoria || wantsOtherEdit) &&
      isAjusteStep(ot.currentStep) &&
      (canEditTalleres(rol));
    /** Ops puede completar/corregir niveles 1-2-3 en cualquier etapa (abierta o cerrada). */
    const conceptoOpsAllowed =
      wantsCategoria &&
      canEditTalleres(rol) &&
      !wantsOtherEdit &&
      !wantsAprobado &&
      !wantsSugerido;
    const cargaImporteAllowed =
      wantsOtherEdit &&
      isAsignacionOPresupuestoStep(ot.currentStep) &&
      (canEditTalleres(rol));
    const silvinaEdit = canEditTalleres(rol);

    const gate = await gateOrOverride({
      rol,
      allowed:
        sugeridoAllowed ||
        seleccionAllowed ||
        ajusteAllowed ||
        conceptoOpsAllowed ||
        cargaImporteAllowed ||
        (silvinaEdit && wantsSugerido),
      userId: req.user!.id,
      otId: ot.id,
      accion: "Editar ítem OT",
      overrideComentario: parseOverrideComentario(req.body),
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }
    const data: Prisma.OtItemUpdateInput = {};
    if (req.body?.descripcion !== undefined) {
      data.descripcion = String(req.body.descripcion).trim();
    }
    if (req.body?.importe !== undefined) {
      if (isSeleccionStep(ot.currentStep)) {
        res.status(400).json({
          error: "En selección el importe queda bloqueado; se edita en el paso siguiente",
        });
        return;
      }
      if (!isAsignacionOPresupuestoStep(ot.currentStep) && !isAjusteStep(ot.currentStep)) {
        res.status(400).json({ error: "El importe no se edita en esta etapa" });
        return;
      }
      const importe = Number(req.body.importe);
      if (!Number.isFinite(importe) || importe < 0) {
        res.status(400).json({ error: "Importe inválido" });
        return;
      }
      data.importe = importe;
      if (isAsignacionOPresupuestoStep(ot.currentStep)) {
        data.importeOriginal = null;
      } else {
        const actual = await prisma.otItem.findUnique({
          where: { id: req.params.itemId },
          select: { importe: true, importeOriginal: true, adicionalAjuste: true },
        });
        if (actual && !actual.adicionalAjuste && actual.importeOriginal == null && actual.importe !== importe) {
          data.importeOriginal = actual.importe;
        }
      }
    }
    if (req.body?.observacion !== undefined) {
      data.observacion = String(req.body.observacion).trim() || null;
    }
    if (req.body?.clasificacion !== undefined) {
      const clasif = parseClasificacion(req.body);
      if (clasif.error) {
        res.status(400).json({ error: clasif.error });
        return;
      }
      data.clasificacion = clasif.clasificacion;
      data.clasificacionOtro = clasif.clasificacionOtro;
    }
    if (wantsSugerido) {
      if (!isAsignacionOPresupuestoStep(ot.currentStep) && !isSeleccionStep(ot.currentStep)) {
        res.status(400).json({
          error: "La sugerencia se marca en presupuesto o selección",
        });
        return;
      }
      if (!(rol === "CHOFER" || canEditTalleres(rol))) {
        res.status(403).json({ error: "Sin permiso para sugerir aprobación" });
        return;
      }
      const item = await prisma.otItem.findFirst({
        where: { id: req.params.itemId, otId: ot.id },
      });
      if (!item) {
        res.status(404).json({ error: "Ítem no encontrado" });
        return;
      }
      if (item.tipo !== "PRESUPUESTO") {
        res.status(400).json({
          error: "Solo se sugiere un ítem de presupuesto",
        });
        return;
      }
      data.sugeridoEmpresa = Boolean(req.body.sugeridoEmpresa);
    }
    if (wantsAprobado) {
      if (!isSeleccionStep(ot.currentStep)) {
        res.status(400).json({
          error: "Los presupuestos aprobados se tildan en la etapa de selección",
        });
        return;
      }
      const item = await prisma.otItem.findFirst({
        where: { id: req.params.itemId, otId: ot.id },
      });
      if (!item) {
        res.status(404).json({ error: "Ítem no encontrado" });
        return;
      }
      if (item.tipo !== "PRESUPUESTO") {
        res.status(400).json({
          error: "Solo se marca un ítem de presupuesto",
        });
        return;
      }
      data.aprobado = Boolean(req.body.aprobado);
    }
    if (wantsCategoria) {
      if (!isAjusteStep(ot.currentStep) && !ot.cerradaAt && !canEditTalleres(rol)) {
        res.status(400).json({
          error: "El concepto se asigna en el ajuste de importes",
        });
        return;
      }
      const raw = req.body.categoriaDiagnosticoId;
      if (raw === null || raw === "") {
        data.categoriaDiagnostico = { disconnect: true };
      } else {
        const catId = String(raw);
        const cat = await prisma.categoriaDiagnostico.findFirst({
          where: { id: catId, activo: true },
        });
        if (!cat) {
          res.status(400).json({ error: "Categoría de diagnóstico inválida" });
          return;
        }
        data.categoriaDiagnostico = { connect: { id: catId } };
      }
    }
    if (Object.keys(data).length === 0) {
      res.status(400).json({ error: "Nada para actualizar" });
      return;
    }
    await prisma.otItem.update({
      where: { id: req.params.itemId },
      data,
    });
    if (wantsCategoria && ot.cerradaAt) {
      await prisma.$transaction(async (tx) => {
        await resyncMantenimientoDeOt(tx, ot.id);
      });
    }
    // En selección: actualizar presupuesto aprobado (suma tildados) sin tocar importes.
    // En carga: actualizar presupuestoMonto (todos).
    // En ajuste: NO tocar valorAprobado (queda congelado al salir de selección).
    if (req.body?.importe !== undefined || wantsSugerido || wantsAprobado) {
      const items = await prisma.otItem.findMany({
        where: { otId: ot.id, tipo: "PRESUPUESTO" },
        select: { importe: true, importeOriginal: true, sugeridoEmpresa: true, aprobado: true },
      });
      const dataOt: {
        valorAprobado?: number | null;
        montoAutorizado?: number | null;
        presupuestoMonto?: number | null;
      } = {};
      if (isSeleccionStep(ot.currentStep) && (wantsAprobado || wantsSugerido)) {
        const totalSel = items
          .filter((i) => i.aprobado)
          .reduce((a, i) => {
            const v = i.importeOriginal ?? i.importe;
            return a + (Number.isFinite(v) ? v : 0);
          }, 0);
        dataOt.valorAprobado = totalSel > 0 ? totalSel : null;
        dataOt.montoAutorizado = totalSel > 0 ? totalSel : null;
      }
      if (
        req.body?.importe !== undefined &&
        isAsignacionOPresupuestoStep(ot.currentStep)
      ) {
        const todos = items.reduce(
          (a, i) => a + (Number.isFinite(i.importe) ? i.importe : 0),
          0
        );
        dataOt.presupuestoMonto = todos > 0 ? todos : null;
      }
      if (Object.keys(dataOt).length > 0) {
        await prisma.ordenTrabajo.update({
          where: { id: ot.id },
          data: dataOt,
        });
      }
    }
    res.json(await reloadOt(ot.id, req.user!.id, rol, req));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al editar ítem" });
  }
});

router.delete("/:id/items/:itemId", authenticate, async (req: AuthedRequest, res) => {
  try {
    const ot = await prisma.ordenTrabajo.findUnique({ where: { id: req.params.id } });
    if (!ot || ot.cerradaAt) {
      res.status(400).json({ error: "OT no disponible" });
      return;
    }
    if (await choferScope(req.user!.id)) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const rol = req.user!.rol as Role;
    const gate = await gateOrOverride({
      rol,
      allowed: canEditTalleres(rol),
      userId: req.user!.id,
      otId: ot.id,
      accion: "Eliminar ítem OT",
      overrideComentario: parseOverrideComentario(req.body),
    });
    if (!gate.ok) {
      res.status(gate.status).json({ error: gate.error });
      return;
    }
    await prisma.otItem.delete({ where: { id: req.params.itemId } });
    res.json(await reloadOt(ot.id, req.user!.id, rol));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al eliminar ítem" });
  }
});

router.post(
  "/:id/sugerencia",
  authenticate,
  (req, res, next) => {
    uploadFactura.single("archivo")(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err.message || "Error de archivo" });
        return;
      }
      next();
    });
  },
  async (req: AuthedRequest, res) => {
    try {
      const ot = await prisma.ordenTrabajo.findUnique({
        where: { id: req.params.id },
        include: { solicitud: true },
      });
      if (!ot || ot.cerradaAt) {
        res.status(400).json({ error: "OT no disponible" });
        return;
      }
      const scope = await choferScope(req.user!.id);
      if (scope && !choferOwnsOt(ot, scope)) {
        res.status(403).json({ error: "Solo tu solicitud" });
        return;
      }
      if (!scope && !canActOnStepAsOps(req.user!.rol as Role)) {
        res.status(403).json({ error: "Sin permiso" });
        return;
      }
      const texto = String(req.body?.sugerenciaChofer ?? req.body?.texto ?? "").trim();
      const updated = await prisma.ordenTrabajo.update({
        where: { id: ot.id },
        data: {
          sugerenciaChofer: texto || ot.sugerenciaChofer,
          sugerenciaArchivo: req.file ? req.file.filename : ot.sugerenciaArchivo,
        },
        include: includeOTFor(req.user!.id),
      });
      res.json(sanitizeOtForViewer(updated, req.user!.rol as Role));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al guardar sugerencia" });
    }
  }
);

router.post(
  "/:id/rendicion",
  authenticate,
  (req, res, next) => {
    uploadFactura.single("archivo")(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err.message || "Error de archivo" });
        return;
      }
      next();
    });
  },
  async (req: AuthedRequest, res) => {
    try {
      const ot = await prisma.ordenTrabajo.findUnique({
        where: { id: req.params.id },
        include: includeOTFor(req.user!.id),
      });
      if (!ot || ot.cerradaAt) {
        res.status(400).json({ error: "OT no disponible" });
        return;
      }
      if (!ot.urgente) {
        res.status(400).json({ error: "La rendición aplica a OT urgentes" });
        return;
      }
      const scope = await choferScope(req.user!.id);
      if (scope && !choferOwnsOt(ot, scope)) {
        res.status(403).json({ error: "Solo tu solicitud" });
        return;
      }
      if (!scope) {
        const gate = await gateOrOverride({
          rol: req.user!.rol as Role,
          allowed: canEditTalleres(req.user!.rol),
          userId: req.user!.id,
          otId: ot.id,
          accion: "Cargar rendición urgente",
          overrideComentario: parseOverrideComentario(req.body),
        });
        if (!gate.ok) {
          res.status(gate.status).json({ error: gate.error });
          return;
        }
      }
      const descripcion = String(req.body?.descripcion ?? "Rendición de gasto urgente").trim();
      const importe = Number(req.body?.importe);
      if (!Number.isFinite(importe) || importe < 0) {
        res.status(400).json({ error: "Importe inválido" });
        return;
      }
      await prisma.otItem.create({
        data: {
          otId: ot.id,
          tipo: "RENDICION" as TipoOtItem,
          tallerNombre: String(req.body?.tallerNombre ?? "").trim(),
          descripcion,
          importe,
          observacion: String(req.body?.observacion ?? "").trim() || null,
          archivo: req.file ? req.file.filename : null,
        },
      });
      if (req.file) {
        await prisma.otFactura.create({
          data: {
            otId: ot.id,
            tallerNombre: String(req.body?.tallerNombre ?? "").trim(),
            archivo: req.file.filename,
            nombreOriginal: req.file.originalname,
            mimeType: req.file.mimetype,
            monto: importe,
          },
        });
        await prisma.ordenTrabajo.update({
          where: { id: ot.id },
          data: { facturaPDF: req.file.filename },
        });
      }
      res.json(await reloadOt(ot.id, req.user!.id, req.user!.rol as Role));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al cargar rendición" });
    }
  }
);

export { router as talleresRouter };
