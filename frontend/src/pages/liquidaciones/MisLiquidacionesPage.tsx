import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { apiFetch } from "../../lib/api";
import { formatMoneyEs } from "../../lib/money-format";

type Liq = {
  periodo: string;
  empresa: string;
  cerrada: string;
  fact: number;
  viajes: number;
  horas: number;
  valorHora: number;
  facturacion: Array<{ tipo: string; concepto: string; viajes: number | null; importe: number }>;
  nafta: Array<{ patente: string; tipo: string; periodos: string[]; cargas: number; litros: number; importe: number }>;
  adelantos: Array<{ fecha: string; concepto: string; descripcion: string; cuota: string; importe: number }>;
  descuentos: Array<{ concepto: string; descripcion: string; horas: number; valorHora: number; importe: number }>;
  naftaT: number;
  adelT: number;
  prestT: number;
  saldo: number;
  saldoBruto: number | null;
  saldoConvertido: number;
  pagado: boolean;
  fechaPago: string;
  efectivo: number;
  transferencia: number;
};

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** 2026-11-1 → "1ra nov 26" */
function periodoLabel(p: string) {
  const [y, m, h] = p.split("-");
  if (!y || !m || !h) return p;
  return `${h === "1" ? "1ra" : "2da"} ${MESES[Number(m) - 1] ?? m} ${y.slice(2)}`;
}
const fecha = (f: string) => (f ? f.slice(0, 10).split("-").reverse().join("/") : "—");
const $ = (n: number) => `$ ${formatMoneyEs(Math.round(n), 0) || "0"}`;
const hs = (n: number) => formatMoneyEs(Math.round(n * 10) / 10, 1);

/** Adelantos y descuentos sumados por concepto (Taller, Adelanto, Seguros…). */
function porConcepto(l: Liq): Array<[string, number]> {
  const m = new Map<string, number>();
  const add = (c: string, v: number) => {
    const k = c.trim() || "Sin concepto";
    m.set(k, (m.get(k) ?? 0) + v);
  };
  l.adelantos.forEach((a) => add(a.concepto, a.importe));
  l.descuentos.forEach((d) => add(d.concepto || "Descuentos", d.importe));
  return [...m.entries()].filter(([, v]) => Math.abs(v) > 0.004).sort((a, b) => a[0].localeCompare(b[0], "es"));
}

