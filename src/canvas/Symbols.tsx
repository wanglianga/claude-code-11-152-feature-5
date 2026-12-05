/** SVG 图元：电阻 / 电流源 / 电压源 / 接地 / 结点 / 探针标记。 */
import type { CircuitComponent, GroundMark, Junction, PortRef } from '../core/types';
import { TERMINAL_OFFSET } from '../core/geometry';
import { fracString } from '../core/rational';
import type { SolveReport } from '../core/solver';

const STROKE = '#1f2937';
const R_COLOR = '#1d4ed8';
const I_COLOR = '#b45309';
const V_COLOR = '#be123c';

export function ComponentSymbol({
  c,
  selected,
  dimmed,
}: {
  c: CircuitComponent;
  selected?: boolean;
  dimmed?: boolean;
}) {
  const color = c.kind === 'R' ? R_COLOR : c.kind === 'I' ? I_COLOR : V_COLOR;
  const label = c.name ?? c.id;
  const valueText = `${c.value}${c.kind === 'R' ? 'Ω' : c.kind === 'I' ? 'A' : 'V'}`;
  return (
    <g data-comp-id={c.id} opacity={dimmed ? 0.45 : 1} style={{ cursor: 'move' }}>
      {selected && (
        <rect
          x={-TERMINAL_OFFSET - 6}
          y={-34}
          width={(TERMINAL_OFFSET + 6) * 2}
          height={68}
          rx={10}
          fill="none"
          stroke="#0284c7"
          strokeWidth={1.5}
          strokeDasharray="5 4"
        />
      )}
      {/* 引线：端子到符号体 */}
      <line x1={-TERMINAL_OFFSET} y1={0} x2={-26} y2={0} stroke={STROKE} strokeWidth={2.5} />
      <line x1={26} y1={0} x2={TERMINAL_OFFSET} y2={0} stroke={STROKE} strokeWidth={2.5} />

      {c.kind === 'R' && (
        <>
          <rect x={-26} y={-13} width={52} height={26} rx={4} fill="#ffffff" stroke={color} strokeWidth={2.5} />
          <text x={0} y={5} textAnchor="middle" fontSize={14} fontWeight={700} fill={color} fontFamily="ui-monospace, monospace">
            R
          </text>
        </>
      )}

      {c.kind === 'I' && (
        <>
          <circle r={26} fill="#fffbeb" stroke={color} strokeWidth={2.5} />
          {/* 箭头沿局部 +x（p→q 正方向） */}
          <line x1={-13} y1={0} x2={10} y2={0} stroke={color} strokeWidth={2.5} />
          <polygon points="14,0 4,-6 4,6" fill={color} />
          <text x={0} y={-10} textAnchor="middle" fontSize={11} fontWeight={700} fill={color}>
            I
          </text>
        </>
      )}

      {c.kind === 'V' && (
        <>
          <circle r={26} fill="#fff1f2" stroke={color} strokeWidth={2.5} />
          {/* p 在局部 -x（左），标 +；q 在 +x（右），标 − */}
          <line x1={-20} y1={0} x2={-12} y2={0} stroke={color} strokeWidth={2.2} />
          <line x1={-16} y1={-4} x2={-16} y2={4} stroke={color} strokeWidth={2.2} />
          <line x1={12} y1={0} x2={20} y2={0} stroke={color} strokeWidth={2.2} />
          <text x={0} y={5} textAnchor="middle" fontSize={13} fontWeight={700} fill={color} fontFamily="ui-monospace, monospace">
            V
          </text>
        </>
      )}

      {/* 名称/数值标签：在旋转坐标系内反向旋转，保证文字始终水平，位于符号局部下方 */}
      <g transform={`rotate(${-c.rotation})`}>
        <text x={0} y={44} textAnchor="middle" fontSize={12.5} fontWeight={600} fill="#0f172a" style={{ pointerEvents: 'none' }}>
          {label}
        </text>
        <text x={0} y={59} textAnchor="middle" fontSize={11.5} fill="#475569" fontFamily="ui-monospace, monospace" style={{ pointerEvents: 'none' }}>
          {valueText}
        </text>
      </g>
    </g>
  );
}

