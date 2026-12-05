/** 右侧“检查”页：选中元件/导线/结点的数值编辑与电流功率，以及探针列表。 */
import { useEffect, useState } from 'react';
import { useWorkbench } from '../state/Workbench';
import { Section, Badge, AffineView, PolyView } from '../components/ui';
import { portLabel, portKey } from '../core/types';
import { currentDisplay, voltageDisplay, powerDisplay } from '../core/format';
import { fracString } from '../core/rational';

export default function InspectorPanel() {
  const wb = useWorkbench();
  const { selection, draft, solve, evaluation, probes, removeProbe, clearProbes, setTab } = wb;

  return (
    <div className="panel-scroll">
      <Section title="选中对象" defaultOpen>
        {!selection && (
          <p className="muted">
            在画布“选择”模式下点击元件可修改数值/方向并查看电流、功率；点击导线可删除。
            切换到“探针”工具后点击节点/端子/导线即可测电位。
          </p>
        )}
        {selection?.kind === 'component' && <ComponentEditor key={selection.id} id={selection.id} />}
        {selection?.kind === 'wire' && <WireEditor id={selection.id} />}
        {selection?.kind === 'junction' && <JunctionEditor id={selection.id} />}
        {selection?.kind === 'ground' && <GroundEditor id={selection.id} />}
      </Section>

      <Section
        title={`探针（${probes.length}）`}
        extra={probes.length ? <button className="link-btn" onClick={clearProbes}>全部清除</button> : undefined}
      >
        {probes.length === 0 && <p className="muted">尚无探针。选择工具栏“探针”，然后点击画布上的端子、结点或导线。</p>}
        <div className="probe-list">
          {probes.map((p) => {
            const key = portKey(p.ref);
            const nid = solve.ok ? solve.report.netlist.portNode.get(key) : undefined;
            const node = solve.ok ? solve.report.nodes.find((n) => n.nodeId === nid) : undefined;
            const disconnected = solve.ok && !nid;
            const numV = node && evaluation ? evaluation.nodeVoltages[node.nodeId] : null;
            return (
              <div key={p.id} className={`probe-card ${disconnected ? 'probe-disconnected' : ''}`}>
                <div className="probe-head">
                  <Badge tone={disconnected ? 'bad' : node?.voltage.determined ? 'ok' : 'warn'}>
                    {disconnected ? '已断开' : node?.isGround ? '地' : node?.voltage.determined ? '确定量' : '含自由参数'}
                  </Badge>
                  <span className="probe-target" title={portLabel(p.ref, draft)}>
                    {portLabel(p.ref, draft)}
                  </span>
                  <button className="icon-btn tiny" title="移除探针" onClick={() => removeProbe(p.id)}>×</button>
                </div>
                {disconnected ? (
                  <p className="probe-msg bad-text">
                    探针目标（{portLabel(p.ref, draft)}）已随元件/结点删除，身份解析失败；
                    探针不会按屏幕位置改接到其他节点。请重新在画布上放置探针。
                  </p>
                ) : node ? (
                  <div className="probe-value">
                    <span className="muted small">{node.label} 电位 Vp（相对 GND）：</span>
                    <AffineView expr={node.voltage} unit="V" numeric={numV} />
                    {!node.voltage.determined && (
                      <p className="probe-msg">
                        该电位含自由参数（{node.voltage.terms.map((t) => t.param).join('、')}），
                        不是唯一值；可在“求解”页填入参数赋值查看具体预览，系统不会擅自令自由项为 0。
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="muted">求解未完成，暂不能测量。</p>
                )}
              </div>
            );
          })}
        </div>
        {probes.length > 0 && (
          <button className="btn secondary full" onClick={() => setTab('solve')}>
            前往求解页查看逐节点 KCL 与参数赋值 →
          </button>
        )}
      </Section>
    </div>
  );
}

function ComponentEditor({ id }: { id: string }) {
  const wb = useWorkbench();
  const c = wb.draft.components.find((x) => x.id === id);
  const [text, setText] = useState(c?.value ?? '');
  useEffect(() => setText(c?.value ?? ''), [c?.value, c?.id]);
  if (!c) return <p className="muted">元件已不存在。</p>;

  const result = wb.solve.ok ? wb.solve.report.branches.find((b) => b.branch.id === id) : undefined;
  const ev = wb.evaluation;
  const kindName = c.kind === 'R' ? '正有理电阻' : c.kind === 'I' ? '独立电流源' : '理想电压源';
  const unit = c.kind === 'R' ? 'Ω' : c.kind === 'I' ? 'A' : 'V';
  const directionNote =
    c.kind === 'R'
      ? '电流正方向 p→q：i = (Vp − Vq) / R'
      : c.kind === 'I'
        ? `电流源沿 p→q 指定同向电流 I = ${c.value} A（可为负表示反向）`
        : `电压源约束 Vp − Vq = E = ${c.value} V；沿 p→q 的电流为求解回收的未知量`;

  return (
    <div className="editor">
      <div className="editor-row">
        <label>名称</label>
        <input
          className="input"
          value={c.name ?? ''}
          onChange={(e) =>
            wb.patchDraft((d) => ({ ...d, components: d.components.map((x) => (x.id === id ? { ...x, name: e.target.value } : x)) }))
          }
        />
      </div>
      <div className="editor-row">
        <label>类型</label>
        <Badge tone="info">{kindName}</Badge>
      </div>
      <div className="editor-row">
        <label>数值（精确）</label>
        <input
          className="input mono"
          value={text}
          placeholder={c.kind === 'R' ? '正有理数，如 1000 或 1/2' : '有理数，如 10、0.005、-1/2'}
          onFocus={() => wb.pushHistory()}
          onChange={(e) => {
            setText(e.target.value);
            const v = e.target.value;
            wb.patchDraft((d) => ({ ...d, components: d.components.map((x) => (x.id === id ? { ...x, value: v } : x)) }));
          }}
        />
        <span className="unit-tag">{unit}</span>
      </div>
      {c.kind === 'R' && (
        <p className={c.value.trim() === '' ? 'bad-text small' : 'muted small'}>
          {c.value.trim() === '' ? '阻值不能为空。' : '电阻必须为正有理值；支持小数与分数（如 1/3、0.005）。'}
        </p>
      )}
      <div className="editor-row">
        <label>方向（旋转）</label>
        <div className="segmented">
          {([0, 90, 180, 270] as const).map((r) => (
            <button
              key={r}
              className={`seg-btn ${c.rotation === r ? 'active' : ''}`}
              onClick={() =>
                wb.commitDraft({
                  ...wb.draft,
                  components: wb.draft.components.map((x) => (x.id === id ? { ...x, rotation: r } : x)),
                })
              }
            >
              {r}°
            </button>
          ))}
        </div>
      </div>
      <p className="direction-note">{directionNote}</p>

      {wb.solve.ok && result ? (
        <div className="result-box">
          <div className="result-title">求解结果（p→q 正方向）</div>
          <div className="result-line">
            <span>支路电压 Vp−Vq：</span>
            <AffineView expr={result.voltage} unit="V" numeric={ev?.branchVoltages[id] ?? null} />
          </div>
          <div className="result-line">
            <span>同向电流 i：</span>
            <AffineView expr={result.current} unit="A" numeric={ev?.branchCurrents[id] ?? null} />
          </div>
          <div className="result-line">
            <span>吸收功率 P=(Vp−Vq)·i：</span>
            <PolyView poly={result.power} unit="W" numeric={ev?.branchPowers[id] ?? null} />
          </div>
          <p className="muted small">
            {c.kind === 'R' && (
              <>
                阅读：电流 {result.current.determined ? currentDisplay(result.current.c) : ev ? currentDisplay(ev.branchCurrents[id]) : '含自由参数，见上式'}；
                {result.voltage.determined ? `电压 ${voltageDisplay(result.voltage.c)}；` : ''}
                功率{' '}
                {result.power.size === 1 && result.power.has('')
                  ? powerDisplay(result.power.get('')!)
                  : ev
                    ? powerDisplay(ev.branchPowers[id])
                    : '含自由参数，见上式'}
                。
              </>
            )}
            {c.kind === 'V' &&
              (result.current.determined ? (
                <>
                  源电流精确值 {fracString(result.current.c)} A（
                  {result.current.c.n < 0n ? '负值表示实际电流与 p→q 方向相反，该源发出功率' : '正值表示沿 p→q 吸收功率'}）；
                  吸收功率见上表，全电路功率和恒为 0。
                </>
              ) : (
                <>该电压源电流含自由参数（电流分配自由度），请在“求解”页赋值查看具体分配。</>
              ))}
            {c.kind === 'I' && <>电流源沿 p→q 给定 I = {c.value} A（可带符号）；其两端电压由网络决定，吸收功率 P = (Vp−Vq)·I。</>}
          </p>
        </div>
      ) : (
        <div className="result-box error-box">
          <div className="result-title bad-text">无法求解</div>
          <pre className="error-pre">{wb.solve.ok ? '' : wb.solve.error}</pre>
        </div>
      )}

      <button className="btn danger full" onClick={wb.deleteSelection}>
        删除该元件（同时移除相连导线；探针目标将明确断开）
      </button>
    </div>
  );
}

function WireEditor({ id }: { id: string }) {
  const wb = useWorkbench();
  const wire = wb.draft.wires.find((x) => x.id === id);
  if (!wire) return <p className="muted">导线已不存在。</p>;
  return (
    <div className="editor">
      <p className="muted">
        导线 <b className="mono">{wire.id}</b> 连接：
      </p>
      <ul className="ref-list">
        <li>{portLabel(wire.a, wb.draft)}</li>
        <li>{portLabel(wire.b, wb.draft)}</li>
      </ul>
      <p className="muted small">导线只在两端的连接点建立电气连接；与其他导线的几何交叉不会接通。</p>
      <button className="btn danger full" onClick={wb.deleteSelection}>删除该导线（连通分量立即重建）</button>
    </div>
  );
}

function JunctionEditor({ id }: { id: string }) {
  const wb = useWorkbench();
  const j = wb.draft.junctions.find((x) => x.id === id);
  if (!j) return <p className="muted">结点已不存在。</p>;
  return (
    <div className="editor">
      <div className="editor-row">
        <label>名称</label>
        <input
          className="input"
          value={j.name ?? ''}
          onChange={(e) =>
            wb.patchDraft((d) => ({ ...d, junctions: d.junctions.map((x) => (x.id === id ? { ...x, name: e.target.value } : x)) }))
          }
        />
      </div>
      <p className="muted small">显式结点是导线端点的连接身份；移动它只改变图形位置，不改变连接。</p>
      <button className="btn danger full" onClick={wb.deleteSelection}>删除结点（同时移除接入导线）</button>
    </div>
  );
}

function GroundEditor({ id }: { id: string }) {
  const wb = useWorkbench();
  const g = wb.draft.grounds.find((x) => x.id === id);
  if (!g) return <p className="muted">接地符号已不存在。</p>;
  return (
    <div className="editor">
      <p className="muted">接地符号 <b className="mono">{g.id}</b>：所有接地符号在网表中并入同一参考节点 GND（电位 0 V）。</p>
      <button className="btn danger full" onClick={wb.deleteSelection}>删除接地符号</button>
    </div>
  );
}
