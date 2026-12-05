/**
 * React + SVG 电路画布。
 * 所有电气连接来自 core 的身份并查集；本组件只负责几何与交互：
 * 放置元件、画导线（端点吸附连接点 + 折线拐点）、拖动图形、平移缩放、
 * 点端口/导线放探针、选择与删除。几何交叉只渲染警告，永不接通。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbench } from '../state/Workbench';
import type { CircuitComponent, PortRef, Vec, Wire } from '../core/types';
import { nextId } from '../core/types';
import {
  draftBounds, portPosition, wirePolyline, hitPort, detectCrossings,
} from '../core/geometry';
import { ComponentSymbol, GroundSymbol, JunctionDot, ProbeMarker, probeShortLabel } from './Symbols';

interface View {
  k: number;
  x: number;
  y: number;
}

interface WireDraftState {
  from: PortRef;
  fromPos: Vec;
  bends: Vec[];
  cursor: Vec;
  snap: Vec | null;
  snapRef: PortRef | null;
}

interface DragState {
  kind: 'component' | 'junction' | 'ground';
  id: string;
  start: Vec;
  orig: Vec;
  historyPushed: boolean;
}

const PLACE_DEFAULTS: Record<string, { kind: CircuitComponent['kind']; value: string }> = {
  'place-R': { kind: 'R', value: '1000' },
  'place-I': { kind: 'I', value: '0.001' },
  'place-V': { kind: 'V', value: '10' },
};

export default function CircuitCanvas() {
  const wb = useWorkbench();
  const {
    draft, tool, setTool, selection, setSelection, patchDraft, commitDraft, pushHistory,
    addProbe, probes, removeProbe, solve, fitNonce, showNodeLabels,
  } = wb;

  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>({ k: 1, x: 60, y: 40 });
  const [hover, setHover] = useState<Vec | null>(null);
  const [wireDraft, setWireDraft] = useState<WireDraftState | null>(null);
  const [panning, setPanning] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const panRef = useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null);

  const crossings = useMemo(() => detectCrossings(draft), [draft]);
  // 未接通的几何交叉：优先采用网表按连接身份判定后的结果（真实结点交叉不标记）。
  const crossingPoints = useMemo(() => {
    if (solve.ok) {
      return solve.report.netlist.crossings.filter((c) => c.wireA !== c.wireB && !c.connected);
    }
    return crossings.filter((c) => c.wireA !== c.wireB && !c.atPort);
  }, [crossings, solve]);

  const toWorld = useCallback(
    (clientX: number, clientY: number): Vec => {
      const svg = svgRef.current;
      if (!svg) return { x: 0, y: 0 };
      const rect = svg.getBoundingClientRect();
      return { x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k };
    },
    [view],
  );

  const fitView = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const b = draftBounds(draft);
    const cw = el.clientWidth || 900;
    const ch = el.clientHeight || 600;
    if (!b) {
      setView({ k: 1, x: 60, y: 40 });
      return;
    }
    const pad = 70;
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    const k = Math.max(0.04, Math.min((cw - pad * 2) / bw, (ch - pad * 2) / bh, 1.8));
    setView({
      k,
      x: (cw - bw * k) / 2 - b.minX * k,
      y: (ch - bh * k) / 2 - b.minY * k,
    });
  }, [draft]);

  // 首次挂载与“适应视图”nonce 变化时自动取景。
  useEffect(() => {
    fitView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitNonce]);
  useEffect(() => {
    // 挂载后再取一次（容器尺寸可能晚于首帧）。
    const t = window.setTimeout(fitView, 60);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 滚轮缩放（原生监听以便 preventDefault 非被动）。
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      setView((v) => {
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const k2 = Math.min(8, Math.max(0.04, v.k * factor));
        const wx = (sx - v.x) / v.k;
        const wy = (sy - v.y) / v.k;
        return { k: k2, x: sx - wx * k2, y: sy - wy * k2 };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const el = containerRef.current;
    const cw = el?.clientWidth ?? 900;
    const ch = el?.clientHeight ?? 600;
    setView((v) => {
      const k2 = Math.min(8, Math.max(0.04, v.k * factor));
      const cx = cw / 2;
      const cy = ch / 2;
      const wx = (cx - v.x) / v.k;
      const wy = (cy - v.y) / v.k;
      return { k: k2, x: cx - wx * k2, y: cy - wy * k2 };
    });
  };

  // Esc 取消正在绘制的导线 / 退出放置工具。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWireDraft(null);
        if (tool !== 'select') setTool('select');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tool, setTool]);

  // ---------- 放置 ----------
  const placeAt = (p: Vec) => {
    if (tool === 'place-J') {
      const n = draft.junctions.length + 1;
      const j = { id: nextId('J'), x: Math.round(p.x), y: Math.round(p.y), name: `结点 ${n}` };
      commitDraft({ ...draft, junctions: [...draft.junctions, j] });
      return;
    }
    if (tool === 'place-GND') {
      const g = { id: nextId('G'), x: Math.round(p.x), y: Math.round(p.y) };
      commitDraft({ ...draft, grounds: [...draft.grounds, g] });
      return;
    }
    const spec = PLACE_DEFAULTS[tool];
    if (!spec) return;
    const count = draft.components.filter((c) => c.kind === spec.kind).length + 1;
    const prefix = spec.kind === 'R' ? 'R' : spec.kind === 'I' ? 'I' : 'V';
    const c: CircuitComponent = {
      id: nextId(prefix),
      kind: spec.kind,
      x: Math.round(p.x),
      y: Math.round(p.y),
      rotation: 0,
      value: spec.value,
      name: `${prefix}${count}`,
    };
    commitDraft({ ...draft, components: [...draft.components, c] });
  };

  // ---------- 拖动元件/结点/接地（window 监听，兼容从端口命中层起拖） ----------
  const startDrag = (
    e: React.PointerEvent,
    kind: DragState['kind'],
    id: string,
    x: number,
    y: number,
  ) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    e.preventDefault();
    setSelection({ kind, id });
    const drag: DragState = { kind, id, start: toWorld(e.clientX, e.clientY), orig: { x, y }, historyPushed: false };
    dragRef.current = drag;

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const p = toWorld(ev.clientX, ev.clientY);
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      // 超过阈值才算一次真实拖动：此时才压入撤销历史，避免纯点击污染历史栈。
      if (!d.historyPushed && Math.hypot(dx, dy) > 2) {
        d.historyPushed = true;
        pushHistory();
      }
      const nx = Math.round(d.orig.x + dx);
      const ny = Math.round(d.orig.y + dy);
      patchDraft((doc) => {
        if (d.kind === 'component') {
          return {
            ...doc,
            components: doc.components.map((c) => (c.id === d.id ? { ...c, x: nx, y: ny } : c)),
          };
        }
        if (d.kind === 'junction') {
          return { ...doc, junctions: doc.junctions.map((j) => (j.id === d.id ? { ...j, x: nx, y: ny } : j)) };
        }
        return { ...doc, grounds: doc.grounds.map((g) => (g.id === d.id ? { ...g, x: nx, y: ny } : g)) };
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // ---------- 端口点击：接线 / 探针 / 选择拖动 ----------
  const onPortDown = (e: React.PointerEvent, ref: PortRef) => {
    e.stopPropagation();
    if (tool === 'wire') {
      const pos = portPosition(draft, ref);
      if (!pos) return;
      if (!wireDraft) {
        setWireDraft({ from: ref, fromPos: pos, bends: [], cursor: pos, snap: null, snapRef: null });
      } else {
        const same = JSON.stringify(wireDraft.from) === JSON.stringify(ref);
        if (!same) {
          const w: Wire = {
            id: nextId('W'),
            a: wireDraft.from,
            b: ref,
            bends: wireDraft.bends.length > 0 ? wireDraft.bends : undefined,
          };
          commitDraft({ ...draft, wires: [...draft.wires, w] });
        }
        setWireDraft(null);
      }
      return;
    }
    if (tool === 'probe') {
      addProbe(ref);
      return;
    }
    if (tool === 'select') {
      if (ref.kind === 'terminal') {
        const c = draft.components.find((x) => x.id === ref.compId);
        if (c) startDrag(e, 'component', c.id, c.x, c.y);
      } else if (ref.kind === 'junction') {
        const j = draft.junctions.find((x) => x.id === ref.junctionId);
        if (j) startDrag(e, 'junction', j.id, j.x, j.y);
      } else {
        const g = draft.grounds.find((x) => x.id === ref.groundId);
        if (g) startDrag(e, 'ground', g.id, g.x, g.y);
      }
    }
  };

  const onWireHitDown = (e: React.PointerEvent, w: Wire) => {
    if (tool === 'select') {
      e.stopPropagation();
      setSelection({ kind: 'wire', id: w.id });
    } else if (tool === 'probe') {
      e.stopPropagation();
      addProbe(w.a); // 导线两端同属一个电气节点，固定到稳定身份 w.a
    }
    // wire/place 工具下不拦截，事件冒泡到背景以添加拐点/放置
  };

  // ---------- 背景指针 ----------
  const onRootPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const p = toWorld(e.clientX, e.clientY);
    setHover(p);
    if (tool.startsWith('place-')) {
      placeAt(p);
      return;
    }
    if (tool === 'wire') {
      if (wireDraft) {
        setWireDraft((wd) =>
          wd ? { ...wd, bends: [...wd.bends, p], cursor: p } : wd,
        );
      }
      return;
    }
    if (tool === 'select') {
      setSelection(null);
      panRef.current = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      setPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const onRootPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = toWorld(e.clientX, e.clientY);
    setHover(p);
    if (wireDraft) {
      const snap = hitPort(draft, p, 16);
      setWireDraft((wd) =>
        wd
          ? {
              ...wd,
              cursor: p,
              snap: snap ? snap.distance <= 16 ? portPosition(draft, snap.ref) : null : null,
              snapRef: snap ? snap.ref : null,
            }
          : wd,
      );
    }
    if (panRef.current) {
      const pan = panRef.current;
      setView((v) => ({ ...v, x: pan.vx + (e.clientX - pan.sx), y: pan.vy + (e.clientY - pan.sy) }));
    }
  };

  const onRootPointerUp = () => {
    panRef.current = null;
    setPanning(false);
  };

  // 全部端口位置（用于吸附点与命中层）。
  const allPorts = useMemo(() => {
    const list: { ref: PortRef; pos: Vec }[] = [];
    for (const c of draft.components) {
      list.push({ ref: { kind: 'terminal', compId: c.id, side: 'p' }, pos: portPosition(draft, { kind: 'terminal', compId: c.id, side: 'p' })! });
      list.push({ ref: { kind: 'terminal', compId: c.id, side: 'q' }, pos: portPosition(draft, { kind: 'terminal', compId: c.id, side: 'q' })! });
    }
    for (const j of draft.junctions) list.push({ ref: { kind: 'junction', junctionId: j.id }, pos: { x: j.x, y: j.y } });
    for (const g of draft.grounds) list.push({ ref: { kind: 'ground', groundId: g.id }, pos: { x: g.x, y: g.y } });
    return list.filter((p) => p.pos);
  }, [draft]);

  const sel = selection;
  const cursor =
    tool === 'select' ? (panning ? 'grabbing' : 'default') : tool === 'probe' ? 'crosshair' : 'crosshair';

  // 正在绘制的导线路径点。
  const wirePreviewPoints: Vec[] | null = wireDraft
    ? [wireDraft.fromPos, ...wireDraft.bends, wireDraft.snap ?? wireDraft.cursor]
    : null;

  return (
    <div ref={containerRef} className="canvas-container">
      <svg
        ref={svgRef}
        className="circuit-svg"
        style={{ cursor, touchAction: 'none' }}
        onPointerDown={onRootPointerDown}
        onPointerMove={onRootPointerMove}
        onPointerUp={onRootPointerUp}
        onPointerLeave={() => setHover(null)}
        onContextMenu={(e) => {
          e.preventDefault();
          setWireDraft(null);
        }}
      >
        <defs>
          <pattern id="dc-grid" width={20} height={20} patternUnits="userSpaceOnUse">
            <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#e2e8f0" strokeWidth={1} />
          </pattern>
          <pattern id="dc-grid-major" width={100} height={100} patternUnits="userSpaceOnUse">
            <rect width={100} height={100} fill="url(#dc-grid)" />
            <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#cbd5e1" strokeWidth={1.2} />
          </pattern>
        </defs>

        {/* 屏幕空间背景 */}
        <rect x={0} y={0} width="100%" height="100%" fill="#f8fafc" />

        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          <rect x={-12000} y={-12000} width={24000} height={24000} fill="url(#dc-grid-major)" />

          {/* 导线 */}
          {draft.wires.map((w) => {
            const pts = wirePolyline(draft, w);
            if (!pts) return null;
            const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
            const selectedWire = sel?.kind === 'wire' && sel.id === w.id;
            return (
              <g key={w.id}>
                {selectedWire && <path d={d} fill="none" stroke="#7dd3fc" strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" opacity={0.8} />}
                <path d={d} fill="none" stroke="#1f2937" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
                {/* 命中层 */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ pointerEvents: 'stroke', cursor: tool === 'select' ? 'pointer' : tool === 'probe' ? 'crosshair' : 'default' }}
                  onPointerDown={(e) => onWireHitDown(e, w)}
                >
                  <title>{`导线 ${w.id}`}</title>
                </path>
              </g>
            );
          })}

          {/* 几何交叉警告标记（不接通） */}
          {crossingPoints.map((c, i) => (
            <g key={`cross-${i}-${c.point.x}-${c.point.y}`} transform={`translate(${c.point.x},${c.point.y})`} style={{ pointerEvents: 'none' }}>
              <circle r={7} fill="#fff7ed" stroke="#ea580c" strokeWidth={2} />
              <path d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5" stroke="#ea580c" strokeWidth={1.8} />
              <title>几何交叉但无结点：导线未连接</title>
            </g>
          ))}

          {/* 接地符号 */}
          {draft.grounds.map((g) => (
            <g
              key={g.id}
              transform={`translate(${g.x},${g.y})`}
              onPointerDown={(e) => startDrag(e, 'ground', g.id, g.x, g.y)}
            >
              <GroundSymbol g={g} selected={sel?.kind === 'ground' && sel.id === g.id} />
            </g>
          ))}

          {/* 显式结点 */}
          {draft.junctions.map((j) => (
            <g
              key={j.id}
              transform={`translate(${j.x},${j.y})`}
              onPointerDown={(e) => startDrag(e, 'junction', j.id, j.x, j.y)}
            >
              <JunctionDot j={j} selected={sel?.kind === 'junction' && sel.id === j.id} />
            </g>
          ))}

          {/* 元件 */}
          {draft.components.map((c) => (
            <g
              key={c.id}
              transform={`translate(${c.x},${c.y}) rotate(${c.rotation})`}
              onPointerDown={(e) => startDrag(e, 'component', c.id, c.x, c.y)}
            >
              <ComponentSymbol c={c} selected={sel?.kind === 'component' && sel.id === c.id} />
            </g>
          ))}

          {/* 端口命中/吸附层 */}
          {allPorts.map(({ ref, pos }, i) => (
            <g key={`port-${i}`}>
              {ref.kind === 'terminal' && <circle cx={pos.x} cy={pos.y} r={4.5} fill="#ffffff" stroke="#334155" strokeWidth={1.8} style={{ pointerEvents: 'none' }} />}
              <circle
                cx={pos.x}
                cy={pos.y}
                r={13}
                fill="transparent"
                style={{ pointerEvents: 'all', cursor: tool === 'wire' || tool === 'probe' ? 'crosshair' : 'pointer' }}
                onPointerDown={(e) => onPortDown(e, ref)}
              >
                <title>{`连接点 ${ref.kind === 'terminal' ? `${ref.compId}:${ref.side}` : ref.kind === 'junction' ? ref.junctionId : ref.groundId}`}</title>
              </circle>
            </g>
          ))}

          {/* 节点电位标签 */}
          {showNodeLabels && solve.ok &&
            solve.report.netlist.nodes.map((n) => {
              const p = n.representative;
              if (!p) return null;
              const nr = solve.report.nodes.find((x) => x.nodeId === n.id);
              const txt = n.isGround ? '地 0 V' : nr && nr.voltage.determined ? `${n.label} ${nr.voltage.text}V` : `${n.label} ${nr?.voltage.text ?? '?'}V`;
              return (
                <text
                  key={`nlabel-${n.id}`}
                  x={p.x}
                  y={p.y - 16}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={700}
                  fill={n.isGround ? '#15803d' : '#0f766e'}
                  stroke="#ffffff"
                  strokeWidth={3.5}
                  paintOrder="stroke"
                  style={{ pointerEvents: 'none' }}
                >
                  {txt.length > 26 ? `${txt.slice(0, 25)}…` : txt}
                </text>
              );
            })}

          {/* 探针标记 */}
          {probes.map((pr) => {
            const pos = portPosition(draft, pr.ref);
            if (!pos) {
              // 目标身份已不存在：面板中明确显示“探针断开”，画布不留伪位置。
              return null;
            }
            const info = probeShortLabel(pr.ref, solve);
            return <ProbeMarker key={pr.id} x={pos.x} y={pos.y} label={info.label} tone={info.tone} onRemove={() => removeProbe(pr.id)} />;
          })}

          {/* 正在绘制的导线 */}
          {wirePreviewPoints && (
            <g style={{ pointerEvents: 'none' }}>
              <path
                d={wirePreviewPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')}
                fill="none"
                stroke="#0284c7"
                strokeWidth={3}
                strokeDasharray="8 5"
                strokeLinecap="round"
              />
              {wireDraft!.bends.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={4} fill="#0284c7" stroke="#fff" strokeWidth={1.5} />
              ))}
              <circle cx={wireDraft!.fromPos.x} cy={wireDraft!.fromPos.y} r={6} fill="none" stroke="#0284c7" strokeWidth={2} />
            </g>
          )}

          {/* 放置幽灵 */}
          {tool.startsWith('place-') && hover && (
            <g transform={`translate(${hover.x},${hover.y})`} opacity={0.55} style={{ pointerEvents: 'none' }}>
              {tool === 'place-J' && <circle r={6} fill="#111827" />}
              {tool === 'place-GND' && <GroundSymbol g={{ id: 'ghost', x: 0, y: 0 }} />}
              {PLACE_DEFAULTS[tool] && (
                <ComponentSymbol
                  c={{ id: 'ghost', kind: PLACE_DEFAULTS[tool].kind, x: 0, y: 0, rotation: 0, value: PLACE_DEFAULTS[tool].value }}
                />
              )}
            </g>
          )}
        </g>
      </svg>

      {/* 画布浮动控件 */}
      <div className="canvas-overlay top-left">
        <ToolHint tool={tool} wireActive={!!wireDraft} />
      </div>
      <div className="canvas-overlay top-right">
        <button className="icon-btn" title="缩小" onClick={() => zoomBy(1 / 1.25)}>－</button>
        <button className="icon-btn" title="放大" onClick={() => zoomBy(1.25)}>＋</button>
        <button className="icon-btn wide" title="适应全部内容" onClick={fitView}>适应</button>
        <button
          className={`icon-btn wide ${showNodeLabels ? 'active' : ''}`}
          title="显示/隐藏节点电位标签"
          onClick={() => wb.setShowNodeLabels(!showNodeLabels)}
        >
          电位标签
        </button>
      </div>
      <div className="canvas-overlay bottom-left status-chips">
        <span className={`chip ${solve.ok ? (solve.report.status === 'inconsistent' ? 'chip-bad' : solve.report.status === 'multiple' ? 'chip-warn' : 'chip-ok') : 'chip-bad'}`}>
          {solve.ok
            ? solve.report.status === 'unique'
              ? '求解：唯一解'
              : solve.report.status === 'multiple'
                ? '求解：相容多解（含自由参数）'
                : '求解：不相容'
            : '求解：输入有误'}
        </span>
        <span className="chip">电气节点 {solve.ok ? solve.report.netlist.nodes.length : '—'}</span>
        <span className="chip">元件 {draft.components.length}</span>
        <span className={`chip ${crossingPoints.length ? 'chip-warn' : ''}`}>几何交叉 {crossingPoints.length}（不接通）</span>
      </div>
    </div>
  );
}

