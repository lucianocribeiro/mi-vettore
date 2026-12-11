import { useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { ROLE_LABELS, type Role } from "../types";
import { ThemeToggle } from "./ThemeToggle";
import {
  AlertCircle,
  AlertTriangle,
  CreditCard,
  FileText,
  Folder,
  MessageSquare,
  Search,
  Wrench,
  X,
} from "./icons";

type NavChild = {
  to: string;
  label: string;
  roles?: Role[];
  dotClass?: string;
};

type NavItem = {
  to: string;
  label: string;
  sub: string;
  icon: typeof FileText;
  roles?: Role[];
  children?: NavChild[];
};

const NAV: NavItem[] = [
  {
    to: "/m5",
    label: "Ficha integral (ABM)",
    sub: "Flota",
    icon: CreditCard,
    // Solo ops internas Vettore — empresa/chofer usan Documentación.
    roles: [
      "ADMINISTRADOR",
      "OPERACIONES",
    ],
    children: [
      { to: "/m5", label: "Flota" },
      {
        to: "/m5/usuarios",
        label: "Usuarios especiales",
        roles: ["ADMINISTRADOR", "OPERACIONES"],
      },
      {
        to: "/m5/catalogos",
        label: "Catálogos",
        roles: ["ADMINISTRADOR", "OPERACIONES"],
      },
    ],
  },
  {
    to: "/inhabilitaciones",
    label: "Inhabilitaciones",
    sub: "Seguimiento",
    icon: AlertTriangle,
    roles: ["ADMINISTRADOR", "OPERACIONES"],
  },
  {
    to: "/documentacion",
    label: "Documentación",
    sub: "Unidades y choferes",
    icon: Folder,
    roles: [
      "CHOFER",
      "ADMINISTRADOR",
      "OPERACIONES",
      "EMPRESA",
    ],
  },
  {
    to: "/m7",
    label: "Talleres y OT",
    sub: "Circuito + proveedores",
    icon: Wrench,
    roles: [
      "CHOFER",
      "ADMINISTRADOR",
      "OPERACIONES",
      "EMPRESA",
    ],
    children: [
      { to: "/m7", label: "Taller interno", dotClass: "bg-sky-400" },
      {
        to: "/m7/externos",
        label: "Taller externo",
        dotClass: "bg-violet-400",
      },
      {
        to: "/m7/historial",
        label: "Historial de talleres",
        roles: ["ADMINISTRADOR", "OPERACIONES"],
      },
    ],
  },
  {
    to: "/m6",
    label: "Mantenimiento",
    sub: "Km / historial",
    icon: Wrench,
    roles: [
      "CHOFER",
      "ADMINISTRADOR",
      "OPERACIONES",
      "EMPRESA",
    ],
    children: [
      { to: "/m6", label: "Panel unidades" },
      { to: "/m6/km", label: "Registro km" },
    ],
  },
  {
    to: "/mis-liquidaciones",
    label: "Mis liquidaciones",
    sub: "Liquidaciones cerradas",
    icon: CreditCard,
    roles: ["EMPRESA"],
  },
  {
    to: "/sugerencias",
    label: "Sugerencias",
    sub: "Ver feedback",
    icon: MessageSquare,
    roles: ["SUGERENCIAS"],
  },
  {
    to: "/m3",
    label: "Comunicaciones",
    sub: "Portal + agenda ops",
    icon: MessageSquare,
    roles: [
      "ADMINISTRADOR",
      "OPERACIONES",
    ],
  },
  {
    to: "/m4",
    label: "Alertas de vencimiento",
    sub: "M4",
    icon: AlertCircle,
    roles: [
      "ADMINISTRADOR",
      "OPERACIONES",
    ],
  },
  {
    to: "/liquidaciones",
    label: "Liquidaciones",
    sub: "Etapas",
    icon: CreditCard,
    roles: ["ADMINISTRADOR", "OPERACIONES"],
    children: [
      { to: "/liquidaciones/prestamos", label: "Descuentos" },
      { to: "/liquidaciones/nafta", label: "Nafta" },
      { to: "/liquidaciones/facturacion", label: "Facturación" },
      { to: "/liquidaciones/liquidacion", label: "Liquidación" },
      { to: "/liquidaciones/pago", label: "Pago" },
      { to: "/liquidaciones/panel", label: "Panel de control" },
      { to: "/liquidaciones/valores-hora", label: "Valores hora" },
    ],
  },
];

type Props = {
  open: boolean;
  onClose: () => void;
};

function childVisible(child: NavChild, rol?: Role | null) {
  if (!child.roles) return true;
  return !!rol && child.roles.includes(rol);
}

export function Sidebar({ open, onClose }: Props) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [q, setQ] = useState("");
  const isDev = import.meta.env.DEV;
  const rol = user?.rol;
  const esAccesoEmpresa = user?.rol === "EMPRESA" || !!user?.esDuenoFlota;
  const esChofer = user?.rol === "CHOFER" && !user?.esDuenoFlota;
  const perfilExterno = rol === "EMPRESA" || rol === "CHOFER";
  const items = NAV.filter((n) => {
    if (n.roles && !(rol && n.roles.includes(rol))) return false;
    // Empresa/chofer: solo ven los módulos que el admin habilitó en el ABM de la empresa.
    if (perfilExterno) {
      if (n.to === "/m6" && user?.verMantenimiento !== true) return false;
      if (n.to === "/m7" && user?.verTaller !== true) return false;
      if (n.to === "/mis-liquidaciones" && user?.verLiquidacion !== true) return false;
    }
    return true;
  }).map((n) => {
    if (!perfilExterno) return n;
    if (n.to === "/m7") {
      return {
        ...n,
        label: "Talleres",
        sub: esAccesoEmpresa ? "OT de mi flota" : "Mis solicitudes",
      };
    }
    if (n.to === "/m6") {
      return {
        ...n,
        sub: esAccesoEmpresa ? "Km de mi flota" : "Mi unidad",
      };
    }
    if (n.to === "/documentacion") {
      return {
        ...n,
        sub: esAccesoEmpresa ? "Mis unidades y choferes" : "Mi ficha",
      };
    }
    return n;
  });

  const grupoAbierto = (to: string) =>
    location.pathname === to || location.pathname.startsWith(`${to}/`);

  useEffect(() => {
    if (location.pathname === "/documentacion") {
      setQ(searchParams.get("q") ?? "");
    }
  }, [location.pathname, searchParams]);

  return (
    <aside
      className={[
        "vl-sidebar flex w-[min(18rem,88vw)] max-w-xs shrink-0 flex-col border-[var(--vl-sidebar-border)] bg-[var(--vl-sidebar)]",
        "fixed inset-y-0 left-0 z-50 border-r transition-transform duration-200 ease-out",
        "md:static md:z-auto md:w-60 md:max-w-none md:translate-x-0 md:transition-none",
        open ? "translate-x-0" : "-translate-x-full md:translate-x-0",
      ].join(" ")}
    >
      <div className="flex items-center gap-2.5 px-4 py-4 safe-top">
        <img
          src="/vettore-logo.png"
          alt="Vettore Logística"
          className="h-10 w-auto shrink-0 select-none"
          draggable={false}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <div className="truncate text-sm font-bold leading-tight text-[#e8edf5]">
              Mi Vettore
            </div>
            {esAccesoEmpresa && (
              <span className="shrink-0 rounded bg-[#1e4080] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white">
                Empresa
              </span>
            )}
            {esChofer && (
              <span className="shrink-0 rounded bg-slate-600 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white">
                Chofer
              </span>
            )}
          </div>
          <div className="truncate text-[10px] leading-tight text-[var(--vl-brand-sub)]">
            {user?.empresaNombre
              ? user.empresaNombre
              : esAccesoEmpresa
                ? "Empresa de transporte"
                : esChofer
                  ? user?.nombre
                    ? `Chofer · ${user.nombre}`
                    : "Perfil chofer"
                  : null}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#8aabc8] hover:bg-[#172d4a] md:hidden"
          aria-label="Cerrar menú"
        >
          <X size={20} />
        </button>
      </div>

      <div className="px-3 pb-2">
        {rol !== "SUGERENCIAS" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const next = q.trim();
              navigate(
                next
                  ? `/documentacion?q=${encodeURIComponent(next)}`
                  : "/documentacion"
              );
              onClose();
            }}
          >
            <label className="flex items-center gap-2 rounded-lg border border-[var(--vl-sidebar-border)] bg-[var(--vl-sidebar-search)] px-2.5 py-1.5 text-xs text-[var(--vl-nav-muted)] focus-within:border-[#6b9ed4]">
              <Search size={14} className="shrink-0" />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar patente, DNI..."
                className="min-h-9 w-full bg-transparent text-xs text-[#e8edf5] outline-none placeholder:text-[var(--vl-nav-muted)]"
              />
            </label>
          </form>
        )}
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
        {items.map((n) => {
          const Icon = n.icon;
          const children = (n.children ?? []).filter((c) =>
            childVisible(c, rol)
          );
          const hasSubmenu = children.length > 1;
          const groupActive = hasSubmenu
            ? grupoAbierto(n.to)
            : location.pathname === n.to;

          if (hasSubmenu) {
            return (
              <div key={n.to} className="space-y-0.5">
                <NavLink
                  to={n.to}
                  end
                  onClick={onClose}
                  className={() =>
                    [
                      "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-sm transition",
                      groupActive
                        ? "bg-[var(--vl-nav-active)] text-white"
                        : "text-[var(--vl-nav)] hover:bg-[var(--vl-sidebar-search)] hover:text-[#c8ddf0]",
                    ].join(" ")
                  }
                >
                  <Icon
                    size={16}
                    className={
                      groupActive ? "text-white" : "text-[var(--vl-nav-muted)]"
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">{n.label}</span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold ${
                      groupActive ? "text-[#6b9ed4]" : "text-[#3d5a78]"
                    }`}
                  >
                    {n.sub}
                  </span>
                </NavLink>
                {groupActive && (
                  <div className="ml-3 space-y-0.5 border-l border-[var(--vl-sidebar-border)] pl-2">
                    {children.map((c) => (
                      <NavLink
                        key={c.to}
                        to={c.to}
                        end={c.to === n.to}
                        onClick={onClose}
                        className={({ isActive }) =>
                          [
                            "flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition",
                            isActive
                              ? "bg-[var(--vl-sidebar-search)] font-semibold text-white"
                              : "text-[var(--vl-nav-muted)] hover:bg-[var(--vl-sidebar-search)] hover:text-[#c8ddf0]",
                          ].join(" ")
                        }
                      >
                        {c.dotClass && (
                          <span className={`h-2 w-2 shrink-0 rounded-full ${c.dotClass}`} />
                        )}
                        {c.label}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          return (
            <NavLink
              key={n.to}
              to={n.to}
              onClick={onClose}
              className={({ isActive }) =>
                [
                  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-sm transition",
                  isActive
                    ? "bg-[var(--vl-nav-active)] text-white"
                    : "text-[var(--vl-nav)] hover:bg-[var(--vl-sidebar-search)] hover:text-[#c8ddf0]",
                ].join(" ")
              }
            >
              {({ isActive }) => (
                <>
                  <Icon
                    size={16}
                    className={
                      isActive ? "text-white" : "text-[var(--vl-nav-muted)]"
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">{n.label}</span>
                  <span
                    className={`shrink-0 text-[10px] font-semibold ${
                      isActive ? "text-[#6b9ed4]" : "text-[#3d5a78]"
                    }`}
                  >
                    {n.sub}
                  </span>
                </>
              )}
            </NavLink>
          );
        })}
      </nav>

      <div className="border-t border-[var(--vl-sidebar-border)] px-4 py-3 safe-bottom">
        <div className="text-xs text-[#a8c4dc]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="min-w-0 truncate font-medium text-[#e8edf5]">
              {user?.nombre || (user ? ROLE_LABELS[user.rol] : "—")}
            </span>
            {esAccesoEmpresa && (
              <span className="shrink-0 rounded bg-[#1e4080] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                Empresa transp.
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--vl-role-label)]">
            {user?.empresaNombre
              ? user.empresaNombre
              : user
                ? ROLE_LABELS[user.rol]
                : ""}
            {esAccesoEmpresa ? " · empresa de transporte" : ""}
          </div>
        </div>

        {isDev && (
          <p className="mt-2 text-[10px] leading-snug text-[#3d5a78]">
            Demo: el rol lo define el login. Usá otro usuario para cambiar
            permisos.
          </p>
        )}

        <button
          type="button"
          onClick={() => {
            onClose();
            logout();
          }}
          className="mt-3 min-h-11 w-full rounded-md border border-[var(--vl-sidebar-border)] px-2 py-2 text-xs text-[var(--vl-nav)] hover:bg-[var(--vl-sidebar-search)] hover:text-white"
        >
          Cerrar sesión
        </button>
        <div className="mt-2">
          <ThemeToggle variant="sidebar" />
        </div>
      </div>
    </aside>
  );
}
