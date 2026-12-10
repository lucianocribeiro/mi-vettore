-- Unificar los nombres viejos de Vettore en los datos base de Liquidaciones (cfg/seed).
-- "Vettore Logistica" (268 apariciones: adelantos, talleres, patentes, nafta histórica)
-- y "Vettore" (3 talleres) pasan a "Vettore Logistica Srl", la empresa real del ABM.
-- No borra registros: solo cambia el nombre de la empresa. Correr en Supabase → SQL Editor.

-- 1) Copia de respaldo (si algo sale mal, se restaura desde acá).
INSERT INTO "LiquidacionDoc" ("path", "data", "updatedById", "createdAt", "updatedAt")
SELECT 'backup/seed-2026-12-10', "data", "updatedById", now(), now()
FROM "LiquidacionDoc"
WHERE "path" = 'cfg/seed'
ON CONFLICT ("path") DO NOTHING;

-- 2) Unificar. Reemplaza solo el texto exacto entre comillas, así no toca
--    "Vettore Logistica Srl" ni otros textos que contengan la palabra.
UPDATE "LiquidacionDoc"
SET "data" = replace(
      replace("data"::text, '"Vettore Logistica"', '"Vettore Logistica Srl"'),
      '"Vettore"', '"Vettore Logistica Srl"'
    )::jsonb,
    "updatedAt" = now()
WHERE "path" = 'cfg/seed';

-- 3) Verificar: las dos primeras columnas tienen que dar true y el respaldo tiene que existir.
SELECT
  position('"Vettore Logistica"' in s."data"::text) = 0 AS sin_vettore_logistica,
  position('"Vettore"' in s."data"::text) = 0           AS sin_vettore,
  EXISTS (SELECT 1 FROM "LiquidacionDoc" b WHERE b."path" = 'backup/seed-2026-12-10') AS respaldo_ok
FROM "LiquidacionDoc" s
WHERE s."path" = 'cfg/seed';

-- Para deshacer (solo si hiciera falta):
-- UPDATE "LiquidacionDoc" SET "data" = (SELECT "data" FROM "LiquidacionDoc" WHERE "path" = 'backup/seed-2026-12-10'), "updatedAt" = now()
-- WHERE "path" = 'cfg/seed';
