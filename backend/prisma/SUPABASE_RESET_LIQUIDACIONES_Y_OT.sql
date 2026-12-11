-- =====================================================================
-- Reset para pruebas reales de liquidación (pedido de Santiago, 11/12/2026)
--   1) Liquidaciones: se borra TODA la información (lo cargado en la app y el
--      histórico del Excel). Se conserva la configuración: valores hora,
--      conceptos de descuento, catálogos, divisiones, empresas/patentes base
--      y los adelantos "Taller" de las OT que quedan vigentes.
--   2) Talleres: se borran las OT con fecha de reparación hasta el 15/11/2026
--      inclusive (quedan las del 16/11 en adelante), con todo lo que cuelga de
--      ellas (ítems, presupuestos, facturas, comentarios, auditoría, avisos,
--      cuenta corriente del taller y la solicitud). También las solicitudes sin
--      OT cargadas hasta el 15/11.
--   No se toca: ABM (empresas, choferes, unidades, talleres proveedores),
--   documentación, mantenimiento/km, inhabilitaciones, usuarios.
--
-- Correr en Supabase → SQL Editor, HOY A ÚLTIMA HORA, en este orden:
--   PASO 1 (vista previa): no borra nada. Revisar los números.
--   PASO 2 (respaldo + borrado): todo junto, en una transacción.
--   PASO 3 (verificación).
-- Para deshacer: ver "DESHACER" al final (usa el respaldo del esquema "respaldo").
-- =====================================================================


-- =====================  PASO 1 · VISTA PREVIA  ========================
-- (solo lectura: correr esto primero y mirar los números)
WITH ot_fecha AS (
  SELECT ot.id,
         COALESCE(ot."fechaSiniestro",
                  (SELECT max(i.fecha) FROM "OtItem" i WHERE i."otId" = ot.id),
                  ot."cerradaAt", ot."createdAt")::date AS fecha
  FROM "OrdenTrabajo" ot
)
SELECT 'OT a borrar (reparación hasta 15/11)' AS que, count(*) AS cantidad FROM ot_fecha WHERE fecha <= DATE '2026-11-15'
UNION ALL SELECT 'OT que quedan (16/11 en adelante)', count(*) FROM ot_fecha WHERE fecha > DATE '2026-11-15'
UNION ALL SELECT 'Solicitudes sin OT hasta 15/11', count(*) FROM "SolicitudTaller" s
  WHERE NOT EXISTS (SELECT 1 FROM "OrdenTrabajo" o WHERE o."solicitudTallerId" = s.id) AND s."createdAt"::date <= DATE '2026-11-15'
UNION ALL SELECT 'Liquidaciones · documentos a borrar', count(*) FROM "LiquidacionDoc" d
  WHERE d.path NOT IN ('cfg/valores','cfg/tipos','cfg/catalogos','cfg/divisiones','cfg/seed')
    AND d.path NOT LIKE 'backup/%'
    AND NOT COALESCE(d.path LIKE 'adel/%' AND d.data->>'origenOtId' IN (SELECT id FROM ot_fecha WHERE fecha > DATE '2026-11-15'), false)
UNION ALL SELECT 'Liquidaciones · adelantos Taller que quedan (OT vigentes)', count(*) FROM "LiquidacionDoc" d
  WHERE d.path LIKE 'adel/%' AND d.data->>'origenOtId' IN (SELECT id FROM ot_fecha WHERE fecha > DATE '2026-11-15');


-- ==============  PASO 2 · RESPALDO + BORRADO (todo junto)  ============
BEGIN;

-- Respaldo en un esquema aparte (no queda expuesto en la API de Supabase).
CREATE SCHEMA IF NOT EXISTS respaldo;
DROP TABLE IF EXISTS respaldo.r20261211_ot_borrar, respaldo.r20261211_liquidaciondoc,
  respaldo.r20261211_ordentrabajo, respaldo.r20261211_solicitudtaller, respaldo.r20261211_otitem,
  respaldo.r20261211_presupuestoot, respaldo.r20261211_otfactura, respaldo.r20261211_otcomentario,
  respaldo.r20261211_otauditoria, respaldo.r20261211_otdiagnostico, respaldo.r20261211_avisointerno,
  respaldo.r20261211_tallermovimiento;

-- OT a borrar: fecha de reparación (la del filtro y del Excel) hasta el 15/11 inclusive.
CREATE TABLE respaldo.r20261211_ot_borrar AS
SELECT ot.id, ot."solicitudTallerId"
FROM "OrdenTrabajo" ot
WHERE COALESCE(ot."fechaSiniestro",
               (SELECT max(i.fecha) FROM "OtItem" i WHERE i."otId" = ot.id),
               ot."cerradaAt", ot."createdAt")::date <= DATE '2026-11-15';

CREATE TABLE respaldo.r20261211_liquidaciondoc  AS SELECT * FROM "LiquidacionDoc";
CREATE TABLE respaldo.r20261211_ordentrabajo    AS SELECT * FROM "OrdenTrabajo"   WHERE id IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_solicitudtaller AS SELECT * FROM "SolicitudTaller" s
  WHERE s.id IN (SELECT "solicitudTallerId" FROM respaldo.r20261211_ot_borrar)
     OR (NOT EXISTS (SELECT 1 FROM "OrdenTrabajo" o WHERE o."solicitudTallerId" = s.id) AND s."createdAt"::date <= DATE '2026-11-15');
