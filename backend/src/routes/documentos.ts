import { Router } from "express";
import { actualizarFichaDesdeDocumento } from "../lib/vencimientos-efectivos.js";
import multer from "multer";
import {
  EstadoValidacionDoc,
  Role,
  TipoDocumento,
  TipoTransporte,
} from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { authenticate, type AuthedRequest } from "../middleware/auth.js";
import { isInternalOpsRole, MASTER_WRITE_ROLES } from "../lib/roles.js";
import {
  choferPuedeEditarCamioneta,
  choferPuedeVerChofer,
  empresaPuedeEditarCamioneta,
  empresaPuedeEditarChofer,
} from "../lib/flota.js";
import { contextoAccesoFromReq } from "../lib/contexto-acceso.js";
import {
  isSupabaseStorageConfigured,
  removeDocumento,
  signedDocumentoUrl,
  uploadDocumento,
} from "../lib/supabase-storage.js";
import {
  canAdminCorregir,
  registrarCorreccionAdmin,
} from "../lib/correccion-admin.js";
import { parseDateOnly } from "../lib/date-only.js";
import {
  DOCS_FRIO_CONDICIONALES,
  DOCS_UNIDAD,
  esUnidadSeca,
  metaDocUnidad,
} from "../lib/documentos-unidad.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype === "application/pdf" ||
      file.mimetype.startsWith("image/");
    if (ok) cb(null, true);
    else cb(new Error("Solo PDF o imagen"));
  },
});

const CON_VENCIMIENTO = new Set<TipoDocumento>([
  TipoDocumento.LICENCIA,
  TipoDocumento.LICENCIA_FRENTE,
  TipoDocumento.HABILITACION_MANIPULACION,
  TipoDocumento.VTV,
  TipoDocumento.SENASA,
  TipoDocumento.SEGURO,
]);

const TIPOS_CHOFER = new Set<TipoDocumento>([
  TipoDocumento.DNI_FRENTE,
  TipoDocumento.DNI_DORSO,
  TipoDocumento.LICENCIA_FRENTE,
  TipoDocumento.LICENCIA_DORSO,
  TipoDocumento.HABILITACION_MANIPULACION,
  TipoDocumento.SEGURO_ACCIDENTES,
]);

const TIPOS_UNIDAD = new Set<TipoDocumento>([
  TipoDocumento.VTV,
  TipoDocumento.SENASA,
  TipoDocumento.SEGURO,
  TipoDocumento.CEDULA,
  TipoDocumento.CEDULA_DORSO,
  TipoDocumento.HOMOLOGACION,
  TipoDocumento.OTRA_DOCUMENTACION,
  TipoDocumento.FOTO_VEHICULO,
  TipoDocumento.FOTO_ATRAS,
  TipoDocumento.FOTO_LATERAL_IZQ,
  TipoDocumento.FOTO_LATERAL_DER,
  TipoDocumento.FOTO_CARGA,
]);

/** Obligatorios base (UI / validación blanda). SENASA y Homologación se suman si la unidad no es seco. OTRA_DOCUMENTACION y SEGURO_ACCIDENTES son opcionales. */
const TIPOS_OBLIGATORIOS = new Set<TipoDocumento>([
  TipoDocumento.DNI_FRENTE,
  TipoDocumento.DNI_DORSO,
  TipoDocumento.LICENCIA_FRENTE,
  TipoDocumento.LICENCIA_DORSO,
  TipoDocumento.HABILITACION_MANIPULACION,
  TipoDocumento.VTV,
  TipoDocumento.SEGURO,
  TipoDocumento.CEDULA,
  TipoDocumento.CEDULA_DORSO,
  TipoDocumento.FOTO_VEHICULO,
  TipoDocumento.FOTO_ATRAS,
  TipoDocumento.FOTO_LATERAL_IZQ,
  TipoDocumento.FOTO_LATERAL_DER,
  TipoDocumento.FOTO_CARGA,
]);

function obligatoriosUnidad(cam: {
  tipoTransporte?: TipoTransporte | null;
  tipoServicio?: { nombre: string } | null;
}): Set<TipoDocumento> {
  const set = new Set(TIPOS_OBLIGATORIOS);
  if (!esUnidadSeca(cam)) {
    for (const t of DOCS_FRIO_CONDICIONALES) set.add(t);
  }
  return set;
}

