-- =====================================================================
-- Importar préstamos vigentes de Kairos (Histórico de Préstamos 2026) a
-- Liquidaciones → Descuentos. Pagado hasta la 2da de noviembre 2026: la app
-- descuenta desde la 1ra de diciembre.
-- 12 en horas (con actualización) + Hugo Orsi GNC en cuotas fijas de $ (sin actualización).
-- No borra nada. Si ya existen (mismo id KAI..), no los pisa.
--   Arcamone Pablo Domingo         Fire         pagado    510 /   644 hs · cuota  35 hs
--   Baez Juan Pablo Adrian         Kangoo       pagado    310 /  1250 hs · cuota  35 hs
--   Cubas Jorge Ariel              Kangoo/Caja  pagado    545 /   747 hs · cuota  30 hs
--   Dario Rodriguez                Motor 3M$    pagado    360 /   440 hs · cuota  25 hs
--   Facundo Rodriguez              Camionetas   pagado   4785 /  5132 hs · cuota  30 hs
--   Iametti Marcos Valentin        Partner OKS  pagado    835 /  1625 hs · cuota  40 hs
--   Melgar Walter Abel             Partner      pagado    445 /   978 hs · cuota  35 hs
--   Matias Piegas                  Boxer        pagado    375 /  2069 hs · cuota  60 hs
--   Ochoa Mariano Ezequiel         Partner      pagado    140 /   978 hs · cuota  70 hs
--   Palmieri Jose Luis             Fiorino Evo  pagado    690 /  1724 hs · cuota  35 hs
--   Rodriguez Fernando Christian   Partner      pagado    690 /  1119 hs · cuota  35 hs
--   Suarez Ivan Daniel             Fire         pagado    500 /   914 hs · cuota  35 hs
--   Hugo Orsi                      GNC          9 cuotas de $108.500 (16 a 24 de 24), desde 1ra dic
-- =====================================================================

