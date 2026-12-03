-- Casilla SMTP para enviar mails desde la app (fila única id=1).
CREATE TABLE IF NOT EXISTS "ConfigCorreo" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "host" TEXT NOT NULL,
    "puerto" INTEGER NOT NULL DEFAULT 587,
    "usuario" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "remitente" TEXT,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ConfigCorreo_pkey" PRIMARY KEY ("id")
);

-- Guarda una contraseña: que no se pueda leer por la API pública de Supabase.
-- El backend (Prisma, rol postgres) no se ve afectado por RLS.
ALTER TABLE "ConfigCorreo" ENABLE ROW LEVEL SECURITY;