CREATE TABLE respaldo.r20261211_otitem          AS SELECT * FROM "OtItem"          WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_presupuestoot   AS SELECT * FROM "PresupuestoOt"   WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_otfactura       AS SELECT * FROM "OtFactura"       WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_otcomentario    AS SELECT * FROM "OtComentario"    WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_otauditoria     AS SELECT * FROM "OtAuditoria"     WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_otdiagnostico   AS SELECT * FROM "OrdenTrabajoDiagnostico" WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_avisointerno    AS SELECT * FROM "AvisoInterno"    WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
CREATE TABLE respaldo.r20261211_tallermovimiento AS SELECT * FROM "TallerMovimiento" WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);

-- ---- 1) Liquidaciones ------------------------------------------------
-- Todo lo cargado (adelantos, descuentos, facturación, nafta, liquidaciones y pagos),
-- salvo configuración, respaldos y los adelantos Taller de OT que quedan vigentes.
DELETE FROM "LiquidacionDoc" d
WHERE d.path NOT IN ('cfg/valores','cfg/tipos','cfg/catalogos','cfg/divisiones','cfg/seed')
  AND d.path NOT LIKE 'backup/%'
  AND NOT COALESCE(d.path LIKE 'adel/%'
           AND d.data->>'origenOtId' IN (SELECT id FROM "OrdenTrabajo")
           AND d.data->>'origenOtId' NOT IN (SELECT id FROM respaldo.r20261211_ot_borrar), false);

-- Histórico del Excel (datos base): se vacía la información y se conservan
-- empresas, patentes, valores hora y el primer período pendiente.
UPDATE "LiquidacionDoc"
SET data = data || '{"fact":{},"nafta":{},"naftaKeys":[],"adelantos":[],"talleres":[],"prestamos":[],"cuotas":{},"pagos":{}}'::jsonb,
    "updatedAt" = now()
WHERE path = 'cfg/seed';

-- ---- 2) Talleres: OT hasta el 15/11 -----------------------------------
DELETE FROM "AvisoInterno"     WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
DELETE FROM "TallerMovimiento" WHERE "otId" IN (SELECT id FROM respaldo.r20261211_ot_borrar);
UPDATE "OrdenTrabajo" SET "presupuestoElegidoId" = NULL WHERE id IN (SELECT id FROM respaldo.r20261211_ot_borrar);
-- Ítems, presupuestos, facturas, comentarios, auditoría y diagnósticos se borran en cascada.
DELETE FROM "OrdenTrabajo"     WHERE id IN (SELECT id FROM respaldo.r20261211_ot_borrar);
DELETE FROM "SolicitudTaller"  WHERE id IN (SELECT id FROM respaldo.r20261211_solicitudtaller);

COMMIT;


-- =====================  PASO 3 · VERIFICACIÓN  ========================
-- Todo tiene que dar 0 / true.
SELECT
  (SELECT count(*) FROM "OrdenTrabajo" ot
     WHERE COALESCE(ot."fechaSiniestro",
                    (SELECT max(i.fecha) FROM "OtItem" i WHERE i."otId" = ot.id),
                    ot."cerradaAt", ot."createdAt")::date <= DATE '2026-11-15') AS ot_viejas_restantes,
  (SELECT count(*) FROM "LiquidacionDoc" WHERE path LIKE 'liq/%' OR path LIKE 'fact/%'
     OR path LIKE 'nafta/%' OR path LIKE 'nmeta/%' OR path LIKE 'prest/%')        AS docs_liquidacion_restantes,
  (SELECT count(*) FROM "LiquidacionDoc" WHERE path LIKE 'adel/%'
     AND (data->>'origenOtId' IS NULL OR data->>'origenOtId' NOT IN (SELECT id FROM "OrdenTrabajo"))) AS adelantos_no_taller_restantes,
  (SELECT jsonb_array_length(data->'adelantos') = 0 AND jsonb_array_length(data->'prestamos') = 0
     FROM "LiquidacionDoc" WHERE path = 'cfg/seed')                                AS historico_vacio,
  (SELECT count(*) FROM "OrdenTrabajo")                                            AS ot_que_quedan;


-- ===========================  DESHACER  ===============================
-- Solo si hace falta volver atrás (restaura lo borrado desde el respaldo):
-- BEGIN;
-- DELETE FROM "LiquidacionDoc";
-- INSERT INTO "LiquidacionDoc" SELECT * FROM respaldo.r20261211_liquidaciondoc;
-- INSERT INTO "SolicitudTaller"  SELECT * FROM respaldo.r20261211_solicitudtaller;
-- CREATE TEMP TABLE ot_r AS SELECT * FROM respaldo.r20261211_ordentrabajo;
-- UPDATE ot_r SET "presupuestoElegidoId" = NULL;
-- INSERT INTO "OrdenTrabajo"     SELECT * FROM ot_r;
-- INSERT INTO "PresupuestoOt"    SELECT * FROM respaldo.r20261211_presupuestoot;
-- UPDATE "OrdenTrabajo" o SET "presupuestoElegidoId" = r."presupuestoElegidoId"
--   FROM respaldo.r20261211_ordentrabajo r WHERE r.id = o.id;
-- INSERT INTO "OtItem"           SELECT * FROM respaldo.r20261211_otitem;
-- INSERT INTO "OtFactura"        SELECT * FROM respaldo.r20261211_otfactura;
-- INSERT INTO "OtComentario"     SELECT * FROM respaldo.r20261211_otcomentario;
-- INSERT INTO "OtAuditoria"      SELECT * FROM respaldo.r20261211_otauditoria;
-- INSERT INTO "OrdenTrabajoDiagnostico" SELECT * FROM respaldo.r20261211_otdiagnostico;
-- INSERT INTO "AvisoInterno"     SELECT * FROM respaldo.r20261211_avisointerno;
-- INSERT INTO "TallerMovimiento" SELECT * FROM respaldo.r20261211_tallermovimiento;
-- COMMIT;
-- (Si ya se cargaron cosas nuevas después del reset, consultarlo antes de deshacer.)
