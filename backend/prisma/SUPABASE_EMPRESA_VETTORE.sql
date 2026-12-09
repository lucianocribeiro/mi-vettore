-- Pegar en SQL Editor de Supabase (producción) ANTES de subir el código.
-- Tilde "Chofer de Vettore" en la ficha de empresa (ABM).
ALTER TABLE "EmpresaTransporte" ADD COLUMN IF NOT EXISTS "esVettore" BOOLEAN NOT NULL DEFAULT false;

-- Verificar (tiene que devolver una fila):
-- SELECT column_name FROM information_schema.columns
-- WHERE table_name = 'EmpresaTransporte' AND column_name = 'esVettore';
