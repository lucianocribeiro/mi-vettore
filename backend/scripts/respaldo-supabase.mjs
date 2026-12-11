/**
 * Respaldo completo de la base de Mi Vettore (todas las tablas) en un ZIP en Descargas.
 * Solo LEE: no modifica nada. No necesita la contraseña de la base: usa la clave
 * secreta de la API de Supabase (Project Settings → API Keys → secret / service_role).
 *
 * Uso (PowerShell, desde la carpeta backend):
 *   node scripts/respaldo-supabase.mjs
 * Pide la clave (no se guarda en ningún lado).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";

const SUPABASE_URL = process.env.SUPABASE_URL || "https://qfvdtqjanjmvsqwtpfwe.supabase.co";
const LOTE = 1000;

function pedirClave() {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) return Promise.resolve(process.env.SUPABASE_SERVICE_ROLE_KEY.trim());
  return new Promise((ok) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let ocultar = false;
    rl._writeToOutput = (s) => {
      if (!ocultar) rl.output.write(s);
    };
    rl.question("Pegá la clave secreta de Supabase (no se muestra) y Enter: ", (v) => {
      rl.close();
      process.stdout.write("\n");
      ok(String(v || "").trim());
    });
    ocultar = true;
  });
}

/** Tablas y clave primaria, leídas de prisma/schema.prisma. */
function tablas() {
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  const out = [];
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const pk = (m[2].match(/^\s*(\w+)\s+\w+[^\n]*@id\b/m) || [])[1] || null;
    out.push({ nombre: m[1], pk });
  }
  return out;
}

async function bajarTabla(clave, { nombre, pk }) {
  const filas = [];
  for (let offset = 0; ; offset += LOTE) {
    const q = new URLSearchParams({ select: "*", limit: String(LOTE), offset: String(offset) });
    if (pk) q.set("order", `${pk}.asc`);
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${encodeURIComponent(nombre)}?${q}`, {
      headers: { apikey: clave, Authorization: `Bearer ${clave}`, Accept: "application/json" },
    });
    if (!r.ok) throw new Error(`${nombre}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    const lote = await r.json();
    filas.push(...lote);
    if (lote.length < LOTE) break;
  }
  return filas;
}

async function main() {
  const clave = await pedirClave();
  if (!clave) throw new Error("No ingresaste la clave.");
  // Probar la clave antes de empezar (si está mal, no se arma un ZIP vacío).
  const prueba = await fetch(`${SUPABASE_URL}/rest/v1/LiquidacionDoc?select=path&limit=1`, {
    headers: { apikey: clave, Authorization: `Bearer ${clave}` },
  });
  if (prueba.status === 401 || prueba.status === 403) {
    throw new Error("La clave no es válida. Copiá la clave SECRETA (secret / service_role), no la pública (anon / publishable).");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const nombre = `respaldo-mi-vettore-${stamp}`;
  const descargas = join(homedir(), "Downloads");
  const carpeta = join(descargas, nombre);
  mkdirSync(carpeta, { recursive: true });

  const resumen = {};
  const errores = [];
  for (const t of tablas()) {
    try {
      const filas = await bajarTabla(clave, t);
      writeFileSync(join(carpeta, `${t.nombre}.json`), JSON.stringify(filas, null, 1), "utf8");
      resumen[t.nombre] = filas.length;
      console.log(`  ${t.nombre}: ${filas.length}`);
    } catch (e) {
      errores.push(String(e.message || e));
      console.log(`  ${t.nombre}: ERROR`);
    }
  }
  writeFileSync(
    join(carpeta, "_resumen.json"),
    JSON.stringify({ fecha: new Date().toISOString(), origen: SUPABASE_URL, tablas: resumen, errores }, null, 2),
    "utf8"
  );

  const zip = join(descargas, `${nombre}.zip`);
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-Command",
    `Compress-Archive -Path '${carpeta}\\*' -DestinationPath '${zip}' -Force`,
  ]);
  rmSync(carpeta, { recursive: true, force: true });

  const total = Object.values(resumen).reduce((a, b) => a + b, 0);
  console.log(`\nListo: ${Object.keys(resumen).length} tablas, ${total} filas.`);
  console.log(`ZIP: ${zip}`);
  if (errores.length) {
    console.log(`\nATENCIÓN: ${errores.length} tabla(s) con error:`);
    errores.forEach((e) => console.log("  - " + e));
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("\nNo se pudo hacer el respaldo:", e.message || e);
  process.exitCode = 1;
});
