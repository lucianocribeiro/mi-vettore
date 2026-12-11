import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useAuth } from "../../auth/AuthContext";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Plus,
  X,
} from "../../components/icons";
import { MoneyInput } from "../../components/MoneyInput";
import { apiFetch, apiDownload, ApiError } from "../../lib/api";
import {
  isInternalOps,
  type Camioneta,
  type OtComentario,
  type Role,
  type TallerProveedor,
} from "../../types";
import { TalleresProveedoresPanel } from "./TalleresProveedoresPanel";

function todayInputDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const OT_STEPS = [
  { code: "solicitud", label: "Solicitud", owner: null as string | null, detail: "Ingreso de la orden de trabajo: unidad, problema y si puede circular." },
  { code: "presupuesto", label: "Presupuesto", owner: "Vettore", detail: "Cargá presupuestos por proveedor. Solo se muestran los subtotales por proveedor." },
  { code: "seleccion", label: "Selección", owner: "Vettore", detail: "Tildá los presupuestos aprobados. El importe no se edita. El total es el presupuesto aprobado." },
  { code: "ajuste", label: "Ajuste de importes", owner: "Vettore", detail: "Solo ítems tildados: editá importes y concepto. Se actualiza el presupuesto aprobado." },
  { code: "cierre", label: "Comparación y cierre", owner: "Vettore", detail: "Compará presupuesto aprobado vs importes editados y cerrá la OT." },
] as const;

function isAsignacionOPresupuestoStep(step: number) {
  return step === 1;
}

function isSeleccionStep(step: number) {
  return step === 2;
}

function isAjusteStep(step: number) {
  return step === 3;
}

function isCierreStep(step: number) {
  return step === 4;
}

function roleActionHint(
  rol?: Role | null,
  opts?: { esDuenoEmpresa?: boolean }
): string {
  if (opts?.esDuenoEmpresa || rol === "EMPRESA") {
    return "Tu panel de empresa: OT y montos de tu flota. Solo lectura del circuito interno de Vettore.";
  }
  if (rol === "CHOFER") {
    return "Tu rol: crear solicitudes y seguir el avance (sin montos). Podés comentar y enviar sugerencias.";
  }
  if (isInternalOps(rol)) {
    return "Tu rol Vettore: podés editar toda la OT (presupuesto, selección, ajuste, cierre) y avanzar etapas.";
  }
  return "Los permisos siguen el rol de tu sesión.";
}

type ClasificacionGasto = "MANO_OBRA" | "MATERIALES" | "OTRO";

const CLASIFICACION_LABEL: Record<ClasificacionGasto, string> = {
  MANO_OBRA: "Mano de obra",
  MATERIALES: "Materiales / repuestos",
  OTRO: "Otro (especificar)",
};

/**
 * Fecha de reparación de la OT (YYYY-MM-DD), igual que el Excel: la fecha de la OT;
 * OT viejas: la más reciente de sus ítems; si no, la de cierre o la de creación.
 */
function fechaReparacionOt(o: {
  fechaSiniestro?: string | null;
  items?: { fecha?: string | null }[];
  cerradaAt: string | null;
  createdAt?: string;
}): string {
  const items = (o.items ?? [])
    .map((i) => i.fecha)
    .filter((d): d is string => !!d)
    .sort()
    .reverse();
  const f = o.fechaSiniestro ?? items[0] ?? o.cerradaAt ?? o.createdAt ?? "";
  return f ? String(f).slice(0, 10) : "";
}

type OtItem = {
  id: string;
  tipo: "PRESUPUESTO" | "FACTURA" | "RENDICION";
  tallerProveedorId: string | null;
  tallerNombre: string;
  descripcion: string;
  importe: number;
  importeOriginal?: number | null;
  observacion: string | null;
  archivo: string | null;
  aprobado?: boolean;
  adicionalAjuste?: boolean;
  sugeridoEmpresa?: boolean;
  categoriaDiagnosticoId?: string | null;
  categoriaDiagnostico?: { id: string; nombre: string; nivel: number; padreId: string | null } | null;
  clasificacion?: ClasificacionGasto | null;
  clasificacionOtro?: string | null;
  /** Fecha de carga del ítem (ya no se pide: la fecha que vale es la de reparación de la OT). */
  fecha?: string | null;
};

type OtFactura = {
  id: string;
  archivo: string;
  tallerNombre: string;
  monto: number | null;
};

type OrdenTrabajo = {
  id: string;
  numeroOT: string;
  currentStep: number;
  maxStepReached?: number;
  urgente?: boolean;
  tallerAsignado: string | null;
  tallerProveedorId?: string | null;
  kmAlMomento?: number | null;
  /** Fecha de reparación de la OT (la única fecha; va al historial y a los Excel). Campo técnico: fechaSiniestro. */
  fechaSiniestro?: string | null;
  sugerenciaChofer?: string | null;
  sugerenciaArchivo?: string | null;
  montoAutorizado: number | null;
  /** Suma fija de todos los presupuestos al pactar la carga (no cambia al tildar). */
  presupuestoMonto?: number | null;
  valorAprobado: number | null;
  valorFinal: number | null;
  incrementoJustificacion: string | null;
  incrementoAprobadoAt?: string | null;
  facturaPDF: string | null;
  trabajoDescripcion: string | null;
  sinPresupuesto?: boolean;
  /** OT de taller externo (carga manual de Vettore). */
  externo?: boolean;
  cerradaAt: string | null;
  createdAt?: string;
  /** Solo los pagos ya registrados (PAGADO) de la OT. */
  movimientos?: { id: string }[];
  solicitud: {
    id: string;
    falla: string;
    detalle: string;
    solicitante: "CHOFER" | "ADMINISTRATIVO";
    habilitadaCircular?: boolean;
    inhabilitado: boolean;
    camioneta: {
      id: string;
      patente: string;
      asignaciones?: {
        empresa?: { id: string; nombre: string } | null;
      }[];
    };
    chofer: { id: string; nombre: string } | null;
  };
  items?: OtItem[];
  facturas?: OtFactura[];
  presupuestos?: { id: string; taller: string; monto: number; descripcion?: string | null; archivo: string | null }[];
  /** Concepto N1/N2/N3 a nivel OT (no por ítem). */
  diagnosticos?: {
    id: string;
    categoriaId: string;
    categoria?: {
      id: string;
      nombre: string;
      nivel: number;
      padreId: string | null;
    } | null;
  }[];
  totales?: { presupuesto: number; facturado: number; presupuestoTodos?: number };
  resumenChofer?: { presupuestoTotal: number; gastoReal: number };
  comentarios?: OtComentario[];
  auditorias?: { id: string; accion: string; createdAt: string; user?: { nombre: string | null; email: string } | null }[];
};

/** Hoja N3 de la OT; fallback a ítems (datos viejos). */
function otConceptoId(ot: OrdenTrabajo): string | null {
  const fromOt =
    ot.diagnosticos?.[0]?.categoriaId ??
    ot.diagnosticos?.[0]?.categoria?.id ??
    null;
  if (fromOt) return fromOt;
  const items = ot.items ?? [];
  const gasto = items.filter((i) => i.tipo === "FACTURA" || i.tipo === "RENDICION");
  const pool =
    gasto.length > 0
      ? gasto
      : items.filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado).length > 0
        ? items.filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado)
        : items.filter((i) => i.tipo === "PRESUPUESTO");
  for (const i of pool) {
    const id = i.categoriaDiagnosticoId ?? i.categoriaDiagnostico?.id;
    if (id) return id;
  }
  return null;
}

function canCreateSolicitud(rol?: Role | null) {
  return rol === "CHOFER" || rol === "EMPRESA" || isInternalOps(rol);
}

function canAdvanceFromStep(rol: Role | undefined, step: number) {
  if (!rol) return false;
  if (step === 0) return canCreateSolicitud(rol);
  if (step === 1 || step === 2 || step === 3) return isInternalOps(rol);
  return false;
}

function canReabrirOt(rol?: Role | null) {
  return isInternalOps(rol);
}

function isOps(rol?: Role | null) {
  return isInternalOps(rol);
}

function otEmpresaNombre(o: OrdenTrabajo): string {
  return (
    o.solicitud.camioneta.asignaciones?.[0]?.empresa?.nombre ??
    ""
  );
}

function otTallerNombre(o: OrdenTrabajo): string {
  const fromItems = o.items?.find((i) => i.tallerNombre?.trim())?.tallerNombre;
  const fromFacturas = o.facturas?.find((f) => f.tallerNombre?.trim())?.tallerNombre;
  const fromPresup = o.presupuestos?.find((p) => p.taller?.trim())?.taller;
  return (
    o.tallerAsignado?.trim() ||
    fromItems?.trim() ||
    fromFacturas?.trim() ||
    fromPresup?.trim() ||
    ""
  );
}

function money(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return "—";
  return `$${n.toLocaleString("es-AR")}`;
}

const MESES_CORTOS = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
] as const;

