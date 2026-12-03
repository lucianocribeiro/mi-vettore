-- Pegar en SQL Editor de Supabase (producción).
-- Activa el envío real de mails desde la app (Comunicaciones → Enviar, alertas, etc.).
-- Reemplazá ACA_VA_LA_CONTRASEÑA por la contraseña de la casilla antes de ejecutar.
-- Para cambiarla más adelante, volvé a ejecutar este mismo script con la nueva.

-- 1) Tabla (si ya existe no hace nada)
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
-- Que la contraseña no se pueda leer por la API pública de Supabase.
ALTER TABLE "ConfigCorreo" ENABLE ROW LEVEL SECURITY;

-- 2) Datos de la casilla (hosting Allytech; smtp23.allytech.com es el host
--    que coincide con el certificado, mail.vettore-logistica.com.ar falla TLS)
INSERT INTO "ConfigCorreo" ("id", "host", "puerto", "usuario", "password", "remitente", "activo", "updatedAt")
VALUES (
    1,
    'smtp23.allytech.com',
    587,
    'administracion@vettore-logistica.com.ar',
    'ACA_VA_LA_CONTRASEÑA',
    'Vettore Logística <administracion@vettore-logistica.com.ar>',
    true,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("id") DO UPDATE SET
    "host" = EXCLUDED."host",
    "puerto" = EXCLUDED."puerto",
    "usuario" = EXCLUDED."usuario",
    "password" = EXCLUDED."password",
    "remitente" = EXCLUDED."remitente",
    "activo" = EXCLUDED."activo",
    "updatedAt" = CURRENT_TIMESTAMP;

-- Para volver a modo simulado sin borrar nada:
-- UPDATE "ConfigCorreo" SET "activo" = false WHERE "id" = 1;
