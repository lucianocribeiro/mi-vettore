import { Router } from "express";
import { Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { generateTempPassword } from "../lib/temp-password.js";
import { prisma } from "../lib/prisma.js";
import { MASTER_WRITE_ROLES, isInternalOpsRole } from "../lib/roles.js";
import { sendFlotaExcel } from "../lib/flota-import.js";
import { estadoEntidadFrom } from "../lib/estado-entidad.js";
import { descuentosPendientesEmpresa } from "../lib/descuentos-pendientes-liq.js";
import {
  cerrarInhabilitacionesDeEmpresa,
  datosInhabilitacionDe,
  esInhabilitacionFutura,
  inhabilitarDependientesDeEmpresa,
  reactivarDependientesDeEmpresa,
  sincronizarInhabilitacion,
  hoyDateOnly,
} from "../lib/inhabilitaciones.js";
import { authenticate, authorize, type AuthedRequest } from "../middleware/auth.js";

const router = Router();
const write = [authenticate, authorize(...MASTER_WRITE_ROLES)] as const;

function normalizeTipoTransferencia(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const v = String(raw).trim().slice(0, 60);
  if (!v) return null;
  // Aceptar "Clásica" con tilde y mapear a clave sin tilde.
  if (v === "Clásica" || v.toLowerCase() === "clasica") return "Clasica";
  return v;
}

/** División / valor hora / transferencia / CBU: solo ops internos. La empresa no los ve. */
function sanitizeEmpresaParaExterno<T extends Record<string, unknown>>(row: T): T {
  const {
    divisionFacturacion: _d,
    tipoTransferencia: _t,
    cbuAlias: _c,
    ...rest
  } = row as T & {
    divisionFacturacion?: unknown;
    tipoTransferencia?: unknown;
    cbuAlias?: unknown;
  };
  return rest as T;
}

router.get("/", authenticate, async (req: AuthedRequest, res) => {
  try {
    let scope: { id: string } | undefined;
    if (req.user!.rol === Role.EMPRESA) {
      const actor = await prisma.usuario.findUnique({
        where: { id: req.user!.id },
        select: { empresaId: true },
      });
      scope = { id: actor?.empresaId ?? "" };
    }
    const items = await prisma.empresaTransporte.findMany({
      where: scope,
      orderBy: { nombre: "asc" },
      include: {
        choferes: { orderBy: { nombre: "asc" }, select: { id: true, nombre: true, apellido: true, dni: true, estado: true } },
        unidades: { orderBy: { patente: "asc" }, select: { id: true, patente: true, estado: true } },
      },
    });
    if (!isInternalOpsRole(req.user!.rol)) {
      res.json(items.map((e) => sanitizeEmpresaParaExterno(e as unknown as Record<string, unknown>)));
      return;
    }
    res.json(items);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al listar empresas" });
  }
});

router.get("/export", authenticate, async (req: AuthedRequest, res) => {
  try {
    if (!isInternalOpsRole(req.user!.rol)) {
      res.status(403).json({ error: "Sin permiso para exportar" });
      return;
    }
    const items = await prisma.empresaTransporte.findMany({
      orderBy: { nombre: "asc" },
    });
    await sendFlotaExcel(
      res,
      "empresas",
      items.map((e) => {
        const email = (e.email ?? "").trim();
        const raw = (e.contacto ?? "").trim();
        const esMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
        const telefono =
          raw && !esMail && raw.toLowerCase() !== email.toLowerCase()
            ? raw
            : "";
        return {
          nombre: e.nombre,
          cuit: e.cuit ?? "",
          email,
          telefono,
          cbuAlias: e.cbuAlias ?? "",
          divisionFacturacion: e.divisionFacturacion ?? "",
          tipoTransferencia: e.tipoTransferencia ?? "",
          mantenimiento: e.verMantenimiento ? "SI" : "NO",
          taller: e.verTaller ? "SI" : "NO",
        };
      }),
      `empresas_${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al exportar Excel" });
  }
});

router.get("/:id", authenticate, async (req: AuthedRequest, res) => {
  try {
    const item = await prisma.empresaTransporte.findUnique({
      where: { id: req.params.id },
      include: {
        choferes: { orderBy: { nombre: "asc" } },
        unidades: { orderBy: { patente: "asc" } },
      },
    });
    if (!item) {
      res.status(404).json({ error: "Empresa no encontrada" });
      return;
    }
    const rol = req.user!.rol;
    if (rol === Role.EMPRESA) {
      const actor = await prisma.usuario.findUnique({
        where: { id: req.user!.id },
        select: { empresaId: true },
      });
      if (!actor?.empresaId || actor.empresaId !== item.id) {
        res.status(403).json({ error: "Sin permiso" });
        return;
      }
    }
    if (!isInternalOpsRole(rol)) {
      res.json(sanitizeEmpresaParaExterno(item as unknown as Record<string, unknown>));
      return;
    }
    res.json(item);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error al obtener empresa" });
  }
});

router.post("/", ...write, async (req, res) => {
  try {
    const nombre = String(req.body?.nombre ?? "").trim();
    const cuit = String(req.body?.cuit ?? "").replace(/\D/g, "");
    if (!nombre || cuit.length < 11) {
      res.status(400).json({ error: "Nombre y CUIT (11 dígitos) son obligatorios" });
      return;
    }
    const email = req.body?.email
      ? String(req.body.email).trim().toLowerCase()
      : "";
    const password = String(req.body?.password ?? "") || generateTempPassword();
    const item = await prisma.$transaction(async (tx) => {
      const empresa = await tx.empresaTransporte.create({
      data: {
        nombre,
        cuit,
        email: email || null,
        contacto: req.body?.contacto
          ? String(req.body.contacto).trim()
          : null,
        cbuAlias: req.body?.cbuAlias
          ? String(req.body.cbuAlias).trim()
          : null,
        divisionFacturacion: req.body?.divisionFacturacion
          ? String(req.body.divisionFacturacion).trim()
          : null,
        tipoTransferencia: normalizeTipoTransferencia(req.body?.tipoTransferencia),
        permiteMultiCamioneta:
          req.body?.permiteMultiCamioneta === undefined
            ? true
            : Boolean(req.body.permiteMultiCamioneta),
        verMantenimiento: req.body?.verMantenimiento === true,
        verTaller: req.body?.verTaller === true,
        verLiquidacion: req.body?.verLiquidacion === true,
        pideSenasa: req.body?.pideSenasa !== false,
        esVettore: req.body?.esVettore === true,
      },
    });
      await tx.usuario.create({
        data: {
          email: email || `empresa-${cuit}@acceso.vettore.local`,
          loginIdentificador: cuit,
          passwordHash: await bcrypt.hash(password, 10),
          rol: Role.EMPRESA,
          nombre,
          empresaId: empresa.id,
          debeCambiarPassword: true,
        },
      });
      return empresa;
    });
    res.status(201).json({ ...item, credencialTemporal: password });
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err &&
      "code" in err &&
      (err as { code: string }).code === "P2002"
    ) {
      res.status(409).json({ error: "Ya existe una empresa con ese CUIT" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Error al crear empresa" });
  }
});

router.put("/:id", ...write, async (req, res) => {
  try {
    const existing = await prisma.empresaTransporte.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) {
      res.status(404).json({ error: "Empresa no encontrada" });
      return;
    }
    const data: {
      nombre?: string;
      cuit?: string;
      activo?: boolean;
      email?: string | null;
      contacto?: string | null;
      cbuAlias?: string | null;
      divisionFacturacion?: string | null;
      tipoTransferencia?: string | null;
      permiteMultiCamioneta?: boolean;
      verMantenimiento?: boolean;
      verTaller?: boolean;
      verLiquidacion?: boolean;
      pideSenasa?: boolean;
      esVettore?: boolean;
    } = {};
    if (req.body?.nombre !== undefined) data.nombre = String(req.body.nombre).trim();
    if (req.body?.cuit !== undefined) {
      const cuit = String(req.body.cuit).replace(/\D/g, "");
      if (cuit.length < 11) {
        res.status(400).json({ error: "CUIT inválido" });
        return;
      }
      data.cuit = cuit;
    }
    if (req.body?.email !== undefined) {
      data.email = req.body.email
        ? String(req.body.email).trim().toLowerCase()
        : null;
    }
    if (req.body?.contacto !== undefined) {
      data.contacto = req.body.contacto
        ? String(req.body.contacto).trim()
        : null;
    }
    if (req.body?.cbuAlias !== undefined) {
      data.cbuAlias = req.body.cbuAlias
        ? String(req.body.cbuAlias).trim()
        : null;
    }
    if (req.body?.divisionFacturacion !== undefined) {
      data.divisionFacturacion = req.body.divisionFacturacion
        ? String(req.body.divisionFacturacion).trim()
        : null;
    }
    if (req.body?.tipoTransferencia !== undefined) {
      data.tipoTransferencia = normalizeTipoTransferencia(
        req.body.tipoTransferencia
      );
    }
    if (req.body?.permiteMultiCamioneta !== undefined) {
      data.permiteMultiCamioneta = Boolean(req.body.permiteMultiCamioneta);
    }
    if (req.body?.verMantenimiento !== undefined) {
      data.verMantenimiento = Boolean(req.body.verMantenimiento);
    }
    if (req.body?.verTaller !== undefined) {
      data.verTaller = Boolean(req.body.verTaller);
    }
    if (req.body?.verLiquidacion !== undefined) {
      data.verLiquidacion = Boolean(req.body.verLiquidacion);
    }
    if (req.body?.pideSenasa !== undefined) {
      data.pideSenasa = Boolean(req.body.pideSenasa);
    }
    if (req.body?.esVettore !== undefined) {
      data.esVettore = Boolean(req.body.esVettore);
    }
    const item = await prisma.empresaTransporte.update({
      where: { id: req.params.id },
      data,
    });
    if (data.email !== undefined) {
      await prisma.usuario.updateMany({
        where: { empresaId: item.id, rol: Role.EMPRESA },
        data: {
          email: data.email || `empresa-${item.cuit.replace(/\D/g, "")}@acceso.vettore.local`,
        },
      });
    }
    if (req.body?.password) {
      const password = String(req.body.password) || generateTempPassword();
      const hash = await bcrypt.hash(password, 10);
      const cuit = item.cuit.replace(/\D/g, "");
      let user = await prisma.usuario.findFirst({
        where: { empresaId: item.id, rol: Role.EMPRESA },
      });
      if (!user) {
        await prisma.usuario.create({
          data: {
            email: `empresa-${cuit}@acceso.vettore.local`,
            loginIdentificador: cuit,
            passwordHash: hash,
            rol: Role.EMPRESA,
            nombre: item.nombre,
            empresaId: item.id,
            debeCambiarPassword: true,
            estado: "ACTIVO",
          },
        });
      } else {
        await prisma.usuario.update({
          where: { id: user.id },
          data: {
            passwordHash: hash,
            debeCambiarPassword: true,
            estado: "ACTIVO",
            loginIdentificador: cuit,
          },
        });
      }
      res.json({ ...item, credencialTemporal: password });
      return;
    }
    res.json(item);
  } catch (err: unknown) {
    if (
      typeof err === "object" &&
      err &&
      "code" in err &&
      (err as { code: string }).code === "P2002"
    ) {
      res.status(409).json({ error: "Ya existe una empresa con ese CUIT" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Error al actualizar empresa" });
  }
});

router.delete("/:id", ...write, async (req: AuthedRequest, res) => {
  try {
    const item = await prisma.$transaction(async (tx) => {
      const empresa = await tx.empresaTransporte.update({
        where: { id: req.params.id },
        data: { activo: false, inhabilitada: false },
      });
      await cerrarInhabilitacionesDeEmpresa(tx, empresa.id, req.user?.id);
      await tx.usuario.updateMany({
        where: { empresaId: empresa.id, rol: Role.EMPRESA },
        data: { estado: "INACTIVO" },
      });
      await tx.chofer.updateMany({
        where: { empresaId: empresa.id },
        data: { estado: "INACTIVO" },
      });
      await tx.camioneta.updateMany({
        where: { empresaId: empresa.id },
        data: { estado: "INACTIVA" },
      });
      return empresa;
    });
    res.json(item);
  } catch {
    res.status(404).json({ error: "Empresa no encontrada" });
  }
});

/** Reactiva la empresa y revierte el cascade de inactivación (usuarios EMPRESA, choferes, unidades). */
router.post("/:id/reactivar", ...write, async (req, res) => {
  try {
    const item = await prisma.$transaction(async (tx) => {
      const empresa = await tx.empresaTransporte.update({
        where: { id: req.params.id },
        data: { activo: true },
      });
      await tx.usuario.updateMany({
        where: { empresaId: empresa.id, rol: Role.EMPRESA },
        data: { estado: "ACTIVO" },
      });
      await tx.chofer.updateMany({
        where: { empresaId: empresa.id },
        data: { estado: "ACTIVO" },
      });
      await tx.camioneta.updateMany({
        where: { empresaId: empresa.id, estado: "INACTIVA" },
        data: { estado: "OPERATIVA", estadoDesde: null, estadoHasta: null },
      });
      return empresa;
    });
    res.json(item);
  } catch {
    res.status(404).json({ error: "Empresa no encontrada" });
  }
});

/** Activo / Inhabilitado / Inactivo. Inactivar hace cascade; volver desde inactiva lo revierte. */
router.post("/:id/estado", ...write, async (req: AuthedRequest, res) => {
  try {
    const estado = estadoEntidadFrom(req.body?.estado);
    if (!estado) {
      res.status(400).json({ error: "Estado inválido" });
      return;
    }
    const actual = await prisma.empresaTransporte.findUnique({ where: { id: req.params.id } });
    if (!actual) {
      res.status(404).json({ error: "Empresa no encontrada" });
      return;
    }
    const datos = datosInhabilitacionDe(req.body, req.user?.id);
    const programada =
      estado === "INHABILITADO" && esInhabilitacionFutura(datos.desde);

    if (estado === "ACTIVO" && actual.inhabilitada && datos.habilitadaEl) {
      if (datos.habilitadaEl.getTime() > hoyDateOnly().getTime()) {
        res.status(400).json({ error: "La fecha de habilitación no puede ser futura" });
        return;
      }
      const abierta = await prisma.inhabilitacion.findFirst({
        where: { empresaId: actual.id, cerradaAt: null },
        orderBy: { desde: "desc" },
      });
      if (abierta && datos.habilitadaEl.getTime() < abierta.desde.getTime()) {
        res.status(400).json({
          error: "La fecha de habilitación no puede ser anterior al inicio de la inhabilitación",
        });
        return;
      }
    }

    if (estado === "INACTIVO") {
      const check = await descuentosPendientesEmpresa(actual.nombre);
      if (!check.ok) {
        const preview = check.detalle.slice(0, 3).join("; ");
        const more =
          check.detalle.length > 3 ? ` (+${check.detalle.length - 3} más)` : "";
        res.status(400).json({
          error: `No se puede inactivar: hay descuentos pendientes (${preview}${more}). Liquidá o cancelá adelantos/préstamos antes.`,
        });
        return;
      }
    }

    if (programada) {
      await prisma.$transaction(async (tx) => {
        await sincronizarInhabilitacion(tx, "EMPRESA", actual.id, true, datos);
        await inhabilitarDependientesDeEmpresa(tx, actual.id, datos);
      });
      res.json(actual);
      return;
    }

    const item = await prisma.$transaction(async (tx) => {
      await sincronizarInhabilitacion(tx, "EMPRESA", actual.id, estado === "INHABILITADO", datos);
      if (estado === "INACTIVO") {
        await cerrarInhabilitacionesDeEmpresa(tx, actual.id, req.user?.id);
        await tx.usuario.updateMany({
          where: { empresaId: actual.id, rol: Role.EMPRESA },
          data: { estado: "INACTIVO" },
        });
        await tx.chofer.updateMany({
          where: { empresaId: actual.id },
          data: { estado: "INACTIVO" },
        });
        await tx.camioneta.updateMany({
          where: { empresaId: actual.id },
          data: { estado: "INACTIVA" },
        });
        return tx.empresaTransporte.update({
          where: { id: actual.id },
          data: { activo: false, inhabilitada: false },
        });
      }
      if (!actual.activo) {
        await tx.usuario.updateMany({
          where: { empresaId: actual.id, rol: Role.EMPRESA },
          data: { estado: "ACTIVO" },
        });
        await tx.chofer.updateMany({
          where: { empresaId: actual.id, estado: "INACTIVO" },
          data: { estado: "ACTIVO" },
        });
        await tx.camioneta.updateMany({
          where: { empresaId: actual.id, estado: "INACTIVA" },
          data: { estado: "OPERATIVA", estadoDesde: null, estadoHasta: null },
        });
      }
      if (estado === "INHABILITADO") {
        await inhabilitarDependientesDeEmpresa(tx, actual.id, datos);
      } else if (actual.inhabilitada) {
        await reactivarDependientesDeEmpresa(
          tx,
          actual.id,
          req.user?.id,
          datos.habilitadaEl
        );
      }
      return tx.empresaTransporte.update({
        where: { id: actual.id },
        data: { activo: true, inhabilitada: estado === "INHABILITADO" },
      });
    });
    res.json(item);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo cambiar el estado" });
  }
});

/** Borrado definitivo. Si hay pedidos u órdenes de taller, se bloquea (usar Inactivar). */
router.post("/:id/eliminar", ...write, async (req, res) => {
  try {
    const empresa = await prisma.empresaTransporte.findUnique({
      where: { id: req.params.id },
      include: {
        unidades: {
          select: {
            id: true,
            _count: { select: { pedidos: true, solicitudes: true } },
          },
        },
        choferes: {
          select: {
            id: true,
            _count: { select: { pedidos: true, solicitudes: true } },
          },
        },
      },
    });
    if (!empresa) {
      res.status(404).json({ error: "Empresa no encontrada" });
      return;
    }
    const bloqueada =
      empresa.unidades.some((u) => u._count.pedidos > 0 || u._count.solicitudes > 0) ||
      empresa.choferes.some((c) => c._count.pedidos > 0 || c._count.solicitudes > 0);
    if (bloqueada) {
      res.status(409).json({
        error:
          "No se puede eliminar: hay pedidos u órdenes de taller. Usá Inactivar para darla de baja sin perder historial.",
      });
      return;
    }

    const unidadIds = empresa.unidades.map((u) => u.id);
    const choferIds = empresa.choferes.map((c) => c.id);

    await prisma.$transaction(async (tx) => {
      await tx.asignacionFlota.deleteMany({ where: { empresaId: empresa.id } });
      if (unidadIds.length) {
        await tx.documentoEntidad.deleteMany({ where: { camionetaId: { in: unidadIds } } });
        await tx.kmRegistro.deleteMany({ where: { camionetaId: { in: unidadIds } } });
        await tx.registroMantenimiento.deleteMany({
          where: { camionetaId: { in: unidadIds } },
        });
        await tx.camioneta.deleteMany({ where: { id: { in: unidadIds } } });
      }
      if (choferIds.length) {
        await tx.documentoEntidad.deleteMany({ where: { choferId: { in: choferIds } } });
        await tx.usuario.updateMany({
          where: { choferId: { in: choferIds } },
          data: { choferId: null },
        });
        await tx.chofer.deleteMany({ where: { id: { in: choferIds } } });
      }
      await tx.usuario.deleteMany({
        where: { empresaId: empresa.id, rol: Role.EMPRESA },
      });
      await tx.usuario.updateMany({
        where: { empresaId: empresa.id },
        data: { empresaId: null },
      });
      await tx.empresaTransporte.delete({ where: { id: empresa.id } });
    });
    res.status(204).send();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo eliminar la empresa" });
  }
});

router.post("/:id/password", ...write, async (req, res) => {
  try {
    const empresa = await prisma.empresaTransporte.findUnique({
      where: { id: req.params.id },
    });
    if (!empresa) {
      res.status(404).json({ error: "Empresa no encontrada" });
      return;
    }
    const password = String(req.body?.password ?? "") || generateTempPassword();
    const hash = await bcrypt.hash(password, 10);
    const cuit = empresa.cuit.replace(/\D/g, "");

    let user = await prisma.usuario.findFirst({
      where: { empresaId: empresa.id, rol: Role.EMPRESA },
    });
    if (!user) {
      user = await prisma.usuario.create({
        data: {
          email: `empresa-${cuit}@acceso.vettore.local`,
          loginIdentificador: cuit,
          passwordHash: hash,
          rol: Role.EMPRESA,
          nombre: empresa.nombre,
          empresaId: empresa.id,
          debeCambiarPassword: true,
          estado: "ACTIVO",
        },
      });
    } else {
      await prisma.usuario.update({
        where: { id: user.id },
        data: {
          passwordHash: hash,
          debeCambiarPassword: true,
          estado: "ACTIVO",
          loginIdentificador: cuit,
        },
      });
    }
    res.json({ credencialTemporal: password });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo actualizar la contraseña" });
  }
});

export { router as empresasRouter };
