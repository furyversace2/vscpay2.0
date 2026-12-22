import React from 'react';
import { brl, fmtDate } from './api.js';

export function Logo({ compact = false }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 via-violet-600 to-azure-500 shadow-glow">
        <span className="text-sm font-extrabold tracking-tight text-white">VS</span>
        <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-ink-950 bg-emerald-400" />
      </span>
      {!compact && (
        <span className="text-lg font-extrabold tracking-tight text-white">
          VSC<span className="text-violet-400">PAY</span>
        </span>
      )}
    </div>
  );
}

export function Card({ children, className = '' }) {
  return <div className={`panel ${className}`}>{children}</div>;
}

export function SectionTitle({ title, subtitle, action }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-[28px]">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-slate-400">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

const TONES = {
  paid: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/25',
  completed: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/25',
  pending: 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/25',
  processing: 'bg-azure-500/15 text-azure-400 ring-1 ring-inset ring-azure-500/25',
  expired: 'bg-slate-500/15 text-slate-400 ring-1 ring-inset ring-slate-500/25',
  failed: 'bg-rose-500/15 text-rose-300 ring-1 ring-inset ring-rose-500/25',
  cancelled: 'bg-slate-500/15 text-slate-400 ring-1 ring-inset ring-slate-500/25',
  neutral: 'bg-white/[0.06] text-slate-300 ring-1 ring-inset ring-white/10',
  violet: 'bg-violet-500/15 text-violet-300 ring-1 ring-inset ring-violet-500/25',
  azure: 'bg-azure-500/15 text-azure-400 ring-1 ring-inset ring-azure-500/25',
};

export function StatusChip({ status }) {
  const label = {
    paid: 'Pago',
    pending: 'Pendente',
    expired: 'Expirado',
    failed: 'Falhou',
    cancelled: 'Cancelado',
    processing: 'Processando',
    completed: 'Concluído',
  }[status] || status;
  return <span className={`chip ${TONES[status] || TONES.neutral}`}>{label}</span>;
}

export function StatCard({ label, value, hint, accent = 'violet', icon }) {
  const accents = {
    violet: 'from-violet-500/20 to-transparent text-violet-300',
    azure: 'from-azure-500/20 to-transparent text-azure-400',
    emerald: 'from-emerald-500/20 to-transparent text-emerald-300',
    amber: 'from-amber-500/20 to-transparent text-amber-300',
    rose: 'from-rose-500/20 to-transparent text-rose-300',
  };
  return (
    <Card className="relative overflow-hidden p-5">
      <div className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${accents[accent] || accents.violet} opacity-70`} />
      <div className="relative">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-400">{label}</p>
          {icon && <span className={`text-lg ${accents[accent]?.split(' ').pop() || 'text-violet-300'}`}>{icon}</span>}
        </div>
        <p className="mt-2 text-[26px] font-bold leading-tight tracking-tight text-white">{value}</p>
        {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
      </div>
    </Card>
  );
}

export function Field({ label, children, hint }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

export function Alert({ tone = 'warning', children }) {
  const tones = {
    warning: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
    error: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
    success: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
    info: 'border-violet-500/30 bg-violet-500/10 text-violet-200',
  };
  return <div className={`rounded-xl border px-4 py-3 text-sm ${tones[tone] || tones.info}`}>{children}</div>;
}

export function Spinner({ className = '' }) {
  return (
    <span
      className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/25 border-t-violet-400 ${className}`}
      aria-hidden="true"
    />
  );
}

export function Empty({ children }) {
  return <div className="py-10 text-center text-sm text-slate-500">{children}</div>;
}

/** Gráfico de barras SVG de entradas/saídas por dia (sem dependências externas). */
export function VolumeChart({ data = [] }) {
  const max = Math.max(1, ...data.map((d) => Math.max(d.in_cents || 0, d.out_cents || 0)));
  const W = 720;
  const H = 220;
  const padX = 8;
  const padTop = 14;
  const padBottom = 28;
  const innerH = H - padTop - padBottom;
  const slot = (W - padX * 2) / Math.max(data.length, 1);
  const barW = Math.max(4, Math.min(12, slot / 3.2));

  return (
    <div className="w-full overflow-hidden">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-56 w-full" role="img" aria-label="Volume financeiro dos últimos 14 dias">
        {[0.25, 0.5, 0.75, 1].map((p) => (
          <line
            key={p}
            x1={padX}
            x2={W - padX}
            y1={padTop + innerH * (1 - p)}
            y2={padTop + innerH * (1 - p)}
            stroke="rgba(255,255,255,0.06)"
            strokeDasharray="4 6"
          />
        ))}
        {data.map((d, i) => {
          const x = padX + slot * i + (slot - barW * 2 - 2) / 2;
          const hIn = Math.max(0, ((d.in_cents || 0) / max) * innerH);
          const hOut = Math.max(0, ((d.out_cents || 0) / max) * innerH);
          const yIn = padTop + innerH - hIn;
          const yOut = padTop + innerH - hOut;
          return (
            <g key={d.date || i}>
              <title>{`${fmtDate(d.date)} — entradas ${brl(d.in_cents)} / saídas ${brl(d.out_cents)}`}</title>
              <rect x={x} y={yIn} width={barW} height={hIn} rx={3} fill="url(#gradIn)" />
              <rect x={x + barW + 2} y={yOut} width={barW} height={hOut} rx={3} fill="url(#gradOut)" />
              {i % 2 === 0 && (
                <text x={x + barW} y={H - 8} textAnchor="middle" fontSize="10" fill="rgba(203,213,225,0.55)">
                  {fmtDate(d.date).replace(' de ', ' ')}
                </text>
              )}
            </g>
          );
        })}
        <defs>
          <linearGradient id="gradIn" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a78bfa" />
            <stop offset="100%" stopColor="#7c3aed" stopOpacity="0.35" />
          </linearGradient>
          <linearGradient id="gradOut" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#60a5fa" />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0.35" />
          </linearGradient>
        </defs>
      </svg>
      <div className="mt-2 flex items-center gap-5 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-violet-400" /> Entradas
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-azure-400" /> Saídas
        </span>
      </div>
    </div>
  );
}
