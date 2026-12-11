import { Navigate, Route, Routes } from "react-router-dom";
import type { ReactNode } from "react";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { ProtectedRoute } from "./auth/ProtectedRoute";
import { AppLayout } from "./components/AppLayout";
import { AppLogo } from "./components/AppLogo";
import { homePathForUser } from "./lib/homePath";
import { LoginPage } from "./pages/LoginPage";
import { CambiarPasswordPage } from "./pages/CambiarPasswordPage";
import { M4AlertasPage } from "./pages/m4/M4AlertasPage";
import { M5FichaPage } from "./pages/m5/M5FichaPage";
import { M3ComunicacionesPage } from "./pages/m3/M3ComunicacionesPage";
import { M6MantenimientoPage } from "./pages/m6/M6MantenimientoPage";
import { M6KmRegistroPage } from "./pages/m6/M6KmRegistroPage";
import { M7TalleresPage } from "./pages/m7/M7TalleresPage";
import { HistorialTalleresPage } from "./pages/m7/HistorialTalleresPage";
import { InhabilitacionesPage } from "./pages/inhabilitaciones/InhabilitacionesPage";
import { TallerExternoPage } from "./pages/m7/TallerExternoPage";
import { DocumentacionPage } from "./pages/documentacion/DocumentacionPage";
import { LiquidacionesPage } from "./pages/liquidaciones/LiquidacionesPage";
import { MisLiquidacionesPage } from "./pages/liquidaciones/MisLiquidacionesPage";
import { SugerenciasPage } from "./pages/SugerenciasPage";
import { isInternalOps } from "./types";

function RootEntry() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--vl-page)] text-sm text-[var(--vl-text-muted)]">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--vl-sidebar)]">
          <AppLogo size={30} />
        </div>
        Cargando…
      </div>
    );
  }

  // Entrar al link raíz siempre manda al login si no hay sesión.
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.debeCambiarPassword) {
    return <Navigate to="/cambiar-password" replace />;
  }

  return <Navigate to={homePathForUser(user)} replace />;
}

/** Rol SUGERENCIAS solo puede estar en /sugerencias. */
function SugerenciasOnlyGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.rol === "SUGERENCIAS") {
    return <Navigate to="/sugerencias" replace />;
  }
  return <>{children}</>;
}

/** Agenda / alertas / ficha ABM / historial ops: solo roles internos Vettore. */
function VettoreOpsGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!isInternalOps(user?.rol)) {
    return <Navigate to={user ? homePathForUser(user) : "/login"} replace />;
  }
  return <>{children}</>;
}

/** Empresa/chofer: respeta tildes de módulos de la empresa. */
function ModuloEmpresaGate({
  modulo,
  children,
}: {
  modulo: "taller" | "mantenimiento";
  children: ReactNode;
}) {
  const { user } = useAuth();
  if (isInternalOps(user?.rol) || user?.rol === "SUGERENCIAS") {
    return <>{children}</>;
  }
  const ok =
    modulo === "taller"
      ? user?.verTaller === true
      : user?.verMantenimiento === true;
  if (!ok) {
    return <Navigate to={user ? homePathForUser(user) : "/login"} replace />;
  }
  return <>{children}</>;
}

/** Portal empresa: solo el usuario EMPRESA con "Liquidación" habilitado en el ABM. */
function MisLiquidacionesGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (user?.rol !== "EMPRESA" || user?.verLiquidacion !== true) {
    return <Navigate to={user ? homePathForUser(user) : "/login"} replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<RootEntry />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/cambiar-password" element={<CambiarPasswordPage />} />
          <Route element={<AppLayout />}>
            <Route path="/m1" element={<Navigate to="/" replace />} />
            <Route path="/m2" element={<Navigate to="/" replace />} />
            <Route
              path="/m3"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <M3ComunicacionesPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m4"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <M4AlertasPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m5"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <M5FichaPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m5/usuarios"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <M5FichaPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m5/catalogos"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <LiquidacionesPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m6"
              element={
                <SugerenciasOnlyGate>
                  <ModuloEmpresaGate modulo="mantenimiento">
                    <M6MantenimientoPage />
                  </ModuloEmpresaGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m6/km"
              element={
                <SugerenciasOnlyGate>
                  <ModuloEmpresaGate modulo="mantenimiento">
                    <M6KmRegistroPage />
                  </ModuloEmpresaGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/documentacion"
              element={
                <SugerenciasOnlyGate>
                  <DocumentacionPage />
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m7"
              element={
                <SugerenciasOnlyGate>
                  <ModuloEmpresaGate modulo="taller">
                    <M7TalleresPage />
                  </ModuloEmpresaGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/m7/externos"
              element={
                <SugerenciasOnlyGate>
                  <ModuloEmpresaGate modulo="taller">
                    <TallerExternoPage />
                  </ModuloEmpresaGate>
                </SugerenciasOnlyGate>
              }
            />
            {/* Viejo link: ahora es un submódulo de Talleres. */}
            <Route path="/historial-talleres" element={<Navigate to="/m7/historial" replace />} />
            <Route
              path="/m7/historial"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <HistorialTalleresPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/inhabilitaciones"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <InhabilitacionesPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/liquidaciones"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <LiquidacionesPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/liquidaciones/catalogos"
              element={<Navigate to="/m5/catalogos" replace />}
            />
            <Route
              path="/liquidaciones/:etapa"
              element={
                <SugerenciasOnlyGate>
                  <VettoreOpsGate>
                    <LiquidacionesPage />
                  </VettoreOpsGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route
              path="/mis-liquidaciones"
              element={
                <SugerenciasOnlyGate>
                  <MisLiquidacionesGate>
                    <MisLiquidacionesPage />
                  </MisLiquidacionesGate>
                </SugerenciasOnlyGate>
              }
            />
            <Route path="/sugerencias" element={<SugerenciasPage />} />
          </Route>
        </Route>
        {/* Cualquier otra URL sin sesión → login */}
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </AuthProvider>
  );
}
