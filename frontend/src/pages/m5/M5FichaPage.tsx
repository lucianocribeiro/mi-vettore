import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import {
  EMPTY_FLOTA_FILTERS,
  filterCamionetas,
} from "../../components/FlotaUnitFilterBar";
import { ChevronDown, Download, Plus } from "../../components/icons";
import { apiDownload, apiFetch, ApiError } from "../../lib/api";
import { FlotaImportPanel, type HojaFlota } from "./FlotaImportPanel";
import {
  ESTADOS_ENTIDAD,
  EstadoAcciones,
  EstadoBadge,
  EstadoChips,
  MOTIVO_UNIDAD_LABEL,
  contarEstados,
  estadoEmpresa,
  estadoLabel,
  estadoUnidad,
  type EstadoEntidad,
  type FiltroEstado,
} from "./EstadoEntidad";

import {
  ROLE_LABELS,
  TIPO_TALLER_LABEL,
  canWriteMaster,
  currentAsignacion,
  currentAsignaciones,
  DIVISIONES_FACTURACION_DEFAULT,
  formatDate,
  isInternalOps,
  TIPOS_TRANSFERENCIA_EMPRESA_DEFAULT,
  type Camioneta,
  type Chofer,
  type Empresa,
  type Role,
  type TallerProveedor,
  type TipoServicio,
  type TipoTaller,
  type User,
} from "../../types";
import { FichaDrawer } from "./FichaDrawer";
import { Field, FormModal, inputClass } from "./FormModal";
import { NoticeDialog } from "../../components/NoticeDialog";
import { EquiposFrioAbmPanel, type EquipoFrio } from "./EquiposFrioAbmPanel";
import { ConceptosAbmPanel } from "./ConceptosAbmPanel";
import { InhabilitarDialog, type DatosInhabilitar } from "./InhabilitarDialog";
import { HabilitarDialog } from "./HabilitarDialog";
import {
  MarcasModelosAbmPanel,
  type MarcaCamionetaAbm,
} from "./MarcasModelosAbmPanel";

type Tab =
  | "camioneta"
  | "chofer"
  | "empresas"
  | "usuarios"
  | "tiposServicio"
  | "marcasModelos"
  | "equiposFrio"
  | "conceptos"
  | "talleres"
  | "asignacion";

const HOJA_IMPORT: Partial<Record<Tab, HojaFlota>> = {
  empresas: "empresas",
  chofer: "choferes",
  camioneta: "unidades",
};

type DrawerOpen =
  | { tipo: "camioneta"; item: Camioneta }
  | { tipo: "chofer"; item: Chofer }
  | null;

type AbmUnidadAdvFilters = {
  empresaIds: string[];
  marcas: string[];
  modelos: string[];
  anioDesde: string;
  anioHasta: string;
  tipoServicioIds: string[];
  estados: EstadoEntidad[];
};

const EMPTY_ABM_UNIDAD_ADV: AbmUnidadAdvFilters = {
  empresaIds: [],
  marcas: [],
  modelos: [],
  anioDesde: "",
  anioHasta: "",
  tipoServicioIds: [],
  estados: [],
};

const ABM_UNIDAD_ADV_KEY = "vl.abm.unidades.advFilters.v1";
const ABM_UNIDAD_ADV_OPEN_KEY = "vl.abm.unidades.advOpen.v1";

function loadAbmUnidadAdv(): AbmUnidadAdvFilters {
  try {
    const raw = localStorage.getItem(ABM_UNIDAD_ADV_KEY);
    if (!raw) return EMPTY_ABM_UNIDAD_ADV;
    const parsed = JSON.parse(raw) as Partial<AbmUnidadAdvFilters>;
    return {
      ...EMPTY_ABM_UNIDAD_ADV,
      ...parsed,
      empresaIds: Array.isArray(parsed.empresaIds) ? parsed.empresaIds : [],
      marcas: Array.isArray(parsed.marcas) ? parsed.marcas : [],
      modelos: Array.isArray(parsed.modelos) ? parsed.modelos : [],
      tipoServicioIds: Array.isArray(parsed.tipoServicioIds)
        ? parsed.tipoServicioIds
        : [],
      estados: Array.isArray(parsed.estados) ? parsed.estados : [],
      anioDesde: String(parsed.anioDesde ?? ""),
      anioHasta: String(parsed.anioHasta ?? ""),
    };
  } catch {
    return EMPTY_ABM_UNIDAD_ADV;
  }
}

function toggleStr(arr: string[], v: string) {
  return arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
}


/** Filtro avanzado de Choferes y Empresas (mismo criterio que Unidades: se guarda en el navegador). */
type SiNo = "" | "si" | "no";
type AbmChoferAdvFilters = {
  empresaIds: string[];
  estados: EstadoEntidad[];
  dueno: SiNo;
  unidad: "" | "con" | "sin";
  licencia: "" | "vencida" | "por_vencer" | "vigente" | "sin_fecha";
};
const EMPTY_ABM_CHOFER_ADV: AbmChoferAdvFilters = { empresaIds: [], estados: [], dueno: "", unidad: "", licencia: "" };
type AbmEmpresaAdvFilters = {
  estados: EstadoEntidad[];
  mantenimiento: SiNo;
  taller: SiNo;
  multi: SiNo;
  unidades: "" | "con" | "sin";
  choferes: "" | "con" | "sin";
  vettore?: SiNo;
};
const EMPTY_ABM_EMPRESA_ADV: AbmEmpresaAdvFilters = { estados: [], mantenimiento: "", taller: "", multi: "", unidades: "", choferes: "", vettore: "" };

function loadAdv<T extends object>(key: string, empty: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...empty, ...(JSON.parse(raw) as Partial<T>) } : empty;
  } catch {
    return empty;
  }
}
function useAdvFilter<T extends object>(key: string, empty: T) {
  const [value, setValue] = useState<T>(() => loadAdv(key, empty));
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key + ".open") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      localStorage.setItem(key + ".open", open ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [key, value, open]);
  return { value, setValue, open, setOpen };
}

function AdvPanel({ open, onToggle, activo, onLimpiar, children }: { open: boolean; onToggle: () => void; activo: boolean; onLimpiar: () => void; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-card)]">
      <button type="button" onClick={onToggle} className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm font-medium text-[var(--vl-text)]">
        <span>
          Filtro avanzado
          {activo ? <span className="ml-2 text-xs font-normal text-[var(--vl-text-muted)]">(activo)</span> : null}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--vl-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-[var(--vl-card-border)] px-3 py-3">
          {children}
          {activo && (
            <button type="button" onClick={onLimpiar} className="text-xs font-medium text-[#1e4080] underline-offset-2 hover:underline">
              Limpiar filtros avanzados
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AdvOpciones<V extends string>({ titulo, value, onChange, opciones }: { titulo: string; value: V; onChange: (v: V) => void; opciones: [V, string][] }) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-xs font-semibold text-[var(--vl-text-muted)]">{titulo}</p>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        className="min-h-9 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-bg)] px-2.5 py-1.5 text-sm text-[var(--vl-text)] outline-none focus:border-[#1e4080]"
      >
        {opciones.map(([v, l]) => (
          <option key={v || "todos"} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Multi-selección compacta en desplegable (con búsqueda si hay muchas opciones). */
function AdvMultiSelect({
  titulo,
  options,
  selected,
  onChange,
  emptyLabel = "Todas",
}: {
  titulo: string;
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (next: string[]) => void;
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);
  const filtered = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return options;
    return options.filter((o) => o.label.toLowerCase().includes(n));
  }, [options, q]);
  const summary =
    selected.length === 0
      ? emptyLabel
      : selected.length === 1
        ? options.find((o) => o.value === selected[0])?.label ?? "1 elegida"
        : `${selected.length} elegidas`;
  return (
    <div ref={ref} className="relative min-w-0">
      <p className="mb-1.5 text-xs font-semibold text-[var(--vl-text-muted)]">{titulo}</p>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-bg)] px-2.5 py-1.5 text-left text-sm text-[var(--vl-text)] outline-none focus:border-[#1e4080]"
      >
        <span className={`truncate ${selected.length ? "" : "text-[var(--vl-text-muted)]"}`}>{summary}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--vl-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 max-h-60 w-full min-w-[220px] overflow-hidden rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-card)] shadow-lg">
          {options.length > 8 && (
            <div className="border-b border-[var(--vl-card-border)] p-2">
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar…"
                className="min-h-8 w-full rounded border border-[var(--vl-card-border)] bg-[var(--vl-bg)] px-2 text-xs outline-none focus:border-[#1e4080]"
              />
            </div>
          )}
          <div className="max-h-44 overflow-y-auto p-1.5">
            {filtered.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-[var(--vl-text-muted)]">Sin coincidencias</p>
            ) : (
              filtered.map((o) => (
                <label
                  key={o.value}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs text-[var(--vl-text)] hover:bg-[var(--vl-bg)]"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(o.value)}
                    onChange={() => onChange(toggleStr(selected, o.value))}
                  />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                </label>
              ))
            )}
          </div>
          {selected.length > 0 && (
            <div className="border-t border-[var(--vl-card-border)] px-2 py-1.5">
              <button
                type="button"
                className="text-xs text-[#1e4080] underline-offset-2 hover:underline"
                onClick={() => onChange([])}
              >
                Limpiar
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AdvEstados({
  value,
  onChange,
  ocultarInactivo,
}: {
  value: EstadoEntidad[];
  onChange: (v: EstadoEntidad[]) => void;
  ocultarInactivo?: boolean;
}) {
  const opts = ESTADOS_ENTIDAD.filter((e) => !(ocultarInactivo && e === "INACTIVO")).map((e) => ({
    value: e,
    label: estadoLabel(e),
  }));
  return (
    <AdvMultiSelect
      titulo="Estado"
      options={opts}
      selected={value}
      onChange={(next) => onChange(next as EstadoEntidad[])}
      emptyLabel="Todos"
    />
  );
}

/** Días desde hoy hasta la fecha (negativo = vencida). null si no hay fecha. */
function diasHasta(fecha: string | null | undefined): number | null {
  if (!fecha) return null;
  const d = new Date(fecha);
  if (Number.isNaN(d.getTime())) return null;
  const hoy = new Date();
  const a = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  const b = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Math.round((b - a) / 86400000);
}

type CreateKind =
  | "camioneta"
  | "chofer"
  | "empresa"
  | "usuario"
  | "tipoServicio"
  | "taller";

const CREATE_KIND_BY_TAB: Record<Tab, CreateKind | null> = {
  camioneta: "camioneta",
  chofer: "chofer",
  empresas: "empresa",
  usuarios: "usuario",
  tiposServicio: "tipoServicio",
  marcasModelos: null,
  equiposFrio: null,
  conceptos: null,
  talleres: "taller",
  asignacion: null,
};

const CREATE_LABEL_BY_TAB: Record<Tab, string> = {
  camioneta: "unidad",
  chofer: "chofer",
  empresas: "empresa",
  usuarios: "usuario especial",
  tiposServicio: "tipo de frío",
  marcasModelos: "",
  equiposFrio: "equipo de frío",
  conceptos: "",
  talleres: "taller",
  asignacion: "",
};

const ANIO_MIN = 2000; // piso desde 2000 inclusive; planilla decía >2005
const ANIO_MAX = new Date().getFullYear();

/** Digits for wa.me; null if not usable as phone. */
function whatsappDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("0")) digits = `54${digits.slice(1)}`;
  if (digits.length < 8) return null;
  return digits;
}

