-- =====================================================================
-- Borrar la importación del historial de talleres hecha HOY (11/12/2026)
-- para corregir el archivo y volver a importar.
--
-- Qué se considera "importado hoy": OT creadas hoy (desde 11/12 00:00 Argentina)
-- por el importador del historial: solicitud ADMINISTRATIVO, cerrada al cargarse
-- (paso 4, sin presupuesto, sin el motivo "Taller externo" que usa el alta de OTE
-- de la app) y con fecha de cierre anterior a la carga.
-- No toca OT cargadas por el circuito normal ni OTE cargadas desde la app.
--
-- Orden: PASO 1 (vista previa, no borra) → PASO 2 (respaldo + borrado) → PASO 3.
-- =====================================================================


-- =====================  PASO 1 · VISTA PREVIA  ========================
WITH imp AS (
  SELECT o.id, o."numeroOT", o."fechaSiniestro", o.externo, s."createdById"
  FROM "OrdenTrabajo" o
  JOIN "SolicitudTaller" s ON s.id = o."solicitudTallerId"
  WHERE o."createdAt" >= TIMESTAMP '2026-12-11 03:00'
    AND s.solicitante = 'ADMINISTRATIVO'
    AND o."currentStep" = 4
    AND o."sinPresupuesto" = true
    AND o."sinPresupuestoMotivo" IS NULL
    AND o."cerradaAt" < o."createdAt"
)
SELECT u.nombre AS importo,
       count(*) AS ot_importadas,
       count(*) FILTER (WHERE imp."numeroOT" NOT LIKE 'OT%') AS sin_prefijo_ot,
       count(*) FILTER (WHERE imp.externo) AS ote,
       min(imp."fechaSiniestro")::date AS fecha_desde,
       max(imp."fechaSiniestro")::date AS fecha_hasta,
       (SELECT count(*) FROM "OrdenTrabajo") AS ot_totales_hoy
FROM imp
LEFT JOIN "Usuario" u ON u.id = imp."createdById"
GROUP BY u.nombre;


-- ==============  PASO 2 · RESPALDO + BORRADO (todo junto)  ============
BEGIN;

CREATE SCHEMA IF NOT EXISTS respaldo;

CREATE TABLE respaldo.r20261211b_ot_borrar AS
SELECT o.id, o."solicitudTallerId"
FROM "OrdenTrabajo" o
JOIN "SolicitudTaller" s ON s.id = o."solicitudTallerId"
WHERE o."createdAt" >= TIMESTAMP '2026-12-11 03:00'
  AND s.solicitante = 'ADMINISTRATIVO'
  AND o."currentStep" = 4
  AND o."sinPresupuesto" = true
  AND o."sinPresupuestoMotivo" IS NULL
  AND o."cerradaAt" < o."createdAt";

CREATE TABLE respaldo.r20261211b_ordentrabajo    AS SELECT * FROM "OrdenTrabajo"    WHERE id IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_solicitudtaller AS SELECT * FROM "SolicitudTaller" WHERE id IN (SELECT "solicitudTallerId" FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_otitem          AS SELECT * FROM "OtItem"          WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_otdiagnostico   AS SELECT * FROM "OrdenTrabajoDiagnostico" WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_registromant    AS SELECT * FROM "RegistroMantenimiento" WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_tallermovimiento AS SELECT * FROM "TallerMovimiento" WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_avisointerno    AS SELECT * FROM "AvisoInterno"    WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
CREATE TABLE respaldo.r20261211b_liquidaciondoc  AS SELECT * FROM "LiquidacionDoc"  WHERE path LIKE 'adel/%' AND data->>'origenOtId' IN (SELECT id FROM respaldo.r20261211b_ot_borrar);

DELETE FROM "LiquidacionDoc"        WHERE path LIKE 'adel/%' AND data->>'origenOtId' IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
DELETE FROM "RegistroMantenimiento" WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
DELETE FROM "AvisoInterno"          WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
DELETE FROM "TallerMovimiento"      WHERE "otId" IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
UPDATE "OrdenTrabajo" SET "presupuestoElegidoId" = NULL WHERE id IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
DELETE FROM "OrdenTrabajo"          WHERE id IN (SELECT id FROM respaldo.r20261211b_ot_borrar);
DELETE FROM "SolicitudTaller"       WHERE id IN (SELECT "solicitudTallerId" FROM respaldo.r20261211b_ot_borrar);

COMMIT;


-- =====================  PASO 3 · VERIFICACIÓN  ========================
SELECT
  (SELECT count(*) FROM respaldo.r20261211b_ot_borrar)                               AS ot_borradas,
  (SELECT count(*) FROM "OrdenTrabajo" WHERE id IN (SELECT id FROM respaldo.r20261211b_ot_borrar)) AS ot_borradas_restantes,
  (SELECT count(*) FROM "OrdenTrabajo")                                              AS ot_que_quedan;
-- Tiene que dar: ot_borradas = lo que mostró el PASO 1, ot_borradas_restantes = 0.


-- ===========================  DESHACER  ===============================
-- BEGIN;
-- INSERT INTO "SolicitudTaller"         SELECT * FROM respaldo.r20261211b_solicitudtaller;
-- INSERT INTO "OrdenTrabajo"            SELECT * FROM respaldo.r20261211b_ordentrabajo;
-- INSERT INTO "OtItem"                  SELECT * FROM respaldo.r20261211b_otitem;
-- INSERT INTO "OrdenTrabajoDiagnostico" SELECT * FROM respaldo.r20261211b_otdiagnostico;
-- INSERT INTO "RegistroMantenimiento"   SELECT * FROM respaldo.r20261211b_registromant;
-- INSERT INTO "TallerMovimiento"        SELECT * FROM respaldo.r20261211b_tallermovimiento;
-- INSERT INTO "AvisoInterno"            SELECT * FROM respaldo.r20261211b_avisointerno;
-- INSERT INTO "LiquidacionDoc"          SELECT * FROM respaldo.r20261211b_liquidaciondoc;
-- COMMIT;
