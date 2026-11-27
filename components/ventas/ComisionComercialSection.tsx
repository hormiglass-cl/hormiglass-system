'use client';

import { Coins } from 'lucide-react';
import type { OportunidadVenta } from '../../lib/types';
import { Button, StatusBadge } from '../ui/crm';

const GESTOR_OBRA_POR_DEFECTO = 'Edith Tapia (Jefa de Patio & Logística)';

export function montoComision(op: OportunidadVenta): number {
  return op.comision_monto || Math.round((op.monto_estimado || 0) * ((op.comision_porcentaje || 3) / 100));
}

const ESTADOS = {
  pagada: { label: 'Pagada', tone: 'success' },
  lista_para_pago: { label: 'Lista para pago', tone: 'accent' },
  pendiente: { label: 'Pendiente', tone: 'warning' },
} as const;

/** Commission panel for the opportunity detail; settling it is limited to admin and finanzas. */
export function ComisionComercialSection({ op, ejecutivo, gestorObra, puedeLiquidar, liquidando, onLiquidar }: {
  op: OportunidadVenta;
  ejecutivo?: string | null;
  gestorObra?: string | null;
  puedeLiquidar: boolean;
  liquidando: boolean;
  onLiquidar: () => void;
}) {
  const estado = ESTADOS[op.comision_estado ?? 'pendiente'] ?? ESTADOS.pendiente;
  return (
    <section aria-label="Comisión Comercial" className="border-t border-line pt-5 space-y-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="t-section text-ink flex items-center gap-1.5">
          <Coins className="w-4 h-4 text-accent-ink" />
          <span>Comisión Comercial</span>
        </h3>
        <StatusBadge tone={estado.tone}>{estado.label}</StatusBadge>
      </div>

      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
        <div className="rounded-lg border border-line bg-surface-muted/50 p-2.5">
          <dt className="t-caption">Ejecutivo acreedor</dt>
          <dd className="mt-0.5 font-semibold text-ink truncate">{ejecutivo || 'Sin asignar'}</dd>
        </div>
        <div className="rounded-lg border border-line bg-surface-muted/50 p-2.5">
          <dt className="t-caption">Gestor de obra en patio</dt>
          <dd className="mt-0.5 font-semibold text-ink truncate">{gestorObra || GESTOR_OBRA_POR_DEFECTO}</dd>
        </div>
        <div className="rounded-lg border border-line bg-surface-muted/50 p-2.5">
          <dt className="t-caption">Porcentaje pactado</dt>
          <dd className="mt-0.5 font-semibold text-ink t-num">{op.comision_porcentaje || 3}%</dd>
        </div>
        <div className="rounded-lg border border-line bg-surface-muted/50 p-2.5">
          <dt className="t-caption">Monto comisión</dt>
          <dd className="mt-0.5 font-semibold text-accent-ink t-num">${montoComision(op).toLocaleString('es-CL')}</dd>
        </div>
      </dl>

      {op.comision_estado === 'lista_para_pago' && puedeLiquidar && (
        <Button variant="primary" size="sm" onClick={onLiquidar} disabled={liquidando}>
          <Coins size={14} className="mr-1" />
          {liquidando ? 'Liquidando...' : 'Liquidar y marcar pagada'}
        </Button>
      )}
      {op.comision_estado === 'pagada' && (
        <p className="text-success text-[11px] font-semibold">✓ Comisión liquidada por Finanzas</p>
      )}
      {(op.comision_estado ?? 'pendiente') === 'pendiente' && (
        <p className="text-[11px] text-ink-subtle">
          Pasa automáticamente a &quot;Lista para pago&quot; cuando la venta esté cerrada y 100% pagada.
        </p>
      )}
    </section>
  );
}
