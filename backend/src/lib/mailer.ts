import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { prisma } from "./prisma.js";

export type MailAttachment = {
  filename: string;
  content: Buffer;
  contentType?: string;
};

export type MailPayload = {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  cc?: string | string[];
  bcc?: string | string[];
  attachments?: MailAttachment[];
};

type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
};

/**
 * Config SMTP: primero variables de entorno (SMTP_*); si no están, la fila
 * id=1 de la tabla "ConfigCorreo" (se carga desde el SQL Editor de Supabase,
 * ver prisma/SUPABASE_CONFIG_CORREO.sql). Cacheada 60 s.
 */
function envConfig(): SmtpConfig | null {
  const { SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) return null;
  return {
    host: SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    user: SMTP_USER,
    pass: SMTP_PASS,
    from: SMTP_FROM,
  };
}

const CACHE_MS = 60_000;
let cache: { cfg: SmtpConfig | null; at: number } | null = null;

async function dbConfig(): Promise<SmtpConfig | null> {
  try {
    const row = await prisma.configCorreo.findUnique({ where: { id: 1 } });
    if (!row || !row.activo || !row.host || !row.usuario || !row.password) return null;
    return {
      host: row.host,
      port: row.puerto,
      secure: row.puerto === 465,
      user: row.usuario,
      pass: row.password,
      from: row.remitente || row.usuario,
    };
  } catch (err) {
    // Tabla todavía no creada u otro error de base: seguir en modo simulado.
    console.error("[mail] no se pudo leer ConfigCorreo", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function getSmtpConfig(): Promise<SmtpConfig | null> {
  const env = envConfig();
  if (env) return env;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.cfg;
  const cfg = await dbConfig();
  cache = { cfg, at: Date.now() };
  return cfg;
}

/** Sincrónico (health/logs): env o la última config leída de la base. */
export function isSmtpConfigured(): boolean {
  return Boolean(envConfig() ?? cache?.cfg);
}

export async function smtpConfigurado(): Promise<boolean> {
  return Boolean(await getSmtpConfig());
}

let transporter: { key: string; tx: Transporter } | null = null;

async function getTransporter(): Promise<{ tx: Transporter; from: string } | null> {
  const cfg = await getSmtpConfig();
  if (!cfg) return null;
  const key = [cfg.host, cfg.port, cfg.secure, cfg.user, cfg.pass].join("|");
  if (!transporter || transporter.key !== key) {
    transporter = {
      key,
      tx: nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        auth: { user: cfg.user, pass: cfg.pass },
      }),
    };
  }
  return { tx: transporter.tx, from: cfg.from };
}

/**
 * Email de OT: campanita (avisoInterno) siempre corre.
 * El envío SMTP queda pausado hasta que Patricio entregue las casillas
 * y se setee OT_EMAIL_ENABLED=true (más SMTP_* o ConfigCorreo).
 */
export async function isOtEmailEnabled(): Promise<boolean> {
  return process.env.OT_EMAIL_ENABLED === "true" && (await smtpConfigurado());
}

export async function sendOtMail(
  payload: MailPayload
): Promise<{ ok: true; simulated: boolean } | { ok: false; error: string }> {
  if (!(await isOtEmailEnabled())) {
    const dest = Array.isArray(payload.to) ? payload.to.join(", ") : payload.to;
    console.log(
      `[mail:ot-pausado] Esperando OT_EMAIL_ENABLED + SMTP. Destino previsto: ${dest} | ${payload.subject}`
    );
    return { ok: true, simulated: true };
  }
  return sendMail(payload);
}

function destLabel(to: string | string[]) {
  return Array.isArray(to) ? to.join(", ") : to;
}

/**
 * Envía email real si hay SMTP; si no, simula (útil en local / demo).
 */
export async function sendMail(
  payload: MailPayload
): Promise<{ ok: true; simulated: boolean } | { ok: false; error: string }> {
  const smtp = await getTransporter();
  const to = payload.to;
  if (!smtp) {
    console.log(
      `[mail:simulado] → ${destLabel(to)} | ${payload.subject}` +
        (payload.attachments?.length
          ? ` | adjuntos=${payload.attachments.length}`
          : "") +
        `\n${payload.text.slice(0, 200)}…`
    );
    return { ok: true, simulated: true };
  }
  try {
    await smtp.tx.sendMail({
      from: smtp.from,
      to,
      cc: payload.cc,
      bcc: payload.bcc,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      attachments: payload.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
      })),
    });
    return { ok: true, simulated: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Error SMTP";
    console.error("[mail:error]", msg);
    return { ok: false, error: msg };
  }
}

/** Normaliza y valida una lista de emails (coma/punto y coma / array). */
export function parseEmailList(raw: unknown): string[] {
  const parts = Array.isArray(raw)
    ? raw.map(String)
    : String(raw ?? "")
        .split(/[,;\s]+/)
        .map((s) => s.trim());
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    const e = p.trim().toLowerCase();
    if (!e || !emailRe.test(e) || seen.has(e)) continue;
    seen.add(e);
    out.push(e);
  }
  return out;
}