/** Tipos que admiten varios archivos a la vez (el resto muestra solo el último). */
const MAX_ARCHIVOS: Partial<Record<TipoDocumento, number>> = {
  [TipoDocumento.SEGURO_ACCIDENTES]: 3,
};

function parseTipo(raw: unknown): TipoDocumento | null {
  const s = String(raw ?? "").toUpperCase();
  if (!(s in TipoDocumento)) return null;
  return s as TipoDocumento;
}

/** Documentos desactivados: SENASA/Homologación por unidad; manipulación por chofer. */
async function tiposOcultos(
  choferId: string | null | undefined,
  camionetaId: string | null | undefined
): Promise<TipoDocumento[]> {
  if (choferId) {
    const ch = await prisma.chofer.findUnique({
      where: { id: choferId },
      select: { pideManipulacion: true },
    });
    return ch && !ch.pideManipulacion ? [TipoDocumento.HABILITACION_MANIPULACION] : [];
  }
  if (camionetaId) {
    const cam = await prisma.camioneta.findUnique({
      where: { id: camionetaId },
      select: {
        pideSenasa: true,
        pideHomologacion: true,
      },
    });
    return cam ? ocultosUnidad(cam) : [];
  }
  return [];
}

function ocultosUnidad(c: {
  pideSenasa: boolean;
  pideHomologacion: boolean;
}): TipoDocumento[] {
  const ocultos: TipoDocumento[] = [];
  if (!c.pideSenasa) ocultos.push(TipoDocumento.SENASA);
  if (!c.pideHomologacion) ocultos.push(TipoDocumento.HOMOLOGACION);
  return ocultos;
}

/** Alcance de lectura: internos sin límite; CHOFER/EMPRESA solo su flota. */
async function puedeVerAlcanceDoc(
  req: AuthedRequest,
  choferId: string | null | undefined,
  camionetaId: string | null | undefined
): Promise<boolean> {
  const rol = req.user!.rol;
  if (isInternalOpsRole(rol)) return true;
  if (rol === Role.CHOFER) {
    const ctx = contextoAccesoFromReq(req);
    if (choferId) {
      if (!(await choferPuedeVerChofer(req.user!.id, choferId, ctx))) return false;
    }
    if (camionetaId) {
      if (!(await choferPuedeEditarCamioneta(req.user!.id, camionetaId, ctx)))
        return false;
    }
    return true;
  }
  if (rol === Role.EMPRESA) {
    if (choferId) {
      if (!(await empresaPuedeEditarChofer(req.user!.id, choferId))) return false;
    }
    if (camionetaId) {
      if (!(await empresaPuedeEditarCamioneta(req.user!.id, camionetaId)))
        return false;
    }
    return true;
  }
  return false;
}

router.get("/meta", authenticate, async (req, res) => {
  const choferId = req.query.choferId ? String(req.query.choferId) : null;
  const camionetaId = req.query.camionetaId ? String(req.query.camionetaId) : null;
  const ocultos = await tiposOcultos(choferId, camionetaId).catch(() => []);
  let obligatorios = [
    ...TIPOS_OBLIGATORIOS,
    ...DOCS_UNIDAD.filter((d) => d.obligatorio).map((d) => d.tipo),
  ];
  if (camionetaId) {
    const cam = await prisma.camioneta
      .findUnique({
        where: { id: camionetaId },
        select: {
          pideSenasa: true,
          pideHomologacion: true,
          tipoTransporte: true,
          tipoServicio: { select: { nombre: true } },
        },
      })
      .catch(() => null);
    if (cam) obligatorios = [...obligatoriosUnidad(cam)];
  }
  res.json({
    ocultos,
    tipos: Object.values(TipoDocumento),
    tiposChofer: [...TIPOS_CHOFER],
    tiposUnidad: [...TIPOS_UNIDAD],
    conVencimiento: DOCS_UNIDAD.filter((d) => d.vencimiento).map((d) => d.tipo),
    obligatorios: [...new Set(obligatorios)],
    docsUnidad: DOCS_UNIDAD,
    storageConfigured: isSupabaseStorageConfigured(),
  });
});

