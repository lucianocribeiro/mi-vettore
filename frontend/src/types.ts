export type Role =
  | "CLIENTE"
  | "CHOFER"
  | "ADMINISTRADOR"
  | "OPERACIONES"
  | "EMPRESA"
  | "SUGERENCIAS";

export type ContextoAcceso = "CHOFER" | "EMPRESA";
export const CONTEXTO_ACCESO_KEY = "mi-vettore-contexto";

export type User = {
  id: string;
  email: string;
  rol: Role;
  nombre: string | null;
  apellido?: string | null;
  dni?: string | null;
  estado: "ACTIVO" | "INACTIVO";
  clienteId?: string | null;
  choferId?: string | null;
  /** Teléfono del chofer vinculado (si aplica). */
  telefono?: string | null;
  /** Solo aplica si rol=CHOFER: ve todas las unidades de su empresa */
  esDuenoFlota?: boolean;
  verMantenimiento?: boolean;
  verTaller?: boolean;
  /** Usuario empresa: ve sus liquidaciones cerradas. */
  verLiquidacion?: boolean;
  /** Empresa de transporte vigente (asignación actual) */
  empresaId?: string | null;
  empresaNombre?: string | null;
  /** True si el usuario debe elegir contraseña propia en el primer ingreso. */
  debeCambiarPassword?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export const ROLE_LABELS: Record<Role, string> = {
  CLIENTE: "Cliente (legado)",
  CHOFER: "Chofer",
  ADMINISTRADOR: "Administrador",
  OPERACIONES: "Operaciones",
  EMPRESA: "Empresa",
  SUGERENCIAS: "Sugerencias",
};

export const ALL_ROLES = Object.keys(ROLE_LABELS) as Role[];

export const MASTER_WRITE_ROLES: Role[] = ["ADMINISTRADOR", "OPERACIONES"];

/** Ops internos (incluye Carla): export Excel y paneles de operación. */
export const INTERNAL_OPS_ROLES: Role[] = ["ADMINISTRADOR", "OPERACIONES"];

/** Solo el rol SUGERENCIAS ve el inbox de feedback. */
export const SUGERENCIAS_VIEW_ROLES: Role[] = ["SUGERENCIAS"];

export function canWriteMaster(rol?: Role | null): boolean {
  return !!rol && MASTER_WRITE_ROLES.includes(rol);
}

export function isInternalOps(rol?: Role | null): boolean {
  return !!rol && INTERNAL_OPS_ROLES.includes(rol);
}

export function canViewSugerencias(rol?: Role | null): boolean {
  return rol === "SUGERENCIAS";
}

export function isSugerenciasOnly(rol?: Role | null): boolean {
  return rol === "SUGERENCIAS";
}

/** Silvina, Patricio y Julieta pueden corregir/borrar con motivo. */
export const ADMIN_CORRECCION_ROLES: Role[] = ["ADMINISTRADOR", "OPERACIONES"];

export function canAdminCorregir(rol?: Role | null): boolean {
  return !!rol && ADMIN_CORRECCION_ROLES.includes(rol);
}

export type SegmentoCliente = "ESTATICO" | "CONSULTA" | "CONFIRMACION";
export type EstadoChofer = "ACTIVO" | "INHABILITADO" | "INACTIVO";
export type EstadoCamioneta =
  | "OPERATIVA"
  | "EN_TALLER"
  | "DE_VACACIONES"
  | "FUERA_SERVICIO"
  | "INACTIVA";
/** @deprecated Ya no se usa en ABM (legado DB). */
export type TipoEmpresa = "PROPIA" | "ALIADA";
export type TipoTransporte =
  | "CONGELADO"
  | "SUPERCONGELADO"
  | "REFRIGERADO"
  | "SECO";

export type TipoTaller =
  | "MECANICA"
  | "REPUESTEROS"
  | "GOMERIAS"
  | "BATERIAS"
  | "GNC"
  | "FRIO";

export type TipoDocumento =
  | "DNI_FRENTE"
  | "DNI_DORSO"
  | "LICENCIA"
  | "LICENCIA_FRENTE"
  | "LICENCIA_DORSO"
  | "HABILITACION_MANIPULACION"
  | "SEGURO_ACCIDENTES"
  | "VTV"
  | "SENASA"
  | "SEGURO"
  | "CEDULA"
  | "CEDULA_DORSO"
  | "HOMOLOGACION"
  | "OTRA_DOCUMENTACION"
  | "FOTO_VEHICULO"
  | "FOTO_ATRAS"
  | "FOTO_LATERAL_IZQ"
  | "FOTO_LATERAL_DER"
  | "FOTO_CARGA";

/** Las 5 fotos obligatorias de la unidad (FOTO_VEHICULO = frente). */
export const TIPOS_FOTO_VEHICULO: TipoDocumento[] = [
  "FOTO_VEHICULO",
  "FOTO_ATRAS",
  "FOTO_LATERAL_IZQ",
  "FOTO_LATERAL_DER",
  "FOTO_CARGA",
];

export type EstadoValidacionDoc = "PENDIENTE" | "VALIDADO" | "RECHAZADO";

export const TIPOS_DOCUMENTO_CON_VENCIMIENTO: TipoDocumento[] = [
  "LICENCIA",
  "LICENCIA_FRENTE",
  "HABILITACION_MANIPULACION",
  "VTV",
  "SENASA",
  "SEGURO",
];

export const TIPOS_DOCUMENTO_CHOFER: TipoDocumento[] = [
  "DNI_FRENTE",
  "DNI_DORSO",
  "LICENCIA_FRENTE",
  "LICENCIA_DORSO",
  "HABILITACION_MANIPULACION",
  "SEGURO_ACCIDENTES",
];

export const TIPOS_DOCUMENTO_UNIDAD: TipoDocumento[] = [
  "CEDULA",
  "CEDULA_DORSO",
  "SEGURO",
  "VTV",
  "SENASA",
  "HOMOLOGACION",
  "OTRA_DOCUMENTACION",
  ...TIPOS_FOTO_VEHICULO,
];

export const TIPOS_DOCUMENTO_OBLIGATORIOS: TipoDocumento[] = [
  "DNI_FRENTE",
  "DNI_DORSO",
  "LICENCIA_FRENTE",
  "LICENCIA_DORSO",
  "HABILITACION_MANIPULACION",
  "VTV",
  "SEGURO",
  "CEDULA",
  "CEDULA_DORSO",
  ...TIPOS_FOTO_VEHICULO,
];

export const TIPO_DOCUMENTO_LABEL: Record<TipoDocumento, string> = {
  DNI_FRENTE: "DNI frente",
  DNI_DORSO: "DNI dorso",
  LICENCIA: "Licencia",
  LICENCIA_FRENTE: "Licencia (frente)",
  LICENCIA_DORSO: "Licencia (dorso)",
  HABILITACION_MANIPULACION: "Carnet de manipulación de alimentos",
  SEGURO_ACCIDENTES: "Seguro de accidentes personales",
  VTV: "RTO / VTV",
  SENASA: "SENASA",
  SEGURO: "Seguro",
  CEDULA: "Cédula (frente)",
  CEDULA_DORSO: "Cédula (dorso)",
  HOMOLOGACION: "Homologación",
  OTRA_DOCUMENTACION: "Otra documentación",
  FOTO_VEHICULO: "Foto: frente",
  FOTO_ATRAS: "Foto: atrás",
  FOTO_LATERAL_IZQ: "Foto: lateral izquierdo",
  FOTO_LATERAL_DER: "Foto: lateral derecho",
  FOTO_CARGA: "Foto: carga",
};

export const TIPO_TALLER_LABEL: Record<TipoTaller, string> = {
  MECANICA: "Mecánica",
  REPUESTEROS: "Repuesteros",
  GOMERIAS: "Gomerías",
  BATERIAS: "Baterías",
  GNC: "GNC",
  FRIO: "Frío",
};

/** Chips de color por tipo de taller (ABM proveedores / filtros). */
export const TIPO_TALLER_CHIP: Record<TipoTaller, string> = {
  MECANICA:
    "border-blue-500/50 bg-blue-500/15 text-blue-900 dark:border-blue-400/50 dark:text-blue-100",
  REPUESTEROS:
    "border-amber-500/50 bg-amber-500/15 text-amber-950 dark:border-amber-400/50 dark:text-amber-100",
  GOMERIAS:
    "border-emerald-500/50 bg-emerald-500/15 text-emerald-900 dark:border-emerald-400/50 dark:text-emerald-100",
  BATERIAS:
    "border-violet-500/50 bg-violet-500/15 text-violet-900 dark:border-violet-400/50 dark:text-violet-100",
  GNC: "border-cyan-500/50 bg-cyan-500/15 text-cyan-900 dark:border-cyan-400/50 dark:text-cyan-100",
  FRIO: "border-sky-500/50 bg-sky-500/15 text-sky-900 dark:border-sky-400/50 dark:text-sky-100",
};

export const MARCAS_CAMIONETA = [
  "Fiat",
  "Peugeot",
  "Citroën",
  "Renault",
  "Furgón",
  "Otros",
] as const;

export type MarcaCamioneta = (typeof MARCAS_CAMIONETA)[number];

export const MARCA_MODELO_CAMIONETA: Record<MarcaCamioneta, readonly string[]> =
  {
    Fiat: ["Fiorino Fire", "Fiorino Evo", "Otros"],
    Peugeot: ["Partner HDI", "Partner Nafta", "Partner Nafta-GNC", "Otros"],
    Citroën: ["Berlingo HDI", "Berlingo Nafta-GNC", "Otros"],
    Renault: ["Kangoo", "Otros"],
    Furgón: ["Furgón", "Otros"],
    Otros: ["Otros"],
  };

export type TipoPedido =
  | "ALTA"
  | "BAJA"
  | "CAMBIO_HORARIO"
  | "CAMBIO_RUTA"
  | "PEDIDO_ESPECIAL";

export type EstadoPedido = "PENDIENTE" | "EN_CURSO" | "RESUELTO";
export type OrigenPedido = "FORMULARIO" | "MANUAL" | "SISTEMA";

export type Cliente = {
  id: string;
  nombre: string;
  segmento: SegmentoCliente;
  contacto: string | null;
};

/** Defaults si aún no hay catálogo guardado en Ficha integral → Catálogos. */
export const TIPOS_TRANSFERENCIA_EMPRESA_DEFAULT = [
  "Honorarios",
  "Haberes",
  "Clasica",
] as const;

export const DIVISIONES_FACTURACION_DEFAULT = [
  "Frio",
  "Frio Low",
  "Seco",
  "Seco Low",
] as const;

/** @deprecated usar catálogo dinámico; se mantiene como alias del default. */
export const TIPOS_TRANSFERENCIA_EMPRESA = [
  ...TIPOS_TRANSFERENCIA_EMPRESA_DEFAULT,
];
export const DIVISIONES_FACTURACION = [...DIVISIONES_FACTURACION_DEFAULT];

export type Empresa = {
  id: string;
  nombre: string;
  cuit: string | null;
  email?: string | null;
  contacto: string | null;
  /** CBU o alias bancario (ficha / Excel; no se muestra en el listado). */
  cbuAlias?: string | null;
  /** División para facturación / valor hora. */
  divisionFacturacion?: string | null;
  /** Honorarios | Haberes | Clasica — se muestra en Pago (liquidaciones). */
  tipoTransferencia?: string | null;
  /** Legado; no se edita en ABM. */
  tipo?: TipoEmpresa;
  /** Si true, un mismo chofer puede tener varias camionetas activas de esta empresa. */
  permiteMultiCamioneta?: boolean;
  activo?: boolean;
  inhabilitada?: boolean;
  /** Módulos extra habilitados por el administrador. */
  verMantenimiento?: boolean;
  verTaller?: boolean;
  verLiquidacion?: boolean;
  /** Si false, SENASA no se muestra en las unidades de la empresa. */
  pideSenasa?: boolean;
  /** Chofer de Vettore manejado como empresa: se liquida sin nafta ni taller. */
  esVettore?: boolean;
  choferes?: Array<{ id: string; nombre: string; apellido?: string; dni: string; estado: string }>;
  unidades?: Array<{ id: string; patente: string; estado: string }>;
};

export type AsignacionFlota = {
  id: string;
  camionetaId: string;
  choferId: string;
  empresaId: string;
  periodoDesde: string;
  periodoHasta: string | null;
  chofer?: Chofer;
  empresa?: Empresa;
  camioneta?: Camioneta;
};

export type Chofer = {
  id: string;
  nombre: string;
  apellido?: string | null;
  empresaId?: string | null;
  empresa?: Empresa | null;
  dni: string;
  cuil: string | null;
  licencia: string | null;
  licenciaVencimiento: string | null;
  telefono: string | null;
  email: string | null;
  esDuenoFlota: boolean;
  /** Si false, el carnet de manipulación de alimentos no se pide ni se muestra. */
  pideManipulacion?: boolean;
  estado: EstadoChofer;
  asignaciones?: AsignacionFlota[];
};

export type TipoServicio = {
  id: string;
  nombre: string;
  activo: boolean;
  orden: number;
};

export type Camioneta = {
  id: string;
  patente: string;
  marca: string | null;
  modelo: string | null;
  anio: number | null;
  equipoFrio: string | null;
  capacidad: string | null;
  capacidadValor?: number | null;
  capacidadUnidad?: string | null;
  tipoTransporte: TipoTransporte | null;
  tipoServicioId: string | null;
  tipoServicio?: TipoServicio | null;
  /** Empresa propietaria (ownership). */
  empresaId?: string | null;
  empresa?: Empresa | null;
  datosTecnicos: string | null;
  /** @deprecated Usar pideSenasa + pideHomologacion. */
  pideSenasaHomologacion?: boolean;
  /** Si false, no se pide Homologación en esta unidad. */
  pideHomologacion?: boolean;
  km: number;
  kmActualizadoAt?: string | null;
  fechaUltimoAceite: string | null;
  fechaCambioCorrea: string | null;
  fechaCambioNeumaticos: string | null;
  fechaCambioBateria: string | null;
  /** Km al último cambio (desde RegistroMantenimiento / OT). */
  kmUltimoAceite?: number | null;
  kmCambioCorrea?: number | null;
  kmCambioNeumaticos?: number | null;
  kmCambioBateria?: number | null;
  seguroCompania: string | null;
  seguroVencimiento: string | null;
  vtbVencimiento: string | null;
  estado: EstadoCamioneta;
  /** Inicio del periodo en estado no operativo. */
  estadoDesde?: string | null;
  /** Fin del periodo en estado no operativo. */
  estadoHasta?: string | null;
  /** Si false, no se pide SENASA en esta unidad. */
  pideSenasa?: boolean;
  asignaciones?: AsignacionFlota[];
  /** Presente en respuestas de mantenimiento/update si el salto de km es alto. */
  alertaKmAnomalia?: boolean;
  mensaje?: string;
};

export type TallerProveedorTipo = {
  id: string;
  tallerId: string;
  tipo: TipoTaller;
};

export type TallerProveedor = {
  id: string;
  cuit: string;
  razonSocial: string;
  direccion: string | null;
  mail: string | null;
  celular: string | null;
  /** Si true, el celular se usa también como WhatsApp. */
  whatsapp?: boolean;
  aliasCbu: string | null;
  activo: boolean;
  createdAt?: string;
  updatedAt?: string;
  tipos: TallerProveedorTipo[];
};

export type OtComentario = {
  id: string;
  texto: string;
  createdAt: string;
  user?: {
    nombre: string | null;
    email: string;
    rol?: string;
  } | null;
};

export type DocumentoEntidad = {
  id: string;
  tipo: TipoDocumento;
  choferId: string | null;
  camionetaId: string | null;
  storagePath: string;
  mimeType: string;
  nombreOriginal: string | null;
  vencimiento: string | null;
  estadoValidacion: EstadoValidacionDoc;
  validadoPorId: string | null;
  motivoRechazo: string | null;
  createdAt: string;
  updatedAt?: string;
};

export type CategoriaDiagnostico = {
  id: string;
  nombre: string;
  padreId: string | null;
  nivel: number;
  activo: boolean;
  orden: number;
};

export function currentAsignacion(camioneta: Camioneta): AsignacionFlota | null {
  const list = currentAsignaciones(camioneta);
  return list[0] ?? null;
}

/** Solo asignaciones abiertas (nunca historial cerrado: evita filtros “fantasma”). */
export function currentAsignaciones(camioneta: Camioneta): AsignacionFlota[] {
  const list = camioneta.asignaciones ?? [];
  return list.filter((a) => !a.periodoHasta);
}

export function currentChoferAsignacion(chofer: Chofer): AsignacionFlota | null {
  const list = chofer.asignaciones ?? [];
  return list.find((a) => !a.periodoHasta) ?? null;
}

/** Nombre visible de la unidad (marca/modelo, equipo, etc.) — no patente. */
export function unidadTitulo(c: Camioneta): string {
  const marcaModelo = [c.marca, c.modelo].filter(Boolean).join(" ").trim();
  return (
    marcaModelo ||
    c.equipoFrio ||
    c.datosTecnicos ||
    c.tipoTransporte?.replace(/_/g, " ").toLowerCase() ||
    c.tipoServicio?.nombre ||
    "Unidad"
  );
}

/** Propietario = empresa dueña de la unidad (no la asignación abierta). */
export function unidadPropietario(c: Camioneta): string {
  return c.empresa?.nombre ?? "Sin propietario";
}

/** Id de la empresa dueña (ABM), no la de una asignación vieja. */
export function empresaPropietariaId(c: Camioneta): string | null {
  return c.empresaId ?? c.empresa?.id ?? null;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.\d+)?Z)?$/.exec(
    String(iso)
  );
  if (dateOnly) {
    return new Date(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3])
    ).toLocaleDateString("es-AR");
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("es-AR");
}

/** Valor para <input type="date"> sin corrimiento UTC. */
export function toInputDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (dateOnly) return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
