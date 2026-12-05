/** 小型展示组件：分区、徽章、按钮、精确有理数/表达式视图。 */
import React from 'react';
import type { Rat } from '../core/rational';
import { fracString, toDecimalString } from '../core/rational';
import type { AffineExpr, PolyExpr } from '../core/solver';
import { polyText } from '../core/solver';

export function Section({
  title,
  extra,
  children,
  defaultOpen = true,
}: {
  title: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <section className="panel-section">
      <header className="panel-section-head" onClick={() => setOpen((o) => !o)}>
        <span className="chev">{open ? '▾' : '▸'}</span>
        <h3>{title}</h3>
        <div className="section-extra" onClick={(e) => e.stopPropagation()}>
          {extra}
        </div>
      </header>
      {open && <div className="panel-section-body">{children}</div>}
    </section>
  );
}

export function Badge({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted'; children: React.ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function RatView({ r, unit, strong }: { r: Rat; unit?: string; strong?: boolean }) {
  const exact = fracString(r);
  const dec = r.d === 1n ? null : toDecimalString(r, 10);
  return (
    <span className={strong ? 'rat-strong' : 'rat'} title={dec ? `十进制约 ${toDecimalString(r, 15)}` : undefined}>
      <span className="rat-exact">{exact}</span>
      {unit && <span className="rat-unit">{unit}</span>}
      {dec && <span className="rat-dec">≈ {dec}{unit ? ` ${unit}` : ''}</span>}
    </span>
  );
}

/** 仿射表达式视图：确定量显示精确值；含参数时显式展示符号式与“非唯一”标记。 */
export function AffineView({
  expr,
  unit,
  numeric,
  numericLabel = '当前赋值预览',
}: {
  expr: AffineExpr;
  unit?: string;
  numeric?: Rat | null;
  numericLabel?: string;
}) {
  if (expr.determined) return <RatView r={expr.c} unit={unit} strong />;
  return (
    <span className="affine">
      <span className="affine-expr mono">{expr.text}</span>
      {unit && <span className="rat-unit">{unit}</span>}
      <Badge tone="warn">含自由参数 · 非唯一</Badge>
      {numeric && (
        <span className="numeric-preview">
          <Badge tone="info">{numericLabel}</Badge>
          <RatView r={numeric} unit={unit} strong />
        </span>
      )}
    </span>
  );
}

/** 多项式（功率）视图：恒零 / 常数 / 含参数符号式 + 赋值数值。 */
export function PolyView({
  poly,
  unit,
  numeric,
}: {
  poly: PolyExpr;
  unit?: string;
  numeric?: Rat | null;
}) {
  if (poly.size === 0) return <span className="rat rat-zero">0{unit ? ` ${unit}` : ''}</span>;
  if (poly.size === 1 && poly.has('')) return <RatView r={poly.get('')!} unit={unit} strong />;
  return (
    <span className="affine">
      <span className="affine-expr mono">{polyText(poly)}</span>
      {unit && <span className="rat-unit">{unit}</span>}
      <Badge tone="warn">含自由参数</Badge>
      {numeric && (
        <span className="numeric-preview">
          <Badge tone="info">赋值预览</Badge>
          <RatView r={numeric} unit={unit} strong />
        </span>
      )}
    </span>
  );
}

export function DataTable({ head, rows, className }: { head: React.ReactNode[]; rows: React.ReactNode[][]; className?: string }) {
  return (
    <table className={`data-table ${className ?? ''}`}>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