router.get("/", authenticate, async (req: AuthedRequest, res) => {
  try {
    const choferId = req.query.choferId
      ? String(req.query.choferId)
      : undefined;
    const camionetaId = req.query.camionetaId
      ? String(req.query.camionetaId)
      : undefined;
    if (!choferId && !camionetaId) {
      res.status(400).json({ error: "Indicá choferId o camionetaId" });
      return;
    }
    if (!(await puedeVerAlcanceDoc(req, choferId, camionetaId))) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const items = await prisma.documentoEntidad.findMany({
      where: {
        ...(choferId ? { choferId } : {}),
        ...(camionetaId ? { camionetaId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    res.json(items);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar documentos" });
  }
});

const DIAS_POR_VENCER = 30;
const DIA_MS = 86_400_000;

/** Días entre hoy (Argentina, UTC-3) y la fecha de vencimiento (solo fecha). */
function diasHasta(vencimiento: Date): number {
  const hoy = new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
  const venc = vencimiento.toISOString().slice(0, 10);
  return Math.round((Date.parse(venc) - Date.parse(hoy)) / DIA_MS);
}

type EstadoItemDoc = "ok" | "falta" | "vencido" | "por_vencer" | "opcional";

type ResumenDocs = {
  faltantes: TipoDocumento[];
  vencidos: TipoDocumento[];
  porVencer: TipoDocumento[];
  sinValidar: number;
  nivel: "ok" | "warn" | "danger";
  items: Array<{ tipo: TipoDocumento; estado: EstadoItemDoc; vencimiento: Date | null }>;
};

/**
 * Estado de documentación por unidad o chofer: obligatorios faltantes (o rechazados),
 * vencidos y por vencer (30 días). Toma el último documento cargado de cada tipo.
 */
router.post("/resumen", authenticate, async (req: AuthedRequest, res) => {
  try {
    const parseIds = (raw: unknown) =>
      Array.isArray(raw)
        ? [...new Set(raw.map((x) => String(x)).filter(Boolean))].slice(0, 2000)
        : [];
    let camionetaIds = parseIds(req.body?.camionetaIds);
    let choferIds = parseIds(req.body?.choferIds);

    if (!isInternalOpsRole(req.user!.rol)) {
      const camOk = await Promise.all(
        camionetaIds.map((id) => puedeVerAlcanceDoc(req, null, id))
      );
      camionetaIds = camionetaIds.filter((_, i) => camOk[i]);
      const chOk = await Promise.all(
        choferIds.map((id) => puedeVerAlcanceDoc(req, id, null))
      );
      choferIds = choferIds.filter((_, i) => chOk[i]);
    }

    const [cams, chs, docs] = await Promise.all([
      camionetaIds.length
        ? prisma.camioneta.findMany({
            where: { id: { in: camionetaIds } },
            select: {
              id: true,
              pideSenasa: true,
              pideHomologacion: true,
              tipoTransporte: true,
              tipoServicio: { select: { nombre: true } },
            },
          })
        : Promise.resolve([]),
      choferIds.length
        ? prisma.chofer.findMany({
            where: { id: { in: choferIds } },
            select: { id: true, pideManipulacion: true },
          })
        : Promise.resolve([]),
      camionetaIds.length || choferIds.length
        ? prisma.documentoEntidad.findMany({
            where: {
              OR: [
                ...(camionetaIds.length ? [{ camionetaId: { in: camionetaIds } }] : []),
                ...(choferIds.length ? [{ choferId: { in: choferIds } }] : []),
              ],
            },
            select: {
              tipo: true,
              choferId: true,
              camionetaId: true,
              vencimiento: true,
              estadoValidacion: true,
            },
            orderBy: { createdAt: "desc" },
          })
        : Promise.resolve([]),
    ]);

    const ultimo = new Map<string, (typeof docs)[number]>();
    for (const d of docs) {
      const owner = d.camionetaId ?? d.choferId;
      if (!owner) continue;
      const key = `${owner}:${d.tipo}`;
      if (!ultimo.has(key)) ultimo.set(key, d);
    }

    const resumir = (
      ownerId: string,
      tipos: TipoDocumento[],
      ocultos: TipoDocumento[],
      obligatorios: Set<TipoDocumento>
    ): ResumenDocs => {
      const r: ResumenDocs = {
        faltantes: [],
        vencidos: [],
        porVencer: [],
        sinValidar: 0,
        nivel: "ok",
        items: [],
      };
      for (const tipo of tipos) {
        if (ocultos.includes(tipo)) continue;
        const doc = ultimo.get(`${ownerId}:${tipo}`);
        const rechazado = doc?.estadoValidacion === EstadoValidacionDoc.RECHAZADO;
        if (!doc || rechazado) {
          const obligatorio = obligatorios.has(tipo);
          if (obligatorio) r.faltantes.push(tipo);
          r.items.push({ tipo, estado: obligatorio ? "falta" : "opcional", vencimiento: null });
          continue;
        }
        if (doc.estadoValidacion === EstadoValidacionDoc.PENDIENTE) r.sinValidar += 1;
        let estado: EstadoItemDoc = "ok";
        if (doc.vencimiento) {
          const dias = diasHasta(doc.vencimiento);
          if (dias < 0) {
            r.vencidos.push(tipo);
            estado = "vencido";
          } else if (dias <= DIAS_POR_VENCER) {
            r.porVencer.push(tipo);
            estado = "por_vencer";
          }
        }
        r.items.push({ tipo, estado, vencimiento: doc.vencimiento });
      }
      r.nivel =
        r.faltantes.length || r.vencidos.length
          ? "danger"
          : r.porVencer.length
            ? "warn"
            : "ok";
      return r;
    };

    const unidades: Record<string, ResumenDocs> = {};
    for (const c of cams) {
      unidades[c.id] = resumir(
        c.id,
        [...TIPOS_UNIDAD],
        ocultosUnidad(c),
        obligatoriosUnidad(c)
      );
    }
    const choferes: Record<string, ResumenDocs> = {};
    for (const ch of chs) {
      choferes[ch.id] = resumir(
        ch.id,
        [...TIPOS_CHOFER],
        ch.pideManipulacion ? [] : [TipoDocumento.HABILITACION_MANIPULACION],
        TIPOS_OBLIGATORIOS
      );
    }
    res.json({ unidades, choferes });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al resumir documentación" });
  }
});

router.get("/:id/url", authenticate, async (req: AuthedRequest, res) => {
  try {
    const doc = await prisma.documentoEntidad.findUnique({
      where: { id: req.params.id },
    });
    if (!doc) {
      res.status(404).json({ error: "Documento no encontrado" });
      return;
    }
    if (!(await puedeVerAlcanceDoc(req, doc.choferId, doc.camionetaId))) {
      res.status(403).json({ error: "Sin permiso" });
      return;
    }
    const signed = await signedDocumentoUrl(doc.storagePath);
    if (!signed.ok) {
      res.status(503).json({ error: signed.error });
      return;
    }
    res.json({ url: signed.url, expiresInSec: 900 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al firmar URL" });
  }
});

router.post(
  "/",
  authenticate,
  upload.single("archivo"),
  async (req: AuthedRequest, res) => {
    try {
      const tipo = parseTipo(req.body?.tipo);
      if (!tipo) {
        res.status(400).json({ error: "Tipo de documento inválido" });
        return;
      }
      // TODO (miércoles): alertas SENASA en standby — no activar notificaciones SENASA.
      const choferId = req.body?.choferId
        ? String(req.body.choferId)
        : null;
      const camionetaId = req.body?.camionetaId
        ? String(req.body.camionetaId)
        : null;
      if (!choferId && !camionetaId) {
        res.status(400).json({ error: "Indicá choferId o camionetaId" });
        return;
      }
      if (choferId && camionetaId) {
        res
          .status(400)
          .json({ error: "Un documento es de chofer o de unidad, no ambos" });
        return;
      }
      if (choferId && !TIPOS_CHOFER.has(tipo)) {
        res.status(400).json({
          error:
            "En chofer solo: DNI frente/dorso, licencia frente/dorso, carnet de manipulación de alimentos o seguro de accidentes",
        });
        return;
      }
      if (camionetaId && !TIPOS_UNIDAD.has(tipo)) {
        res.status(400).json({
          error:
            "En unidad solo: RTO/VTV, SENASA, seguro, cédula frente/dorso, homologación, otra documentación o fotos del vehículo",
        });
        return;
      }
      if ((await tiposOcultos(choferId, camionetaId)).includes(tipo)) {
        res.status(400).json({ error: "Este documento no está habilitado" });
        return;
      }

      const rol = req.user!.rol;
      const isMaster = MASTER_WRITE_ROLES.includes(
        rol as (typeof MASTER_WRITE_ROLES)[number]
      );
      if (rol === Role.CHOFER) {
        const ctx = contextoAccesoFromReq(req);
        const me = await prisma.usuario.findUnique({
          where: { id: req.user!.id },
        });
        if (choferId) {
          const ok = await choferPuedeVerChofer(req.user!.id, choferId, ctx);
          if (!ok) {
            res.status(403).json({ error: "Sin permiso" });
            return;
          }
        }
        if (camionetaId) {
          const ok = await choferPuedeEditarCamioneta(
            req.user!.id,
            camionetaId,
            ctx
          );
          if (!ok) {
            res.status(403).json({ error: "Sin permiso" });
            return;
          }
        }
      } else if (rol === Role.EMPRESA) {
        const ok = choferId
          ? await empresaPuedeEditarChofer(req.user!.id, choferId)
          : await empresaPuedeEditarCamioneta(req.user!.id, camionetaId!);
        if (!ok) {
          res.status(403).json({ error: "Sin permiso" });
          return;
        }
      } else if (!isMaster && rol !== Role.OPERACIONES && rol !== Role.ADMINISTRADOR) {
        res.status(403).json({ error: "Sin permiso" });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: "Archivo obligatorio (PDF o imagen)" });
        return;
      }
      const max = MAX_ARCHIVOS[tipo];
      if (max) {
        const cargados = await prisma.documentoEntidad.count({
          where: {
            tipo,
            ...(choferId ? { choferId } : { camionetaId }),
            estadoValidacion: { not: EstadoValidacionDoc.RECHAZADO },
          },
        });
        if (cargados >= max) {
          res.status(400).json({
            error: `Admite hasta ${max} archivos. Eliminá uno para cargar otro.`,
          });
          return;
        }
      }

      const metaUnidad = metaDocUnidad(tipo);
      if (metaUnidad?.soloImagen && !req.file.mimetype.startsWith("image/")) {
        res.status(400).json({ error: `${metaUnidad.label} requiere una foto` });
        return;
      }

      let vencimiento: Date | null = null;
      const requiereVenc = metaUnidad ? metaUnidad.vencimiento : CON_VENCIMIENTO.has(tipo);
      if (requiereVenc) {
        if (!req.body?.vencimiento) {
          res.status(400).json({ error: "Fecha de vencimiento obligatoria para este documento" });
          return;
        }
        vencimiento = parseDateOnly(req.body.vencimiento);
        if (!vencimiento) {
          res.status(400).json({ error: "Vencimiento inválido" });
          return;
        }
      }

      const owner = choferId ?? camionetaId!;
      const path = `${choferId ? "chofer" : "unidad"}/${owner}/${tipo}_${Date.now()}_${(req.file.originalname || "doc").replace(/[^\w.\-]+/g, "_")}`;
      const up = await uploadDocumento({
        path,
        body: req.file.buffer,
        contentType: req.file.mimetype,
      });
      if (!up.ok) {
        res.status(503).json({ error: up.error });
        return;
      }

      const item = await prisma.documentoEntidad.create({
        data: {
          tipo,
          choferId,
          camionetaId,
          storagePath: up.path,
          mimeType: req.file.mimetype,
          nombreOriginal: req.file.originalname,
          vencimiento,
          estadoValidacion: EstadoValidacionDoc.PENDIENTE,
        },
      });
      res.status(201).json(item);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al subir documento" });
    }
  }
);

/** Reemplaza el archivo (p. ej. tras rotar y guardar orientación). */
router.post(
  "/:id/reemplazar",
  authenticate,
  upload.single("archivo"),
  async (req: AuthedRequest, res) => {
    try {
      if (
        !MASTER_WRITE_ROLES.includes(
          req.user!.rol as (typeof MASTER_WRITE_ROLES)[number]
        )
      ) {
        res.status(403).json({ error: "Solo operaciones o administración" });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: "Falta el archivo" });
        return;
      }
      if (!isSupabaseStorageConfigured()) {
        res.status(503).json({ error: "Storage no configurado" });
        return;
      }
      const doc = await prisma.documentoEntidad.findUnique({
        where: { id: req.params.id },
      });
      if (!doc) {
        res.status(404).json({ error: "Documento no encontrado" });
        return;
      }
      const owner = doc.choferId ?? doc.camionetaId ?? "doc";
      const prefix = doc.choferId ? "chofer" : "unidad";
      const safeName = (req.file.originalname || "documento.jpg").replace(
        /[^\w.\-]+/g,
        "_"
      );
      const newPath = `${prefix}/${owner}/${doc.tipo}_rot_${Date.now()}_${safeName}`;
      const up = await uploadDocumento({
        path: newPath,
        body: req.file.buffer,
        contentType: req.file.mimetype || "image/jpeg",
      });
      if (!up.ok) {
        res.status(502).json({ error: up.error });
        return;
      }
      const updated = await prisma.documentoEntidad.update({
        where: { id: doc.id },
        data: {
          storagePath: newPath,
          mimeType: req.file.mimetype || "image/jpeg",
          nombreOriginal:
            req.file.originalname || doc.nombreOriginal || "documento.jpg",
        },
      });
      const rm = await removeDocumento(doc.storagePath);
      if (!rm.ok) {
        console.error("No se pudo borrar archivo viejo:", doc.storagePath, rm.error);
      }
      res.json(updated);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Error al reemplazar documento" });
    }
  }
);

router.post("/:id/validar", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (
      !MASTER_WRITE_ROLES.includes(
        req.user!.rol as (typeof MASTER_WRITE_ROLES)[number]
      )
    ) {
      res.status(403).json({ error: "Solo operaciones o administración pueden validar" });
      return;
    }
    const estado = String(req.body?.estado ?? "").toUpperCase();
    if (
      estado !== EstadoValidacionDoc.VALIDADO &&
      estado !== EstadoValidacionDoc.RECHAZADO
    ) {
      res.status(400).json({ error: "estado debe ser VALIDADO o RECHAZADO" });
      return;
    }
    const motivoRechazo =
      estado === EstadoValidacionDoc.RECHAZADO
        ? String(req.body?.motivoRechazo ?? "").trim()
        : null;
    if (estado === EstadoValidacionDoc.RECHAZADO && motivoRechazo!.length < 3) {
      res.status(400).json({ error: "Motivo de rechazo obligatorio" });
      return;
    }
    const item = await prisma.documentoEntidad.update({
      where: { id: req.params.id },
      data: {
        estadoValidacion: estado as EstadoValidacionDoc,
        validadoPorId: req.user!.id,
        motivoRechazo,
      },
    });
    await actualizarFichaDesdeDocumento(item);
    res.json(item);
  } catch {
    res.status(404).json({ error: "Documento no encontrado" });
  }
});

router.delete("/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!canAdminCorregir(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para borrar (admin)" });
      return;
    }
    const doc = await prisma.documentoEntidad.findUnique({
      where: { id: req.params.id },
    });
    if (!doc) {
      res.status(404).json({ error: "Documento no encontrado" });
      return;
    }
    const reg = await registrarCorreccionAdmin({
      userId: req.user!.id,
      entidad: "DocumentoEntidad",
      entidadId: doc.id,
      campo: "delete",
      valorAnterior: doc.storagePath,
      valorNuevo: null,
      motivo: req.body?.motivo,
    });
    if (!reg.ok) {
      res.status(reg.status).json({ error: reg.error });
      return;
    }
    await prisma.documentoEntidad.delete({ where: { id: doc.id } });
    const rm = await removeDocumento(doc.storagePath);
    if (!rm.ok) console.error("No se pudo borrar del storage:", doc.storagePath, rm.error);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al borrar documento" });
  }
});

export { router as documentosRouter };