/** Fecha estilo mock cliente: 12-Oct-2026 */
function fmtOtFechaLista(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getDate()}-${MESES_CORTOS[d.getMonth()]}-${d.getFullYear()}`;
}

/** Ítems que alimentan el listado de proveedores/montos de la card. */
function otItemsParaLista(ot: OrdenTrabajo): OtItem[] {
  const all = ot.items ?? [];
  const gasto = all.filter((i) => i.tipo === "FACTURA" || i.tipo === "RENDICION");
  if (gasto.length > 0) return gasto;
  const aprobados = all.filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado);
  if (aprobados.length > 0) return aprobados;
  return all.filter((i) => i.tipo === "PRESUPUESTO");
}

function otTotalLista(ot: OrdenTrabajo): number | null {
  const t = ot.totales;
  if (t?.facturado && t.facturado > 0) return t.facturado;
  if (ot.valorFinal != null && ot.valorFinal > 0) return ot.valorFinal;
  if (t?.presupuesto && t.presupuesto > 0) return t.presupuesto;
  if (ot.valorAprobado != null && ot.valorAprobado > 0) return ot.valorAprobado;
  const sum = otItemsParaLista(ot).reduce(
    (a, i) => a + (Number.isFinite(i.importe) ? i.importe : 0),
    0
  );
  return sum > 0 ? sum : null;
}

function otPersonaLista(ot: OrdenTrabajo): string {
  return (
    ot.solicitud.chofer?.nombre?.trim() ||
    otEmpresaNombre(ot) ||
    "—"
  );
}

function otNivelesLista(
  ot: OrdenTrabajo,
  cats: { id: string; nombre: string; padreId: string | null; nivel: number }[]
): { n1: string; n2: string; n3: string } | null {
  const leafId = otConceptoId(ot);
  if (!leafId || cats.length === 0) return null;
  const byId = new Map(cats.map((c) => [c.id, c]));
  const chain: string[] = [];
  let cur = byId.get(leafId);
  while (cur) {
    chain.unshift(cur.nombre);
    cur = cur.padreId ? byId.get(cur.padreId) : undefined;
  }
  if (chain.length === 0) return null;
  return {
    n1: chain[0] ?? "",
    n2: chain[1] ?? "",
    n3: chain[2] ?? "",
  };
}

export function M7TalleresPage() {
  const { token, user, contextoAcceso } = useAuth();
  const rol = user?.rol;
  const esChofer = rol === "CHOFER";
  const esRolEmpresa = rol === "EMPRESA";
  /** Solo choferes (incl. dueño en modo empresa) navegan en solo lectura. Perfiles Vettore siempre editan. */
  const esDuenoEmpresa =
    esRolEmpresa ||
    (esChofer && !!(user?.esDuenoFlota && contextoAcceso === "EMPRESA"));
  const vistaChofer = esChofer && !esDuenoEmpresa;
  /** Empresa / chofer: panel propio, sin editar el circuito interno. */
  const vistaBrowse = esChofer || esRolEmpresa;

  const [pageTab, setPageTab] = useState<"ots" | "proveedores" | "cc">("ots");
  const [ots, setOts] = useState<OrdenTrabajo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** En celular: listado o detalle a pantalla completa (evita abrir abajo de 1000 OTs). */
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [filtroEstado, setFiltroEstado] = useState<"todas" | "abierta" | "cerrada">("abierta");
  const [filtroPatente, setFiltroPatente] = useState("");
  const [filtroEmpresa, setFiltroEmpresa] = useState("");
  const [filtroTaller, setFiltroTaller] = useState("");
  const [filtroDesde, setFiltroDesde] = useState("");
  const [filtroHasta, setFiltroHasta] = useState("");
  const [talleres, setTalleres] = useState<TallerProveedor[]>([]);
  const [diagCats, setDiagCats] = useState<
    { id: string; nombre: string; padreId: string | null; nivel: number }[]
  >([]);
  const [exportando, setExportando] = useState(false);
  const [comentarioTexto, setComentarioTexto] = useState("");
  const [browseStep, setBrowseStep] = useState<number | null>(null);
  const [importeDrafts, setImporteDrafts] = useState<Record<string, number>>({});
  const [aprobadoDrafts, setAprobadoDrafts] = useState<Record<string, boolean>>({});
  const [confirmCerrar, setConfirmCerrar] = useState(false);
  const [confirmEliminarOt, setConfirmEliminarOt] = useState<OrdenTrabajo | null>(
    null
  );
  const [confirmSinPresupuesto, setConfirmSinPresupuesto] = useState(false);
  const [confirmAvanzarSinGuardar, setConfirmAvanzarSinGuardar] = useState(false);
  const puedeEditarTaller = isOps(rol);

  const [itemDesc, setItemDesc] = useState("");
  const [itemImp, setItemImp] = useState("");
  const [itemObs, setItemObs] = useState("");
  const [itemTallerId, setItemTallerId] = useState("");
  const [itemFormDirty, setItemFormDirty] = useState(false);
  const itemSaveRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerItemSave = useCallback((fn: (() => Promise<boolean>) | null) => {
    itemSaveRef.current = fn;
  }, []);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const data = await apiFetch<{ ots: OrdenTrabajo[] }>("/api/talleres", {}, token);
      setOts(data.ots);
      if (isOps(rol)) {
        const t = await apiFetch<TallerProveedor[]>("/api/talleres-proveedores", {}, token);
        setTalleres(t.filter((x) => x.activo));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Error al cargar OT");
    } finally {
      setLoading(false);
    }
  }, [token, rol, contextoAcceso]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!token) return;
    void apiFetch<
      { id: string; nombre: string; padreId: string | null; nivel: number }[]
    >("/api/diagnostico/categorias", {}, token)
      .then(setDiagCats)
      .catch(() => setDiagCats([]));
  }, [token]);

  useEffect(() => {
    setSelectedId(null);
    setFiltroEstado("abierta");
    setFiltroPatente("");
    setFiltroEmpresa("");
    setFiltroTaller("");
    setBrowseStep(null);
  }, [contextoAcceso]);

  const visibleOts = useMemo(() => {
    const patenteQ = filtroPatente.trim().toLowerCase();
    const empresaQ = filtroEmpresa.trim().toLowerCase();
    const tallerQ = filtroTaller.trim().toLowerCase();
    return ots.filter((o) => {
      if (filtroEstado === "abierta" && o.cerradaAt) return false;
      if (filtroEstado === "cerrada" && !o.cerradaAt) return false;
      if (
        patenteQ &&
        !o.solicitud.camioneta.patente.toLowerCase().includes(patenteQ)
      ) {
        return false;
      }
      if (empresaQ && !otEmpresaNombre(o).toLowerCase().includes(empresaQ)) {
        return false;
      }
      if (tallerQ && !otTallerNombre(o).toLowerCase().includes(tallerQ)) {
        return false;
      }
      if (filtroDesde || filtroHasta) {
        const f = fechaReparacionOt(o);
        if (!f) return false;
        if (filtroDesde && f < filtroDesde) return false;
        if (filtroHasta && f > filtroHasta) return false;
      }
      return true;
    });
  }, [ots, filtroEstado, filtroPatente, filtroEmpresa, filtroTaller, filtroDesde, filtroHasta]);

  useEffect(() => {
    if (visibleOts.length === 0) {
      if (selectedId) setSelectedId(null);
      return;
    }
    if (!visibleOts.some((o) => o.id === selectedId)) {
      setSelectedId(visibleOts[0].id);
    }
  }, [visibleOts, selectedId]);

  const otCounts = useMemo(
    () => ({
      total: ots.length,
      abiertas: ots.filter((o) => !o.cerradaAt).length,
      cerradas: ots.filter((o) => !!o.cerradaAt).length,
    }),
    [ots]
  );

  const ot = visibleOts.find((o) => o.id === selectedId) ?? visibleOts[0] ?? null;
  useEffect(() => {
    if (ot && !selectedId) setSelectedId(ot.id);
  }, [ot, selectedId]);

  useEffect(() => {
    if (!ot) return;
    setBrowseStep(null);
    setImporteDrafts({});
    setAprobadoDrafts({});
    setConfirmCerrar(false);
    setConfirmSinPresupuesto(false);
    setConfirmAvanzarSinGuardar(false);
  }, [ot?.id]);

  const displayStep = browseStep ?? ot?.currentStep ?? 0;
  const furthestStep = ot
    ? Math.max(ot.maxStepReached ?? 0, ot.currentStep)
    : 0;
  const maxBrowseStep = ot
    ? ot.cerradaAt
      ? OT_STEPS.length - 1
      : furthestStep
    : 0;
  /** Ops y browse (chofer/empresa): flechas locales. */
  const puedeBrowsePasos = true;
  const editandoPasoActual =
    !vistaBrowse &&
    !!ot &&
    !ot.cerradaAt &&
    displayStep === ot.currentStep;
  const ocultarMontos = vistaChofer;
  const hayCambiosPendientes = useMemo(() => {
    if (!ot) return false;
    if (itemFormDirty) return true;
    const items = ot.items ?? [];
    if (
      Object.entries(aprobadoDrafts).some(([id, draft]) => {
        const item = items.find((i) => i.id === id);
        return !!item && !!item.aprobado !== draft;
      })
    ) {
      return true;
    }
    return Object.entries(importeDrafts).some(([id, draft]) => {
      if (!Number.isFinite(draft) || draft < 0) return false;
      const item = items.find((i) => i.id === id);
      return !!item && item.importe !== draft;
    });
  }, [ot, importeDrafts, aprobadoDrafts, itemFormDirty]);

  useEffect(() => {
    setItemFormDirty(false);
    itemSaveRef.current = null;
    setAprobadoDrafts({});
    setImporteDrafts({});
  }, [ot?.id, displayStep]);

  function replaceOt(updated: OrdenTrabajo) {
    setOts((prev) =>
      prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o))
    );
    setImporteDrafts({});
    setAprobadoDrafts({});
  }

  async function call(path: string, init: RequestInit) {
    if (!token || !ot) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await apiFetch<OrdenTrabajo>(path, init, token);
      replaceOt(updated);
      return updated;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Error");
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** Guarda lo pendiente de la etapa actual (ítem en edición, tildes e importes). */
  async function guardarPaso(): Promise<{ ok: boolean; guardoItem: boolean }> {
    if (!ot) return { ok: false, guardoItem: false };
    setBusy(true);
    let guardoItem = false;
    try {
      if (itemSaveRef.current && itemFormDirty) {
        const ok = await itemSaveRef.current();
        if (!ok) {
          setError("Completá los campos obligatorios del ítem para guardar");
          return { ok: false, guardoItem };
        }
        guardoItem = true;
      }

      let needReload = false;
      for (const [id, aprobado] of Object.entries(aprobadoDrafts)) {
        const item = (ot.items ?? []).find((i) => i.id === id);
        if (!item || !!item.aprobado === aprobado) continue;
        await apiFetch(
          `/api/talleres/${ot.id}/items/${id}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              aprobado,
              sugeridoEmpresa: aprobado,
            }),
          },
          token!
        );
        needReload = true;
      }

      if (isAjusteStep(ot.currentStep) && !ot.sinPresupuesto) {
        for (const [id, draft] of Object.entries(importeDrafts)) {
          if (!Number.isFinite(draft) || draft < 0) continue;
          const item = (ot.items ?? []).find((i) => i.id === id);
          if (!item || item.importe === draft) continue;
          await apiFetch(
            `/api/talleres/${ot.id}/items/${id}`,
            {
              method: "PATCH",
              body: JSON.stringify({ importe: draft }),
            },
            token!
          );
          needReload = true;
        }
      }

      if (needReload) await load();
      setAprobadoDrafts({});
      setImporteDrafts({});
      return { ok: true, guardoItem };
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Error al guardar");
      return { ok: false, guardoItem };
    } finally {
      setBusy(false);
    }
  }

  /** Ops: vuelve a una etapa ya recorrida para poder editarla. */
  async function irAEtapaParaEditar(step: number) {
    if (!ot || !puedeEditarTaller || ot.cerradaAt) {
      setBrowseStep(step);
      return;
    }
    if (step === ot.currentStep) {
      setBrowseStep(null);
      return;
    }
    if (step < 0 || step > ot.currentStep) {
      setBrowseStep(step);
      return;
    }
    const updated = await call(`/api/talleres/${ot.id}/ir-a-etapa`, {
      method: "POST",
      body: JSON.stringify({ step }),
    });
    if (updated) setBrowseStep(null);
  }

  async function exportarExcel() {
    if (!token) return;
    setExportando(true);
    try {
      const qs = new URLSearchParams();
      if (filtroDesde) qs.set("desde", filtroDesde);
      if (filtroHasta) qs.set("hasta", filtroHasta);
      if (filtroEmpresa.trim()) qs.set("empresa", filtroEmpresa.trim());
      if (filtroPatente.trim()) qs.set("patente", filtroPatente.trim());
      if (filtroEstado !== "todas") qs.set("estado", filtroEstado);
      const q = qs.toString();
      await apiDownload(
        `/api/talleres/export${q ? `?${q}` : ""}`,
        token,
        "talleres_ot.xlsx"
      );
    } finally {
      setExportando(false);
    }
  }

  async function eliminarOtConfirmada() {
    if (!token || !confirmEliminarOt) return;
    const id = confirmEliminarOt.id;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/talleres/${id}`, { method: "DELETE" }, token);
      setOts((prev) => prev.filter((o) => o.id !== id));
      if (selectedId === id) {
        setSelectedId(null);
        setMobileDetailOpen(false);
      }
      setConfirmEliminarOt(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo eliminar la OT");
      setConfirmEliminarOt(null);
    } finally {
      setBusy(false);
    }
  }

  const itemsAll = ot?.items ?? [];
  const itemsPresupuesto = itemsAll.filter((i) => i.tipo === "PRESUPUESTO");
  /** Solo ítems tildados (aprobado) — cambia al marcar / editar. */
  const totTildados = itemsPresupuesto
    .filter((i) =>
      aprobadoDrafts[i.id] !== undefined ? aprobadoDrafts[i.id] : i.aprobado === true
    )
    .reduce((a, i) => {
      const draft = importeDrafts[i.id];
      const val =
        draft !== undefined && Number.isFinite(draft)
          ? draft
          : Number.isFinite(i.importe)
            ? i.importe
            : 0;
      return a + val;
    }, 0);
  /**
   * Presupuesto aprobado: en selección = suma tildados en vivo;
   * después del avance queda en valorAprobado (congelado).
   * En ajuste, el total editado es totTildados (importes actuales).
   */
  const totOriginalTildados = itemsPresupuesto
    .filter(
      (i) =>
        !i.adicionalAjuste &&
        (aprobadoDrafts[i.id] !== undefined ? aprobadoDrafts[i.id] : i.aprobado === true)
    )
    .reduce((a, i) => {
      const v = i.importeOriginal ?? i.importe;
      return a + (Number.isFinite(v) ? v : 0);
    }, 0);
  const presupuestoAprobadoFijo =
    ot?.valorAprobado != null && ot.valorAprobado > 0
      ? ot.valorAprobado
      : totOriginalTildados;
  const enSeleccion = isSeleccionStep(ot?.currentStep ?? -1);
  const enAjuste = isAjusteStep(ot?.currentStep ?? -1);
  const enCierre = isCierreStep(ot?.currentStep ?? -1);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-[var(--vl-heading)] sm:text-xl">
            {isOps(rol) ? "Taller interno · órdenes de trabajo" : "Talleres y órdenes de trabajo"}
          </h1>
          <p className="mt-1 text-xs font-medium text-[#1e4080] dark:text-sky-300">
            {roleActionHint(rol, {
              esDuenoEmpresa,
            })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isOps(rol) && (
            <button type="button" onClick={() => void exportarExcel()} disabled={exportando} className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-[var(--vl-card-border)] px-3 text-xs font-medium">
              <Download size={13} /> {exportando ? "Exportando…" : "Excel"}
            </button>
          )}
          {canCreateSolicitud(rol) && pageTab === "ots" && (
            <button type="button" onClick={() => setShowForm(true)} className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-slate-900 px-3 text-xs font-medium text-white dark:bg-slate-100 dark:text-slate-900">
              <Plus size={13} /> Nueva solicitud
            </button>
          )}
        </div>
      </div>

      {isOps(rol) && (
        <div className="mb-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => setPageTab("ots")} className={`rounded-full border px-3 py-1 text-xs font-medium ${pageTab === "ots" ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900" : "border-[var(--vl-card-border)]"}`}>
            Órdenes
          </button>
          <button type="button" onClick={() => setPageTab("proveedores")} className={`rounded-full border px-3 py-1 text-xs font-medium ${pageTab === "proveedores" ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900" : "border-[var(--vl-card-border)]"}`}>
            Proveedores
          </button>
          <button type="button" onClick={() => setPageTab("cc")} className={`rounded-full border px-3 py-1 text-xs font-medium ${pageTab === "cc" ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900" : "border-[var(--vl-card-border)]"}`}>
            Cuenta corriente
          </button>
        </div>
      )}

      {(pageTab === "proveedores" || pageTab === "cc") && isOps(rol) ? (
        <TalleresProveedoresPanel vista={pageTab === "cc" ? "cc" : "abm"} />
      ) : (
        <>
          {loading && <p className="text-sm text-[var(--vl-text-muted)]">Cargando…</p>}
          {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
          {!loading && (
            <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
              <div
                className={`space-y-3 ${mobileDetailOpen ? "hidden lg:block" : ""}`}
              >
                <div className="space-y-2 rounded-lg border border-[var(--vl-card-border)] p-2">
                  <p className="px-0.5 text-[10px] text-[var(--vl-text-muted)]">
                    {otCounts.total} órdenes
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setFiltroEstado("todas")}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                        filtroEstado === "todas"
                          ? "border-slate-700 bg-slate-700 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900"
                          : "border-[var(--vl-card-border)] text-[var(--vl-text-muted)]"
                      }`}
                    >
                      Todas ({otCounts.total})
                    </button>
                    <button
                      type="button"
                      onClick={() => setFiltroEstado("abierta")}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                        filtroEstado === "abierta"
                          ? "border-amber-600 bg-amber-500/20 text-amber-900 dark:border-amber-400 dark:text-amber-100"
                          : "border-[var(--vl-card-border)] text-[var(--vl-text-muted)]"
                      }`}
                    >
                      Abiertas ({otCounts.abiertas})
                    </button>
                    <button
                      type="button"
                      onClick={() => setFiltroEstado("cerrada")}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                        filtroEstado === "cerrada"
                          ? "border-emerald-600 bg-emerald-500/20 text-emerald-900 dark:border-emerald-400 dark:text-emerald-100"
                          : "border-[var(--vl-card-border)] text-[var(--vl-text-muted)]"
                      }`}
                    >
                      Cerradas ({otCounts.cerradas})
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    <input
                      type="search"
                      value={filtroPatente}
                      onChange={(e) => setFiltroPatente(e.target.value)}
                      placeholder="Buscar patente…"
                      className="w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-xs"
                    />
                    {!esDuenoEmpresa && (
                      <input
                        type="search"
                        value={filtroEmpresa}
                        onChange={(e) => setFiltroEmpresa(e.target.value)}
                        placeholder="Buscar empresa de transporte…"
                        className="w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-xs"
                      />
                    )}
                    {isOps(rol) && (
                      <input
                        type="search"
                        value={filtroTaller}
                        onChange={(e) => setFiltroTaller(e.target.value)}
                        placeholder="Buscar taller / proveedor…"
                        className="w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-xs"
                      />
                    )}
                    {isOps(rol) && (
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="block text-[10px] text-[var(--vl-text-muted)]">
                          Desde (reparación)
                          <input
                            type="date"
                            value={filtroDesde}
                            onChange={(e) => setFiltroDesde(e.target.value)}
                            className="mt-0.5 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-xs"
                          />
                        </label>
                        <label className="block text-[10px] text-[var(--vl-text-muted)]">
                          Hasta (reparación)
                          <input
                            type="date"
                            value={filtroHasta}
                            onChange={(e) => setFiltroHasta(e.target.value)}
                            className="mt-0.5 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-xs"
                          />
                        </label>
                      </div>
                    )}
                    {(filtroPatente ||
                      filtroEmpresa ||
                      filtroTaller ||
                      filtroDesde ||
                      filtroHasta) && (
                      <p className="text-[10px] text-[var(--vl-text-muted)]">
                        {visibleOts.length} resultado{visibleOts.length === 1 ? "" : "s"}
                        {" · "}
                        <button
                          type="button"
                          className="underline"
                          onClick={() => {
                            setFiltroPatente("");
                            setFiltroEmpresa("");
                            setFiltroTaller("");
                            setFiltroDesde("");
                            setFiltroHasta("");
                          }}
                        >
                          Limpiar
                        </button>
                      </p>
                    )}
                  </div>
                </div>
                {visibleOts.length === 0 && (
                  <p className="rounded-lg border border-[var(--vl-card-border)] p-3 text-xs text-[var(--vl-text-muted)]">
                    No hay órdenes
                    {filtroEstado === "abierta"
                      ? " abiertas"
                      : filtroEstado === "cerrada"
                        ? " cerradas"
                        : ""}
                    {filtroPatente || filtroEmpresa || filtroTaller ? " con ese filtro" : ""}.
                  </p>
                )}
                {visibleOts.map((o) => {
                  const fechaIso = o.cerradaAt ?? o.createdAt;
                  const proveedores = groupByTaller(otItemsParaLista(o));
                  const total = otTotalLista(o);
                  const niveles = otNivelesLista(o, diagCats);
                  const paso = Math.min(
                    (o.currentStep ?? 0) + 1,
                    OT_STEPS.length
                  );
                  return (
                  <div
                    key={o.id}
                    className={`rounded-xl border p-3 ${selectedId === o.id ? "border-slate-900 dark:border-slate-100" : "border-[var(--vl-card-border)]"}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(o.id);
                        setMobileDetailOpen(true);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      className="w-full text-left text-xs text-[var(--vl-text)]"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-bold text-[var(--vl-heading)]">
                          {o.numeroOT}
                        </span>
                        <span className="text-sm font-bold text-[var(--vl-heading)]">
                          {o.solicitud.camioneta.patente}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-baseline justify-between gap-2 text-[var(--vl-text-muted)]">
                        <span>{fmtOtFechaLista(fechaIso)}</span>
                        <span>
                          {o.kmAlMomento != null
                            ? `${o.kmAlMomento.toLocaleString("es-AR")} km`
                            : "—"}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-baseline justify-between gap-2">
                        <span className="truncate">{otPersonaLista(o)}</span>
                        {!ocultarMontos && (
                          <span className="shrink-0 font-bold text-[var(--vl-heading)]">
                            {money(total)}
                          </span>
                        )}
                      </div>
                      {proveedores.length > 0 && (
                        <div className="mt-1.5 space-y-0.5 border-t border-[var(--vl-card-border)] pt-1.5">
                          {proveedores.map((g) => (
                            <div
                              key={g.nombre}
                              className="flex items-baseline justify-between gap-2 text-[var(--vl-text-muted)]"
                            >
                              <span className="min-w-0 truncate">{g.nombre}</span>
                              {!ocultarMontos && (
                                <span className="shrink-0 tabular-nums">
                                  {g.subtotal.toLocaleString("es-AR")}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {(niveles?.n1 || niveles?.n2 || niveles?.n3) && (
                        <div className="mt-1.5 space-y-0.5 text-[11px] text-[var(--vl-text-muted)]">
                          <div>
                            {[niveles.n1, niveles.n2, niveles.n3]
                              .filter(Boolean)
                              .join(" / ")}
                          </div>
                          {niveles.n2 ? <div>{niveles.n2}</div> : null}
                          {niveles.n3 ? <div>{niveles.n3}</div> : null}
                        </div>
                      )}
                      {!niveles?.n1 && o.solicitud.falla && (
                        <div className="mt-1.5 text-[11px] text-[var(--vl-text-muted)]">
                          {o.solicitud.falla}
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                        <span>
                          {o.cerradaAt
                            ? "Status Cerrado"
                            : `Status Abierta ${paso}/${OT_STEPS.length}`}
                        </span>
                        {o.urgente && (
                          <span className="rounded bg-red-100 px-1.5 text-red-800 dark:bg-red-950 dark:text-red-200">
                            Urgente
                          </span>
                        )}
                      </div>
                    </button>
                    {isOps(rol) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmEliminarOt(o);
                        }}
                        className="mt-2 text-[11px] font-medium text-red-700 underline dark:text-red-300"
                      >
                        Eliminar OT
                      </button>
                    )}
                  </div>
                  );
                })}
              </div>

              {ot && (
                <div
                  className={`rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-5 ${
                    mobileDetailOpen ? "" : "hidden lg:block"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setMobileDetailOpen(false)}
                    className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-[var(--vl-heading)] lg:hidden"
                  >
                    <ChevronLeft size={18} />
                    Volver al listado
                  </button>
                  <div className="text-xs text-[var(--vl-text-muted)]">
                    {ot.solicitud.camioneta.patente}
                    {ot.solicitud.chofer ? ` · ${ot.solicitud.chofer.nombre}` : ""}
                    {ot.kmAlMomento != null ? ` · ${ot.kmAlMomento.toLocaleString("es-AR")} km` : ""}
                    {ot.urgente ? " · urgente" : ""}
                  </div>
                  <h3 className="text-xl font-bold text-[var(--vl-heading)]">{ot.numeroOT}</h3>
                  <FallaOt
                    ot={ot}
                    token={token}
                    editable={isOps(rol)}
                    onSaved={replaceOt}
                    onError={setError}
                  />
                  <KmOt
                    ot={ot}
                    token={token}
                    editable={isOps(rol)}
                    onSaved={replaceOt}
                    onError={setError}
                  />
                  <FechaSiniestro
                    ot={ot}
                    token={token}
                    editable={puedeEditarTaller}
                    onSaved={replaceOt}
                    onError={setError}
                  />

                  {isOps(rol) && token && (
                    <CierreConceptosResumen
                      ot={ot}
                      token={token}
                      ocultarMontos={ocultarMontos}
                      editable={puedeEditarTaller}
                      onSaved={replaceOt}
                      onError={setError}
                      className="mt-3"
                    />
                  )}

                  <div className="my-5 flex items-center">
                    {OT_STEPS.map((s, i) => {
                      const reached = ot.cerradaAt || i <= furthestStep;
                      const done = ot.cerradaAt || i < furthestStep;
                      const active = i === displayStep;
                      return (
                      <div key={s.label} className="flex flex-1 items-center last:flex-none">
                        <button
                          type="button"
                          disabled={!puedeBrowsePasos || !reached}
                          title={s.label}
                          onClick={() => {
                            if (!puedeBrowsePasos || !reached) return;
                            // Volver a la etapa actual = modo edición (ops).
                            if (
                              !vistaBrowse &&
                              !ot.cerradaAt &&
                              i === ot.currentStep
                            ) {
                              setBrowseStep(null);
                            } else if (
                              !vistaBrowse &&
                              !ot.cerradaAt &&
                              puedeEditarTaller &&
                              i < ot.currentStep
                            ) {
                              void irAEtapaParaEditar(i);
                            } else {
                              setBrowseStep(i);
                            }
                          }}
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                            done && !active
                              ? "bg-emerald-500 text-white"
                              : active
                                ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                                : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          } ${puedeBrowsePasos && reached ? "cursor-pointer" : ""}`}
                        >
                          {done && !active ? <Check size={13} /> : i + 1}
                        </button>
                        {i < OT_STEPS.length - 1 && <div className={`h-0.5 flex-1 ${done || (ot.cerradaAt && i < displayStep) ? "bg-emerald-400" : "bg-slate-100"}`} />}
                      </div>
                      );
                    })}
                  </div>

                  <div className="rounded-lg bg-slate-50 p-4 dark:bg-slate-900/40">
                    <div className="text-sm font-semibold">{OT_STEPS[displayStep]?.label}</div>
                    <p className="mt-1 text-sm text-[var(--vl-text-muted)]">{OT_STEPS[displayStep]?.detail}</p>
                    {OT_STEPS[displayStep]?.owner && (
                      <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">Habitual: {OT_STEPS[displayStep].owner}</p>
                    )}

                    {(vistaBrowse || !editandoPasoActual) && (
                      <div className="mt-4 rounded-xl border border-[var(--vl-card-border)] bg-slate-100/80 p-3 opacity-90 dark:bg-slate-900/50">
                        <p className="text-sm font-semibold text-[var(--vl-heading)]">
                          {vistaChofer
                            ? "Solo lectura · sin montos"
                            : vistaBrowse
                              ? "Solo lectura · ves montos"
                              : "Vista de etapa (sin editar)"}
                        </p>
                        <p className="mt-1 text-xs text-[var(--vl-text-muted)]">
                          Usá las flechas para recorrer el proceso
                          {vistaChofer
                            ? " (sin montos; la empresa de transporte sí los ve)"
                            : vistaBrowse
                              ? " (montos visibles; no podés editar)"
                              : ""}
                          . Etapa real:{" "}
                          <strong>
                            {ot.cerradaAt
                              ? "Cerrada"
                              : OT_STEPS[ot.currentStep]?.label ?? "—"}
                          </strong>
                          . Mirás:{" "}
                          <strong>{OT_STEPS[displayStep]?.label ?? "—"}</strong>.
                        </p>
                        {!vistaBrowse &&
                          !ot.cerradaAt &&
                          displayStep < ot.currentStep &&
                          puedeEditarTaller && (
                            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                              <button
                                type="button"
                                disabled={busy}
                                className="inline-flex min-h-10 items-center justify-center rounded-lg border-2 border-[#1e4080] bg-[#1e4080] px-3 text-xs font-semibold text-white disabled:opacity-50"
                                onClick={() => {
                                  void irAEtapaParaEditar(displayStep);
                                }}
                              >
                                Editar esta etapa
                              </button>
                              <button
                                type="button"
                                className="inline-flex min-h-10 items-center justify-center rounded-lg border border-[var(--vl-card-border)] px-3 text-xs font-semibold text-[var(--vl-heading)]"
                                onClick={() => setBrowseStep(null)}
                              >
                                Ir a la etapa actual
                              </button>
                            </div>
                          )}
                        {!vistaBrowse &&
                          !ot.cerradaAt &&
                          displayStep > ot.currentStep && (
                            <button
                              type="button"
                              className="mt-2 text-xs font-semibold text-[#1e4080] underline"
                              onClick={() => setBrowseStep(null)}
                            >
                              Ir a la etapa actual para editar
                            </button>
                          )}
                      </div>
                    )}

                    <div className="mt-4 space-y-4">
                      {ot.sugerenciaChofer && (
                        <div className="rounded-md border border-sky-200 bg-sky-50 p-2 text-xs text-sky-950 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100">
                          <strong>Sugerencia del chofer:</strong> {ot.sugerenciaChofer}
                        </div>
                      )}

                      {ot.tallerAsignado && (
                        <p className="text-xs text-[var(--vl-text-muted)]">
                          Taller referido: <strong>{ot.tallerAsignado}</strong>
                        </p>
                      )}

                      {isAsignacionOPresupuestoStep(displayStep) && (
                        vistaChofer ? (
                          <p className="rounded-lg border border-[var(--vl-card-border)] bg-slate-100/80 p-3 text-xs text-[var(--vl-text-muted)] dark:bg-slate-900/50">
                            El presupuesto lo carga el equipo de Vettore. Acá solo ves el avance de la OT.
                          </p>
                        ) : (
                        <div className="space-y-3">
                          {editandoPasoActual && !puedeEditarTaller && (
                            <div className="rounded-lg border border-slate-300 bg-slate-100/90 px-3 py-2 text-xs text-slate-700 dark:border-slate-600 dark:bg-slate-800/80 dark:text-slate-200">
                              <strong>Solo lectura.</strong> No podés editar presupuestos
                              (campos en gris). Usá las flechas para moverte entre etapas.
                            </div>
                          )}
                          <ItemsEditor
                            ot={ot}
                            token={token!}
                            talleres={talleres}
                            tipo="PRESUPUESTO"
                            lockTipo
                            showAprobado={false}
                            hideTotal
                            showSubtotales
                            requireClasif
                            readOnly={!editandoPasoActual || !puedeEditarTaller}
                            desc={itemDesc}
                            setDesc={setItemDesc}
                            imp={itemImp}
                            setImp={setItemImp}
                            obs={itemObs}
                            setObs={setItemObs}
                            tallerId={itemTallerId}
                            setTallerId={setItemTallerId}
                            busy={busy}
                            onSaved={(updated) => {
                              replaceOt(updated);
                              setItemFormDirty(false);
                            }}
                            onError={setError}
                            onDirtyChange={setItemFormDirty}
                            onRegisterSave={registerItemSave}
                          />
                          {editandoPasoActual && puedeEditarTaller && (
                            <div className="rounded-lg border border-dashed border-[var(--vl-card-border)] p-3">
                              <p className="text-xs text-[var(--vl-text-muted)]">
                                Guardá cada ítem con «Guardar ítem». Si hay ítems cargados,
                                Continuar va a <strong>selección</strong>. Si no hay ninguno,
                                salta la selección (sin presupuesto) y va a{" "}
                                <strong>ajuste de importes</strong>.
                              </p>
                              {(ot.items ?? []).filter((i) => i.tipo === "PRESUPUESTO").length ===
                                0 && (
                                <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-300">
                                  Sin ítems: al continuar se marca sin presupuesto y se saltea
                                  la selección.
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                        )
                      )}

                      {isSeleccionStep(displayStep) && !ot.sinPresupuesto && (
                        vistaChofer ? (
                          <p className="rounded-lg border border-[var(--vl-card-border)] bg-slate-100/80 p-3 text-xs text-[var(--vl-text-muted)] dark:bg-slate-900/50">
                            Vettore está eligiendo los presupuestos aprobados. Sin detalle de montos.
                          </p>
                        ) : (
                        <SeleccionChecklist
                          ot={ot}
                          soloLectura={!editandoPasoActual || !puedeEditarTaller}
                          ocultarMontos={ocultarMontos}
                          esEmpresa={
                            esDuenoEmpresa
                          }
                          aprobadoDrafts={aprobadoDrafts}
                          setAprobadoDraft={setAprobadoDrafts}
                        />
                        )
                      )}

                      {isSeleccionStep(displayStep) && ot.sinPresupuesto && (
                        <p className="text-xs text-[var(--vl-text-muted)]">
                          Esta OT está sin presupuesto: la selección se omitió.
                        </p>
                      )}

                      {(isAsignacionOPresupuestoStep(displayStep) || isSeleccionStep(displayStep)) &&
                        ot.sinPresupuesto &&
                        !vistaChofer &&
                        (ot.items ?? []).some((i) => i.tipo !== "PRESUPUESTO") && (
                          <div className="space-y-2">
                            <p className="rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
                              <strong>Sin presupuesto.</strong> El gasto se cargó en <strong>Ajuste</strong>; se edita en esa etapa.
                            </p>
                            <ItemsEditor
                              ot={ot}
                              token={token!}
                              talleres={talleres}
                              tipo="FACTURA"
                              lockTipo
                              readOnly
                              desc=""
                              setDesc={() => {}}
                              imp=""
                              setImp={() => {}}
                              obs=""
                              setObs={() => {}}
                              tallerId=""
                              setTallerId={() => {}}
                              busy={busy}
                              onSaved={replaceOt}
                              onError={setError}
                            />
                          </div>
                        )}


                      {isAjusteStep(displayStep) && (
                        vistaChofer ? (
                          <p className="rounded-lg border border-[var(--vl-card-border)] bg-slate-100/80 p-3 text-xs text-[var(--vl-text-muted)] dark:bg-slate-900/50">
                            {ot.sinPresupuesto
                              ? "El equipo está cargando el gasto (sin presupuesto previo)."
                              : "El equipo está ajustando importes. Sin detalle de montos."}
                          </p>
                        ) : ot.sinPresupuesto ? (
                          <div className="space-y-3">
                            <p className="rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
                              <strong>Sin presupuesto.</strong> Cargá el importe del gasto acá.
                              No se compara contra un presupuesto aprobado.
                            </p>
                            {/* Arbolito N1/N2/N3 también sin presupuesto: es obligatorio para pasar al cierre. */}
                            <CierreConceptosResumen
                              ot={ot}
                              token={token!}
                              editable={editandoPasoActual && puedeEditarTaller}
                              onSaved={replaceOt}
                              onError={setError}
                              className="rounded-lg border border-[var(--vl-card-border)] p-3"
                            />
                            <ItemsEditor
                              ot={ot}
                              token={token!}
                              talleres={talleres}
                              tipo="FACTURA"
                              lockTipo
                              requireClasif
                              readOnly={!editandoPasoActual || !puedeEditarTaller}
                              desc={itemDesc}
                              setDesc={setItemDesc}
                              imp={itemImp}
                              setImp={setItemImp}
                              obs={itemObs}
                              setObs={setItemObs}
                              tallerId={itemTallerId}
                              setTallerId={setItemTallerId}
                              busy={busy}
                              onSaved={(updated) => {
                                replaceOt(updated);
                                setItemFormDirty(false);
                              }}
                              onError={setError}
                              onDirtyChange={setItemFormDirty}
                              onRegisterSave={registerItemSave}
                            />
                          </div>
                        ) : (
                          <AjusteImportesChecklist
                            ot={ot}
                            token={token!}
                            talleres={talleres}
                            onSaved={replaceOt}
                            importeDrafts={importeDrafts}
                            setImporteDraft={setImporteDrafts}
                            readOnly={!editandoPasoActual || !puedeEditarTaller}
                            ocultarMontos={false}
                            onDirtyChange={setItemFormDirty}
                            onRegisterSave={registerItemSave}
                          />
                        )
                      )}

                      {isCierreStep(displayStep) && (
                        vistaChofer ? (
                          <p className="rounded-lg border border-[var(--vl-card-border)] bg-slate-100/80 p-3 text-xs text-[var(--vl-text-muted)] dark:bg-slate-900/50">
                            {ot.cerradaAt
                              ? "La OT está cerrada. El detalle de montos lo ve Vettore."
                              : "La OT está en comparación y cierre. Sin detalle de montos."}
                          </p>
                        ) : (
                        <div className="space-y-3">
                          {!ocultarMontos && <DetallePorItem ot={ot} />}
                          {ot.sinPresupuesto ? (
                            <div className="rounded-lg border border-[var(--vl-card-border)] p-4">
                              <p className="text-xs font-semibold text-[var(--vl-heading)]">
                                Cierre · sin presupuesto
                              </p>
                              <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                                {ocultarMontos
                                  ? "Orden en cierre. Los montos los ve el equipo de Vettore."
                                  : "Esta OT está marcada sin presupuesto: no hay comparación contra $0. Revisá el gasto cargado y cerrá la OT."}
                              </p>
                              {!ocultarMontos && (
                                <div className="mt-3 rounded-md bg-slate-100/80 p-3 dark:bg-slate-900/50">
                                  <div className="text-[10px] uppercase text-[var(--vl-text-muted)]">
                                    Importe cargado
                                  </div>
                                  <div className="mt-1 text-lg font-bold">
                                    {totTildados > 0 || (ot.valorFinal ?? 0) > 0
                                      ? money(
                                          totTildados > 0
                                            ? totTildados
                                            : Number(ot.valorFinal) || 0
                                        )
                                      : money(
                                          (ot.items ?? [])
                                            .filter((i) => i.tipo !== "PRESUPUESTO")
                                            .reduce((a, i) => a + (i.importe || 0), 0)
                                        )}
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="rounded-lg border border-[var(--vl-card-border)] p-4">
                              <p className="text-xs font-semibold text-[var(--vl-heading)]">
                                Comparación y cierre
                              </p>
                              <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                                {ocultarMontos
                                  ? "Comparación de presupuesto vs gasto (montos ocultos para chofer)."
                                  : "Presupuesto original (fijo al seleccionar) vs gasto total. Verde si el original supera el gasto; rojo al revés."}
                              </p>
                              {!ocultarMontos && (
                                <>
                                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                    <div className="rounded-md bg-slate-100/80 p-3 dark:bg-slate-900/50">
                                      <div className="text-[10px] uppercase text-[var(--vl-text-muted)]">
                                        Presupuesto original
                                      </div>
                                      <div className="mt-1 text-lg font-bold">
                                        {presupuestoAprobadoFijo > 0
                                          ? money(presupuestoAprobadoFijo)
                                          : "—"}
                                      </div>
                                    </div>
                                    <div className="rounded-md bg-slate-100/80 p-3 dark:bg-slate-900/50">
                                      <div className="text-[10px] uppercase text-[var(--vl-text-muted)]">
                                        Gasto total
                                      </div>
                                      <div className="mt-1 text-lg font-bold">
                                        {totTildados > 0 ? money(totTildados) : "—"}
                                      </div>
                                    </div>
                                  </div>
                                  {presupuestoAprobadoFijo > 0 && totTildados > 0 && (
                                    <p
                                      className={`mt-3 text-sm font-semibold ${
                                        presupuestoAprobadoFijo >= totTildados
                                          ? "text-emerald-600 dark:text-emerald-400"
                                          : "text-red-600 dark:text-red-400"
                                      }`}
                                    >
                                      Diferencia:{" "}
                                      {money(presupuestoAprobadoFijo - totTildados)}
                                      {presupuestoAprobadoFijo > totTildados
                                        ? " (presupuesto mayor al gasto)"
                                        : presupuestoAprobadoFijo < totTildados
                                          ? " (gasto supera el presupuesto)"
                                          : " (coinciden)"}
                                    </p>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                        )
                      )}

                      {!vistaBrowse && (ot.auditorias?.length ?? 0) > 0 && editandoPasoActual && (
                        <details className="text-xs text-[var(--vl-text-muted)]">
                          <summary>Registro de acciones ({ot.auditorias!.length})</summary>
                          <ul className="mt-1 space-y-1">
                            {ot.auditorias!.map((a) => (
                              <li key={a.id}>{new Date(a.createdAt).toLocaleString("es-AR")} · {a.user?.nombre || a.user?.email} · {a.accion}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  </div>

                  {!vistaBrowse &&
                    !ocultarMontos &&
                    !isAsignacionOPresupuestoStep(displayStep) &&
                    !ot.sinPresupuesto &&
                    editandoPasoActual && (
                  <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                    <div className="rounded-xl border p-3">
                      <div className="text-xs text-[var(--vl-text-muted)]">
                        {enSeleccion ? "Gasto total" : "Presupuesto original"}
                      </div>
                      <div className="text-base font-bold">
                        {(enSeleccion ? totTildados : presupuestoAprobadoFijo) > 0
                          ? money(enSeleccion ? totTildados : presupuestoAprobadoFijo)
                          : "—"}
                      </div>
                      <p className="mt-0.5 text-[10px] text-[var(--vl-text-muted)]">
                        {enSeleccion
                          ? "Suma de ítems tildados (importe bloqueado)"
                          : enAjuste
                            ? "Fijo al salir de selección · abajo el gasto total"
                            : "Fijo al seleccionar · se compara con importes editados"}
                      </p>
                      {(enAjuste || enCierre) && (
                        <div className="mt-3 border-t border-[var(--vl-card-border)] pt-3">
                          <div className="text-sm font-semibold text-[var(--vl-heading)]">
                            Gasto total
                          </div>
                          <div className="mt-1 text-xl font-bold tracking-tight text-[var(--vl-heading)]">
                            {totTildados > 0 ? money(totTildados) : "—"}
                          </div>
                          <p className="mt-0.5 text-[10px] text-[var(--vl-text-muted)]">
                            {enAjuste
                              ? "Se actualiza al editar importes"
                              : "Suma actual de ítems aprobados"}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                  )}

                  {(vistaBrowse || !ot.cerradaAt || displayStep < maxBrowseStep || displayStep > 0) && (
                    <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-stretch">
                      {displayStep > 0 && (
                        <button
                          type="button"
                          aria-label="Anterior"
                          onClick={() => {
                            const next = displayStep - 1;
                            if (
                              !vistaBrowse &&
                              !ot.cerradaAt &&
                              puedeEditarTaller &&
                              next < ot.currentStep
                            ) {
                              void irAEtapaParaEditar(next);
                              return;
                            }
                            if (
                              !vistaBrowse &&
                              !ot.cerradaAt &&
                              next === ot.currentStep
                            ) {
                              setBrowseStep(null);
                            } else {
                              setBrowseStep(next);
                            }
                          }}
                          className="inline-flex h-12 min-h-12 flex-1 items-center justify-center rounded-xl border-2 border-[#1e4080] bg-[#1e4080] text-sm font-semibold text-white"
                        >
                          <ChevronLeft size={22} />
                        </button>
                      )}
                      {!vistaBrowse &&
                        editandoPasoActual &&
                        puedeEditarTaller &&
                        !isCierreStep(ot.currentStep) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void guardarPaso()}
                          className={`inline-flex h-12 min-h-12 flex-1 items-center justify-center rounded-xl border-2 px-3 text-sm font-semibold disabled:opacity-50 ${
                            hayCambiosPendientes
                              ? "border-[#1e4080] bg-[#1e4080] text-white"
                              : "border-slate-400 bg-slate-400 text-white dark:border-slate-500 dark:bg-slate-500"
                          }`}
                        >
                          {hayCambiosPendientes ? "Guardar" : "Guardado"}
                        </button>
                      )}
                      {!vistaBrowse &&
                        editandoPasoActual &&
                        isCierreStep(ot.currentStep) &&
                        puedeEditarTaller && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmCerrar(true)}
                          className="inline-flex h-12 min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border-2 border-emerald-600 bg-emerald-600 px-3 text-sm font-semibold text-white disabled:opacity-50"
                        >
                          <Check size={18} /> Cerrar OT
                        </button>
                      )}
                      {((!vistaBrowse &&
                        editandoPasoActual &&
                        ot.currentStep < OT_STEPS.length - 1 &&
                        (puedeEditarTaller ||
                          canAdvanceFromStep(rol, ot.currentStep))) ||
                        displayStep < maxBrowseStep) && (
                        <button
                          type="button"
                          aria-label={
                            !vistaBrowse &&
                            editandoPasoActual &&
                            displayStep === ot.currentStep &&
                            ot.currentStep < OT_STEPS.length - 1
                              ? "Avanzar etapa"
                              : "Siguiente"
                          }
                          disabled={
                            busy ||
                            (!vistaBrowse &&
                              editandoPasoActual &&
                              displayStep === ot.currentStep &&
                              !puedeEditarTaller &&
                              !canAdvanceFromStep(rol, ot.currentStep))
                          }
                          onClick={() => {
                            const puedeAvanzar =
                              !vistaBrowse &&
                              editandoPasoActual &&
                              displayStep === ot.currentStep &&
                              ot.currentStep < OT_STEPS.length - 1 &&
                              (puedeEditarTaller ||
                                canAdvanceFromStep(rol, ot.currentStep));
                            if (puedeAvanzar) {
                              if (hayCambiosPendientes) {
                                setConfirmAvanzarSinGuardar(true);
                                return;
                              }
                              const sinItems =
                                isAsignacionOPresupuestoStep(ot.currentStep) &&
                                (ot.items ?? []).filter((i) => i.tipo === "PRESUPUESTO")
                                  .length === 0;
                              if (sinItems) {
                                setConfirmSinPresupuesto(true);
                                return;
                              }
                              void call(`/api/talleres/${ot.id}/avanzar`, {
                                method: "POST",
                                body: JSON.stringify({}),
                              }).then(() => setBrowseStep(null));
                              return;
                            }
                            const next = displayStep + 1;
                            if (
                              !vistaBrowse &&
                              !ot.cerradaAt &&
                              next === ot.currentStep
                            ) {
                              setBrowseStep(null);
                            } else {
                              setBrowseStep(next);
                            }
                          }}
                          className="inline-flex h-12 min-h-12 flex-1 items-center justify-center rounded-xl border-2 border-[#1e4080] bg-[#1e4080] text-sm font-semibold text-white disabled:opacity-50"
                        >
                          <ChevronRight size={22} />
                        </button>
                      )}
                    </div>
                  )}

                  {!vistaBrowse &&
                    editandoPasoActual &&
                    ot.currentStep > 0 &&
                    !isCierreStep(ot.currentStep) &&
                    !ot.cerradaAt &&
                    puedeEditarTaller && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void call(`/api/talleres/${ot.id}/retroceder`, {
                          method: "POST",
                          body: "{}",
                        }).then(() => setBrowseStep(null))
                      }
                      className="mt-2 text-xs text-[var(--vl-text-muted)] underline disabled:opacity-50"
                    >
                      Retroceder etapa (cambia el estado de la OT)
                    </button>
                  )}

                  {ot.cerradaAt && canReabrirOt(rol) && (ot.movimientos?.length ?? 0) > 0 && (
                    <p className="mt-5 text-xs text-[var(--vl-text-muted)]">
                      La OT ya tiene pagos registrados: no se puede reabrir. Si
                      el pago se cargó mal, revertilo primero en Cuenta corriente.
                    </p>
                  )}
                  {ot.cerradaAt && canReabrirOt(rol) && !(ot.movimientos?.length) && (
                    <div className="mt-5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void call(`/api/talleres/${ot.id}/reabrir`, {
                            method: "POST",
                            body: "{}",
                          }).then((u) => {
                            // Ir a la etapa real (ajuste), donde está el ítem cargado.
                            if (u) setBrowseStep(null);
                          })
                        }
                        className="inline-flex min-h-11 items-center justify-center rounded-xl border-2 border-amber-500 px-4 text-sm font-semibold text-amber-800 dark:text-amber-200"
                      >
                        Reabrir OT
                      </button>
                    </div>
                  )}

                  <ComentariosOt
                    ot={ot}
                    token={token!}
                    texto={comentarioTexto}
                    setTexto={setComentarioTexto}
                    busy={busy}
                    onSaved={(updated) => {
                      replaceOt(updated);
                      setComentarioTexto("");
                    }}
                    onBusy={setBusy}
                    onError={setError}
                  />
                </div>
              )}
            </div>
          )}
        </>
      )}

      {showForm && (
        <NuevaSolicitudForm
          onClose={() => setShowForm(false)}
          onCreated={(created) => {
            setOts((prev) => [created, ...prev]);
            setSelectedId(created.id);
            setMobileDetailOpen(true);
            window.scrollTo({ top: 0, behavior: "smooth" });
            setShowForm(false);
          }}
        />
      )}

      {confirmAvanzarSinGuardar && ot && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="avanzar-sin-guardar-title"
          onClick={() => !busy && setConfirmAvanzarSinGuardar(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-2xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-5 shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              id="avanzar-sin-guardar-title"
              className="text-base font-bold text-[var(--vl-heading)]"
            >
              Hay cambios sin guardar
            </h3>
            <p className="mt-2 text-sm text-[var(--vl-text-muted)]">
              La etapa{" "}
              <strong className="text-[var(--vl-heading)]">
                {OT_STEPS[ot.currentStep]?.label ?? "actual"}
              </strong>{" "}
              tiene cambios sin guardar. ¿Qué querés hacer?
            </p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:grid sm:grid-cols-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmAvanzarSinGuardar(false)}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border-2 border-[var(--vl-card-border)] bg-[var(--vl-page)] px-3 py-2 text-center text-sm font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    setImporteDrafts({});
                    const sinItems =
                      isAsignacionOPresupuestoStep(ot.currentStep) &&
                      (ot.items ?? []).filter((i) => i.tipo === "PRESUPUESTO")
                        .length === 0;
                    setConfirmAvanzarSinGuardar(false);
                    if (sinItems) {
                      setConfirmSinPresupuesto(true);
                      return;
                    }
                    await call(`/api/talleres/${ot.id}/avanzar`, {
                      method: "POST",
                      body: JSON.stringify({}),
                    });
                    setBrowseStep(null);
                  })();
                }}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border-2 border-amber-600 bg-amber-600 px-3 py-2 text-center text-sm font-semibold text-white disabled:opacity-50"
              >
                Avanzar sin guardar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    const { ok, guardoItem } = await guardarPaso();
                    setConfirmAvanzarSinGuardar(false);
                    if (!ok) return;
                    const sinItems =
                      !guardoItem &&
                      isAsignacionOPresupuestoStep(ot.currentStep) &&
                      (ot.items ?? []).filter((i) => i.tipo === "PRESUPUESTO")
                        .length === 0;
                    if (sinItems) {
                      setConfirmSinPresupuesto(true);
                      return;
                    }
                    await call(`/api/talleres/${ot.id}/avanzar`, {
                      method: "POST",
                      body: JSON.stringify({}),
                    });
                    setBrowseStep(null);
                  })();
                }}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border-2 border-[#1e4080] bg-[#1e4080] px-3 py-2 text-center text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Guardando…" : "Guardar y avanzar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmSinPresupuesto && ot && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sin-presupuesto-title"
          onClick={() => !busy && setConfirmSinPresupuesto(false)}
        >
          <div
            className="w-full max-w-md rounded-t-2xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-5 shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              id="sin-presupuesto-title"
              className="text-base font-bold text-[var(--vl-heading)]"
            >
              ¿Continuar sin presupuesto?
            </h3>
            <p className="mt-2 text-sm text-[var(--vl-text-muted)]">
              No hay ítems de presupuesto cargados. Si seguís, la OT se marca{" "}
              <strong className="text-[var(--vl-heading)]">sin presupuesto</strong>,
              se saltea la selección y pasás directo al ajuste de importes.
            </p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmSinPresupuesto(false)}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-xl border-2 border-[var(--vl-card-border)] bg-[var(--vl-page)] px-4 text-sm font-semibold sm:flex-none sm:min-w-[7.5rem]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    await call(`/api/talleres/${ot.id}/avanzar`, {
                      method: "POST",
                      body: JSON.stringify({}),
                    });
                    setConfirmSinPresupuesto(false);
                    setBrowseStep(null);
                  })();
                }}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-xl border-2 border-amber-600 bg-amber-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:flex-none sm:min-w-[10rem]"
              >
                {busy ? "Avanzando…" : "Sí, sin presupuesto"}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmEliminarOt && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="eliminar-ot-title"
          onClick={() => !busy && setConfirmEliminarOt(null)}
        >
          <div
            className="w-full max-w-md rounded-t-2xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-5 shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              id="eliminar-ot-title"
              className="text-base font-bold text-[var(--vl-heading)]"
            >
              ¿Deseás realmente eliminarla?
            </h3>
            <p className="mt-2 text-sm text-[var(--vl-text-muted)]">
              Se va a borrar{" "}
              <strong className="text-[var(--vl-heading)]">
                {confirmEliminarOt.numeroOT}
              </strong>
              {confirmEliminarOt.solicitud?.camioneta?.patente
                ? ` · ${confirmEliminarOt.solicitud.camioneta.patente}`
                : ""}
              . También se borran los movimientos de cuenta corriente. Esta
              acción no se puede deshacer.
            </p>
            <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmEliminarOt(null)}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-xl border-2 border-[var(--vl-card-border)] bg-[var(--vl-page)] px-4 text-sm font-semibold text-[var(--vl-heading)] disabled:opacity-50 sm:flex-none sm:min-w-[7.5rem]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void eliminarOtConfirmada()}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-xl border-2 border-red-600 bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:flex-none sm:min-w-[7.5rem]"
              >
                {busy ? "Eliminando…" : "Sí, eliminar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmCerrar && ot && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cerrar-ot-title"
          onClick={() => !busy && setConfirmCerrar(false)}
        >
          <div
            className="w-full max-w-md rounded-t-2xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-5 shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600/15 text-emerald-600 dark:text-emerald-400">
                <Check size={22} />
              </div>
              <div>
                <h3
                  id="cerrar-ot-title"
                  className="text-base font-bold text-[var(--vl-heading)]"
                >
                  Confirmás que guardás y no hay vuelta atrás?
                </h3>
                <p className="mt-1 text-sm text-[var(--vl-text-muted)]">
                  Vas a cerrar{" "}
                  <strong className="text-[var(--vl-heading)]">{ot.numeroOT}</strong>
                  {ot.solicitud?.camioneta?.patente
                    ? ` · ${ot.solicitud.camioneta.patente}`
                    : ""}
                  . Después de guardar no se puede editar ni volver a etapas anteriores.
                </p>
                <CierreConceptosResumen
                  ot={ot}
                  token={token!}
                  compact
                  className="mt-3"
                />
              </div>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmCerrar(false)}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-xl border-2 border-[var(--vl-card-border)] bg-[var(--vl-page)] px-4 text-sm font-semibold text-[var(--vl-heading)] disabled:opacity-50 sm:flex-none sm:min-w-[7.5rem]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void (async () => {
                    if (!otConceptoId(ot)) {
                      setError(
                        "Nivel 1, 2 y 3 obligatorio: completá el arbolito de la OT antes de cerrar."
                      );
                      setConfirmCerrar(false);
                      return;
                    }
                    await call(`/api/talleres/${ot.id}/cerrar`, {
                      method: "POST",
                      body: "{}",
                    });
                    setConfirmCerrar(false);
                  })();
                }}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border-2 border-emerald-600 bg-emerald-600 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:flex-none sm:min-w-[7.5rem]"
              >
                <Check size={16} />
                {busy ? "Cerrando…" : "Sí, cerrar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ComentariosOt({
  ot,
  token,
  texto,
  setTexto,
  busy,
  onSaved,
  onBusy,
  onError,
}: {
  ot: OrdenTrabajo;
  token: string;
  texto: string;
  setTexto: (s: string) => void;
  busy: boolean;
  onSaved: (ot: OrdenTrabajo) => void;
  onBusy: (b: boolean) => void;
  onError: (msg: string | null) => void;
}) {
  const comentarios = ot.comentarios ?? [];

  async function enviar() {
    if (!texto.trim()) return;
    onBusy(true);
    onError(null);
    try {
      const updated = await apiFetch<OrdenTrabajo>(
        `/api/talleres/${ot.id}/comentarios`,
        { method: "POST", body: JSON.stringify({ texto: texto.trim() }) },
        token
      );
      onSaved(updated);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Error al comentar");
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className="mt-5 rounded-lg border border-[var(--vl-card-border)] p-3">
      <div className="mb-2 text-xs font-semibold">Comentarios</div>
      {comentarios.length === 0 ? (
        <p className="mb-2 text-xs text-[var(--vl-text-muted)]">Sin comentarios aún.</p>
      ) : (
        <ul className="mb-3 max-h-48 space-y-2 overflow-y-auto">
          {comentarios.map((c) => {
            const esEmpresa =
              c.user?.rol === "CHOFER" ||
              (c.user?.nombre || "").toLowerCase().includes("empresa");
            return (
            <li
              key={c.id}
              className={`rounded-md px-2.5 py-2 text-xs ${
                esEmpresa
                  ? "border border-red-300 bg-red-50 text-red-950 dark:border-red-800 dark:bg-red-950/40 dark:text-red-100"
                  : "bg-slate-50 dark:bg-slate-900/40"
              }`}
            >
              <div className="font-medium text-[var(--vl-heading)]">
                {c.user?.nombre || c.user?.email || "Usuario"}
                {esEmpresa && (
                  <span className="ml-1.5 rounded bg-red-600 px-1 py-0.5 text-[9px] font-bold uppercase text-white">
                    Empresa
                  </span>
                )}
                <span className="ml-1.5 font-normal text-[var(--vl-text-muted)]">
                  {new Date(c.createdAt).toLocaleString("es-AR")}
                </span>
              </div>
              <p className="mt-0.5 whitespace-pre-wrap text-[var(--vl-text)]">{c.texto}</p>
            </li>
            );
          })}
        </ul>
      )}
      <textarea
        rows={2}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        placeholder="Sugerencia o comentario…"
        className="w-full rounded-md border border-[var(--vl-card-border)] p-2 text-sm"
      />
      <button
        type="button"
        disabled={busy || !texto.trim()}
        onClick={() => void enviar()}
        className="mt-2 rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
      >
        Enviar sugerencia
      </button>
    </div>
  );
}

function groupByTaller<T extends { tallerNombre: string; importe: number }>(items: T[]) {
  const map = new Map<string, { nombre: string; items: T[]; subtotal: number }>();
  for (const i of items) {
    const nombre = i.tallerNombre?.trim() || "Sin proveedor";
    const prev = map.get(nombre) ?? { nombre, items: [], subtotal: 0 };
    prev.items.push(i);
    prev.subtotal += i.importe;
    map.set(nombre, prev);
  }
  return [...map.values()];
}

function SeleccionChecklist({
  ot, soloLectura, esEmpresa, ocultarMontos,
  aprobadoDrafts, setAprobadoDraft,
}: {
  ot: OrdenTrabajo;
  soloLectura?: boolean;
  esEmpresa?: boolean;
  ocultarMontos?: boolean;
  aprobadoDrafts: Record<string, boolean>;
  setAprobadoDraft: Dispatch<SetStateAction<Record<string, boolean>>>;
}) {
  const items = (ot.items ?? [])
    .filter((i) => i.tipo === "PRESUPUESTO")
    .map((i) => (i.importeOriginal != null ? { ...i, importe: i.importeOriginal } : i));
  const isMarcado = (i: OtItem) =>
    aprobadoDrafts[i.id] !== undefined ? aprobadoDrafts[i.id] : !!i.aprobado;
  const marcados = items.filter(isMarcado);
  const totalAprobado = marcados.reduce(
    (a, i) => a + (Number.isFinite(i.importe) ? i.importe : 0),
    0
  );

  function toggleAprobado(id: string, aprobado: boolean) {
    if (soloLectura) return;
    setAprobadoDraft((prev) => ({ ...prev, [id]: aprobado }));
  }

  if (items.length === 0) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-[var(--vl-text-muted)]">
          No hay ítems de presupuesto cargados aún.
        </p>
        {esEmpresa && (
          <p className="text-xs text-red-700 dark:text-red-300">
            Podés sugerir dónde reparar dejando un comentario abajo (en rojo para Silvina).
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={soloLectura ? "opacity-90" : undefined}>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div className="text-xs font-semibold">
          Selección de presupuestos aprobados
          {!soloLectura && ` — ${marcados.length}/${items.length}`}
        </div>
        {!ocultarMontos && (
          <div className="text-right">
            <div className="text-[10px] uppercase text-[var(--vl-text-muted)]">Presupuesto original</div>
            <div className="text-base font-bold">{totalAprobado > 0 ? money(totalAprobado) : "—"}</div>
          </div>
        )}
      </div>
      <p className="mb-2 text-xs text-[var(--vl-text-muted)]">
        {soloLectura
          ? "Presupuestos seleccionados (solo lectura)."
          : "Tildá o destildá los presupuestos / proveedores aprobados. El importe no se edita en este paso. Guardá con el botón de abajo."}
      </p>
      {ot.sugerenciaChofer && (
        <p className="mb-2 rounded-md border border-sky-200 bg-sky-50 px-2 py-1.5 text-xs text-sky-950 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100">
          <strong>Sugerencia del chofer:</strong> {ot.sugerenciaChofer}
        </p>
      )}
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="text-xs text-[var(--vl-text-muted)]">
            <th className="w-8 py-1 font-semibold" />
            <th className="py-1 font-semibold">Descripción</th>
            <th className="py-1 font-semibold">Concepto</th>
            {!ocultarMontos && <th className="py-1 text-right font-semibold">Importe $</th>}
          </tr>
        </thead>
      {groupByTaller(items).map((g) => (
            <tbody key={g.nombre}>
              <tr>
                <td colSpan={ocultarMontos ? 3 : 4} className="pb-1 pt-3">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--vl-heading)]">
                    <span>{g.nombre}</span>
                    {!ocultarMontos && (
                      <span>
                        Presupuesto original{" "}
                        {money(
                          g.items
                            .filter(isMarcado)
                            .reduce((a, i) => a + (Number.isFinite(i.importe) ? i.importe : 0), 0)
                        )}
                      </span>
                    )}
                  </div>
                </td>
              </tr>
              {g.items.map((i) => (
                <tr key={i.id} className="border-t border-[var(--vl-card-border)]">
                  <td className="w-8 py-1">
                    <label className="inline-flex items-center">
                      <input
                        type="checkbox"
                        disabled={!!soloLectura}
                        checked={isMarcado(i)}
                        onChange={(e) => toggleAprobado(i.id, e.target.checked)}
                      />
                      <span className="sr-only">Aprobar presupuesto</span>
                    </label>
                  </td>
                  <td className="py-1">{i.descripcion}</td>
                  <td className="py-1 text-[var(--vl-text-muted)]">
                    {i.clasificacion
                      ? i.clasificacion === "OTRO"
                        ? i.clasificacionOtro || "Otro"
                        : CLASIFICACION_LABEL[i.clasificacion]
                      : "—"}
                  </td>
                  {!ocultarMontos && (
                    <td className="py-1 text-right font-medium">{money(i.importe)}</td>
                  )}
                </tr>
              ))}
            </tbody>
      ))}
      </table>
    </div>
  );
}