function Tabla({ cols, rows, vacio }: { cols: Array<[string, boolean?]>; rows: React.ReactNode[][]; vacio: string }) {
  if (!rows.length) return <p className="px-4 py-3 text-sm text-[var(--vl-text-muted)]">{vacio}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-[var(--vl-text-muted)]">
            {cols.map(([c, n]) => (
              <th key={c} className={`px-4 py-2 font-medium ${n ? "text-right" : ""}`}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-[var(--vl-card-border)]">
              {r.map((c, j) => (
                <td key={j} className={`px-4 py-2 ${cols[j]?.[1] ? "text-right tabular-nums" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Seccion({ titulo, total, children }: { titulo: string; total: number; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)]">
      <div className="flex items-center justify-between px-4 py-3">
        <h3 className="font-semibold text-[var(--vl-heading)]">{titulo}</h3>
        <span className="font-semibold tabular-nums">{$(total)}</span>
      </div>
      {children}
    </div>
  );
}

function Detalle({ l, onVolver }: { l: Liq; onVolver: () => void }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onVolver}
          className="rounded-lg border border-[var(--vl-card-border)] px-3 py-1.5 text-sm font-medium hover:bg-[var(--vl-card)]"
        >
          ← Volver
        </button>
        <h2 className="text-lg font-bold text-[var(--vl-heading)]">
          Liquidación {periodoLabel(l.periodo)}
        </h2>
        <span className="text-sm text-[var(--vl-text-muted)]">
          {l.empresa} · cerrada el {fecha(l.cerrada)}
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Seccion titulo="Facturación" total={l.fact}>
            <Tabla
              cols={[["Tipo"], ["Concepto"], ["Viajes", true], ["Importe", true]]}
              rows={l.facturacion.map((f) => [f.tipo, f.concepto || "—", f.viajes == null ? "—" : f.viajes, $(f.importe)])}
              vacio="Sin facturación en el período."
            />
          </Seccion>
          <Seccion titulo="Nafta" total={-l.naftaT}>
            <Tabla
              cols={[["Patente"], ["Tipo"], ["Quincena carga"], ["Cargas", true], ["Litros", true], ["Importe", true]]}
              rows={l.nafta.map((n) => [
                n.patente,
                n.tipo,
                n.periodos.map(periodoLabel).join(", ") || "—",
                n.cargas,
                hs(n.litros),
                $(n.importe),
              ])}
              vacio="Sin nafta descontada."
            />
          </Seccion>
          <Seccion titulo="Descuentos" total={-l.prestT}>
            <Tabla
              cols={[["Descripción"], ["Horas", true], ["Valor hora", true], ["Importe", true]]}
              rows={l.descuentos.map((d) => [d.descripcion || d.concepto, hs(d.horas), $(d.valorHora), $(d.importe)])}
              vacio="Sin descuentos."
            />
          </Seccion>
        </div>
        <div className="space-y-4">
          <Seccion titulo="Adelantos" total={-l.adelT}>
            <Tabla
              cols={[["Fecha"], ["Concepto"], ["Descripción"], ["Cuota"], ["Importe", true]]}
              rows={l.adelantos.map((a) => [fecha(a.fecha), a.concepto, a.descripcion, a.cuota, $(a.importe)])}
              vacio="Sin adelantos."
            />
          </Seccion>
          <div className="rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)] p-4">
            <div className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
              <span>
                Facturación{" "}
                {l.horas > 0 && <span className="text-xs text-[var(--vl-text-muted)]">({hs(l.horas)} hs)</span>}
              </span>
              <span className="text-right tabular-nums">{$(l.fact)}</span>
              <span>Nafta</span>
              <span className="text-right tabular-nums text-red-400">− {$(l.naftaT)}</span>
              {porConcepto(l).map(([c, v]) => (
                <FilaConcepto key={c} c={c} v={v} />
              ))}
              <span className="mt-2 text-base font-bold">Saldo liquidación</span>
              <span className={`mt-2 text-right text-base font-bold tabular-nums ${l.saldo < 0 ? "text-red-400" : "text-emerald-400"}`}>
                {$(l.saldo)}
              </span>
              {l.saldoConvertido > 0 && (
                <span className="col-span-2 text-xs text-[var(--vl-text-muted)]">
                  Saldo bruto {$(l.saldoBruto ?? 0)} → pasó a adelanto {$(l.saldoConvertido)}
                </span>
              )}
            </div>
            <div className="mt-4 border-t border-[var(--vl-card-border)] pt-3 text-sm">
              {l.saldo <= 0 ? (
                <span className="text-[var(--vl-text-muted)]">Sin pago (saldo en $ 0 o negativo).</span>
              ) : l.pagado ? (
                <span>
                  <b className="text-emerald-400">Pagada el {fecha(l.fechaPago)}</b> · Transferencia {$(l.transferencia)} · Efectivo{" "}
                  {$(l.efectivo)}
                </span>
              ) : (
                <span className="text-amber-400">Pago pendiente</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function FilaConcepto({ c, v }: { c: string; v: number }) {
  return (
    <>
      <span>{c}</span>
      <span className="text-right tabular-nums text-red-400">− {$(v)}</span>
    </>
  );
}

export function MisLiquidacionesPage() {
  const { token } = useAuth();
  const [data, setData] = useState<{ empresa: string; items: Liq[] } | null>(null);
  const [error, setError] = useState("");
  const [sel, setSel] = useState<number | null>(null);

  useEffect(() => {
    let vivo = true;
    apiFetch<{ empresa: string; items: Liq[] }>("/api/liquidaciones/mis-liquidaciones", {}, token)
      .then((d) => vivo && setData(d))
      .catch((e: Error) => vivo && setError(e.message || "No se pudieron cargar tus liquidaciones"));
    return () => {
      vivo = false;
    };
  }, [token]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const actual = sel != null ? items[sel] : null;

  return (
    <div>
      <div className="mb-5">
        <h1 className="text-lg font-bold text-[var(--vl-heading)] sm:text-xl">Mis liquidaciones</h1>
        <p className="mt-1 text-sm text-[var(--vl-text-muted)]">
          {data?.empresa ? `${data.empresa} · ` : ""}Liquidaciones cerradas por Vettore (solo lectura).
        </p>
      </div>
      {error ? (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</div>
      ) : !data ? (
        <p className="text-sm text-[var(--vl-text-muted)]">Cargando…</p>
      ) : actual ? (
        <Detalle l={actual} onVolver={() => setSel(null)} />
      ) : !items.length ? (
        <div className="rounded-xl border border-dashed border-[var(--vl-card-border)] px-4 py-12 text-center text-sm text-[var(--vl-text-muted)]">
          Todavía no hay liquidaciones cerradas para tu empresa.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--vl-card-border)] bg-[var(--vl-card)]">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--vl-text-muted)]">
                <th className="px-4 py-3 font-medium">Período</th>
                <th className="px-4 py-3 text-right font-medium">Facturación</th>
                <th className="px-4 py-3 text-right font-medium">Nafta</th>
                <th className="px-4 py-3 text-right font-medium">Adelantos</th>
                <th className="px-4 py-3 text-right font-medium">Descuentos</th>
                <th className="px-4 py-3 text-right font-medium">Saldo</th>
                <th className="px-4 py-3 font-medium">Estado</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {items.map((l, i) => (
                <tr key={`${l.periodo}-${l.empresa}`} className="border-t border-[var(--vl-card-border)]">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{periodoLabel(l.periodo)}</div>
                    {l.empresa !== data.empresa && <div className="text-xs text-[var(--vl-text-muted)]">{l.empresa}</div>}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{$(l.fact)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{l.naftaT ? $(l.naftaT) : "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{l.adelT ? $(l.adelT) : "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{l.prestT ? $(l.prestT) : "—"}</td>
                  <td className={`px-4 py-3 text-right font-semibold tabular-nums ${l.saldo < 0 ? "text-red-400" : ""}`}>{$(l.saldo)}</td>
                  <td className="px-4 py-3">
                    {l.saldo <= 0 ? (
                      <span className="text-xs text-[var(--vl-text-muted)]">Sin pago</span>
                    ) : l.pagado ? (
                      <span className="text-xs text-emerald-400">Pagada {fecha(l.fechaPago)}</span>
                    ) : (
                      <span className="text-xs text-amber-400">Pago pendiente</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button type="button" onClick={() => setSel(i)} className="text-sm font-medium text-sky-400 hover:underline">
                      Ver detalle
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
