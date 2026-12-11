-- Portal empresa: tilde "Liquidación" en el ABM de la empresa (la empresa ve sus liquidaciones cerradas).
-- Correr en Supabase → SQL Editor ANTES de subir el código que lo usa. Es seguro correrlo más de una vez.
ALTER TABLE "EmpresaTransporte" ADD COLUMN IF NOT EXISTS "verLiquidacion" BOOLEAN NOT NULL DEFAULT false;

-- Verificación: tiene que devolver una fila con verLiquidacion.
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_name = 'EmpresaTransporte' AND column_name = 'verLiquidacion';
