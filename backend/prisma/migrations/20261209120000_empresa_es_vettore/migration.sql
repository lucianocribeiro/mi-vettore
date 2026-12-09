-- Choferes de Vettore manejados como empresa de transporte (tilde en el ABM).
ALTER TABLE "EmpresaTransporte" ADD COLUMN IF NOT EXISTS "esVettore" BOOLEAN NOT NULL DEFAULT false;
