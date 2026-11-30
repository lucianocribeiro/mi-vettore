if (!process.env.VERCEL) {
  require("dotenv/config");
}
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { authRouter } = require("./routes/auth.js");
const { meRouter } = require("./routes/me.js");
const { clientesRouter } = require("./routes/clientes.js");
const { choferesRouter } = require("./routes/choferes.js");
const { empresasRouter } = require("./routes/empresas.js");
const { camionetasRouter } = require("./routes/camionetas.js");
const { usuariosRouter } = require("./routes/usuarios.js");
const { pedidosRouter } = require("./routes/pedidos.js");
const { talleresRouter } = require("./routes/talleres.js");
const { cambiosRouter } = require("./routes/cambios.js");
const { comunicacionesRouter } = require("./routes/comunicaciones.js");
const { avisosRouter } = require("./routes/avisos.js");
const { tiposServicioRouter } = require("./routes/tipos-servicio.js");
const { equiposFrioRouter } = require("./routes/equipos-frio.js");
const { inhabilitacionesRouter } = require("./routes/inhabilitaciones.js");
const { marcasCamionetaRouter } = require("./routes/marcas-camioneta.js");
const { sugerenciasRouter } = require("./routes/sugerencias.js");
const { alertasRouter } = require("./routes/alertas.js");
const { talleresProveedoresRouter } = require("./routes/talleres-proveedores.js");
const { documentosRouter } = require("./routes/documentos.js");
const { flotaImportRouter } = require("./routes/flota-import.js");
const { diagnosticoRouter } = require("./routes/diagnostico.js");
const { liquidacionesRouter } = require("./routes/liquidaciones.js");
const { cronRouter } = require("./routes/cron.js");
const { startComunicacionesScheduler } = require("./lib/comunicaciones-scheduler.js");
const { isSmtpConfigured } = require("./lib/mailer.js");
const { getUploadsRoot } = require("./lib/uploads.js");

const app = express();
const PORT = Number(process.env.PORT) || 4000;

const defaultOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5174",
  "http://127.0.0.1:5174",
];
const corsOrigins = (process.env.CORS_ORIGINS || defaultOrigins.join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: corsOrigins,
    credentials: true,
  })
);
app.use(express.json({ limit: "8mb" }));
app.use("/uploads", express.static(getUploadsRoot()));

app.get("/api/health", (_req: any, res: any) => {
  res.json({
    ok: true,
    service: "mi-vettore-backend",
    smtp: isSmtpConfigured() ? "configured" : "simulated",
    env: process.env.NODE_ENV || "development",
  });
});

app.use("/api/auth", authRouter);
app.use("/api/me", meRouter);
app.use("/api/clientes", clientesRouter);
app.use("/api/choferes", choferesRouter);
app.use("/api/empresas", empresasRouter);
app.use("/api/flota", flotaImportRouter);
app.use("/api/camionetas", camionetasRouter);
app.use("/api/usuarios", usuariosRouter);
app.use("/api/pedidos", pedidosRouter);
app.use("/api/talleres", talleresRouter);
app.use("/api/talleres-proveedores", talleresProveedoresRouter);
app.use("/api/documentos", documentosRouter);
app.use("/api/diagnostico", diagnosticoRouter);
app.use("/api/cambios", cambiosRouter);
app.use("/api/comunicaciones", comunicacionesRouter);
app.use("/api/avisos", avisosRouter);
app.use("/api/tipos-servicio", tiposServicioRouter);
app.use("/api/equipos-frio", equiposFrioRouter);
app.use("/api/inhabilitaciones", inhabilitacionesRouter);
app.use("/api/marcas-camioneta", marcasCamionetaRouter);
app.use("/api/sugerencias", sugerenciasRouter);
app.use("/api/alertas", alertasRouter);
app.use("/api/liquidaciones", liquidacionesRouter);
app.use("/api/cron", cronRouter);

/** Producción single-host: servir el build de Vite desde ../frontend/dist */
const serveFrontend = process.env.SERVE_FRONTEND === "true";
const frontendDist = path.resolve(process.cwd(), "../frontend/dist");
if (serveFrontend && fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get("*", (req: any, res: any, next: any) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/uploads")) {
      next();
      return;
    }
    res.sendFile(path.join(frontendDist, "index.html"));
  });
  console.log(`[static] sirviendo frontend desde ${frontendDist}`);
}

module.exports = app;

const isVercel = !!process.env.VERCEL;
if (!isVercel) {
  app.listen(PORT, () => {
    console.log(`Mi Vettore API escuchando en http://localhost:${PORT}`);
    console.log(
      `Email: ${isSmtpConfigured() ? "SMTP activo" : "modo simulado (sin SMTP_*)"}`
    );
    console.log(`CORS: ${corsOrigins.join(", ")}`);
    startComunicacionesScheduler();
  });
}