/** Comprime la foto (va dentro del JSON del alta) y la entrega como data URL. */
export function M5FichaPage() {
  const { token, user } = useAuth();
  const location = useLocation();
  const vistaUsuarios = location.pathname.startsWith("/m5/usuarios");
  const canEdit = canWriteMaster(user?.rol);
  const canAssign = canEdit || user?.rol === "EMPRESA";

  const [tab, setTab] = useState<Tab>(vistaUsuarios ? "usuarios" : "empresas");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [camionetas, setCamionetas] = useState<Camioneta[]>([]);
  const [choferes, setChoferes] = useState<Chofer[]>([]);
  const [empresas, setEmpresas] = useState<Empresa[]>([]);
  const [usuarios, setUsuarios] = useState<User[]>([]);
  const [tiposServicio, setTiposServicio] = useState<TipoServicio[]>([]);
  const [equiposFrio, setEquiposFrio] = useState<EquipoFrio[]>([]);
  const [inhabilitando, setInhabilitando] = useState<{
    tipo: "empresa" | "chofer" | "camioneta";
    id: string;
  } | null>(null);
  /** Empresa inhabilitada que se está por volver a habilitar (pide fecha). */
  const [habilitandoEmpresaId, setHabilitandoEmpresaId] = useState<string | null>(null);
  const [marcasCamioneta, setMarcasCamioneta] = useState<MarcaCamionetaAbm[]>(
    []
  );
  const [talleres, setTalleres] = useState<TallerProveedor[]>([]);
  const [tiposTallerMeta, setTiposTallerMeta] = useState<TipoTaller[]>([]);

  const [drawer, setDrawer] = useState<DrawerOpen>(null);
  /** Buscador único del ABM (todas las pestañas). */
  const [abmQuery, setAbmQuery] = useState("");
  /** Filtro por empresa compartido por Unidades y Choferes. */
  const [empresaFiltro, setEmpresaFiltro] = useState("");
  const [estadoFiltro, setEstadoFiltro] = useState<
    Record<"empresas" | "chofer" | "camioneta", FiltroEstado>
  >({ empresas: "TODOS", chofer: "TODOS", camioneta: "TODOS" });
  const [advUnidadOpen, setAdvUnidadOpen] = useState(() => {
    try {
      return localStorage.getItem(ABM_UNIDAD_ADV_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [advUnidad, setAdvUnidad] = useState<AbmUnidadAdvFilters>(() =>
    loadAbmUnidadAdv()
  );
  const advChofer = useAdvFilter<AbmChoferAdvFilters>("vl.abm.choferes.advFilters.v1", EMPTY_ABM_CHOFER_ADV);
  const advEmpresa = useAdvFilter<AbmEmpresaAdvFilters>("vl.abm.empresas.advFilters.v1", EMPTY_ABM_EMPRESA_ADV);
  const [exportando, setExportando] = useState(false);
  const [form, setForm] = useState<
    | null
    | { kind: "chofer"; item?: Chofer }
    | { kind: "empresa"; item?: Empresa }
    | { kind: "camioneta"; item?: Camioneta }
    | { kind: "usuario"; item?: User }
    | { kind: "tipoServicio"; item?: TipoServicio }
    | { kind: "taller"; item?: TallerProveedor }
  >(null);
  const [formError, setFormError] = useState<string | null>(null);

  // form drafts
  const [fNombre, setFNombre] = useState("");
  const [fDni, setFDni] = useState("");
  const [fCuil, setFCuil] = useState("");
  const [fTelefono, setFTelefono] = useState("");
  const [fEmailChofer, setFEmailChofer] = useState("");
  const [fVerMant, setFVerMant] = useState(false);
  const [fVerTaller, setFVerTaller] = useState(false);
  const [fVerLiq, setFVerLiq] = useState(false);
  const [fEsVettore, setFEsVettore] = useState(false);
  const [fPideManipulacion, setFPideManipulacion] = useState(true);
  const [fPideSenasaUnidad, setFPideSenasaUnidad] = useState(true);
  const [fPideHomologacion, setFPideHomologacion] = useState(true);
  const [fEstadoChofer, setFEstadoChofer] = useState<EstadoEntidad>("ACTIVO");
  const [fChoferEmpresaId, setFChoferEmpresaId] = useState("");
  const [fPasswordEmpresa, setFPasswordEmpresa] = useState("");
  const [fCuit, setFCuit] = useState("");
  const [fEmailEmpresa, setFEmailEmpresa] = useState("");
  const [fCbuAlias, setFCbuAlias] = useState("");
  const [fDivisionFacturacion, setFDivisionFacturacion] = useState("");
  const [fTipoTransferencia, setFTipoTransferencia] = useState("");
  const [catDivisiones, setCatDivisiones] = useState<string[]>([
    ...DIVISIONES_FACTURACION_DEFAULT,
  ]);
  const [catTiposTransferencia, setCatTiposTransferencia] = useState<string[]>([
    ...TIPOS_TRANSFERENCIA_EMPRESA_DEFAULT,
  ]);
  const [fPatente, setFPatente] = useState("");
  const [fMarca, setFMarca] = useState("");
  const [fModelo, setFModelo] = useState("");
  const [fAnio, setFAnio] = useState("");
  const [fEquipoFrio, setFEquipoFrio] = useState("");
  const [fCapacidadValor, setFCapacidadValor] = useState("");
  const [fCapacidadUnidad, setFCapacidadUnidad] = useState("");
  const [fTipoServicioId, setFTipoServicioId] = useState("");
  const [fEstadoCam, setFEstadoCam] = useState<
    "OPERATIVA" | "EN_TALLER" | "DE_VACACIONES" | "FUERA_SERVICIO" | "INACTIVA"
  >("OPERATIVA");
  const [fEstadoDesde, setFEstadoDesde] = useState("");
  const [fEstadoHasta, setFEstadoHasta] = useState("");
  const [fEmpresaId, setFEmpresaId] = useState("");
  const [fEmail, setFEmail] = useState("");
  const [fPassword, setFPassword] = useState("");
  const [fRol, setFRol] = useState<Role>("OPERACIONES");
  const [fEstadoUser, setFEstadoUser] = useState<"ACTIVO" | "INACTIVO">(
    "ACTIVO"
  );
  const [fTsNombre, setFTsNombre] = useState("");
  const [fTsOrden, setFTsOrden] = useState("0");
  const [fTallerCuit, setFTallerCuit] = useState("");
  const [fTallerRazon, setFTallerRazon] = useState("");
  const [fTallerDireccion, setFTallerDireccion] = useState("");
  const [fTallerMail, setFTallerMail] = useState("");
  const [fTallerCelular, setFTallerCelular] = useState("");
  const [fTallerWhatsapp, setFTallerWhatsapp] = useState(false);
  const [fTallerAlias, setFTallerAlias] = useState("");
  const [fTallerTipos, setFTallerTipos] = useState<TipoTaller[]>([]);
  const [asigEmpresaId, setAsigEmpresaId] = useState("");
  const [asigChoferByUnit, setAsigChoferByUnit] = useState<
    Record<string, string[]>
  >({});
  const [asigSavingId, setAsigSavingId] = useState<string | null>(null);
  const [asigError, setAsigError] = useState<string | null>(null);
  const [userQuery, setUserQuery] = useState("");
  const [userEmpresaId, setUserEmpresaId] = useState("");
  const [userRol, setUserRol] = useState<"" | Role>("");
  const [userAdvOpen, setUserAdvOpen] = useState(false);
  const [notice, setNotice] = useState<{
    title: string;
    message?: string;
    highlight?: string;
    variant?: "info" | "success" | "danger" | "confirm";
    confirmLabel?: string;
    onConfirm?: () => void;
  } | null>(null);

  function showNotice(n: NonNullable<typeof notice>) {
    setNotice(n);
  }

  function showErrorNotice(message: string) {
    setNotice({
      title: "No se pudo completar",
      message,
      variant: "danger",
      confirmLabel: "Entendido",
    });
  }

  function showPasswordNotice(
    password: string,
    title = "Contraseña temporal",
    loginHint?: string
  ) {
    setNotice({
      title,
      message: loginHint
        ? `${loginHint} Copiala ahora: se muestra una sola vez. En el próximo ingreso deberá cambiarla.`
        : "Copiala ahora: se muestra una sola vez. En el próximo ingreso el usuario deberá cambiarla.",
      highlight: password,
      variant: "success",
      confirmLabel: "Listo",
    });
  }

  const modelosParaMarca = useMemo(() => {
    if (!fMarca) return [] as string[];
    const marca = marcasCamioneta.find((m) => m.nombre === fMarca);
    if (!marca) return fModelo ? [fModelo] : [];
    const list = marca.modelos
      .filter((m) => m.activo || m.nombre === fModelo)
      .map((m) => m.nombre);
    if (fModelo && !list.includes(fModelo)) return [...list, fModelo];
    return list;
  }, [fMarca, fModelo, marcasCamioneta]);

  const marcasActivas = useMemo(() => {
    const list = marcasCamioneta.filter(
      (m) => m.activo || m.nombre === fMarca
    );
    if (fMarca && !list.some((m) => m.nombre === fMarca)) {
      return [...list, { id: `legacy-${fMarca}`, nombre: fMarca, activo: false, orden: 999, modelos: [] }];
    }
    return list;
  }, [marcasCamioneta, fMarca]);

  const equiposFrioOpciones = useMemo(
    () => equiposFrio.filter((e) => e.activo || e.nombre === fEquipoFrio),
    [equiposFrio, fEquipoFrio]
  );

  const tiposFrioDeEquipo = useCallback(
    (nombre: string): string[] | null => {
      if (!nombre) return null;
      const eq = equiposFrio.find(
        (e) => e.nombre.trim().toLowerCase() === nombre.trim().toLowerCase()
      );
      if (!eq || eq.tipos.length === 0) return null;
      return eq.tipos.map((t) => t.tipoServicio.nombre);
    },
    [equiposFrio]
  );

  const tiposFrioPermitidos = useMemo(
    () => tiposFrioDeEquipo(fEquipoFrio),
    [tiposFrioDeEquipo, fEquipoFrio]
  );

  const tiposServicioParaEquipo = useMemo(() => {
    const activos = tiposServicio.filter(
      (t) => t.activo || t.id === fTipoServicioId
    );
    if (!tiposFrioPermitidos) return activos;
    const allowed = new Set(
      tiposFrioPermitidos.map((n) => n.toLowerCase())
    );
    const filtered = activos.filter((t) =>
      allowed.has(t.nombre.trim().toLowerCase())
    );
    // Conservar selección actual si quedó fuera del catálogo (datos viejos).
    const current = activos.find((t) => t.id === fTipoServicioId);
    if (
      current &&
      !filtered.some((t) => t.id === current.id)
    ) {
      return [...filtered, current];
    }
    return filtered;
  }, [tiposServicio, tiposFrioPermitidos, fTipoServicioId]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [cami, chof, emp, usu, tServ, marcas, tall, tallMeta, eqFrio, cat] =
        await Promise.all([
          apiFetch<Camioneta[]>(
            canEdit ? "/api/camionetas?incluirInactivas=1" : "/api/camionetas",
            {},
            token
          ),
          apiFetch<Chofer[]>(
            canEdit ? "/api/choferes?incluirBajas=1" : "/api/choferes",
            {},
            token
          ),
          apiFetch<Empresa[]>("/api/empresas", {}, token),
          apiFetch<User[]>("/api/usuarios", {}, token),
          apiFetch<TipoServicio[]>("/api/tipos-servicio", {}, token),
          apiFetch<MarcaCamionetaAbm[]>("/api/marcas-camioneta", {}, token).catch(
            () => [] as MarcaCamionetaAbm[]
          ),
          apiFetch<TallerProveedor[]>("/api/talleres-proveedores", {}, token),
          apiFetch<{ tipos: TipoTaller[] }>(
            "/api/talleres-proveedores/meta",
            {},
            token
          ).catch(() => ({ tipos: Object.keys(TIPO_TALLER_LABEL) as TipoTaller[] })),
          apiFetch<EquipoFrio[]>("/api/equipos-frio", {}, token).catch(
            () => [] as EquipoFrio[]
          ),
          apiFetch<{ divisiones?: string[]; tiposTransferencia?: string[] }>(
            "/api/liquidaciones/catalogos",
            {},
            token
          ).catch(() => ({
            divisiones: [...DIVISIONES_FACTURACION_DEFAULT],
            tiposTransferencia: [...TIPOS_TRANSFERENCIA_EMPRESA_DEFAULT],
          })),
        ]);
      setEquiposFrio(Array.isArray(eqFrio) ? eqFrio : []);
      setCamionetas(Array.isArray(cami) ? cami : []);
      setChoferes(Array.isArray(chof) ? chof : []);
      setEmpresas(Array.isArray(emp) ? emp : []);
      setUsuarios(Array.isArray(usu) ? usu : []);
      setTiposServicio(Array.isArray(tServ) ? tServ : []);
      setMarcasCamioneta(Array.isArray(marcas) ? marcas : []);
      setTalleres(Array.isArray(tall) ? tall : []);
      setTiposTallerMeta(
        tallMeta.tipos?.length
          ? tallMeta.tipos
          : (Object.keys(TIPO_TALLER_LABEL) as TipoTaller[])
      );
      if (Array.isArray(cat.divisiones) && cat.divisiones.length) {
        setCatDivisiones(cat.divisiones);
      }
      if (Array.isArray(cat.tiposTransferencia) && cat.tiposTransferencia.length) {
        setCatTiposTransferencia(cat.tiposTransferencia);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Error al cargar datos");
    } finally {
      setLoading(false);
    }
  }, [token, canEdit]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (vistaUsuarios) setTab("usuarios");
    else if (tab === "usuarios") setTab("empresas");
  }, [vistaUsuarios]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setAbmQuery("");
  }, [tab]);

  useEffect(() => {
    try {
      localStorage.setItem(ABM_UNIDAD_ADV_KEY, JSON.stringify(advUnidad));
    } catch {
      /* ignore */
    }
  }, [advUnidad]);

  useEffect(() => {
    try {
      localStorage.setItem(ABM_UNIDAD_ADV_OPEN_KEY, advUnidadOpen ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [advUnidadOpen]);

  function openCreate(kind: NonNullable<typeof form>["kind"]) {
    setFormError(null);
    setFNombre("");
    setFDni("");
    setFCuil("");
    setFTelefono("");
    setFEmailChofer("");
    setFVerMant(false);
    setFVerTaller(false);
    setFVerLiq(false);
    setFEsVettore(false);
    setFPideManipulacion(true);
    setFEstadoChofer("ACTIVO");
    setFCuit("");
    setFEmailEmpresa("");
    setFCbuAlias("");
    setFDivisionFacturacion("");
    setFTipoTransferencia("");
    setFPasswordEmpresa("");
    setFPatente("");
    setFMarca("");
    setFModelo("");
    setFAnio("");
    setFEquipoFrio("");
    setFPideSenasaUnidad(true);
    setFPideHomologacion(true);
    setFCapacidadValor("");
    setFCapacidadUnidad("");
    setFTipoServicioId("");
    setFEstadoCam("OPERATIVA");
    setFEstadoDesde("");
    setFEstadoHasta("");
    setFEmpresaId("");
    setFEmail("");
    setFPassword("");
    setFRol("OPERACIONES");
    setFChoferEmpresaId("");
    setFEstadoUser("ACTIVO");
    setFTsNombre("");
    setFTsOrden("0");
    setFTallerCuit("");
    setFTallerRazon("");
    setFTallerDireccion("");
    setFTallerMail("");
    setFTallerCelular("");
    setFTallerWhatsapp(false);
    setFTallerAlias("");
    setFTallerTipos([]);
    setForm({ kind });
  }

  function openEditChofer(item: Chofer) {
    setFormError(null);
    setFNombre(`${item.nombre} ${item.apellido ?? ""}`.trim());
    setFChoferEmpresaId(item.empresaId ?? "");
    setFDni(item.dni);
    setFCuil(item.cuil ?? "");
    setFTelefono(item.telefono ?? "");
    setFEmailChofer(item.email ?? "");
    setFPideManipulacion(item.pideManipulacion !== false);
    setFEstadoChofer(item.estado);
    setForm({ kind: "chofer", item });
  }

  function openEditEmpresa(item: Empresa) {
    setFormError(null);
    setFNombre(item.nombre);
    setFCuit(item.cuit ?? "");
    setFEmailEmpresa(item.email ?? "");
    setFCbuAlias(item.cbuAlias ?? "");
    setFDivisionFacturacion(item.divisionFacturacion ?? "");
    setFTipoTransferencia(item.tipoTransferencia ?? "");
    setFPasswordEmpresa("");
    setFVerMant(!!item.verMantenimiento);
    setFVerTaller(!!item.verTaller);
    setFVerLiq(!!item.verLiquidacion);
    setFEsVettore(!!item.esVettore);
    setForm({ kind: "empresa", item });
  }

  function openEditCamioneta(item: Camioneta) {
    setFormError(null);
    setFPatente(item.patente);
    setFMarca(item.marca ?? "");
    setFModelo(item.modelo ?? "");
    setFAnio(item.anio != null ? String(item.anio) : "");
    setFEquipoFrio(item.equipoFrio ?? "");
    setFPideSenasaUnidad(
      item.pideSenasa !== undefined
        ? item.pideSenasa !== false
        : item.pideSenasaHomologacion !== false
    );
    setFPideHomologacion(
      item.pideHomologacion !== undefined
        ? item.pideHomologacion !== false
        : item.pideSenasaHomologacion !== false
    );
    setFCapacidadValor(
      item.capacidadValor != null ? String(item.capacidadValor) : ""
    );
    setFCapacidadUnidad(item.capacidadUnidad ?? "");
    setFTipoServicioId(item.tipoServicioId ?? "");
    setFEstadoCam(item.estado);
    setFEstadoDesde(
      item.estadoDesde ? item.estadoDesde.slice(0, 10) : ""
    );
    setFEstadoHasta(
      item.estadoHasta ? item.estadoHasta.slice(0, 10) : ""
    );
    setFEmpresaId(item.empresaId ?? currentAsignacion(item)?.empresaId ?? "");
    setForm({ kind: "camioneta", item });
  }

  function openEditUsuario(item: User) {
    setFormError(null);
    setFNombre(item.nombre ?? "");
    setFDni(item.dni ?? "");
    setFChoferEmpresaId(item.empresaId ?? "");
    setFEmail(item.email);
    setFPassword("");
    setFTelefono(item.telefono ?? "");
    setFRol(item.rol);
    setFEstadoUser(item.estado);
    setForm({ kind: "usuario", item });
  }

  async function generarPasswordTemporal(
    kind: "usuario" | "empresa" | "chofer",
    id: string
  ) {
    if (!token || !canEdit) return;
    showNotice({
      title: "Generar contraseña temporal",
      message:
        "Se creará una contraseña nueva. Se mostrará una sola vez y el usuario deberá cambiarla en el próximo ingreso.",
      variant: "confirm",
      confirmLabel: "Generar",
      onConfirm: () => {
        setNotice(null);
        void (async () => {
          const path =
            kind === "usuario"
              ? `/api/usuarios/${id}/password`
              : kind === "empresa"
                ? `/api/empresas/${id}/password`
                : `/api/choferes/${id}/password`;
          try {
            const res = await apiFetch<{ credencialTemporal: string }>(
              path,
              { method: "POST", body: "{}" },
              token
            );
            const hint =
              kind === "chofer"
                ? "Acceso con DNI."
                : kind === "empresa"
                  ? "Acceso con CUIT."
                  : undefined;
            showPasswordNotice(res.credencialTemporal, "Contraseña temporal", hint);
          } catch (err) {
            showErrorNotice(
              err instanceof ApiError
                ? err.message
                : "No se pudo generar la contraseña temporal"
            );
          }
        })();
      },
    });
  }

  async function submitForm() {
    if (!token || !form) return;
    setFormError(null);
    try {
      if (form.kind === "chofer") {
        if (!fChoferEmpresaId) {
          setFormError("El chofer se asigna a una empresa existente");
          return;
        }
        const body = {
          nombre: fNombre.trim().replace(/\s+/g, " "),
          apellido: "",
          empresaId: fChoferEmpresaId,
          dni: fDni,
          cuil: fCuil || null,
          telefono: fTelefono || null,
          email: fEmailChofer || null,
          pideManipulacion: fPideManipulacion,
          estado: fEstadoChofer,
        };
        if (form.item) {
          const updated = await apiFetch<Chofer>(
            `/api/choferes/${form.item.id}`,
            { method: "PUT", body: JSON.stringify(body) },
            token
          );
          setChoferes((prev) =>
            prev.map((c) => (c.id === updated.id ? updated : c))
          );
          if (drawer?.tipo === "chofer" && drawer.item.id === updated.id) {
            setDrawer({ tipo: "chofer", item: updated });
          }
        } else {
          const created = await apiFetch<
            Chofer & { credencialTemporal?: string | null }
          >(
            "/api/choferes",
            { method: "POST", body: JSON.stringify(body) },
            token
          );
          setChoferes((prev) =>
            [...prev, created].sort((a, b) => a.nombre.localeCompare(b.nombre))
          );
          if (created.credencialTemporal) {
            const dni = String(created.dni || fDni).replace(/\D/g, "");
            showPasswordNotice(
              created.credencialTemporal,
              "Chofer creado",
              `Acceso con DNI ${dni}.`
            );
          }
        }
      }

      if (form.kind === "empresa") {
        const body = {
          nombre: fNombre,
          cuit: fCuit || null,
          email: fEmailEmpresa.trim() || null,
          cbuAlias: fCbuAlias.trim() || null,
          divisionFacturacion: fDivisionFacturacion.trim() || null,
          tipoTransferencia: fTipoTransferencia.trim() || null,
          password: fPasswordEmpresa || undefined,
          verMantenimiento: fVerMant,
          verTaller: fVerTaller,
          verLiquidacion: fVerLiq,
          esVettore: fEsVettore,
        };
        if (form.item) {
          const updated = await apiFetch<Empresa & { credencialTemporal?: string }>(
            `/api/empresas/${form.item.id}`,
            { method: "PUT", body: JSON.stringify(body) },
            token
          );
          if (updated.credencialTemporal) {
            const cuit = String(updated.cuit || fCuit).replace(/\D/g, "");
            showPasswordNotice(
              updated.credencialTemporal,
              "Contraseña actualizada",
              `Acceso con CUIT ${cuit}.`
            );
          }
          setEmpresas((prev) =>
            prev.map((e) => (e.id === updated.id ? updated : e))
          );
        } else {
          const created = await apiFetch<Empresa & { credencialTemporal?: string }>(
            "/api/empresas",
            { method: "POST", body: JSON.stringify(body) },
            token
          );
          if (created.credencialTemporal) {
            const cuit = String(created.cuit || fCuit).replace(/\D/g, "");
            showPasswordNotice(
              created.credencialTemporal,
              "Empresa creada",
              `Acceso con CUIT ${cuit}.`
            );
          }
          setEmpresas((prev) =>
            [...prev, created].sort((a, b) => a.nombre.localeCompare(b.nombre))
          );
        }
      }

      if (form.kind === "camioneta") {
        if (!fEmpresaId) {
          setFormError("La unidad se asigna a una empresa existente");
          return;
        }
        const body = {
          patente: fPatente,
          marca: fMarca || null,
          modelo: fModelo || null,
          anio: fAnio ? Number(fAnio) : null,
          equipoFrio: fEquipoFrio || null,
          pideSenasa: fPideSenasaUnidad,
          pideHomologacion: fPideHomologacion,
          capacidadValor: fCapacidadValor ? Number(fCapacidadValor) : null,
          capacidadUnidad: fCapacidadUnidad || null,
          tipoServicioId: fTipoServicioId || null,
          estado: fEstadoCam,
          estadoDesde:
            fEstadoCam === "OPERATIVA" || fEstadoCam === "INACTIVA"
              ? null
              : fEstadoDesde || null,
          estadoHasta:
            fEstadoCam === "OPERATIVA" || fEstadoCam === "INACTIVA"
              ? null
              : fEstadoHasta || null,
          empresaId: fEmpresaId || null,
        };
        if (form.item) {
          const updated = await apiFetch<Camioneta>(
            `/api/camionetas/${form.item.id}`,
            {
              method: "PUT",
              body: JSON.stringify(body),
            },
            token
          );
          setCamionetas((prev) =>
            prev.map((c) => (c.id === updated.id ? updated : c))
          );
          if (drawer?.tipo === "camioneta" && drawer.item.id === updated.id) {
            setDrawer({ tipo: "camioneta", item: updated });
          }
        } else {
          const created = await apiFetch<Camioneta>(
            "/api/camionetas",
            { method: "POST", body: JSON.stringify(body) },
            token
          );
          setCamionetas((prev) =>
            [...prev, created].sort((a, b) =>
              a.patente.localeCompare(b.patente)
            )
          );
        }
      }

      if (form.kind === "tipoServicio") {
        const nombre = fTsNombre.trim();
        if (!nombre) {
          setFormError("Nombre obligatorio");
          return;
        }
        const created = await apiFetch<TipoServicio>(
          "/api/tipos-servicio",
          {
            method: "POST",
            body: JSON.stringify({ nombre, orden: Number(fTsOrden) || 0 }),
          },
          token
        );
        setTiposServicio((prev) =>
          [...prev, created].sort(
            (a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre)
          )
        );
      }

      if (form.kind === "taller") {
        if (!fTallerCuit.trim() || !fTallerRazon.trim()) {
          setFormError("CUIT y razón social son obligatorios");
          return;
        }
        const body = {
          cuit: fTallerCuit,
          razonSocial: fTallerRazon,
          direccion: fTallerDireccion || null,
          mail: fTallerMail || null,
          celular: fTallerCelular || null,
          whatsapp: fTallerWhatsapp,
          aliasCbu: fTallerAlias || null,
          tipos: fTallerTipos,
        };
        if (form.item) {
          const updated = await apiFetch<TallerProveedor>(
            `/api/talleres-proveedores/${form.item.id}`,
            { method: "PUT", body: JSON.stringify(body) },
            token
          );
          setTalleres((prev) =>
            prev.map((t) => (t.id === updated.id ? updated : t))
          );
        } else {
          const created = await apiFetch<TallerProveedor>(
            "/api/talleres-proveedores",
            { method: "POST", body: JSON.stringify(body) },
            token
          );
          setTalleres((prev) =>
            [...prev, created].sort((a, b) =>
              a.razonSocial.localeCompare(b.razonSocial)
            )
          );
        }
      }

      if (form.kind === "usuario") {
        const body: Record<string, unknown> = {
          email: fEmail,
          rol: fRol,
          nombre: fNombre || null,
          dni: fDni || null,
          empresaId: fChoferEmpresaId || null,
          estado: fEstadoUser,
          telefono: fTelefono.trim() || null,
        };
        if (fPassword) body.password = fPassword;
        if (form.item) {
          const updated = await apiFetch<User>(
            `/api/usuarios/${form.item.id}`,
            { method: "PUT", body: JSON.stringify(body) },
            token
          );
          setUsuarios((prev) =>
            prev.map((u) => (u.id === updated.id ? updated : u))
          );
          if (updated.choferId) {
            setChoferes((prev) =>
              prev.map((c) =>
                c.id === updated.choferId
                  ? { ...c, telefono: updated.telefono ?? null }
                  : c
              )
            );
          }
        } else {
          const created = await apiFetch<User & { credencialTemporal?: string }>(
            "/api/usuarios",
            { method: "POST", body: JSON.stringify(body) },
            token
          );
          if (created.credencialTemporal) {
            showPasswordNotice(created.credencialTemporal, "Usuario creado");
          }
          setUsuarios((prev) =>
            [...prev, created].sort((a, b) => a.email.localeCompare(b.email))
          );
        }
      }

      setForm(null);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Error al guardar");
    }
  }

  async function deleteEntity(id: string) {
    if (!token || !canEdit) return;
    if (!confirm("¿Eliminar este registro?")) return;
    try {
      await apiFetch(`/api/usuarios/${id}`, { method: "DELETE" }, token);
      setUsuarios((p) => p.filter((x) => x.id !== id));
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "No se pudo eliminar");
    }
  }

  const CONFIRM_ESTADO: Record<"empresa" | "chofer" | "camioneta", Partial<Record<EstadoEntidad, string>>> = {
    empresa: {
      INHABILITADO:
        "¿Inhabilitar esta empresa? Sus choferes y unidades activos también quedan inhabilitados (vuelven al reactivarla).",
      INACTIVO:
        "¿Inactivar esta empresa? Se conservan historial, choferes y unidades (quedan inactivos).",
    },
    chofer: {
      INHABILITADO:
        "¿Inhabilitar este chofer? Sigue viendo la app, pero no se le asignan unidades ni puede pedir taller.",
    },
    camioneta: {
      INACTIVO:
        "¿Inactivar esta unidad (vendida / baja definitiva)? Deja de figurar en Asignación flota; se conserva el historial.",
    },
  };

  async function cambiarEstado(
    tipo: "empresa" | "chofer" | "camioneta",
    id: string,
    estado: EstadoEntidad,
    datos?: DatosInhabilitar | { fechaHabilitacion: string }
  ) {
    if (!token || !canEdit) return;
    if (estado === "INHABILITADO" && !datos) {
      setInhabilitando({ tipo, id });
      return;
    }
    if (
      tipo === "empresa" &&
      estado === "ACTIVO" &&
      !datos &&
      empresas.find((x) => x.id === id)?.inhabilitada
    ) {
      setHabilitandoEmpresaId(id);
      return;
    }
    let msg =
      estado === "INHABILITADO" || datos ? undefined : CONFIRM_ESTADO[tipo][estado];
    if (tipo === "empresa" && estado !== "INACTIVO") {
      const emp = empresas.find((x) => x.id === id);
      if (emp?.activo === false) {
        msg = "¿Reactivar esta empresa? Se reactivan también sus choferes, unidades y usuarios de empresa.";
      }
    }
    if (msg && !confirm(msg)) return;
    const base = { empresa: "empresas", chofer: "choferes", camioneta: "camionetas" }[tipo];
    try {
      const updated = await apiFetch<Empresa | Chofer | Camioneta>(
        `/api/${base}/${id}/estado`,
        { method: "POST", body: JSON.stringify({ estado, ...datos }) },
        token
      );
      if (tipo === "empresa") {
        await load();
      } else if (tipo === "chofer") {
        const ch = updated as Chofer;
        setChoferes((prev) => prev.map((x) => (x.id === id ? ch : x)));
        if (drawer?.tipo === "chofer" && drawer.item.id === id) setDrawer({ tipo: "chofer", item: ch });
      } else {
        const cam = updated as Camioneta;
        setCamionetas((prev) => prev.map((x) => (x.id === id ? cam : x)));
        if (drawer?.tipo === "camioneta" && drawer.item.id === id) setDrawer({ tipo: "camioneta", item: cam });
      }
    } catch (err) {
      const mensaje = err instanceof ApiError ? err.message : "No se pudo cambiar el estado";
      if (datos) throw new Error(mensaje);
      alert(mensaje);
    }
  }

  async function eliminarEntidad(tipo: "empresa" | "chofer" | "camioneta", id: string) {
    if (!token || !canEdit) return;
    const que = { empresa: "esta empresa", chofer: "este chofer", camioneta: "esta unidad" }[tipo];
    const extra =
      tipo === "empresa" ? " Se borran también sus choferes y unidades." : "";
    if (
      !confirm(
        `¿Eliminar definitivamente ${que}?${extra} Solo se puede si no tiene pedidos ni órdenes de taller. No se puede deshacer.`
      )
    ) {
      return;
    }
    const base = { empresa: "empresas", chofer: "choferes", camioneta: "camionetas" }[tipo];
    try {
      await apiFetch(`/api/${base}/${id}/eliminar`, { method: "POST" }, token);
      if (drawer && drawer.item.id === id) setDrawer(null);
      await load();
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "No se pudo eliminar");
    }
  }

  async function toggleTipoServicio(item: TipoServicio) {
    if (!token || !canEdit) return;
    try {
      const updated = await apiFetch<TipoServicio>(
        `/api/tipos-servicio/${item.id}`,
        {
          method: "PUT",
          body: JSON.stringify({ activo: !item.activo }),
        },
        token
      );
      setTiposServicio((prev) =>
        prev.map((t) => (t.id === updated.id ? updated : t))
      );
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "No se pudo actualizar");
    }
  }

  async function exportarExcel() {
    if (!token) return;
    setExportando(true);
    try {
      const map: Record<Tab, { url: string; file: string } | null> = {
        camioneta: { url: "/api/camionetas/export?vista=ficha", file: "unidades.xlsx" },
        chofer: { url: "/api/choferes/export", file: "choferes.xlsx" },
        empresas: { url: "/api/empresas/export", file: "empresas.xlsx" },
        usuarios: { url: "/api/usuarios/export", file: "usuarios.xlsx" },
        tiposServicio: {
          url: "/api/tipos-servicio/export",
          file: "tipos_servicio.xlsx",
        },
        marcasModelos: null,
        equiposFrio: null,
        conceptos: null,
        talleres: {
          url: "/api/talleres-proveedores",
          file: "talleres.json",
        },
        asignacion: null,
      };
      if (tab === "talleres") {
        alert("Export Excel de talleres proveedores: próximamente");
        return;
      }
      const target = map[tab];
      if (!target) return;
      await apiDownload(target.url, token, target.file);
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "No se pudo exportar");
    } finally {
      setExportando(false);
    }
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "empresas", label: "Empresas" },
    { id: "camioneta", label: "Unidades" },
    { id: "chofer", label: "Choferes" },
    { id: "asignacion", label: "Asignación flota" },
    { id: "tiposServicio", label: "Tipos de frío" },
    { id: "marcasModelos", label: "Marcas y modelos" },
    { id: "equiposFrio", label: "Equipo de frío" },
    { id: "conceptos", label: "Conceptos" },
  ];

  const empresaNombrePorId = useMemo(
    () => new Map(empresas.map((e) => [e.id, e.nombre])),
    [empresas]
  );

  const camionetasDeEmpresa = useMemo(() => {
    const list = Array.isArray(camionetas) ? camionetas : [];
    if (advUnidad.empresaIds.length > 0) {
      const ids = new Set(advUnidad.empresaIds);
      return list.filter((c) => c.empresaId != null && ids.has(c.empresaId));
    }
    return empresaFiltro ? list.filter((c) => c.empresaId === empresaFiltro) : list;
  }, [camionetas, empresaFiltro, advUnidad.empresaIds]);

  const unidadCounts = useMemo(
    () => contarEstados(camionetasDeEmpresa, estadoUnidad),
    [camionetasDeEmpresa]
  );

  const marcasUnidadOpts = useMemo(() => {
    const set = new Set<string>();
    for (const c of Array.isArray(camionetas) ? camionetas : []) {
      const m = (c.marca ?? "").trim();
      if (m) set.add(m);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "es"));
  }, [camionetas]);

  const modelosUnidadOpts = useMemo(() => {
    const set = new Set<string>();
    const marcas = new Set(advUnidad.marcas);
    for (const c of Array.isArray(camionetas) ? camionetas : []) {
      if (marcas.size > 0 && !marcas.has((c.marca ?? "").trim())) continue;
      const m = (c.modelo ?? "").trim();
      if (m) set.add(m);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "es"));
  }, [camionetas, advUnidad.marcas]);

  const advUnidadActivo = useMemo(() => {
    const a = advUnidad;
    return (
      a.empresaIds.length +
        a.marcas.length +
        a.modelos.length +
        a.tipoServicioIds.length +
        a.estados.length >
        0 ||
      Boolean(a.anioDesde.trim() || a.anioHasta.trim())
    );
  }, [advUnidad]);

  const camionetasFiltradas = useMemo(() => {
    let list = camionetasDeEmpresa;
    if (advUnidad.marcas.length > 0) {
      const set = new Set(advUnidad.marcas);
      list = list.filter((c) => set.has((c.marca ?? "").trim()));
    }
    if (advUnidad.modelos.length > 0) {
      const set = new Set(advUnidad.modelos);
      list = list.filter((c) => set.has((c.modelo ?? "").trim()));
    }
    const desde = Number.parseInt(advUnidad.anioDesde.trim(), 10);
    const hasta = Number.parseInt(advUnidad.anioHasta.trim(), 10);
    if (Number.isFinite(desde)) {
      list = list.filter((c) => c.anio != null && c.anio >= desde);
    }
    if (Number.isFinite(hasta)) {
      list = list.filter((c) => c.anio != null && c.anio <= hasta);
    }
    if (advUnidad.tipoServicioIds.length > 0) {
      const set = new Set(advUnidad.tipoServicioIds);
      list = list.filter(
        (c) => c.tipoServicioId != null && set.has(c.tipoServicioId)
      );
    }
    const estados =
      advUnidad.estados.length > 0
        ? advUnidad.estados
        : estadoFiltro.camioneta === "TODOS"
          ? null
          : [estadoFiltro.camioneta];
    if (estados) {
      const set = new Set(estados);
      list = list.filter((c) => set.has(estadoUnidad(c)));
    }
    return filterCamionetas(list, { ...EMPTY_FLOTA_FILTERS, query: abmQuery });
  }, [camionetasDeEmpresa, abmQuery, estadoFiltro.camioneta, advUnidad]);

  const empresaCounts = useMemo(
    () => contarEstados(Array.isArray(empresas) ? empresas : [], estadoEmpresa),
    [empresas]
  );

  const advEmpresaActivo = useMemo(() => {
    const a = advEmpresa.value;
    return a.estados.length > 0 || !!a.mantenimiento || !!a.taller || !!a.multi || !!a.unidades || !!a.choferes || !!a.vettore;
  }, [advEmpresa.value]);

  const empresasFiltradas = useMemo(() => {
    const q = abmQuery.trim().toLowerCase();
    const todas = Array.isArray(empresas) ? empresas : [];
    const a = advEmpresa.value;
    const siNo = (f: SiNo, v: boolean | undefined) => !f || (f === "si") === !!v;
    const conSin = (f: "" | "con" | "sin", n: number) => !f || (f === "con") === n > 0;
    const list = todas
      .filter((e) =>
        a.estados.length > 0
          ? a.estados.includes(estadoEmpresa(e))
          : estadoFiltro.empresas === "TODOS" || estadoEmpresa(e) === estadoFiltro.empresas
      )
      .filter(
        (e) =>
          siNo(a.mantenimiento, e.verMantenimiento) &&
          siNo(a.taller, e.verTaller) &&
          siNo(a.vettore ?? "", e.esVettore) &&
          siNo(a.multi, e.permiteMultiCamioneta) &&
          conSin(a.unidades, (e.unidades ?? []).filter((u) => u.estado !== "INACTIVA").length) &&
          conSin(a.choferes, (e.choferes ?? []).filter((c) => c.estado !== "INACTIVO").length)
      );
    if (!q) return list;
    return list.filter((e) => {
      const choferesTxt = (e.choferes ?? [])
        .filter((c) => c.estado !== "INACTIVO")
        .map((c) => `${c.nombre} ${c.apellido ?? ""} ${c.dni}`)
        .join(" ");
      const patentesTxt = (e.unidades ?? [])
        .filter((u) => u.estado !== "INACTIVA")
        .map((u) => u.patente)
        .join(" ");
      const hay = [e.nombre, e.cuit, e.email, e.contacto, choferesTxt, patentesTxt]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [empresas, abmQuery, estadoFiltro.empresas, advEmpresa.value]);

  const tiposServicioFiltrados = useMemo(() => {
    const q = abmQuery.trim().toLowerCase();
    const list = Array.isArray(tiposServicio) ? tiposServicio : [];
    if (!q) return list;
    return list.filter((t) =>
      [t.nombre, String(t.orden), t.activo ? "activo" : "inactivo"]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [tiposServicio, abmQuery]);

  const [verTalleresBaja, setVerTalleresBaja] = useState(false);
  // Dar de baja un taller: no se borra (queda en el historial de OT y pagos); sólo deja de ofrecerse.
  async function cambiarEstadoTaller(t: TallerProveedor, activo: boolean) {
    if (!token) return;
    if (!activo && !window.confirm(`¿Dar de baja a ${t.razonSocial}?\n\nNo se borra: sus OT y pagos quedan en el historial. Podés reactivarlo cuando quieras.`)) return;
    try {
      if (activo) {
        await apiFetch(`/api/talleres-proveedores/${t.id}`, { method: "PUT", body: JSON.stringify({ activo: true }) }, token);
      } else {
        await apiFetch(`/api/talleres-proveedores/${t.id}`, { method: "DELETE" }, token);
      }
      setTalleres((prev) => prev.map((x) => (x.id === t.id ? { ...x, activo } : x)));
    } catch (err) {
      alert(err instanceof ApiError ? err.message : "No se pudo actualizar el taller");
    }
  }

  const talleresFiltrados = useMemo(() => {
    const q = abmQuery.trim().toLowerCase();
    const list = (Array.isArray(talleres) ? talleres : []).filter((t) => verTalleresBaja || t.activo !== false);
    if (!q) return list;
    return list.filter((t) => {
      const hay = [
        t.cuit,
        t.razonSocial,
        t.mail,
        t.celular,
        t.direccion,
        (t.tipos ?? []).map((x) => x.tipo).join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [talleres, abmQuery, verTalleresBaja]);

  const unidadesDeEmpresaAsig = useMemo(() => {
    if (!asigEmpresaId) return [] as Camioneta[];
    const q = abmQuery.trim().toLowerCase();
    return (Array.isArray(camionetas) ? camionetas : [])
      .filter((c) => {
        if (c.estado === "INACTIVA" || c.estado === "FUERA_SERVICIO") return false;
        // Solo unidades cuyo dueño es la empresa (no asignaciones fantasma post-venta).
        return c.empresaId === asigEmpresaId || c.empresa?.id === asigEmpresaId;
      })
      .filter((c) => {
        if (!q) return true;
        const choferesTxt = currentAsignaciones(c)
          .map((a) =>
            [a?.chofer?.nombre, a?.chofer?.apellido, a?.chofer?.dni]
              .filter(Boolean)
              .join(" ")
          )
          .join(" ");
        const hay = [c.patente, c.marca, c.modelo, choferesTxt]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => a.patente.localeCompare(b.patente));
  }, [camionetas, asigEmpresaId, abmQuery]);

  const empresasParaAsig = useMemo(() => {
    const q = abmQuery.trim().toLowerCase();
    const list = Array.isArray(empresas) ? empresas : [];
    if (!q || asigEmpresaId) return list;
    return list.filter((e) =>
      [e.nombre, e.cuit].filter(Boolean).join(" ").toLowerCase().includes(q)
    );
  }, [empresas, abmQuery, asigEmpresaId]);

  const empresaAsig = useMemo(
    () => empresas.find((e) => e.id === asigEmpresaId) ?? null,
    [empresas, asigEmpresaId]
  );

  const camionetaPorId = useMemo(
    () => new Map(camionetas.map((c) => [c.id, c])),
    [camionetas]
  );

  /** Cuántas unidades de esta empresa tiene cada chofer (asignación abierta). */
  const unidadesPorChoferAsig = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of unidadesDeEmpresaAsig) {
      for (const a of currentAsignaciones(c)) {
        if (!a?.choferId) continue;
        map.set(a.choferId, (map.get(a.choferId) ?? 0) + 1);
      }
    }
    return map;
  }, [unidadesDeEmpresaAsig]);

  /** Solo choferes de la empresa elegida (o libres para incorporar). No los de otra empresa. */
  const choferesDeEmpresaAsig = useMemo(() => {
    if (!asigEmpresaId) return [] as Chofer[];
    return (Array.isArray(choferes) ? choferes : [])
      .filter((ch) => ch.estado === "ACTIVO" && ch.empresaId === asigEmpresaId)
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [choferes, asigEmpresaId]);

  /** Asignaciones abiertas solo de choferes que se pueden elegir en el panel. */
  const asignacionesVisibles = useCallback(
    (c: Camioneta) => {
      const ids = new Set(choferesDeEmpresaAsig.map((ch) => ch.id));
      return currentAsignaciones(c).filter(
        (a) => !!a?.choferId && ids.has(a.choferId)
      );
    },
    [choferesDeEmpresaAsig]
  );

  useEffect(() => {
    if (!asigEmpresaId) {
      setAsigChoferByUnit({});
      return;
    }
    const next: Record<string, string[]> = {};
    for (const c of unidadesDeEmpresaAsig) {
      next[c.id] = asignacionesVisibles(c).map((a) => a.choferId);
    }
    setAsigChoferByUnit(next);
  }, [asigEmpresaId, unidadesDeEmpresaAsig, asignacionesVisibles]);

  function toggleAsigChofer(camionetaId: string, choferId: string) {
    setAsigChoferByUnit((prev) => {
      const cur = prev[camionetaId] ?? [];
      const on = cur.includes(choferId);
      return {
        ...prev,
        [camionetaId]: on
          ? cur.filter((id) => id !== choferId)
          : [...cur, choferId],
      };
    });
  }

  async function guardarAsignacionUnidad(camionetaId: string) {
    if (!token || !asigEmpresaId) return;
    const choferIds = asigChoferByUnit[camionetaId] ?? [];
    if (choferIds.length === 0) {
      setAsigError("Elegí al menos un chofer para guardar la asignación");
      return;
    }
    setAsigSavingId(camionetaId);
    setAsigError(null);
    try {
      const updated = await apiFetch<Camioneta>(
        `/api/camionetas/${camionetaId}/asignacion`,
        {
          method: "POST",
          body: JSON.stringify({ choferIds, empresaId: asigEmpresaId }),
        },
        token
      );
      setCamionetas((prev) =>
        prev.map((c) => (c.id === updated.id ? updated : c))
      );
    } catch (err) {
      setAsigError(
        err instanceof ApiError ? err.message : "No se pudo guardar la asignación"
      );
    } finally {
      setAsigSavingId(null);
    }
  }

  const choferesDeEmpresa = useMemo(
    () => (empresaFiltro ? choferes.filter((c) => c.empresaId === empresaFiltro) : choferes),
    [choferes, empresaFiltro]
  );

  const choferCounts = useMemo(
    () => contarEstados(choferesDeEmpresa, (c) => c.estado),
    [choferesDeEmpresa]
  );

  const advChoferActivo = useMemo(() => {
    const a = advChofer.value;
    return a.empresaIds.length > 0 || a.estados.length > 0 || !!a.dueno || !!a.unidad || !!a.licencia;
  }, [advChofer.value]);

  /** Choferes con una unidad asignada hoy (asignación abierta). */
  const choferesConUnidad = useMemo(() => {
    const set = new Set<string>();
    for (const cam of Array.isArray(camionetas) ? camionetas : []) {
      for (const as of cam.asignaciones ?? []) if (!as.periodoHasta) set.add(as.choferId);
    }
    return set;
  }, [camionetas]);

  const choferesFiltrados = useMemo(() => {
    const a = advChofer.value;
    const list = choferesDeEmpresa
      .filter((c) =>
        a.estados.length > 0
          ? a.estados.includes(c.estado)
          : estadoFiltro.chofer === "TODOS" || c.estado === estadoFiltro.chofer
      )
      .filter((c) => a.empresaIds.length === 0 || a.empresaIds.includes(c.empresaId ?? ""))
      .filter((c) => !a.dueno || (a.dueno === "si") === !!c.esDuenoFlota)
      .filter((c) => !a.unidad || (a.unidad === "con") === choferesConUnidad.has(c.id))
      .filter((c) => {
        if (!a.licencia) return true;
        const d = diasHasta(c.licenciaVencimiento);
        if (a.licencia === "sin_fecha") return d === null;
        if (d === null) return false;
        if (a.licencia === "vencida") return d < 0;
        if (a.licencia === "por_vencer") return d >= 0 && d <= 30;
        return d > 30;
      });
    const q = abmQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => {
      const hay = [
        c.nombre,
        c.apellido,
        c.dni,
        c.cuil,
        c.email,
        c.telefono,
        empresaNombrePorId.get(c.empresaId ?? ""),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [choferesDeEmpresa, abmQuery, estadoFiltro.chofer, empresaNombrePorId, advChofer.value, choferesConUnidad]);

  const usuariosFiltrados = useMemo(() => {
    const internos: Role[] = ["ADMINISTRADOR", "OPERACIONES", "SUGERENCIAS"];
    const q = userQuery.trim().toLowerCase();
    return usuarios.filter((u) => {
      if (!internos.includes(u.rol)) return false;
      if (userEmpresaId && u.empresaId !== userEmpresaId) return false;
      if (userRol && u.rol !== userRol) return false;
      if (!q) return true;
      const hay = [
        u.email,
        u.nombre,
        u.telefono,
        u.empresaNombre,
        u.rol,
        ROLE_LABELS[u.rol],
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [usuarios, userQuery, userEmpresaId, userRol]);

  if (vistaUsuarios && !isInternalOps(user?.rol)) {
    return <Navigate to="/m5" replace />;
  }

  return (
    <div>
      <div className="mb-5 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-semibold text-white dark:bg-slate-100 dark:text-slate-900">
              M5 · MVP
            </span>
            <h1 className="text-lg font-bold text-[var(--vl-heading)] sm:text-xl">
              {vistaUsuarios
                ? "Usuarios especiales"
                : "Ficha integral: camioneta / chofer / empresa"}
            </h1>
          </div>
        </div>
        {isInternalOps(user?.rol) && (
          <div className="flex flex-wrap gap-2">
            {canEdit && !vistaUsuarios && HOJA_IMPORT[tab] && (
              <FlotaImportPanel key={tab} hoja={HOJA_IMPORT[tab]!} onImported={() => void load()} />
            )}
            <button
              type="button"
              onClick={() => void exportarExcel()}
              disabled={exportando}
              className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-card)] px-3 py-2 text-sm font-medium text-[var(--vl-text)] hover:bg-slate-50 disabled:opacity-50 dark:hover:bg-slate-800"
            >
              <Download size={14} />
              {exportando ? "Exportando…" : "Exportar Excel"}
            </button>
          </div>
        )}
      </div>

      {!vistaUsuarios && (
      <div className="mb-4 flex flex-wrap gap-2 pb-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`shrink-0 rounded-lg px-3 py-2 text-sm font-medium ${
              tab === t.id
                ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      )}

      {(canEdit || tab === "camioneta" || !vistaUsuarios) && (
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {canEdit && CREATE_KIND_BY_TAB[tab] && (
            <button
              type="button"
              onClick={() => openCreate(CREATE_KIND_BY_TAB[tab]!)}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white"
            >
              <Plus size={14} />
              {tab === "camioneta"
                ? "Nueva unidad"
                : `Nuevo ${CREATE_LABEL_BY_TAB[tab]}`}
            </button>
          )}
          {!vistaUsuarios && (
            <input
              type="search"
              value={abmQuery}
              onChange={(e) => setAbmQuery(e.target.value)}
              placeholder={
                tab === "empresas"
                  ? "Buscar empresa: nombre, CUIT…"
                  : tab === "camioneta"
                    ? "Buscar unidad: patente, empresa…"
                    : tab === "chofer"
                      ? "Buscar chofer: nombre, DNI, CUIL…"
                      : tab === "asignacion"
                        ? "Buscar patente, chofer o empresa…"
                        : tab === "tiposServicio"
                          ? "Buscar tipo de frío…"
                          : tab === "marcasModelos"
                            ? "Buscar marca o modelo…"
                            : tab === "equiposFrio"
                              ? "Buscar equipo de frío…"
                              : tab === "conceptos"
                                ? "Buscar concepto…"
                                : "Buscar…"
              }
              autoComplete="off"
              className="min-h-11 w-full min-w-0 flex-1 rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-card)] px-3 py-2 text-sm text-[var(--vl-text)] outline-none focus:border-[#1e4080] sm:max-w-md"
            />
          )}
          {tab === "chofer" && (
            <select
              value={empresaFiltro}
              onChange={(e) => setEmpresaFiltro(e.target.value)}
              aria-label="Filtrar por empresa"
              className="min-h-11 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-card)] px-3 py-2 text-sm text-[var(--vl-text)] outline-none focus:border-[#1e4080] sm:w-64"
            >
              <option value="">Todas las empresas</option>
              {[...empresas]
                .sort((a, b) => a.nombre.localeCompare(b.nombre))
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nombre}
                  </option>
                ))}
            </select>
          )}
        </div>
      )}

      {!canEdit && user?.rol !== "EMPRESA" && (
        <p className="mb-4 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500">
          Solo lectura: tu rol no puede crear ni editar datos maestros.
        </p>
      )}

      {loading && (
        <p className="text-sm text-slate-500">Cargando datos maestros…</p>
      )}
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </div>
      )}

      {!loading && !error && tab === "camioneta" && (
        <>
          <div className="mb-4 space-y-3">
            <EstadoChips
              value={
                advUnidad.estados.length > 0 ? "TODOS" : estadoFiltro.camioneta
              }
              onChange={(v) => {
                setEstadoFiltro((p) => ({ ...p, camioneta: v }));
                setAdvUnidad((a) => ({ ...a, estados: [] }));
              }}
              counts={unidadCounts}
            />
            <div className="overflow-hidden rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-card)]">
              <button
                type="button"
                onClick={() => setAdvUnidadOpen((o) => !o)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm font-medium text-[var(--vl-text)]"
              >
                <span>
                  Filtro avanzado
                  {advUnidadActivo ? (
                    <span className="ml-2 text-xs font-normal text-[var(--vl-text-muted)]">
                      (activo)
                    </span>
                  ) : null}
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[var(--vl-text-muted)] transition-transform ${
                    advUnidadOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
              {advUnidadOpen && (
                <div className="space-y-3 border-t border-[var(--vl-card-border)] px-3 py-3">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <AdvMultiSelect
                      titulo="Empresa de transporte"
                      options={[...empresas]
                        .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
                        .map((e) => ({ value: e.id, label: e.nombre }))}
                      selected={advUnidad.empresaIds}
                      onChange={(empresaIds) =>
                        setAdvUnidad((a) => ({ ...a, empresaIds }))
                      }
                    />
                    <AdvMultiSelect
                      titulo="Marca"
                      options={marcasUnidadOpts.map((m) => ({ value: m, label: m }))}
                      selected={advUnidad.marcas}
                      onChange={(marcas) =>
                        setAdvUnidad((a) => {
                          if (marcas.length === 0) {
                            return { ...a, marcas, modelos: a.modelos };
                          }
                          const allowed = new Set(
                            (Array.isArray(camionetas) ? camionetas : [])
                              .filter((c) => marcas.includes((c.marca ?? "").trim()))
                              .map((c) => (c.modelo ?? "").trim())
                              .filter(Boolean)
                          );
                          return {
                            ...a,
                            marcas,
                            modelos: a.modelos.filter((mod) => allowed.has(mod)),
                          };
                        })
                      }
                    />
                    <AdvMultiSelect
                      titulo="Modelo"
                      options={modelosUnidadOpts.map((m) => ({ value: m, label: m }))}
                      selected={advUnidad.modelos}
                      onChange={(modelos) => setAdvUnidad((a) => ({ ...a, modelos }))}
                    />
                    <label className="min-w-0 text-xs text-[var(--vl-text)]">
                      <span className="mb-1.5 block font-semibold text-[var(--vl-text-muted)]">
                        Año desde
                      </span>
                      <input
                        type="number"
                        inputMode="numeric"
                        placeholder="Ej. 2015"
                        value={advUnidad.anioDesde}
                        onChange={(e) =>
                          setAdvUnidad((a) => ({
                            ...a,
                            anioDesde: e.target.value,
                          }))
                        }
                        className="min-h-9 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-bg)] px-2.5 py-1.5 text-sm outline-none focus:border-[#1e4080]"
                      />
                    </label>
                    <label className="min-w-0 text-xs text-[var(--vl-text)]">
                      <span className="mb-1.5 block font-semibold text-[var(--vl-text-muted)]">
                        Año hasta
                      </span>
                      <input
                        type="number"
                        inputMode="numeric"
                        placeholder="Ej. 2024"
                        value={advUnidad.anioHasta}
                        onChange={(e) =>
                          setAdvUnidad((a) => ({
                            ...a,
                            anioHasta: e.target.value,
                          }))
                        }
                        className="min-h-9 w-full rounded-md border border-[var(--vl-card-border)] bg-[var(--vl-bg)] px-2.5 py-1.5 text-sm outline-none focus:border-[#1e4080]"
                      />
                    </label>
                    <AdvMultiSelect
                      titulo="Tipo de frío"
                      options={(Array.isArray(tiposServicio) ? tiposServicio : [])
                        .filter((t) => t.activo !== false)
                        .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
                        .map((t) => ({ value: t.id, label: t.nombre }))}
                      selected={advUnidad.tipoServicioIds}
                      onChange={(tipoServicioIds) =>
                        setAdvUnidad((a) => ({ ...a, tipoServicioIds }))
                      }
                    />
                    <AdvEstados
                      value={advUnidad.estados}
                      ocultarInactivo={unidadCounts.INACTIVO === 0}
                      onChange={(estados) => {
                        setAdvUnidad((a) => ({ ...a, estados }));
                        setEstadoFiltro((p) => ({
                          ...p,
                          camioneta: "TODOS",
                        }));
                      }}
                    />
                  </div>
                  {advUnidadActivo && (
                    <button
                      type="button"
                      onClick={() => setAdvUnidad(EMPTY_ABM_UNIDAD_ADV)}
                      className="text-xs font-medium text-[#1e4080] underline-offset-2 hover:underline"
                    >
                      Limpiar filtros avanzados
                    </button>
                  )}
                </div>
              )}
            </div>
            <p className="text-[11px] text-[var(--vl-text-muted)]">
              Mostrando {camionetasFiltradas.length} de {unidadCounts.TODOS}
            </p>
          </div>
          {camionetasFiltradas.length === 0 ? (
            <p className="text-sm text-[var(--vl-text-muted)]">
              No hay unidades con esos filtros.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {camionetasFiltradas.map((c) => {
                const a = currentAsignacion(c);
                const empresa =
                  c.empresa?.nombre ?? a?.empresa?.nombre ?? "Sin empresa";
                const modeloAnio = [
                  (c.modelo || c.marca || "").trim() || null,
                  c.anio != null ? String(c.anio) : null,
                ]
                  .filter(Boolean)
                  .join(" – ");
                const frioLine = [
                  c.equipoFrio || null,
                  c.tipoServicio?.nombre ||
                    c.tipoTransporte?.replace(/_/g, " ").toLowerCase() ||
                    null,
                ]
                  .filter(Boolean)
                  .join(" - ");
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      if (canEdit) openEditCamioneta(c);
                    }}
                    className="rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-4 text-left transition hover:border-slate-400 hover:shadow-sm dark:hover:border-slate-500"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-[var(--vl-text-muted)]">
                          {empresa}
                        </div>
                        <div className="mt-1 font-semibold text-[var(--vl-heading)]">
                          {c.patente}
                        </div>
                        <div
                          className="mt-2 flex flex-wrap items-center gap-2 text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <EstadoBadge
                            estado={estadoUnidad(c)}
                            motivo={MOTIVO_UNIDAD_LABEL[c.estado]}
                          />
                          {c.estado !== "OPERATIVA" &&
                            (c.estadoDesde || c.estadoHasta) && (
                              <span className="text-[var(--vl-text-muted)]">
                                {c.estadoDesde
                                  ? formatDate(c.estadoDesde)
                                  : "—"}
                                {" → "}
                                {c.estadoHasta
                                  ? formatDate(c.estadoHasta)
                                  : "sin fin"}
                              </span>
                            )}
                          {canEdit && (
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={() => openEditCamioneta(c)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") openEditCamioneta(c);
                              }}
                              className="text-slate-400 underline-offset-2 hover:text-slate-700 hover:underline"
                            >
                              Editar
                            </span>
                          )}
                          {canEdit && (
                            <EstadoAcciones
                              estado={estadoUnidad(c)}
                              onCambiar={(estado) =>
                                void cambiarEstado("camioneta", c.id, estado)
                              }
                              onEliminar={() =>
                                void eliminarEntidad("camioneta", c.id)
                              }
                            />
                          )}
                        </div>
                      </div>
                      <div className="max-w-[48%] shrink-0 text-right text-xs text-[var(--vl-text-muted)]">
                        <div>{modeloAnio || "—"}</div>
                        <div className="mt-0.5">{frioLine || "—"}</div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {!loading && !error && tab === "chofer" && (
        <>
          <div className="mb-4 space-y-3">
            <EstadoChips
              value={advChofer.value.estados.length > 0 ? "TODOS" : estadoFiltro.chofer}
              onChange={(v) => {
                setEstadoFiltro((p) => ({ ...p, chofer: v }));
                advChofer.setValue((a) => ({ ...a, estados: [] }));
              }}
              counts={choferCounts}
              sinInactivar
            />
            <AdvPanel
              open={advChofer.open}
              onToggle={() => advChofer.setOpen((o) => !o)}
              activo={advChoferActivo}
              onLimpiar={() => advChofer.setValue(EMPTY_ABM_CHOFER_ADV)}
            >
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <AdvMultiSelect
                  titulo="Empresa de transporte"
                  options={[...empresas]
                    .sort((x, y) => x.nombre.localeCompare(y.nombre, "es"))
                    .map((e) => ({ value: e.id, label: e.nombre }))}
                  selected={advChofer.value.empresaIds}
                  onChange={(empresaIds) => advChofer.setValue((a) => ({ ...a, empresaIds }))}
                />
                <AdvOpciones
                  titulo="Unidad asignada"
                  value={advChofer.value.unidad}
                  onChange={(v) => advChofer.setValue((a) => ({ ...a, unidad: v }))}
                  opciones={[["", "Todos"], ["con", "Con unidad"], ["sin", "Sin unidad"]]}
                />
                <AdvOpciones
                  titulo="Dueño de flota"
                  value={advChofer.value.dueno}
                  onChange={(v) => advChofer.setValue((a) => ({ ...a, dueno: v }))}
                  opciones={[["", "Todos"], ["si", "Sí"], ["no", "No"]]}
                />
                <AdvOpciones
                  titulo="Vencimiento de licencia"
                  value={advChofer.value.licencia}
                  onChange={(v) => advChofer.setValue((a) => ({ ...a, licencia: v }))}
                  opciones={[["", "Todos"], ["vencida", "Vencida"], ["por_vencer", "Vence en 30 días"], ["vigente", "Vigente"], ["sin_fecha", "Sin fecha"]]}
                />
                <AdvEstados
                  value={advChofer.value.estados}
                  ocultarInactivo
                  onChange={(estados) => {
                    advChofer.setValue((a) => ({ ...a, estados }));
                    setEstadoFiltro((p) => ({ ...p, chofer: "TODOS" }));
                  }}
                />
              </div>
            </AdvPanel>
            <p className="text-[11px] text-[var(--vl-text-muted)]">
              Mostrando {choferesFiltrados.length} de {choferCounts.TODOS}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {choferesFiltrados.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  if (canEdit) openEditChofer(c);
                }}
                className="rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-4 text-left transition hover:border-slate-400 hover:shadow-sm dark:hover:border-slate-500"
              >
                <div className="text-xs text-[var(--vl-text-muted)]">
                  {empresaNombrePorId.get(c.empresaId ?? "") ?? "Sin empresa"}
                </div>
                <div className="mt-1 font-semibold text-[var(--vl-heading)]">
                  {c.nombre}
                </div>
                <div className="mt-1 text-xs text-[var(--vl-text-muted)]">
                  DNI {c.dni}
                  {c.cuil ? ` · CUIL ${c.cuil}` : ""}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <EstadoBadge estado={c.estado} />
                  {whatsappDigits(c.telefono) && (
                    <a
                      href={`https://wa.me/${whatsappDigits(c.telefono)}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400"
                    >
                      WhatsApp
                    </a>
                  )}
                  {canEdit && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditChofer(c);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.stopPropagation();
                          openEditChofer(c);
                        }
                      }}
                      className="text-slate-400 underline-offset-2 hover:text-slate-700 hover:underline"
                    >
                      Editar
                    </span>
                  )}
                  {canEdit && (
                    <EstadoAcciones
                      estado={c.estado}
                      onCambiar={(estado) => void cambiarEstado("chofer", c.id, estado)}
                      onEliminar={() => void eliminarEntidad("chofer", c.id)}
                      sinInactivar
                    />
                  )}
                </div>
              </button>
            ))}
          </div>
        </>
      )}

      {!loading && !error && tab === "asignacion" && (
        <div className="space-y-4">
          <label className="block max-w-md text-xs text-[var(--vl-text-muted)]">
            Empresa de transporte
            <select
              className={`${inputClass} mt-1`}
              value={asigEmpresaId}
              onChange={(e) => setAsigEmpresaId(e.target.value)}
            >
              <option value="">Elegí una empresa…</option>
              {empresasParaAsig.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.nombre}
                </option>
              ))}
            </select>
          </label>
          {empresaAsig && !empresaAsig.permiteMultiCamioneta && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Esta empresa restringe un chofer a una sola patente a la vez. Al
              sumarlo a otra unidad se libera la anterior.
            </p>
          )}
          {asigError && (
            <p className="text-sm text-red-600">{asigError}</p>
          )}
          {!asigEmpresaId ? (
            <p className="text-sm text-[var(--vl-text-muted)]">
              Seleccioná una empresa para ver sus unidades.
            </p>
          ) : unidadesDeEmpresaAsig.length === 0 ? (
            <p className="text-sm text-[var(--vl-text-muted)]">
              Esta empresa no tiene unidades (por ownership ni asignación
              abierta).
            </p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[var(--vl-card-border)]">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-[var(--vl-page)] text-xs text-[var(--vl-text-muted)]">
                  <tr>
                    <th className="px-3 py-2">Patente</th>
                    <th className="px-3 py-2">Choferes asignados</th>
                    <th className="px-3 py-2">Selección múltiple</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {unidadesDeEmpresaAsig.map((c) => {
                    const abiertas = asignacionesVisibles(c);
                    const selected = asigChoferByUnit[c.id] ?? [];
                    const sameSet =
                      selected.length === abiertas.length &&
                      selected.every((id) =>
                        abiertas.some((a) => a.choferId === id)
                      );
                    return (
                      <tr
                        key={c.id}
                        className="border-t border-[var(--vl-card-border)]"
                      >
                        <td className="px-3 py-2 font-medium">{c.patente}</td>
                        <td className="px-3 py-2 text-[var(--vl-text-muted)]">
                          {abiertas.length
                            ? abiertas
                                .map((a) => {
                                  const n = a.chofer
                                    ? `${a.chofer.apellido ? `${a.chofer.apellido}, ` : ""}${a.chofer.nombre}`
                                    : "—";
                                  const extra =
                                    a.choferId &&
                                    (unidadesPorChoferAsig.get(a.choferId) ?? 0) >
                                      1
                                      ? ` (${unidadesPorChoferAsig.get(a.choferId)} u.)`
                                      : "";
                                  return `${n}${extra}`;
                                })
                                .join(" · ")
                            : "Sin chofer"}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex max-w-md flex-wrap gap-1.5">
                            {choferesDeEmpresaAsig.map((ch) => {
                              const on = selected.includes(ch.id);
                              return (
                                <label
                                  key={ch.id}
                                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                                    on
                                      ? "border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900"
                                      : "border-[var(--vl-card-border)] text-[var(--vl-text-muted)]"
                                  } ${!canAssign ? "opacity-50" : ""}`}
                                >
                                  <input
                                    type="checkbox"
                                    className="sr-only"
                                    checked={on}
                                    disabled={!canAssign}
                                    onChange={() =>
                                      toggleAsigChofer(c.id, ch.id)
                                    }
                                  />
                                  {ch.nombre}
                                  {ch.apellido ? ` ${ch.apellido}` : ""}
                                </label>
                              );
                            })}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {canAssign && (
                            <button
                              type="button"
                              disabled={
                                selected.length === 0 ||
                                asigSavingId === c.id ||
                                sameSet
                              }
                              onClick={() => void guardarAsignacionUnidad(c.id)}
                              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
                            >
                              {asigSavingId === c.id ? "Guardando…" : "Guardar"}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {!loading && !error && tab === "empresas" && (
        <>
        <div className="mb-4 space-y-3">
          <EstadoChips
            value={advEmpresa.value.estados.length > 0 ? "TODOS" : estadoFiltro.empresas}
            onChange={(v) => {
              setEstadoFiltro((p) => ({ ...p, empresas: v }));
              advEmpresa.setValue((a) => ({ ...a, estados: [] }));
            }}
            counts={empresaCounts}
          />
          <AdvPanel
            open={advEmpresa.open}
            onToggle={() => advEmpresa.setOpen((o) => !o)}
            activo={advEmpresaActivo}
            onLimpiar={() => advEmpresa.setValue(EMPTY_ABM_EMPRESA_ADV)}
          >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <AdvOpciones
                titulo="Ve Mantenimiento"
                value={advEmpresa.value.mantenimiento}
                onChange={(v) => advEmpresa.setValue((a) => ({ ...a, mantenimiento: v }))}
                opciones={[["", "Todas"], ["si", "Sí"], ["no", "No"]]}
              />
              <AdvOpciones
                titulo="Ve Taller"
                value={advEmpresa.value.taller}
                onChange={(v) => advEmpresa.setValue((a) => ({ ...a, taller: v }))}
                opciones={[["", "Todas"], ["si", "Sí"], ["no", "No"]]}
              />
              <AdvOpciones
                titulo="Chofer de Vettore"
                value={advEmpresa.value.vettore ?? ""}
                onChange={(v) => advEmpresa.setValue((a) => ({ ...a, vettore: v }))}
                opciones={[["", "Todas"], ["si", "Sí"], ["no", "No"]]}
              />
              <AdvOpciones
                titulo="Unidades"
                value={advEmpresa.value.unidades}
                onChange={(v) => advEmpresa.setValue((a) => ({ ...a, unidades: v }))}
                opciones={[["", "Todas"], ["con", "Con unidades"], ["sin", "Sin unidades"]]}
              />
              <AdvOpciones
                titulo="Choferes"
                value={advEmpresa.value.choferes}
                onChange={(v) => advEmpresa.setValue((a) => ({ ...a, choferes: v }))}
                opciones={[["", "Todas"], ["con", "Con choferes"], ["sin", "Sin choferes"]]}
              />
              <AdvOpciones
                titulo="Varias unidades por chofer"
                value={advEmpresa.value.multi}
                onChange={(v) => advEmpresa.setValue((a) => ({ ...a, multi: v }))}
                opciones={[["", "Todas"], ["si", "Sí"], ["no", "No"]]}
              />
              <AdvEstados
                value={advEmpresa.value.estados}
                onChange={(estados) => {
                  advEmpresa.setValue((a) => ({ ...a, estados }));
                  setEstadoFiltro((p) => ({ ...p, empresas: "TODOS" }));
                }}
              />
            </div>
          </AdvPanel>
          <p className="text-[11px] text-[var(--vl-text-muted)]">
            Mostrando {empresasFiltradas.length} de {empresaCounts.TODOS}
          </p>
        </div>
        <EntityTable
          headers={[
            "Empresa",
            "Estado",
            "División",
            "Tipo transf.",
            "Choferes",
            "Patentes",
            "",
          ]}
          rows={empresasFiltradas.map((e) => {
            const wa = whatsappDigits(e.contacto);
            const choferesEmp = (e.choferes ?? []).filter((c) => c.estado !== "INACTIVO");
            const unidadesEmp = (e.unidades ?? []).filter((u) => u.estado !== "INACTIVA");
            const estadoEmp = estadoEmpresa(e);
            const tipoLabel =
              e.tipoTransferencia === "Clasica"
                ? "Clásica"
                : e.tipoTransferencia || "—";
            return [
              <div key={`emp-${e.id}`} className="min-w-[11rem]">
                <div className="font-medium text-[var(--vl-heading)]">
                  {e.nombre}
                  {e.esVettore && (
                    <span className="ml-1.5 rounded bg-slate-900 px-1.5 py-0.5 align-middle text-[10px] font-semibold text-white dark:bg-slate-100 dark:text-slate-900">
                      Vettore
                    </span>
                  )}
                </div>
                <div className="text-xs text-[var(--vl-text-muted)]">
                  {e.cuit || "Sin CUIT"}
                </div>
                <div className="text-xs text-[var(--vl-text-muted)] break-all">
                  {e.email || "Sin mail"}
                </div>
              </div>,
              <EstadoBadge key={`est-${e.id}`} estado={estadoEmp} />,
              <span key={`div-${e.id}`} className="text-sm text-[var(--vl-text-muted)]">
                {e.divisionFacturacion || "—"}
              </span>,
              <span key={`tt-${e.id}`} className="text-sm text-[var(--vl-text-muted)]">
                {tipoLabel}
              </span>,
              choferesEmp.length ? (
                <ul key={`ch-${e.id}`} className="space-y-0.5">
                  {choferesEmp.map((c) => (
                    <li key={c.id}>{`${c.nombre} ${c.apellido ?? ""}`.trim()}</li>
                  ))}
                </ul>
              ) : (
                "Sin choferes"
              ),
              unidadesEmp.length ? (
                <ul key={`un-${e.id}`} className="space-y-0.5">
                  {unidadesEmp.map((u) => {
                    const cam = camionetaPorId.get(u.id);
                    const nombres = (cam?.asignaciones ?? [])
                      .filter((a) => !a.periodoHasta && a.chofer)
                      .map((a) => `${a.chofer!.nombre} ${a.chofer!.apellido ?? ""}`.trim());
                    return (
                      <li key={u.id}>
                        {u.patente}
                        {cam && (
                          <span className="text-[var(--vl-text-muted)]">
                            {" — "}
                            {nombres.length ? nombres.join(", ") : "Sin chofer"}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                "Sin patentes"
              ),
              <div key={e.id} className="flex flex-wrap items-center justify-end gap-2 text-xs">
                {wa && (
                  <a
                    href={`https://wa.me/${wa}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400"
                  >
                    WhatsApp
                  </a>
                )}
                {canEdit ? (
                  <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => openEditEmpresa(e)}
                      className="text-slate-500 hover:text-slate-800"
                    >
                      Editar
                    </button>
                    <EstadoAcciones
                      estado={estadoEmp}
                      onCambiar={(estado) => void cambiarEstado("empresa", e.id, estado)}
                      onEliminar={() => void eliminarEntidad("empresa", e.id)}
                    />
                  </div>
                ) : null}
              </div>,
            ];
          })}
        />
        </>
      )}

      {!loading && !error && tab === "usuarios" && (
        <div className="space-y-3">
          <div className="space-y-2 rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-3">
            <input
              type="search"
              value={userQuery}
              onChange={(e) => setUserQuery(e.target.value)}
              placeholder="Buscar: nombre, email, teléfono, empresa, rol…"
              autoComplete="off"
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => setUserAdvOpen((v) => !v)}
              className="text-xs font-medium text-[var(--vl-text-muted)] underline-offset-2 hover:underline"
            >
              {userAdvOpen ? "Ocultar" : "Búsqueda avanzada"}
            </button>
            {userAdvOpen && (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs text-[var(--vl-text-muted)]">
                  Empresa de transporte
                  <select
                    className={`${inputClass} mt-1`}
                    value={userEmpresaId}
                    onChange={(e) => setUserEmpresaId(e.target.value)}
                  >
                    <option value="">Todas</option>
                    {empresas.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.nombre}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs text-[var(--vl-text-muted)]">
                  Rol
                  <select
                    className={`${inputClass} mt-1`}
                    value={userRol}
                    onChange={(e) =>
                      setUserRol((e.target.value || "") as "" | Role)
                    }
                  >
                    <option value="">Todos</option>
                    {(["ADMINISTRADOR", "OPERACIONES", "SUGERENCIAS"] as Role[]).map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {(userQuery.trim() || userEmpresaId || userRol) && (
              <p className="text-[11px] text-[var(--vl-text-muted)]">
                Mostrando {usuariosFiltrados.length} de {usuarios.length}
                {" · "}
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    setUserQuery("");
                    setUserEmpresaId("");
                    setUserRol("");
                  }}
                >
                  Limpiar filtros
                </button>
              </p>
            )}
          </div>
          <EntityTable
            headers={["Email", "Nombre", "Teléfono", "Empresa", "Rol", "Estado", ""]}
            rows={usuariosFiltrados.map((u) => {
              const wa = whatsappDigits(u.telefono);
              return [
                u.email,
                u.nombre || "—",
                u.telefono || "—",
                u.empresaNombre || "—",
                ROLE_LABELS[u.rol],
                u.estado.toLowerCase(),
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-end gap-2 text-xs"
                >
                  {wa && (
                    <a
                      href={`https://wa.me/${wa}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-emerald-700 underline-offset-2 hover:underline dark:text-emerald-400"
                    >
                      WhatsApp
                    </a>
                  )}
                  {canEdit ? (
                    <Actions
                      onEdit={() => openEditUsuario(u)}
                      onDelete={() => void deleteEntity(u.id)}
                    />
                  ) : null}
                </div>,
              ];
            })}
          />
        </div>
      )}

      {!loading && !error && tab === "tiposServicio" && (
        <EntityTable
          headers={["Nombre", "Orden", "Estado", ""]}
          rows={tiposServicioFiltrados.map((t) => [
            t.nombre,
            String(t.orden),
            t.activo ? "Activo" : "Inactivo",
            canEdit ? (
              <div className="flex justify-end text-xs">
                <button
                  type="button"
                  onClick={() => void toggleTipoServicio(t)}
                  className={
                    t.activo
                      ? "text-red-500 hover:text-red-700"
                      : "text-emerald-600 hover:text-emerald-800"
                  }
                >
                  {t.activo ? "Desactivar" : "Activar"}
                </button>
              </div>
            ) : (
              ""
            ),
          ])}
        />
      )}

      {!loading && !error && tab === "equiposFrio" && (
        <EquiposFrioAbmPanel query={abmQuery} />
      )}

      {!loading && !error && tab === "conceptos" && (
        <ConceptosAbmPanel query={abmQuery} />
      )}

      {!loading && !error && tab === "marcasModelos" && (
        <MarcasModelosAbmPanel query={abmQuery} />
      )}

      {!loading && !error && tab === "talleres" && (
        <label className="mb-2 flex items-center gap-2 text-xs text-slate-500">
          <input type="checkbox" checked={verTalleresBaja} onChange={(e) => setVerTalleresBaja(e.target.checked)} />
          Mostrar talleres dados de baja
        </label>
      )}
      {!loading && !error && tab === "talleres" && (
        <EntityTable
          headers={["CUIT", "Razón social", "Tipos", "Mail", "Celular", ""]}
          rows={talleresFiltrados.map((t) => [
            t.cuit,
            t.activo === false ? `${t.razonSocial} (de baja)` : t.razonSocial,
            (t.tipos ?? []).map((x) => x.tipo).join(", ") || "—",
            t.mail ?? "—",
            t.celular ?? "—",
            canEdit ? (
              <div className="flex justify-end gap-2 text-xs">
                <button
                  type="button"
                  className="text-slate-600 hover:underline"
                  onClick={() => {
                    setFormError(null);
                    setFTallerCuit(t.cuit);
                    setFTallerRazon(t.razonSocial);
                    setFTallerDireccion(t.direccion ?? "");
                    setFTallerMail(t.mail ?? "");
                    setFTallerCelular(t.celular ?? "");
                    setFTallerWhatsapp(!!t.whatsapp);
                    setFTallerAlias(t.aliasCbu ?? "");
                    setFTallerTipos((t.tipos ?? []).map((x) => x.tipo));
                    setForm({ kind: "taller", item: t });
                  }}
                >
                  Editar
                </button>
                <button
                  type="button"
                  className={t.activo === false ? "text-emerald-700 hover:underline" : "text-red-600 hover:underline"}
                  onClick={() => void cambiarEstadoTaller(t, t.activo === false)}
                >
                  {t.activo === false ? "Reactivar" : "Dar de baja"}
                </button>
              </div>
            ) : (
              ""
            ),
          ])}
        />
      )}

      {inhabilitando && (
        <InhabilitarDialog
          titulo={`Inhabilitar ${
            inhabilitando.tipo === "empresa"
              ? empresas.find((e) => e.id === inhabilitando.id)?.nombre ?? "empresa"
              : inhabilitando.tipo === "chofer"
                ? (() => {
                    const ch = choferes.find((c) => c.id === inhabilitando.id);
                    return ch ? `${ch.nombre} ${ch.apellido ?? ""}`.trim() : "chofer";
                  })()
                : camionetas.find((c) => c.id === inhabilitando.id)?.patente ?? "unidad"
          }`}
          aviso={
            inhabilitando.tipo === "camioneta"
              ? "No se le asignan choferes mientras esté inhabilitada."
              : "Sigue viendo la app, pero no se le asignan unidades/choferes ni puede pedir taller."
          }
          esUnidad={inhabilitando.tipo === "camioneta"}
          onClose={() => setInhabilitando(null)}
          onSubmit={async (datos) => {
            await cambiarEstado(inhabilitando.tipo, inhabilitando.id, "INHABILITADO", datos);
            setInhabilitando(null);
          }}
        />
      )}

      {habilitandoEmpresaId && (
        <HabilitarDialog
          titulo={`Habilitar ${
            empresas.find((e) => e.id === habilitandoEmpresaId)?.nombre ?? "empresa"
          }`}
          aviso="Se habilitan también los choferes y unidades que se inhabilitaron junto con la empresa."
          onClose={() => setHabilitandoEmpresaId(null)}
          onSubmit={async (fechaHabilitacion) => {
            await cambiarEstado("empresa", habilitandoEmpresaId, "ACTIVO", {
              fechaHabilitacion,
            });
            setHabilitandoEmpresaId(null);
          }}
        />
      )}

      {drawer && (
        <FichaDrawer
          open={drawer}
          onClose={() => setDrawer(null)}
          choferes={choferes}
          empresas={empresas}
          canEdit={canEdit}
          onUpdated={(tipo, item) => {
            if (tipo === "camioneta") {
              const c = item as Camioneta;
              setCamionetas((prev) =>
                prev.map((x) => (x.id === c.id ? c : x))
              );
              setDrawer({ tipo: "camioneta", item: c });
            } else {
              const c = item as Chofer;
              setChoferes((prev) => prev.map((x) => (x.id === c.id ? c : x)));
              setDrawer({ tipo: "chofer", item: c });
            }
          }}
        />
      )}

      {form && (
        <FormModal
          title={
            form.item
              ? `Editar ${form.kind === "tipoServicio" ? "tipo de frío" : form.kind}`
              : form.kind === "camioneta"
                ? "Nueva unidad"
                : `Nuevo ${form.kind === "tipoServicio" ? "tipo de frío" : form.kind}`
          }
          onClose={() => setForm(null)}
          onSubmit={submitForm}
          error={formError}
        >
          {(form.kind === "chofer" ||
            form.kind === "empresa" ||
            form.kind === "usuario") && (
            <Field label={form.kind === "empresa" ? "Nombre" : "Nombre y apellido"}>
              <input
                className={inputClass}
                value={fNombre}
                onChange={(e) => setFNombre(e.target.value)}
                required
              />
            </Field>
          )}

          {form.kind === "chofer" && (
            <>
              <Field label="DNI">
                <input
                  className={inputClass}
                  value={fDni}
                  onChange={(e) => setFDni(e.target.value)}
                  required
                />
              </Field>
              <Field label="Teléfono">
                <input
                  className={inputClass}
                  value={fTelefono}
                  onChange={(e) => setFTelefono(e.target.value)}
                />
              </Field>
              <Field label="Email">
                <input
                  type="email"
                  className={inputClass}
                  value={fEmailChofer}
                  onChange={(e) => setFEmailChofer(e.target.value)}
                />
              </Field>
              <Field label="CUIL">
                <input
                  className={inputClass}
                  value={fCuil}
                  onChange={(e) => setFCuil(e.target.value)}
                />
              </Field>
              <Field label="Documentación que se pide">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fPideManipulacion}
                    onChange={(e) => setFPideManipulacion(e.target.checked)}
                  />
                  Carnet de manipulación de alimentos (obligatorio)
                </label>
              </Field>
              <Field label="Estado">
                <select
                  className={inputClass}
                  value={fEstadoChofer}
                  onChange={(e) =>
                    setFEstadoChofer(e.target.value as EstadoEntidad)
                  }
                >
                  <option value="ACTIVO">Activo</option>
                  <option value="INHABILITADO">Inhabilitado</option>
                  {fEstadoChofer === "INACTIVO" && <option value="INACTIVO">Inactivo</option>}
                </select>
              </Field>
              <Field label="Empresa">
                <select
                  className={inputClass}
                  value={fChoferEmpresaId}
                  onChange={(e) => setFChoferEmpresaId(e.target.value)}
                  required
                >
                  <option value="">Elegí empresa…</option>
                  {empresas
                    .filter((e) => e.activo !== false)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.nombre} · {e.cuit || "sin CUIT"}
                      </option>
                    ))}
                </select>
              </Field>
              {!form.item && (
                <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
                  Al guardar se genera una contraseña temporal. El chofer entra
                  con el <strong>DNI</strong> y esa clave (la cambia en el
                  primer ingreso).
                </p>
              )}
              {form.item && (
                <div className="rounded-lg border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-3">
                  <p className="text-xs font-medium text-[var(--vl-heading)]">
                    Acceso a la app (DNI)
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                    Generá una contraseña temporal; el chofer la cambia en el
                    primer ingreso.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void generarPasswordTemporal("chofer", form.item!.id)
                    }
                    className="mt-2 rounded-md border border-[var(--vl-card-border)] px-3 py-1.5 text-xs font-semibold text-[var(--vl-heading)] hover:bg-[var(--vl-card)]"
                  >
                    Generar contraseña temporal
                  </button>
                </div>
              )}
            </>
          )}

          {form.kind === "empresa" && (
            <>
              <Field label="CUIT">
                <input
                  className={inputClass}
                  value={fCuit}
                  onChange={(e) => setFCuit(e.target.value)}
                  required
                />
              </Field>
              <Field label="Mail">
                <input
                  type="email"
                  className={inputClass}
                  value={fEmailEmpresa}
                  onChange={(e) => setFEmailEmpresa(e.target.value)}
                  placeholder="contacto@empresa.com"
                />
              </Field>
              <Field label="CBU o Alias">
                <input
                  className={inputClass}
                  value={fCbuAlias}
                  onChange={(e) => setFCbuAlias(e.target.value)}
                  placeholder="CBU o alias bancario"
                />
              </Field>
              <Field label="División para facturación">
                <select
                  className={inputClass}
                  value={fDivisionFacturacion}
                  onChange={(e) => setFDivisionFacturacion(e.target.value)}
                >
                  <option value="">— Sin división —</option>
                  {catDivisiones.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                  {fDivisionFacturacion &&
                    !catDivisiones.includes(fDivisionFacturacion) && (
                      <option value={fDivisionFacturacion}>
                        {fDivisionFacturacion}
                      </option>
                    )}
                </select>
                <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                  Listado editable en Ficha integral → Catálogos. La empresa no
                  ve el nombre ni el valor de la división al entrar a la app.
                </p>
              </Field>
              <Field label="Tipo de transferencia">
                <select
                  className={inputClass}
                  value={fTipoTransferencia}
                  onChange={(e) => setFTipoTransferencia(e.target.value)}
                >
                  <option value="">— Sin tipo —</option>
                  {catTiposTransferencia.map((t) => (
                    <option key={t} value={t}>
                      {t === "Clasica" ? "Clásica" : t}
                    </option>
                  ))}
                  {fTipoTransferencia &&
                    !catTiposTransferencia.includes(fTipoTransferencia) && (
                      <option value={fTipoTransferencia}>
                        {fTipoTransferencia === "Clasica"
                          ? "Clásica"
                          : fTipoTransferencia}
                      </option>
                    )}
                </select>
              </Field>
              <Field label="Módulos">
                <label className="flex items-center gap-2 text-sm text-[var(--vl-text-muted)]">
                  <input type="checkbox" checked disabled />
                  Documentación (siempre habilitado)
                </label>
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fVerMant}
                    onChange={(e) => setFVerMant(e.target.checked)}
                  />
                  Mantenimiento
                </label>
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fVerTaller}
                    onChange={(e) => setFVerTaller(e.target.checked)}
                  />
                  Taller
                </label>
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fVerLiq}
                    onChange={(e) => setFVerLiq(e.target.checked)}
                  />
                  Liquidación (ve sus liquidaciones cerradas)
                </label>
              </Field>
              <Field label="Vettore">
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={fEsVettore}
                    onChange={(e) => setFEsVettore(e.target.checked)}
                  />
                  <span>
                    Chofer de Vettore
                    <span className="block text-xs text-[var(--vl-text-muted)]">
                      Se liquida igual que el resto pero sin nafta ni taller: esos
                      gastos quedan como costo de Vettore.
                    </span>
                  </span>
                </label>
              </Field>
              {!form.item && (
                <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
                  Al guardar se genera una contraseña temporal. La empresa entra
                  con el <strong>CUIT</strong> y esa clave (la cambia en el
                  primer ingreso).
                </p>
              )}
              <Field label="Contraseña de acceso (CUIT)">
                <input
                  type="password"
                  className={inputClass}
                  value={fPasswordEmpresa}
                  placeholder={
                    form.item
                      ? "Opcional: escribir una nueva"
                      : "Vacío = generar temporal"
                  }
                  onChange={(e) => setFPasswordEmpresa(e.target.value)}
                />
              </Field>
              {form.item && (
                <div className="rounded-lg border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-3">
                  <p className="text-xs font-medium text-[var(--vl-heading)]">
                    Contraseña temporal
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                    Generá una nueva; la empresa deberá cambiarla al ingresar.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void generarPasswordTemporal("empresa", form.item!.id)
                    }
                    className="mt-2 rounded-md border border-[var(--vl-card-border)] px-3 py-1.5 text-xs font-semibold text-[var(--vl-heading)] hover:bg-[var(--vl-card)]"
                  >
                    Generar contraseña temporal
                  </button>
                </div>
              )}
            </>
          )}

          {form.kind === "camioneta" && (
            <>
              <Field label="Patente">
                <input
                  className={inputClass}
                  value={fPatente}
                  onChange={(e) => setFPatente(e.target.value)}
                  required
                />
              </Field>
              <Field label="Marca">
                <select
                  className={inputClass}
                  value={fMarca}
                  onChange={(e) => {
                    setFMarca(e.target.value);
                    setFModelo("");
                  }}
                >
                  <option value="">—</option>
                  {marcasActivas.map((m) => (
                    <option key={m.id} value={m.nombre}>
                      {m.nombre}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Modelo">
                <select
                  className={inputClass}
                  value={fModelo}
                  onChange={(e) => setFModelo(e.target.value)}
                >
                  <option value="">
                    {fMarca ? "—" : "Primero elegí una marca"}
                  </option>
                  {modelosParaMarca.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                {!fMarca && (
                  <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                    El modelo se completa según la marca elegida.
                  </p>
                )}
              </Field>
              <Field label="Año">
                {/* Piso desde 2000 inclusive hasta el año actual */}
                <select
                  className={inputClass}
                  value={fAnio}
                  onChange={(e) => setFAnio(e.target.value)}
                >
                  <option value="">—</option>
                  {Array.from(
                    { length: ANIO_MAX - ANIO_MIN + 1 },
                    (_, i) => ANIO_MAX - i
                  ).map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Equipo de frío">
                <select
                  className={inputClass}
                  value={fEquipoFrio}
                  onChange={(e) => {
                    const next = e.target.value;
                    setFEquipoFrio(next);
                    const permitidos = tiposFrioDeEquipo(next);
                    if (!permitidos) {
                      return;
                    }
                    const allowed = new Set(
                      permitidos.map((n) => n.toLowerCase())
                    );
                    const current = tiposServicio.find(
                      (t) => t.id === fTipoServicioId
                    );
                    if (
                      current &&
                      allowed.has(current.nombre.trim().toLowerCase())
                    ) {
                      return;
                    }
                    if (permitidos.length === 1) {
                      const auto = tiposServicio.find(
                        (t) =>
                          t.activo &&
                          t.nombre.trim().toLowerCase() ===
                            permitidos[0].toLowerCase()
                      );
                      setFTipoServicioId(auto?.id ?? "");
                    } else {
                      setFTipoServicioId("");
                    }
                  }}
                >
                  <option value="">—</option>
                  {equiposFrioOpciones.map((e) => (
                    <option key={e.id} value={e.nombre}>
                      {e.nombre}
                      {!e.activo ? " (inactivo)" : ""}
                    </option>
                  ))}
                  {fEquipoFrio &&
                    !equiposFrioOpciones.some((e) => e.nombre === fEquipoFrio) && (
                      <option value={fEquipoFrio}>{fEquipoFrio} (fuera del ABM)</option>
                    )}
                </select>
              </Field>
              <Field label="Capacidad (número)">
                <input
                  type="number"
                  min={0}
                  className={inputClass}
                  value={fCapacidadValor}
                  onChange={(e) => setFCapacidadValor(e.target.value)}
                  placeholder="Ej: 3500"
                />
              </Field>
              <Field label="Unidad de capacidad">
                <input
                  className={inputClass}
                  value={fCapacidadUnidad}
                  onChange={(e) => setFCapacidadUnidad(e.target.value)}
                  placeholder="kilos, litros, canastos…"
                />
              </Field>
              <Field label="Tipo de frío">
                <select
                  className={inputClass}
                  value={fTipoServicioId}
                  onChange={(e) => setFTipoServicioId(e.target.value)}
                  disabled={!!fEquipoFrio && tiposServicioParaEquipo.length === 0}
                >
                  <option value="">—</option>
                  {tiposServicioParaEquipo.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.nombre}
                      {!t.activo ? " (inactivo)" : ""}
                      {tiposFrioPermitidos &&
                      !tiposFrioPermitidos.some(
                        (n) =>
                          n.toLowerCase() === t.nombre.trim().toLowerCase()
                      )
                        ? " (fuera de catálogo)"
                        : ""}
                    </option>
                  ))}
                </select>
                {fEquipoFrio && tiposFrioPermitidos && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Para {fEquipoFrio}: {tiposFrioPermitidos.join(", ")}
                  </p>
                )}
              </Field>
              <Field label="Estado">
                <select
                  className={inputClass}
                  value={fEstadoCam}
                  onChange={(e) =>
                    setFEstadoCam(
                      e.target.value as
                        | "OPERATIVA"
                        | "EN_TALLER"
                        | "DE_VACACIONES"
                        | "FUERA_SERVICIO"
                        | "INACTIVA"
                    )
                  }
                >
                  <option value="OPERATIVA">Activo</option>
                  <option value="EN_TALLER">Inhabilitado (en taller)</option>
                  <option value="DE_VACACIONES">Inhabilitado (de vacaciones)</option>
                  <option value="FUERA_SERVICIO">Inhabilitado (fuera de servicio)</option>
                  <option value="INACTIVA">Inactivo (vendida / baja)</option>
                </select>
              </Field>
              {fEstadoCam !== "OPERATIVA" && fEstadoCam !== "INACTIVA" && (
                <>
                  <Field label="Estado desde">
                    <input
                      type="date"
                      className={inputClass}
                      value={fEstadoDesde}
                      onChange={(e) => setFEstadoDesde(e.target.value)}
                      required
                    />
                  </Field>
                  <Field label="Estado hasta">
                    <input
                      type="date"
                      className={inputClass}
                      value={fEstadoHasta}
                      onChange={(e) => setFEstadoHasta(e.target.value)}
                    />
                  </Field>
                  <p className="col-span-full text-[11px] text-[var(--vl-text-muted)]">
                    Periodo en el que la unidad permanece {fEstadoCam === "EN_TALLER" ? "en taller" : fEstadoCam === "DE_VACACIONES" ? "de vacaciones" : "fuera de servicio"}.
                    Podés dejar “hasta” vacío si aún no hay fecha de retorno.
                  </p>
                </>
              )}
              <Field label="Empresa de transporte">
                <select
                  className={inputClass}
                  value={fEmpresaId}
                  onChange={(e) => setFEmpresaId(e.target.value)}
                  required
                >
                  <option value="">Elegí la empresa…</option>
                  {empresas
                    .filter((e) => e.activo !== false)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.nombre}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Documentación que se pide">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fPideSenasaUnidad}
                    onChange={(e) => setFPideSenasaUnidad(e.target.checked)}
                  />
                  SENASA
                </label>
                <label className="mt-2 flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={fPideHomologacion}
                    onChange={(e) => setFPideHomologacion(e.target.checked)}
                  />
                  Homologación
                </label>
                <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                  Se tildan por separado. Si está desmarcado, ese documento no se
                  pide ni se valida en Documentación.
                </p>
              </Field>
            </>
          )}

          {form.kind === "tipoServicio" && (
            <>
              <Field label="Nombre">
                <input
                  className={inputClass}
                  value={fTsNombre}
                  onChange={(e) => setFTsNombre(e.target.value)}
                  required
                />
              </Field>
              <Field label="Orden">
                <input
                  type="number"
                  className={inputClass}
                  value={fTsOrden}
                  onChange={(e) => setFTsOrden(e.target.value)}
                />
              </Field>
            </>
          )}

          {form.kind === "taller" && (
            <>
              <Field label="CUIT">
                <input
                  className={inputClass}
                  value={fTallerCuit}
                  onChange={(e) => setFTallerCuit(e.target.value)}
                  required
                />
              </Field>
              <Field label="Razón social">
                <input
                  className={inputClass}
                  value={fTallerRazon}
                  onChange={(e) => setFTallerRazon(e.target.value)}
                  required
                />
              </Field>
              <Field label="Dirección">
                <input
                  className={inputClass}
                  value={fTallerDireccion}
                  onChange={(e) => setFTallerDireccion(e.target.value)}
                />
              </Field>
              <Field label="Mail">
                <input
                  type="email"
                  className={inputClass}
                  value={fTallerMail}
                  onChange={(e) => setFTallerMail(e.target.value)}
                />
              </Field>
              <Field label="Celular">
                <input
                  className={inputClass}
                  value={fTallerCelular}
                  onChange={(e) => setFTallerCelular(e.target.value)}
                />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={fTallerWhatsapp}
                  onChange={(e) => setFTallerWhatsapp(e.target.checked)}
                />
                WhatsApp
              </label>
              <Field label="Alias / CBU">
                <input
                  className={inputClass}
                  value={fTallerAlias}
                  onChange={(e) => setFTallerAlias(e.target.value)}
                />
              </Field>
              <fieldset>
                <legend className="mb-1 text-xs font-medium text-[var(--vl-text-muted)]">
                  Tipos de taller (múltiples)
                </legend>
                <div className="flex flex-wrap gap-2">
                  {(tiposTallerMeta.length
                    ? tiposTallerMeta
                    : ([
                        "MECANICA",
                        "REPUESTEROS",
                        "GOMERIAS",
                        "BATERIAS",
                        "GNC",
                        "FRIO",
                      ] as TipoTaller[])
                  ).map((tipo) => {
                    const on = fTallerTipos.includes(tipo);
                    return (
                      <label
                        key={tipo}
                        className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs ${
                          on
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-[var(--vl-card-border)]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="sr-only"
                          checked={on}
                          onChange={() =>
                            setFTallerTipos((prev) =>
                              on
                                ? prev.filter((t) => t !== tipo)
                                : [...prev, tipo]
                            )
                          }
                        />
                        {tipo}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </>
          )}

          {form.kind === "usuario" && (
            <>
              <Field label="DNI">
                <input
                  className={inputClass}
                  value={fDni}
                  onChange={(e) => setFDni(e.target.value)}
                  required
                />
              </Field>
              <Field label="Teléfono / WhatsApp">
                <input
                  type="tel"
                  className={inputClass}
                  value={fTelefono}
                  onChange={(e) => setFTelefono(e.target.value)}
                  placeholder="Ej: 11 5555-5555"
                />
              </Field>
              <Field label="Email">
                <input
                  type="email"
                  className={inputClass}
                  value={fEmail}
                  onChange={(e) => setFEmail(e.target.value)}
                  required
                />
              </Field>
              <Field
                label={
                  form.item
                    ? "Password (opcional: escribir una nueva)"
                    : "Password"
                }
              >
                <input
                  type="password"
                  className={inputClass}
                  value={fPassword}
                  onChange={(e) => setFPassword(e.target.value)}
                  placeholder={form.item ? "" : "Vacío = generar temporal"}
                />
              </Field>
              {form.item && (
                <div className="rounded-lg border border-[var(--vl-card-border)] bg-[var(--vl-page)] p-3">
                  <p className="text-xs font-medium text-[var(--vl-heading)]">
                    Contraseña temporal
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--vl-text-muted)]">
                    Disponible para todos los roles. El usuario la cambia en el
                    próximo ingreso.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void generarPasswordTemporal("usuario", form.item!.id)
                    }
                    className="mt-2 rounded-md border border-[var(--vl-card-border)] px-3 py-1.5 text-xs font-semibold text-[var(--vl-heading)] hover:bg-[var(--vl-card)]"
                  >
                    Generar contraseña temporal
                  </button>
                </div>
              )}
              <Field label="Rol">
                <select
                  className={inputClass}
                  value={fRol}
                  onChange={(e) => setFRol(e.target.value as Role)}
                >
                  {(["ADMINISTRADOR", "OPERACIONES", "SUGERENCIAS"] as Role[]).map(
                    (r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    )
                  )}
                </select>
              </Field>
              <Field label="Estado">
                <select
                  className={inputClass}
                  value={fEstadoUser}
                  onChange={(e) =>
                    setFEstadoUser(e.target.value as "ACTIVO" | "INACTIVO")
                  }
                >
                  <option value="ACTIVO">Activo</option>
                  <option value="INACTIVO">Inactivo</option>
                </select>
              </Field>
            </>
          )}
        </FormModal>
      )}

      {notice && (
        <NoticeDialog
          open
          title={notice.title}
          message={notice.message}
          highlight={notice.highlight}
          variant={notice.variant ?? "info"}
          confirmLabel={notice.confirmLabel}
          onConfirm={notice.onConfirm}
          onClose={() => setNotice(null)}
        />
      )}
    </div>
  );
}

function Actions({
  onEdit,
  onDelete,
  deleteLabel = "Eliminar",
  deleteDisabled = false,
}: {
  onEdit: () => void;
  onDelete: () => void;
  deleteLabel?: string;
  deleteDisabled?: boolean;
}) {
  return (
    <div className="flex justify-end gap-2 text-xs">
      <button
        type="button"
        onClick={onEdit}
        className="text-slate-500 hover:text-slate-800"
      >
        Editar
      </button>
      <button
        type="button"
        onClick={onDelete}
        disabled={deleteDisabled}
        className="text-red-500 hover:text-red-700 disabled:opacity-40"
      >
        {deleteLabel}
      </button>
    </div>
  );
}

function EntityTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)]">
      <table className="min-w-full text-left text-sm">
        <thead className="border-b border-[var(--vl-card-border)] bg-slate-50 text-xs text-[var(--vl-text-muted)] dark:bg-slate-900/50">
          <tr>
            {headers.map((h) => (
              <th key={h || "actions"} className="px-4 py-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-[var(--vl-card-border)]">
              {row.map((cell, j) => (
                <td key={j} className="px-4 py-3 text-[var(--vl-text)]">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td
                colSpan={headers.length}
                className="px-4 py-8 text-center text-[var(--vl-text-muted)]"
              >
                Sin registros
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