-- PASO 1 · IMPORTAR
BEGIN;
INSERT INTO "LiquidacionDoc" (path, data, "createdAt", "updatedAt") VALUES
  ('prest/KAI01', '{"id": "KAI01", "fecha": "2026-03-31", "empresa": "Arcamone Pablo Domingo", "tipo": "Prestamo", "concepto": "Fire", "desc": "", "totalHs": 644.0, "vhSol": 15000.0, "monto": 9660000.0, "cuotaHs": 35.0, "estado": "Activo", "acum0": 510.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI02', '{"id": "KAI02", "fecha": "2026-07-15", "empresa": "Baez Juan Pablo Adrian", "tipo": "Prestamo", "concepto": "Kangoo", "desc": "", "totalHs": 1250.0, "vhSol": 20500.0, "monto": 25625000.0, "cuotaHs": 35.0, "estado": "Activo", "acum0": 310.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI03', '{"id": "KAI03", "fecha": "2026-03-31", "empresa": "Cubas Jorge Ariel", "tipo": "Prestamo", "concepto": "Kangoo/Caja", "desc": "", "totalHs": 747.0, "vhSol": 12000.0, "monto": 8964000.0, "cuotaHs": 30.0, "estado": "Activo", "acum0": 545.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI04', '{"id": "KAI04", "fecha": "2026-03-31", "empresa": "Dario Rodriguez", "tipo": "Prestamo", "concepto": "Motor 3M$", "desc": "", "totalHs": 440.0, "vhSol": 15000.0, "monto": 6600000.0, "cuotaHs": 25.0, "estado": "Activo", "acum0": 360.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI05', '{"id": "KAI05", "fecha": "2026-01-15", "empresa": "Facundo Rodriguez", "tipo": "Prestamo", "concepto": "Camionetas", "desc": "", "totalHs": 5132.0, "vhSol": 17400.0, "monto": 89296800.0, "cuotaHs": 30.0, "estado": "Activo", "acum0": 4785.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI06', '{"id": "KAI06", "fecha": "2026-01-15", "empresa": "Iametti Marcos Valentin", "tipo": "Prestamo", "concepto": "Partner OKS", "desc": "", "totalHs": 1625.0, "vhSol": 17400.0, "monto": 28275000.0, "cuotaHs": 40.0, "estado": "Activo", "acum0": 835.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI07', '{"id": "KAI07", "fecha": "2026-03-15", "empresa": "Melgar Walter Abel", "tipo": "Prestamo", "concepto": "Partner", "desc": "", "totalHs": 978.0, "vhSol": 17400.0, "monto": 17017200.0, "cuotaHs": 35.0, "estado": "Activo", "acum0": 445.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI08', '{"id": "KAI08", "fecha": "2026-03-31", "empresa": "Matias Piegas", "tipo": "Prestamo", "concepto": "Boxer", "desc": "", "totalHs": 2069.0, "vhSol": 17400.0, "monto": 36000600.0, "cuotaHs": 60.0, "estado": "Activo", "acum0": 375.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI09', '{"id": "KAI09", "fecha": "2026-11-01", "empresa": "Ochoa Mariano Ezequiel", "tipo": "Prestamo", "concepto": "Partner", "desc": "", "totalHs": 978.0, "vhSol": 22500.0, "monto": 22005000.0, "cuotaHs": 70.0, "estado": "Activo", "acum0": 140.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI10', '{"id": "KAI10", "fecha": "2026-02-14", "empresa": "Palmieri Jose Luis", "tipo": "Prestamo", "concepto": "Fiorino Evo", "desc": "", "totalHs": 1724.0, "vhSol": 17400.0, "monto": 29997600.0, "cuotaHs": 35.0, "estado": "Activo", "acum0": 690.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI11', '{"id": "KAI11", "fecha": "2026-01-15", "empresa": "Rodriguez Fernando Christian", "tipo": "Prestamo", "concepto": "Partner", "desc": "", "totalHs": 1119.0, "vhSol": 17400.0, "monto": 19470600.0, "cuotaHs": 35.0, "estado": "Activo", "acum0": 690.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('prest/KAI12', '{"id": "KAI12", "fecha": "2026-03-15", "empresa": "Suarez Ivan Daniel", "tipo": "Prestamo", "concepto": "Fire", "desc": "", "totalHs": 914.0, "vhSol": 17400.0, "monto": 15903600.0, "cuotaHs": 35.0, "estado": "Activo", "acum0": 500.0, "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now()),
  ('adel/KAI13', '{"id": "KAI13", "fecha": "2026-12-01", "empresa": "Hugo Orsi", "tipo": "Prestamo", "desc": "GNC · Kairos: cuotas 16 a 24 de 24 ($108.500 c/u)", "patente": "", "importe": 976500, "cuotas": [{"n": 1, "periodo": "2026-12-1", "importe": 108500}, {"n": 2, "periodo": "2026-12-2", "importe": 108500}, {"n": 3, "periodo": "2027-01-1", "importe": 108500}, {"n": 4, "periodo": "2027-01-2", "importe": 108500}, {"n": 5, "periodo": "2027-02-1", "importe": 108500}, {"n": 6, "periodo": "2027-02-2", "importe": 108500}, {"n": 7, "periodo": "2027-03-1", "importe": 108500}, {"n": 8, "periodo": "2027-03-2", "importe": 108500}, {"n": 9, "periodo": "2027-04-1", "importe": 108500}], "origen": "Kairos 2026 (pagado hasta 2da nov)"}'::jsonb, now(), now())
ON CONFLICT (path) DO NOTHING;
COMMIT;

-- PASO 2 · VERIFICAR (tiene que dar 12 y 1)
SELECT
  (SELECT count(*) FROM "LiquidacionDoc" WHERE path LIKE 'prest/KAI%') AS prestamos_horas,
  (SELECT count(*) FROM "LiquidacionDoc" WHERE path = 'adel/KAI13')     AS prestamo_cuotas_pesos;

-- DESHACER (solo si hace falta):
-- DELETE FROM "LiquidacionDoc" WHERE path LIKE 'prest/KAI%' OR path = 'adel/KAI13';