function ToolHint({ tool, wireActive }: { tool: string; wireActive: boolean }) {
  let text = '';
  if (tool === 'select') text = '选择模式：拖动元件/结点移动（电气连接不变）；点击元件改数值、点导线选中，Delete 删除；空白处拖动平移，滚轮缩放。';
  else if (tool === 'wire')
    text = wireActive
      ? '接线中：单击空白添加折线拐点，单击目标连接点完成；Esc / 右键取消。交叉不自动接通。'
      : '导线模式：依次点击两个连接点（元件端子 / 显式结点 / 接地端口）接线；中途可点空白加拐点。';
  else if (tool === 'probe') text = '探针模式：点击元件端子、结点或导线测量该电气节点电位；探针固定到连接身份，目标删除会明确显示断开。';
  else if (tool === 'place-R') text = '放置电阻：点击画布放置正有理电阻（默认 1kΩ），随后在右侧“检查”面板改数值与方向。';
  else if (tool === 'place-I') text = '放置独立电流源：箭头方向即 p→q 同向电流方向（默认 1mA）。';
  else if (tool === 'place-V') text = '放置理想电压源：符号 + 端为 p（Vp−Vq=E），默认 10V；电流由求解器回收。';
  else if (tool === 'place-J') text = '放置显式结点：导线端点落在结点上才真正连通；普通交叉请不要放结点。';
  else if (tool === 'place-GND') text = '放置接地符号：所有接地符号并入同一参考节点 GND（0V）。';
  return <div className="tool-hint">{text}</div>;
}