export function GroundSymbol({ g, selected }: { g: GroundMark; selected?: boolean }) {
  return (
    <g data-ground-id={g.id} style={{ cursor: 'move' }}>
      {selected && <circle cx={0} cy={12} r={26} fill="none" stroke="#0284c7" strokeWidth={1.5} strokeDasharray="5 4" />}
      {/* 顶端端口在 (0,0) */}
      <line x1={0} y1={0} x2={0} y2={10} stroke={STROKE} strokeWidth={2.5} />
      <line x1={-11} y1={11} x2={11} y2={11} stroke={STROKE} strokeWidth={3} strokeLinecap="round" />
      <line x1={-7} y1={18} x2={7} y2={18} stroke={STROKE} strokeWidth={3} strokeLinecap="round" />
      <line x1={-3} y1={25} x2={3} y2={25} stroke={STROKE} strokeWidth={3} strokeLinecap="round" />
    </g>
  );
}

export function JunctionDot({ j, selected }: { j: Junction; selected?: boolean }) {
  return (
    <g data-junction-id={j.id} style={{ cursor: 'move' }}>
      {selected && <circle r={13} fill="none" stroke="#0284c7" strokeWidth={1.5} strokeDasharray="4 3" />}
      <circle r={6} fill="#111827" stroke="#ffffff" strokeWidth={1.5} />
      {j.name && (
        <text x={9} y={-8} fontSize={11.5} fill="#334155" fontWeight={600} style={{ pointerEvents: 'none' }}>
          {j.name}
        </text>
      )}
    </g>
  );
}

export function ProbeMarker({
  x,
  y,
  label,
  tone = 'ok',
  onRemove,
}: {
  x: number;
  y: number;
  label: string;
  tone?: 'ok' | 'param' | 'disconnected';
  onRemove?: () => void;
}) {
  const color = tone === 'disconnected' ? '#dc2626' : tone === 'param' ? '#d97706' : '#0284c7';
  return (
    <g transform={`translate(${x},${y})`} style={{ pointerEvents: 'all' }}>
      <circle r={9} fill={color} stroke="#ffffff" strokeWidth={2} />
      <text x={0} y={3.5} textAnchor="middle" fontSize={10} fontWeight={800} fill="#ffffff" style={{ pointerEvents: 'none' }}>
        P
      </text>
      <g transform="translate(12,-14)">
        <rect x={-4} y={-13} width={Math.max(58, label.length * 7.2 + 10)} height={20} rx={5} fill="#ffffff" stroke={color} strokeWidth={1.2} opacity={0.96} />
        <text x={2} y={1} fontSize={11} fill={color} fontWeight={700} fontFamily="ui-monospace, monospace" style={{ pointerEvents: 'none' }}>
          {label.length > 18 ? `${label.slice(0, 17)}…` : label}
        </text>
        {onRemove && (
          <g
            transform={`translate(${Math.max(58, label.length * 7.2 + 10) - 2},-23)`}
            style={{ cursor: 'pointer' }}
            onPointerDown={(e) => {
              e.stopPropagation();
              onRemove();
            }}
          >
            <circle r={7} fill="#fee2e2" stroke="#dc2626" strokeWidth={1} />
            <text x={0} y={3} textAnchor="middle" fontSize={10} fontWeight={800} fill="#dc2626">×</text>
          </g>
        )}
      </g>
      <title>{label}</title>
    </g>
  );
}

/** 把探针引用映射到报告中的短电位文本。 */
export function probeShortLabel(
  ref: PortRef,
  solve: { ok: true; report: SolveReport } | { ok: false },
): { label: string; tone: 'ok' | 'param' | 'disconnected' } {
  if (!solve.ok) return { label: '求解错误', tone: 'disconnected' };
  const r = solve.report;
  const key = ref.kind === 'terminal' ? `t:${ref.compId}:${ref.side}` : ref.kind === 'junction' ? `j:${ref.junctionId}` : `g:${ref.groundId}`;
  const nid = r.netlist.portNode.get(key);
  if (!nid) return { label: '探针断开', tone: 'disconnected' };
  const node = r.nodes.find((n) => n.nodeId === nid);
  if (!node) return { label: '探针断开', tone: 'disconnected' };
  if (node.isGround) return { label: '0 V (地)', tone: 'ok' };
  if (node.voltage.determined) return { label: `${fracString(node.voltage.c)} V`, tone: 'ok' };
  return { label: `${node.voltage.text} V`, tone: 'param' };
}