type CatDiag = {
  id: string;
  nombre: string;
  nivel: number;
  padreId: string | null;
};

function pathConcepto(
  cats: CatDiag[],
  categoriaId: string | null | undefined
): string {
  if (!categoriaId) return "";
  const byId = new Map(cats.map((c) => [c.id, c]));
  const chain: string[] = [];
  let cur = byId.get(categoriaId);
  while (cur) {
    chain.unshift(cur.nombre);
    cur = cur.padreId ? byId.get(cur.padreId) : undefined;
  }
  return chain.join(" › ");
}

/** Un solo arbolito N1/N2/N3 por OT — nunca por ítem/proveedor. */
function CierreConceptosResumen({
  ot,
  token,
  editable,
  onSaved,
  onError,
  className,
}: {
  ot: OrdenTrabajo;
  token: string;
  ocultarMontos?: boolean;
  compact?: boolean;
  editable?: boolean;
  onSaved?: (ot: OrdenTrabajo) => void;
  onError?: (msg: string | null) => void;
  className?: string;
}) {
  const [cats, setCats] = useState<CatDiag[]>([]);
  const serverId = otConceptoId(ot);
  /** OT cerrada: los niveles quedan fijos. */
  const cerrada = !!ot.cerradaAt;
  const puedeEditar = !!editable && !cerrada;
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void apiFetch<CatDiag[]>("/api/diagnostico/categorias", {}, token)
      .then(setCats)
      .catch(() => setCats([]));
  }, [token]);

  const path = pathConcepto(cats, serverId);
  const falta = !serverId;

  async function guardarLeaf(leafId: string | null) {
    if (!puedeEditar || saving) return;
    if (!leafId) return;
    if (leafId === serverId) return;
    setSaving(true);
    onError?.(null);
    try {
      const partial = await apiFetch<{
        id: string;
        diagnosticos: OrdenTrabajo["diagnosticos"];
        items?: OtItem[];
      }>(
        `/api/diagnostico/ot/${ot.id}`,
        {
          method: "PUT",
          body: JSON.stringify({ categoriaId: leafId }),
        },
        token
      );
      onSaved?.({
        ...ot,
        diagnosticos: partial.diagnosticos,
        items: partial.items ?? ot.items,
      });
    } catch (err) {
      onError?.(
        err instanceof ApiError ? err.message : "No se pudieron guardar los niveles"
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={className}>
      <div className="mb-1 text-xs font-semibold text-[var(--vl-heading)]">
        Concepto de la OT · Niveles 1 / 2 / 3
      </div>
      <p className="mb-2 text-[11px] text-[var(--vl-text-muted)]">
        Un solo arbolito para toda la orden (no se elige por ítem ni por
        proveedor).
      </p>
      {cerrada && editable && (
        <p className="mb-2 text-[11px] font-medium text-[var(--vl-text-muted)]">
          OT cerrada: los niveles no se pueden cambiar.
        </p>
      )}
      {falta && !cerrada && (
        <p className="mb-2 text-[11px] font-medium text-amber-700 dark:text-amber-400">
          Obligatorio: completá los 3 niveles.
        </p>
      )}
      <div className="rounded-lg border border-[var(--vl-card-border)] p-3 text-xs">
        <ConceptoCascada
          cats={cats}
          valueId={serverId}
          required
          disabled={!puedeEditar || saving}
          onPick={(id) => void guardarLeaf(id)}
        />
        {saving && (
          <div className="mt-1 text-[10px] text-[var(--vl-text-muted)]">
            Guardando…
          </div>
        )}
        {path && !saving && (
          <div className="mt-1.5 text-[10px] text-[var(--vl-text-muted)]">
            {path}
          </div>
        )}
      </div>
    </div>
  );
}

function ConceptoCascada({
  cats,
  valueId,
  onPick,
  required,
  disabled,
}: {
  cats: CatDiag[];
  valueId: string | null | undefined;
  onPick: (leafId: string | null) => void;
  required?: boolean;
  disabled?: boolean;
}) {
  const selected = valueId ? cats.find((c) => c.id === valueId) : null;
  const l3 = selected?.nivel === 3 ? selected : null;
  const l2 = l3
    ? cats.find((c) => c.id === l3.padreId)
    : selected?.nivel === 2
      ? selected
      : null;
  const l1 = l2
    ? cats.find((c) => c.id === l2.padreId)
    : selected?.nivel === 1
      ? selected
      : null;

  const [n1, setN1] = useState(l1?.id ?? "");
  const [n2, setN2] = useState(l2?.id ?? "");
  const [n3, setN3] = useState(l3?.id ?? "");

  useEffect(() => {
    setN1(l1?.id ?? "");
    setN2(l2?.id ?? "");
    setN3(l3?.id ?? "");
  }, [valueId, cats]);

  const nivel1 = cats.filter((c) => c.nivel === 1);
  const nivel2 = cats.filter((c) => c.nivel === 2 && c.padreId === n1);
  const nivel3 = cats.filter((c) => c.nivel === 3 && c.padreId === n2);

  const incomplete = required && !l3;
  const selClass = `rounded border bg-[var(--vl-page)] px-1.5 py-1 text-[11px] ${
    incomplete
      ? "border-amber-500"
      : "border-[var(--vl-card-border)]"
  }`;

  return (
    <div className="mt-1 space-y-1">
      <div className="grid gap-1 sm:grid-cols-3">
        <select
          className={selClass}
          value={n1}
          required={required}
          disabled={disabled}
          onChange={(e) => {
            setN1(e.target.value);
            setN2("");
            setN3("");
            onPick(null);
          }}
        >
          <option value="">Nivel 1…</option>
          {nivel1.map((c) => (
            <option key={c.id} value={c.id}>{c.nombre}</option>
          ))}
        </select>
        <select
          className={selClass}
          value={n2}
          disabled={disabled || !n1}
          required={required}
          onChange={(e) => {
            setN2(e.target.value);
            setN3("");
            onPick(null);
          }}
        >
          <option value="">Nivel 2…</option>
          {nivel2.map((c) => (
            <option key={c.id} value={c.id}>{c.nombre}</option>
          ))}
        </select>
        <select
          className={selClass}
          value={n3}
          disabled={disabled || !n2}
          required={required}
          onChange={(e) => {
            const id = e.target.value;
            setN3(id);
            onPick(id || null);
          }}
        >
          <option value="">Nivel 3…</option>
          {nivel3.map((c) => (
            <option key={c.id} value={c.id}>{c.nombre}</option>
          ))}
        </select>
      </div>
      {incomplete && (
        <p className="text-[10px] font-medium text-amber-700 dark:text-amber-400">
          Obligatorio: completá los 3 niveles
        </p>
      )}
    </div>
  );
}

function AjusteImportesChecklist({
  ot,
  token,
  talleres,
  onSaved,
  importeDrafts,
  setImporteDraft,
  readOnly,
  ocultarMontos,
  onDirtyChange,
  onRegisterSave,
}: {
  ot: OrdenTrabajo;
  token: string;
  talleres: TallerProveedor[];
  onSaved: (ot: OrdenTrabajo) => void;
  importeDrafts: Record<string, number>;
  setImporteDraft: Dispatch<SetStateAction<Record<string, number>>>;
  readOnly?: boolean;
  ocultarMontos?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onRegisterSave?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const items = (ot.items ?? []).filter(
    (i) => i.tipo === "PRESUPUESTO" && i.aprobado
  );
  const itemsBase = items.filter((i) => !i.adicionalAjuste);
  const itemsAdic = items.filter((i) => i.adicionalAjuste);
  const total = items.reduce((a, i) => {
    const draft = importeDrafts[i.id];
    const val =
      draft !== undefined && Number.isFinite(draft) ? draft : i.importe;
    return a + val;
  }, 0);
  const original =
    ot.valorAprobado != null && ot.valorAprobado > 0
      ? ot.valorAprobado
      : itemsBase.reduce((a, i) => a + (i.importeOriginal ?? i.importe), 0);
  const [cats, setCats] = useState<CatDiag[]>([]);
  const serverConceptoId = otConceptoId(ot);
  const [conceptoDraft, setConceptoDraft] = useState<string | null | undefined>(
    undefined
  );
  const [showAdic, setShowAdic] = useState(false);
  const [adicDesc, setAdicDesc] = useState("");
  const [adicImp, setAdicImp] = useState("");
  const [adicTallerId, setAdicTallerId] = useState("");
  const [adicSaving, setAdicSaving] = useState(false);

  const sharedConceptoId =
    conceptoDraft !== undefined ? conceptoDraft : serverConceptoId;

  useEffect(() => {
    void apiFetch<CatDiag[]>("/api/diagnostico/categorias", {}, token)
      .then(setCats)
      .catch(() => setCats([]));
  }, [token]);

  useEffect(() => {
    setConceptoDraft(undefined);
  }, [ot.id, serverConceptoId]);

  const conceptoDirty =
    conceptoDraft !== undefined && conceptoDraft !== serverConceptoId;
  const adicFormDirty =
    !readOnly &&
    showAdic &&
    (!!adicDesc.trim() || !!adicImp.trim() || !!adicTallerId);
  const formDirty = !readOnly && (conceptoDirty || adicFormDirty);

  useEffect(() => {
    onDirtyChange?.(formDirty);
    return () => onDirtyChange?.(false);
  }, [formDirty, onDirtyChange]);

  async function agregarAdicional(): Promise<boolean> {
    if (readOnly || adicSaving) return false;
    if (!adicDesc.trim() || !adicImp || !Number.isFinite(Number(adicImp))) return false;
    setAdicSaving(true);
    try {
      const updated = await apiFetch<OrdenTrabajo>(`/api/talleres/${ot.id}/items`, {
        method: "POST",
        body: JSON.stringify({
          tipo: "PRESUPUESTO",
          descripcion: adicDesc.trim(),
          importe: Number(adicImp),
          tallerProveedorId: adicTallerId || undefined,
          categoriaDiagnosticoId: sharedConceptoId || undefined,
          clasificacion: "OTRO",
          clasificacionOtro: "Reparación adicional",
        }),
      }, token);
      onSaved(updated);
      setAdicDesc("");
      setAdicImp("");
      setAdicTallerId("");
      setShowAdic(false);
      return true;
    } catch {
      return false;
    } finally {
      setAdicSaving(false);
    }
  }

  async function persistirConceptosYAdic(): Promise<boolean> {
    if (readOnly) return true;
    try {
      if (conceptoDirty && sharedConceptoId) {
        const partial = await apiFetch<{
          id: string;
          diagnosticos: OrdenTrabajo["diagnosticos"];
          items?: OtItem[];
        }>(
          `/api/diagnostico/ot/${ot.id}`,
          {
            method: "PUT",
            body: JSON.stringify({ categoriaId: sharedConceptoId }),
          },
          token
        );
        onSaved({
          ...ot,
          diagnosticos: partial.diagnosticos,
          items: partial.items ?? ot.items,
        });
        setConceptoDraft(undefined);
      }
      if (adicFormDirty) {
        const ok = await agregarAdicional();
        if (!ok) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  const saveRef = useRef(persistirConceptosYAdic);
  saveRef.current = persistirConceptosYAdic;

  useEffect(() => {
    if (readOnly) {
      onRegisterSave?.(null);
      return () => onRegisterSave?.(null);
    }
    onRegisterSave?.(() => saveRef.current());
    return () => onRegisterSave?.(null);
  }, [readOnly, onRegisterSave]);

  if (items.length === 0 && !readOnly) {
    return (
      <p className="text-xs text-[var(--vl-text-muted)]">
        No hay ítems aprobados. Volvé a selección y tildá presupuestos.
      </p>
    );
  }

  if (items.length === 0) {
    return (
      <p className="text-xs text-[var(--vl-text-muted)]">
        Todavía no hay importes ajustados en esta etapa.
      </p>
    );
  }

  return (
    <div className={readOnly ? "opacity-90" : undefined}>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div className="text-xs font-semibold">
          Ajuste de importes — {items.length} ítem{items.length === 1 ? "" : "s"}
        </div>
        {!ocultarMontos && (
          <div className="text-right">
            <div className="text-[10px] uppercase text-[var(--vl-text-muted)]">Presupuesto original</div>
            <div className="text-base font-bold">{original > 0 ? money(original) : "—"}</div>
          </div>
        )}
      </div>
      <p className="mb-2 text-xs text-[var(--vl-text-muted)]">
        {ocultarMontos
          ? "Detalle de lo que se está editando (sin montos)."
          : "Solo los tildados del paso anterior. Los niveles 1/2/3 son de la OT (un solo concepto para toda la orden)."}
      </p>

      {!ocultarMontos && (
        <div className="mb-3">
          {readOnly ? (
            <p className="rounded-md border border-dashed border-[var(--vl-card-border)] px-3 py-2 text-[11px] text-[var(--vl-text-muted)]">
              Ítem fuera de presupuesto: disponible al editar esta etapa (etapa actual de la OT).
            </p>
          ) : !showAdic ? (
            <button
              type="button"
              className="inline-flex min-h-10 w-full items-center justify-center rounded-lg border-2 border-dashed border-[#1e4080]/50 bg-[#1e4080]/5 px-3 text-xs font-semibold text-[#1e4080] dark:text-sky-300"
              onClick={() => setShowAdic(true)}
            >
              + Agregar ítem fuera de presupuesto
            </button>
          ) : (
            <div className="rounded-lg border border-[var(--vl-card-border)] p-3 space-y-2">
              <div className="text-xs font-semibold">Ítem fuera de presupuesto</div>
              <p className="text-[11px] text-[var(--vl-text-muted)]">
                Se suma al gasto total. No modifica el presupuesto original. Usa el
                concepto de la OT.
              </p>
              <select
                className="w-full rounded-md border p-2 text-sm"
                value={adicTallerId}
                onChange={(e) => setAdicTallerId(e.target.value)}
              >
                <option value="">Proveedor…</option>
                {talleres.map((t) => (
                  <option key={t.id} value={t.id}>{t.razonSocial}</option>
                ))}
              </select>
              <input
                className="w-full rounded-md border p-2 text-sm"
                placeholder="Descripción"
                value={adicDesc}
                onChange={(e) => setAdicDesc(e.target.value)}
              />
              <MoneyInput
                className="w-full min-h-11 rounded-md border p-2 text-base font-medium"
                placeholder="Importe $"
                min={0}
                value={adicImp.trim() === "" ? null : Number(adicImp)}
                onChange={(n) => setAdicImp(n == null ? "" : String(n))}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={adicSaving || !adicDesc.trim() || !adicImp}
                  className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
                  onClick={() => void agregarAdicional()}
                >
                  {adicSaving ? "Guardando…" : "Agregar"}
                </button>
                <button
                  type="button"
                  className="text-xs underline text-[var(--vl-text-muted)]"
                  onClick={() => setShowAdic(false)}
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!ocultarMontos && (
        <div className="mb-3 rounded-lg border border-[var(--vl-card-border)] p-3">
          <div className="mb-1 text-[10px] font-semibold uppercase text-[var(--vl-text-muted)]">
            Concepto de la OT · Nivel 1 / 2 / 3 (obligatorio)
          </div>
          <ConceptoCascada
            cats={cats}
            valueId={sharedConceptoId}
            required
            disabled={readOnly}
            onPick={(leafId) => {
              if (!readOnly) setConceptoDraft(leafId);
            }}
          />
          {!sharedConceptoId && (
            <p className="mt-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
              Obligatorio: completá los 3 niveles de la OT
            </p>
          )}
        </div>
      )}
      {itemsBase.length > 0 && (
      <table className="mb-3 w-full text-left text-xs">
        <thead>
          <tr className="text-xs text-[var(--vl-text-muted)]">
            <th className="py-1 font-semibold">Descripción</th>
            {!ocultarMontos && <th className="py-1 text-right font-semibold">Importe $</th>}
          </tr>
        </thead>
      {groupByTaller(itemsBase).map((g) => {
        const subtotal = g.items.reduce((a, i) => {
          const draft = importeDrafts[i.id];
          const val =
            draft !== undefined && Number.isFinite(draft) ? draft : i.importe;
          return a + val;
        }, 0);
        return (
            <tbody key={g.nombre}>
              <tr>
                <td colSpan={ocultarMontos ? 1 : 2} className="pb-1 pt-3">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--vl-heading)]">
                    <span>{g.nombre}</span>
                    {!ocultarMontos && <span>Subtotal {money(subtotal)}</span>}
                  </div>
                </td>
              </tr>
              {g.items.map((i) => (
                <tr key={i.id} className="border-t border-[var(--vl-card-border)]">
                  <td className="py-1">{i.descripcion}</td>
                  {!ocultarMontos && (
                    <td className="py-1 text-right align-top">
                      {readOnly ? (
                        <span className="font-medium">{money(
                          importeDrafts[i.id] !== undefined && Number.isFinite(importeDrafts[i.id])
                            ? importeDrafts[i.id]
                            : i.importe
                        )}</span>
                      ) : (
                        <MoneyInput
                          min={0}
                          className="min-h-11 w-32 rounded border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-right text-base font-medium"
                          value={
                            importeDrafts[i.id] !== undefined
                              ? Number.isFinite(importeDrafts[i.id])
                                ? importeDrafts[i.id]
                                : null
                              : i.importe
                          }
                          onChange={(n) => {
                            setImporteDraft((prev) => ({
                              ...prev,
                              [i.id]: n == null ? NaN : n,
                            }));
                          }}
                        />
                      )}
                      {i.importeOriginal != null && i.importeOriginal !== i.importe && (
                        <div className="mt-0.5 text-[10px] text-[var(--vl-text-muted)]">
                          Original {money(i.importeOriginal)}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
        );
      })}
      </table>
      )}

      {itemsAdic.length > 0 && (
        <div className="mb-3 rounded-lg border border-dashed border-amber-400/50 p-3">
          <div className="mb-2 text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-200">
            Ítems fuera de presupuesto (suman al gasto total, no al original)
          </div>
          {itemsAdic.map((i) => (
            <div key={i.id} className="mb-3 border-b border-[var(--vl-card-border)] pb-3 last:mb-0 last:border-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-2 text-xs">
                <div>
                  <div className="font-semibold">{i.descripcion}</div>
                  <div className="text-[var(--vl-text-muted)]">{i.tallerNombre || "Sin proveedor"}</div>
                </div>
                {!ocultarMontos && (
                  readOnly ? (
                    <span className="font-medium">{money(i.importe)}</span>
                  ) : (
                    <MoneyInput
                      min={0}
                      className="min-h-11 w-32 rounded border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1.5 text-right text-base font-medium"
                      value={
                        importeDrafts[i.id] !== undefined
                          ? Number.isFinite(importeDrafts[i.id])
                            ? importeDrafts[i.id]
                            : null
                          : i.importe
                      }
                      onChange={(n) => {
                        setImporteDraft((prev) => ({
                          ...prev,
                          [i.id]: n == null ? NaN : n,
                        }));
                      }}
                    />
                  )
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {!ocultarMontos && (
        <div className="mt-3 rounded-xl border border-[var(--vl-card-border)] p-3 text-right">
          <div className="text-[10px] uppercase text-[var(--vl-text-muted)]">Gasto total</div>
          <div className="text-xl font-bold tracking-tight">{total > 0 ? money(total) : "—"}</div>
        </div>
      )}
    </div>
  );
}

function ItemsEditor({
  ot, token, talleres, tipo, setTipo, lockTipo, hideTotal, showSubtotales, requireClasif, readOnly, desc, setDesc, imp, setImp, obs, setObs, tallerId, setTallerId, busy, onSaved, onError,
  onDirtyChange, onRegisterSave,
}: {
  ot: OrdenTrabajo;
  token: string;
  talleres: TallerProveedor[];
  tipo: "PRESUPUESTO" | "FACTURA";
  setTipo?: (t: "PRESUPUESTO" | "FACTURA") => void;
  lockTipo?: boolean;
  showAprobado?: boolean;
  hideTotal?: boolean;
  showSubtotales?: boolean;
  requireClasif?: boolean;
  readOnly?: boolean;
  desc: string; setDesc: (s: string) => void;
  imp: string; setImp: (s: string) => void;
  obs: string; setObs: (s: string) => void;
  tallerId: string; setTallerId: (s: string) => void;
  busy: boolean;
  onSaved: (ot: OrdenTrabajo) => void;
  onError?: (msg: string | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onRegisterSave?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const [clasificacion, setClasificacion] = useState<ClasificacionGasto | "">("");
  const [clasificacionOtro, setClasificacionOtro] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);
  const allItems = (ot.items ?? [])
    .filter((i) =>
      tipo === "PRESUPUESTO" ? i.tipo === "PRESUPUESTO" : i.tipo !== "PRESUPUESTO"
    )
    .map((i) =>
      tipo === "PRESUPUESTO" && i.importeOriginal != null
        ? { ...i, importe: i.importeOriginal }
        : i
    );
  const items = allItems.filter((i) => !pendingDeleteIds.includes(i.id));
  const total = items.reduce((a, i) => a + i.importe, 0);
  const gastoRequiereClasif = tipo === "FACTURA" || !!requireClasif;
  const proveedorObligatorio = tipo === "FACTURA" || !!showSubtotales;
  const verSubtotal = showSubtotales || !hideTotal;

  const faltaClasif =
    gastoRequiereClasif &&
    (!clasificacion || (clasificacion === "OTRO" && clasificacionOtro.trim().length < 2));
  const faltaProveedor = proveedorObligatorio && !tallerId;
  const puedeSumar =
    !!desc.trim() &&
    !!imp &&
    Number.isFinite(Number(imp)) &&
    Number(imp) >= 0 &&
    !faltaProveedor &&
    !faltaClasif;

  const fieldsDirty =
    !!desc.trim() ||
    !!imp.trim() ||
    !!obs.trim() ||
    !!tallerId ||
    !!clasificacion ||
    !!clasificacionOtro.trim();
  const formDirty = !readOnly && (fieldsDirty || pendingDeleteIds.length > 0);

  useEffect(() => {
    onDirtyChange?.(formDirty);
    return () => onDirtyChange?.(false);
  }, [formDirty, onDirtyChange]);

  // Si el servidor ya no tiene el ítem, limpiar pending.
  useEffect(() => {
    const ids = new Set(
      (ot.items ?? [])
        .filter((i) =>
          tipo === "PRESUPUESTO" ? i.tipo === "PRESUPUESTO" : i.tipo !== "PRESUPUESTO"
        )
        .map((i) => i.id)
    );
    setPendingDeleteIds((prev) => {
      const next = prev.filter((id) => ids.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [ot.items, tipo]);

  async function add(): Promise<boolean> {
    if (!puedeSumar || saving) return false;
    setSaving(true);
    onError?.(null);
    try {
      const updated = await apiFetch<OrdenTrabajo>(`/api/talleres/${ot.id}/items`, {
        method: "POST",
        body: JSON.stringify({
          tipo,
          descripcion: desc,
          importe: Number(imp),
          observacion: obs,
          tallerProveedorId: tallerId || undefined,
          clasificacion: clasificacion || undefined,
          clasificacionOtro: clasificacion === "OTRO" ? clasificacionOtro : undefined,
        }),
      }, token);
      onSaved(updated);
      setDesc(""); setImp(""); setObs("");
      setClasificacion(""); setClasificacionOtro("");
      return true;
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : "No se pudo guardar el ítem");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function persistPendingDeletes(): Promise<boolean> {
    if (pendingDeleteIds.length === 0) return true;
    try {
      let last: OrdenTrabajo | null = null;
      for (const id of pendingDeleteIds) {
        last = await apiFetch<OrdenTrabajo>(
          `/api/talleres/${ot.id}/items/${id}`,
          { method: "DELETE" },
          token
        );
      }
      if (last) onSaved(last);
      setPendingDeleteIds([]);
      return true;
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : "No se pudo eliminar el ítem");
      return false;
    }
  }

  async function saveAll(): Promise<boolean> {
    if (saving) return false;
    onError?.(null);
    const deleted = await persistPendingDeletes();
    if (!deleted) return false;
    if (!fieldsDirty) {
      onDirtyChange?.(false);
      return true;
    }
    if (!puedeSumar) return false;
    return add();
  }

  const saveRef = useRef(saveAll);
  saveRef.current = saveAll;

  useEffect(() => {
    if (readOnly) {
      onRegisterSave?.(null);
      return () => onRegisterSave?.(null);
    }
    onRegisterSave?.(() => saveRef.current());
    return () => onRegisterSave?.(null);
  }, [readOnly, onRegisterSave]);

  function remove(id: string) {
    if (readOnly) return;
    setPendingDeleteIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }

  function clasifLabel(i: OtItem) {
    if (!i.clasificacion) return "—";
    if (i.clasificacion === "OTRO") return i.clasificacionOtro || "Otro";
    return CLASIFICACION_LABEL[i.clasificacion];
  }

  return (
    <div className={readOnly ? "rounded-lg border border-slate-200 bg-slate-50/80 p-3 opacity-80 dark:border-slate-700 dark:bg-slate-900/40" : undefined}>
      <div className="mb-2 text-xs font-semibold">
        Ítems ({tipo.toLowerCase()})
        {!hideTotal ? ` — total ${money(total)}` : ""}
        {readOnly ? " — solo lectura" : ""}
      </div>
      {items.length === 0 && readOnly && (
        <p className="mb-2 text-xs text-[var(--vl-text-muted)]">Sin ítems cargados todavía.</p>
      )}
      {items.length > 0 && (
      <table className="mb-2 w-full text-left text-xs">
        <thead>
          <tr className="text-xs text-[var(--vl-text-muted)]">
            <th className="py-1 font-semibold">Descripción</th>
            <th className="py-1 font-semibold">Mano obra / Materiales</th>
            {!showSubtotales && <th className="py-1 font-semibold">Importe</th>}
            {!readOnly && <th className="py-1" />}
          </tr>
        </thead>
      {groupByTaller(items).map((g) => (
            <tbody key={g.nombre}>
              <tr>
                <td
                  colSpan={2 + (showSubtotales ? 0 : 1) + (readOnly ? 0 : 1)}
                  className="pb-1 pt-2"
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold">
                    <span>{g.nombre}</span>
                    {verSubtotal && <span>Subtotal {money(g.subtotal)}</span>}
                  </div>
                </td>
              </tr>
              {g.items.map((i) => (
                <tr key={i.id} className="border-t border-[var(--vl-card-border)]">
                  <td className="py-1">{i.descripcion}</td>
                  <td>{clasifLabel(i)}</td>
                  {!showSubtotales && <td>{money(i.importe)}</td>}
                  {!readOnly && (
                    <td><button type="button" className="underline" onClick={() => remove(i.id)}>Eliminar</button></td>
                  )}
                </tr>
              ))}
            </tbody>
      ))}
      </table>
      )}
      {!readOnly && (
      <>
      <div className="grid gap-2 sm:grid-cols-2">
        {!lockTipo && setTipo && (
          <select className="rounded-md border p-2 text-sm" value={tipo} onChange={(e) => setTipo(e.target.value as "PRESUPUESTO" | "FACTURA")}>
            <option value="PRESUPUESTO">Presupuesto (optativo)</option>
            <option value="FACTURA">Factura / gasto</option>
          </select>
        )}
        <select className={`rounded-md border p-2 text-sm ${lockTipo ? "sm:col-span-2" : ""}`} value={tallerId} onChange={(e) => setTallerId(e.target.value)}>
          <option value="">{proveedorObligatorio ? "Proveedor (obligatorio)…" : "Proveedor…"}</option>
          {talleres.map((t) => <option key={t.id} value={t.id}>{t.razonSocial}</option>)}
        </select>
        <input className="rounded-md border p-2 text-sm" placeholder="Descripción" value={desc} onChange={(e) => setDesc(e.target.value)} />
        <MoneyInput className="min-h-11 rounded-md border p-2 text-base font-medium" placeholder="Importe $" min={0} value={imp.trim() === "" ? null : Number(imp)} onChange={(n) => setImp(n == null ? "" : String(n))} />
        <select
          className="rounded-md border p-2 text-sm"
          value={clasificacion}
          onChange={(e) => setClasificacion(e.target.value as ClasificacionGasto | "")}
        >
          <option value="">
            {gastoRequiereClasif ? "Elegí clasificación (obligatoria)…" : "Clasificación (opcional)…"}
          </option>
          {(Object.keys(CLASIFICACION_LABEL) as ClasificacionGasto[]).map((k) => (
            <option key={k} value={k}>{CLASIFICACION_LABEL[k]}</option>
          ))}
        </select>
        {clasificacion === "OTRO" && (
          <input
            className="rounded-md border p-2 text-sm"
            placeholder="Especificar (excepción)"
            value={clasificacionOtro}
            onChange={(e) => setClasificacionOtro(e.target.value)}
          />
        )}
        <input className="sm:col-span-2 rounded-md border p-2 text-sm" placeholder="Observación (proveedor / n° factura)" value={obs} onChange={(e) => setObs(e.target.value)} />
      </div>
      {!puedeSumar && fieldsDirty && (
        <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
          Completá{" "}
          {[
            !desc.trim() && "descripción",
            !(imp && Number.isFinite(Number(imp))) && "importe",
            faltaProveedor && "proveedor",
            faltaClasif && "clasificación",
          ]
            .filter(Boolean)
            .join(", ")}{" "}
          para guardar.
        </p>
      )}
      {pendingDeleteIds.length > 0 && (
        <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
          Hay ítems marcados para eliminar. Confirmá con Guardar.
        </p>
      )}
      <button
        type="button"
        disabled={
          busy ||
          saving ||
          (fieldsDirty ? !puedeSumar : pendingDeleteIds.length === 0)
        }
        className="mt-2 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
        onClick={() => void saveAll()}
      >
        {saving ? "Guardando…" : "Guardar ítem"}
      </button>
      </>
      )}
    </div>
  );
}


/** Fecha de reparación de la OT (fechaSiniestro): visible para todos, editable por Vettore. */
/**
 * Detalle ítem por ítem de la OT (cierre y OT cerradas): presupuesto original y factura.
 * Igual que la cuenta corriente: el proveedor sin factura/rendición se factura por su
 * presupuesto aprobado (importe ajustado).
 */
function DetallePorItem({ ot }: { ot: OrdenTrabajo }) {
  const items = ot.items ?? [];
  const prov = (i: OtItem) => i.tallerProveedorId || i.tallerNombre || "sin-proveedor";
  const gastos = items.filter((i) => i.tipo === "FACTURA" || i.tipo === "RENDICION");
  const presupuestos = items.filter((i) => i.tipo === "PRESUPUESTO" && i.aprobado);
  const conFactura = new Set(gastos.map(prov));
  const filas = [
    ...presupuestos.map((i) => ({
      id: i.id,
      taller: i.tallerNombre || "—",
      descripcion: i.adicionalAjuste ? `${i.descripcion} (adicional)` : i.descripcion,
      presupuesto: i.adicionalAjuste ? null : i.importeOriginal ?? i.importe,
      factura: conFactura.has(prov(i)) ? null : i.importe,
    })),
    ...gastos.map((i) => ({
      id: i.id,
      taller: i.tallerNombre || "—",
      descripcion: i.tipo === "RENDICION" ? `${i.descripcion} (rendición)` : i.descripcion,
      presupuesto: null as number | null,
      factura: i.importe as number | null,
    })),
  ];
  const totP = filas.reduce((a, f) => a + (f.presupuesto ?? 0), 0);
  const totF = filas.reduce((a, f) => a + (f.factura ?? 0), 0);
  return (
    <div className="rounded-lg border border-[var(--vl-card-border)] p-4">
      <p className="text-xs font-semibold text-[var(--vl-heading)]">Detalle por ítem</p>
      {filas.length === 0 ? (
        <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
          Sin ítems cargados. Para cerrar la OT hace falta la factura.
        </p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[var(--vl-text-muted)]">
                <th className="py-1 pr-2 font-semibold">Taller</th>
                <th className="py-1 pr-2 font-semibold">Descripción</th>
                <th className="py-1 pr-2 text-right font-semibold">Presupuesto</th>
                <th className="py-1 text-right font-semibold">Factura</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => (
                <tr key={f.id} className="border-t border-[var(--vl-card-border)]">
                  <td className="py-1 pr-2">{f.taller}</td>
                  <td className="py-1 pr-2">{f.descripcion}</td>
                  <td className="py-1 pr-2 text-right">{f.presupuesto != null ? money(f.presupuesto) : "—"}</td>
                  <td className="py-1 text-right">{f.factura != null ? money(f.factura) : "—"}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-[var(--vl-card-border)] font-semibold">
                <td className="py-1 pr-2" colSpan={2}>Total</td>
                <td className="py-1 pr-2 text-right">{totP > 0 ? money(totP) : "—"}</td>
                <td className="py-1 text-right">{money(totF)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * "Falla" unificada: el texto con el que se describió el problema.
 * En OT normales falla y detalle son el mismo texto; en taller externo la falla
 * guarda el concepto (niveles) y el texto escrito está en detalle.
 */
function fallaDe(ot: OrdenTrabajo): string {
  const falla = (ot.solicitud.falla ?? "").trim();
  const detalle = (ot.solicitud.detalle ?? "").trim();
  return ot.externo ? detalle || falla : falla || detalle;
}

function FallaOt({
  ot,
  token,
  editable,
  onSaved,
  onError,
}: {
  ot: OrdenTrabajo;
  token: string | null;
  editable: boolean;
  onSaved: (ot: OrdenTrabajo) => void;
  onError: (msg: string | null) => void;
}) {
  const actual = fallaDe(ot);
  const [editando, setEditando] = useState(false);
  const [draft, setDraft] = useState(actual);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setDraft(actual);
    setEditando(false);
  }, [ot.id, actual]);

  async function guardar() {
    const texto = draft.trim();
    if (!token || !texto) return;
    if (texto === actual) {
      setEditando(false);
      return;
    }
    setSaving(true);
    try {
      await apiFetch(
        `/api/talleres/${ot.id}/falla`,
        { method: "PATCH", body: JSON.stringify({ falla: texto }) },
        token
      );
      onSaved({
        ...ot,
        solicitud: ot.externo
          ? { ...ot.solicitud, detalle: texto }
          : { ...ot.solicitud, falla: texto, detalle: texto },
      });
      onError(null);
      setEditando(false);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "No se pudo guardar la falla");
    } finally {
      setSaving(false);
    }
  }

  if (editando) {
    return (
      <div className="mt-1">
        <label className="text-xs font-semibold text-[var(--vl-text-muted)]">Falla</label>
        <textarea
          className="mt-1 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)]"
          rows={3}
          maxLength={2000}
          value={draft}
          disabled={saving}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="mt-1 flex gap-3 text-xs font-medium">
          <button
            type="button"
            disabled={saving || !draft.trim()}
            onClick={() => void guardar()}
            className="text-emerald-700 hover:underline disabled:opacity-50 dark:text-emerald-400"
          >
            {saving ? "Guardando…" : "Guardar"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              setDraft(actual);
              setEditando(false);
            }}
            className="text-[var(--vl-text-muted)] hover:underline"
          >
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1">
      <span className="text-xs font-semibold text-[var(--vl-text-muted)]">Falla: </span>
      <span className="whitespace-pre-wrap text-sm text-[var(--vl-text)]">{actual || "—"}</span>
      {editable && token && (
        <button
          type="button"
          onClick={() => setEditando(true)}
          className="ml-2 text-xs font-medium text-[#1e4080] underline-offset-2 hover:underline dark:text-sky-300"
        >
          Editar
        </button>
      )}
    </div>
  );
}

/** Km de la OT: editable por Vettore aunque la OT esté cerrada (para corregir errores). */
function KmOt({
  ot,
  token,
  editable,
  onSaved,
  onError,
}: {
  ot: OrdenTrabajo;
  token: string | null;
  editable: boolean;
  onSaved: (ot: OrdenTrabajo) => void;
  onError: (msg: string | null) => void;
}) {
  const actual = ot.kmAlMomento ?? null;
  const [editando, setEditando] = useState(false);
  const [draft, setDraft] = useState(actual != null ? String(actual) : "");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setDraft(actual != null ? String(actual) : "");
    setEditando(false);
  }, [ot.id, actual]);

  async function guardar() {
    if (!token) return;
    const limpio = draft.replace(/[.\s]/g, "").trim();
    const km = limpio === "" ? null : Number(limpio);
    if (km !== null && (!Number.isInteger(km) || km < 0)) {
      onError("Km inválido: ingresá un número entero.");
      return;
    }
    if (km === actual) {
      setEditando(false);
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`/api/talleres/${ot.id}/km`, { method: "PATCH", body: JSON.stringify({ km }) }, token);
      onSaved({ ...ot, kmAlMomento: km });
      onError(null);
      setEditando(false);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "No se pudo guardar el km");
    } finally {
      setSaving(false);
    }
  }

  if (editando) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <label className="text-xs font-semibold text-[var(--vl-text-muted)]">Km:</label>
        <input
          type="text"
          inputMode="numeric"
          className="w-32 rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1 text-sm text-[var(--vl-text)]"
          value={draft}
          disabled={saving}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void guardar();
            if (e.key === "Escape") setEditando(false);
          }}
        />
        <button
          type="button"
          disabled={saving}
          onClick={() => void guardar()}
          className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50 dark:text-emerald-400"
        >
          {saving ? "Guardando…" : "Guardar"}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => setEditando(false)}
          className="text-xs font-medium text-[var(--vl-text-muted)] hover:underline"
        >
          Cancelar
        </button>
      </div>
    );
  }

  return (
    <div className="mt-1">
      <span className="text-xs font-semibold text-[var(--vl-text-muted)]">Km: </span>
      <span className="text-sm text-[var(--vl-text)]">{actual != null ? actual.toLocaleString("es-AR") : "—"}</span>
      {editable && token && (
        <button
          type="button"
          onClick={() => setEditando(true)}
          className="ml-2 text-xs font-medium text-[#1e4080] underline-offset-2 hover:underline dark:text-sky-300"
        >
          Editar
        </button>
      )}
    </div>
  );
}

function FechaSiniestro({
  ot,
  token,
  editable,
  onSaved,
  onError,
}: {
  ot: OrdenTrabajo;
  token: string | null;
  editable: boolean;
  onSaved: (ot: OrdenTrabajo) => void;
  onError: (msg: string | null) => void;
}) {
  const actual = (ot.fechaSiniestro ?? ot.createdAt ?? "").slice(0, 10);
  const [draft, setDraft] = useState(actual);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(actual), [ot.id, actual]);

  async function guardar(v: string) {
    if (!token || !v || v === actual) return;
    setSaving(true);
    try {
      const updated = await apiFetch<OrdenTrabajo>(
        `/api/talleres/${ot.id}`,
        { method: "PATCH", body: JSON.stringify({ fechaSiniestro: v }) },
        token
      );
      onSaved(updated);
      onError(null);
    } catch (e) {
      setDraft(actual);
      onError(e instanceof ApiError ? e.message : "No se pudo guardar la fecha de reparación");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--vl-text-muted)]">
      <span className="font-semibold">Fecha de reparación:</span>
      {editable && token ? (
        <input
          type="date"
          className="rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-2 py-1 text-xs text-[var(--vl-text)]"
          value={draft}
          disabled={saving}
          max={todayInputDate()}
          onChange={(e) => {
            setDraft(e.target.value);
            void guardar(e.target.value);
          }}
        />
      ) : (
        <span className="text-[var(--vl-text)]">{fmtOtFechaLista(ot.fechaSiniestro ?? ot.createdAt)}</span>
      )}
    </div>
  );
}

function NuevaSolicitudForm({ onClose, onCreated }: { onClose: () => void; onCreated: (ot: OrdenTrabajo) => void }) {
  const { token, user } = useAuth();
  const [camionetas, setCamionetas] = useState<Camioneta[]>([]);
  const [empresaId, setEmpresaId] = useState("");
  const [camionetaId, setCamionetaId] = useState("");
  const [detalle, setDetalle] = useState("");
  const [kmDraft, setKmDraft] = useState("");
  const [habilitadaCircular, setHabilitadaCircular] = useState(true);
  const [esUrgente, setEsUrgente] = useState<boolean | null>(null);
  const [fechaSiniestro, setFechaSiniestro] = useState(todayInputDate);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const esChofer = user?.rol === "CHOFER";
  const opsInterno = isInternalOps(user?.rol);
  const selected = camionetas.find((c) => c.id === camionetaId) ?? null;
  const unaSolaUnidad = !opsInterno && camionetas.length === 1;

  const empresasOpts = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of camionetas) {
      if (c.estado === "INACTIVA") continue;
      const id = c.empresaId || c.empresa?.id;
      const nombre = c.empresa?.nombre;
      if (id && nombre) map.set(id, nombre);
    }
    return [...map.entries()]
      .map(([id, nombre]) => ({ id, nombre }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  }, [camionetas]);

  const unidadesDeEmpresa = useMemo(() => {
    if (!empresaId) return [];
    return camionetas.filter(
      (c) =>
        c.estado !== "INACTIVA" &&
        (c.empresaId === empresaId || c.empresa?.id === empresaId)
    );
  }, [camionetas, empresaId]);

  useEffect(() => {
    if (!token) return;
    void apiFetch<Camioneta[]>("/api/camionetas", {}, token).then((list) => {
      setCamionetas(list);
      if (isInternalOps(user?.rol)) return;
      const first = list[0];
      setCamionetaId(first?.id ?? "");
      if (first) setKmDraft(String(first.km ?? ""));
    });
  }, [token, user?.rol]);

  useEffect(() => {
    if (!selected) return;
    setKmDraft(String(selected.km ?? ""));
  }, [selected?.id]);

  useEffect(() => {
    if (!opsInterno) return;
    if (camionetaId && !unidadesDeEmpresa.some((c) => c.id === camionetaId)) {
      setCamionetaId("");
    }
  }, [opsInterno, empresaId, unidadesDeEmpresa, camionetaId]);

  async function submit() {
    if (!token || !camionetaId) return;
    // Sin menú de fallas: el problema se describe en el detalle (igual para chofer, empresa y Vettore).
    const problema = detalle.trim();
    if (!problema) {
      setErr("Describí el problema");
      return;
    }
    const km = Number(kmDraft);
    if (!Number.isFinite(km) || km < 0) {
      setErr("Indicá el kilometraje actual de la patente");
      return;
    }
    if (selected && km < selected.km && !opsInterno) {
      setErr(`El km no puede ser menor al registrado (${selected.km})`);
      return;
    }
    if (habilitadaCircular && esUrgente === null) {
      setErr("Indicá si la reparación es urgente");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const created = await apiFetch<OrdenTrabajo>("/api/talleres", {
        method: "POST",
        body: JSON.stringify({
          camionetaId,
          falla: problema,
          detalle: detalle.trim(),
          km,
          habilitadaCircular,
          urgente: !habilitadaCircular || esUrgente === true,
          solicitante: esChofer ? "CHOFER" : "ADMINISTRATIVO",
          fechaSiniestro: fechaSiniestro || undefined,
        }),
      }, token);
      onCreated(created);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Error");
    } finally {
      setSaving(false);
    }
  }

  const puedeEnviar =
    !!camionetaId &&
    (!opsInterno || !!empresaId) &&
    !!detalle.trim() &&
    Number.isFinite(Number(kmDraft)) &&
    Number(kmDraft) >= 0 &&
    (!selected || opsInterno || Number(kmDraft) >= selected.km) &&
    (!habilitadaCircular || esUrgente !== null);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-[var(--vl-card)] p-5 sm:rounded-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-bold text-[var(--vl-heading)]">Nueva solicitud de reparación</h3>
          <button type="button" onClick={onClose} aria-label="Cerrar"><X size={18} /></button>
        </div>

        {opsInterno ? (
          <>
            <label className="text-xs text-[var(--vl-text-muted)]">
              Empresa de transporte
              <select
                className="mt-1 mb-3 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)]"
                value={empresaId}
                onChange={(e) => {
                  setEmpresaId(e.target.value);
                  setCamionetaId("");
                }}
              >
                <option value="">Elegí la empresa…</option>
                {empresasOpts.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nombre}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-[var(--vl-text-muted)]">
              Unidad (patente)
              <select
                className="mt-1 mb-3 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)] disabled:opacity-50"
                value={camionetaId}
                disabled={!empresaId}
                onChange={(e) => setCamionetaId(e.target.value)}
              >
                <option value="">
                  {empresaId ? "Elegí la patente…" : "Primero elegí la empresa"}
                </option>
                {unidadesDeEmpresa.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.patente}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : unaSolaUnidad && selected ? (
          <div className="mb-3 rounded-lg border border-[var(--vl-card-border)] bg-[var(--vl-page)] px-3 py-2.5 text-sm font-semibold text-[var(--vl-heading)]">
            {selected.patente}
            <div className="mt-0.5 text-xs font-normal text-[var(--vl-text-muted)]">
              Única unidad de tu flota
            </div>
          </div>
        ) : (
          <label className="text-xs text-[var(--vl-text-muted)]">
            Unidad (patente)
            <select className="mt-1 mb-3 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)]" value={camionetaId} onChange={(e) => setCamionetaId(e.target.value)}>
              {camionetas.map((c) => (
                <option key={c.id} value={c.id}>{c.patente}</option>
              ))}
            </select>
          </label>
        )}

        <label className="text-xs text-[var(--vl-text-muted)]">
          Fecha de reparación
          <input
            type="date"
            className="mt-1 mb-3 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)]"
            value={fechaSiniestro}
            max={todayInputDate()}
            onChange={(e) => setFechaSiniestro(e.target.value)}
          />
        </label>

        <label className="text-xs text-[var(--vl-text-muted)]">
          Kilometraje actual (obligatorio)
          <input
            type="number"
            min={opsInterno ? 0 : selected?.km ?? 0}
            inputMode="numeric"
            className={`mt-1 mb-1 w-full rounded-md border bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)] ${
              selected &&
              Number.isFinite(Number(kmDraft)) &&
              Number(kmDraft) < selected.km
                ? opsInterno
                  ? "border-amber-500"
                  : "border-red-500"
                : "border-[var(--vl-card-border)]"
            }`}
            value={kmDraft}
            onChange={(e) => setKmDraft(e.target.value)}
            placeholder={selected ? `Actual: ${selected.km}` : "Km"}
          />
        </label>
        {selected &&
          Number.isFinite(Number(kmDraft)) &&
          Number(kmDraft) < selected.km &&
          (opsInterno ? (
            <p className="mb-3 text-sm text-amber-700 dark:text-amber-400">
              Vas a corregir el km registrado (
              {selected.km.toLocaleString("es-AR")} →{" "}
              {Number(kmDraft).toLocaleString("es-AR")} km).
            </p>
          ) : (
            <p className="mb-3 text-sm font-bold text-red-600">
              El kilometraje no puede ser menor al registrado (
              {selected.km.toLocaleString("es-AR")} km).
            </p>
          ))}
        {selected &&
          !(
            Number.isFinite(Number(kmDraft)) &&
            Number(kmDraft) < selected.km
          ) && (
          <p className="mb-3 text-[11px] text-[var(--vl-text-muted)]">
            Registrado: {selected.km.toLocaleString("es-AR")} km
            {!opsInterno ? ". No puede ser menor." : "."}
          </p>
        )}

        {esChofer ? (
          <label className="text-xs text-[var(--vl-text-muted)]">
            ¿Qué pasó? (texto libre)
            <textarea rows={4} className="mt-1 mb-3 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)]" placeholder='Ej. "se rompió la caja"' value={detalle} onChange={(e) => setDetalle(e.target.value)} />
          </label>
        ) : (
          <label className="text-xs text-[var(--vl-text-muted)]">
            Detalle del problema
            <textarea rows={3} className="mt-1 mb-3 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-2 text-sm text-[var(--vl-text)]" placeholder="Detalle" value={detalle} onChange={(e) => setDetalle(e.target.value)} />
          </label>
        )}
        <fieldset className="mb-3">
          <legend className="text-xs text-[var(--vl-text-muted)]">¿La unidad puede circular?</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setHabilitadaCircular(true);
                setEsUrgente(null);
              }}
              className={`min-h-12 rounded-xl border-2 text-sm font-semibold ${habilitadaCircular ? "border-emerald-700 bg-emerald-600 text-white dark:border-emerald-400 dark:bg-emerald-700" : "border-[var(--vl-card-border)] bg-[var(--vl-page)] text-[var(--vl-text)]"}`}
            >
              Sí
            </button>
            <button
              type="button"
              onClick={() => {
                setHabilitadaCircular(false);
                setEsUrgente(true);
              }}
              className={`min-h-12 rounded-xl border-2 text-sm font-semibold ${!habilitadaCircular ? "border-red-700 bg-red-600 text-white dark:border-red-400 dark:bg-red-700" : "border-[var(--vl-card-border)] bg-[var(--vl-page)] text-[var(--vl-text)]"}`}
            >
              No
            </button>
          </div>
        </fieldset>
        {habilitadaCircular ? (
          <fieldset className="mb-3">
            <legend className="text-xs text-[var(--vl-text-muted)]">¿Es urgente?</legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setEsUrgente(true)}
                className={`min-h-12 rounded-xl border-2 text-sm font-semibold ${esUrgente === true ? "border-amber-700 bg-amber-600 text-white" : "border-[var(--vl-card-border)] bg-[var(--vl-page)] text-[var(--vl-text)]"}`}
              >
                Sí, urgente
              </button>
              <button
                type="button"
                onClick={() => setEsUrgente(false)}
                className={`min-h-12 rounded-xl border-2 text-sm font-semibold ${esUrgente === false ? "border-slate-800 bg-slate-800 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900" : "border-[var(--vl-card-border)] bg-[var(--vl-page)] text-[var(--vl-text)]"}`}
              >
                No
              </button>
            </div>
          </fieldset>
        ) : (
          <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            Urgencia máxima: la unidad no puede circular.
          </p>
        )}
        {err && <p className="mb-2 text-sm text-red-600">{err}</p>}
        <button type="button" disabled={saving || !puedeEnviar} onClick={() => void submit()} className="min-h-11 w-full rounded-md bg-slate-900 text-sm font-medium text-white disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900">
          {saving ? "Enviando…" : "Crear solicitud"}
        </button>
      </div>
    </div>
  );
}
