import { useState } from "react";
import { Field, FormModal, inputClass } from "./FormModal";

function hoy() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Pide la fecha de habilitación al volver a habilitar una empresa inhabilitada. */
export function HabilitarDialog({
  titulo,
  aviso,
  desdeMinimo,
  onClose,
  onSubmit,
}: {
  titulo: string;
  aviso?: string;
  /** Inicio de la inhabilitación (YYYY-MM-DD): la habilitación no puede ser anterior. */
  desdeMinimo?: string;
  onClose: () => void;
  onSubmit: (fechaHabilitacion: string) => Promise<void>;
}) {
  const [fecha, setFecha] = useState(hoy());
  const [error, setError] = useState<string | null>(null);

  return (
    <FormModal
      title={titulo}
      submitLabel="Habilitar"
      error={error}
      onClose={onClose}
      onSubmit={async () => {
        if (!fecha) {
          setError("La fecha de habilitación es obligatoria");
          return;
        }
        if (fecha > hoy()) {
          setError("La fecha de habilitación no puede ser futura");
          return;
        }
        if (desdeMinimo && fecha < desdeMinimo) {
          setError("La fecha de habilitación no puede ser anterior al inicio de la inhabilitación");
          return;
        }
        setError(null);
        try {
          await onSubmit(fecha);
        } catch (err) {
          setError(err instanceof Error ? err.message : "No se pudo habilitar");
        }
      }}
    >
      {aviso && <p className="text-xs text-[var(--vl-text-muted)]">{aviso}</p>}
      <Field label="Fecha de habilitación">
        <input
          type="date"
          className={inputClass}
          value={fecha}
          min={desdeMinimo}
          max={hoy()}
          onChange={(e) => setFecha(e.target.value)}
          required
        />
      </Field>
      <p className="text-[11px] text-[var(--vl-text-muted)]">
        Podés cargar una fecha hacia atrás si se habilitó antes y se carga ahora.
      </p>
    </FormModal>
  );
}
