/** “求解”页：三类解状态、冲突诊断、自由参数赋值、节点电位、支路电流功率、逐节点 KCL、网表与消元记录。 */
import { useWorkbench } from '../state/Workbench';
import { Section, Badge, AffineView, PolyView, DataTable } from '../components/ui';
import { fracString } from '../core/rational';
import { polyText } from '../core/solver';
import type { SolveReport } from '../core/solver';

export default function SolvePanel() {
  const wb = useWorkbench();
  const solve = wb.solve;

  if (!solve.ok) {
    return (
      <div className="panel-scroll">
        <div className="error-box big">
          <div className="result-title bad-text">网表构建失败，未进行求解</div>
          <pre className="error-pre">{solve.error}</pre>
          <p className="muted small">请检查元件数值（电阻必须为正有理数）与连接引用。画布草稿仍保留，修正后会自动重新求解。</p>
        </div>
      </div>
    );
  }
  const report = solve.report;
  const ev = wb.evaluation;

  return (
    <div className="panel-scroll">
      <StatusBanner status={report.status} />

      {report.conflicts.length > 0 && (
        <Section title={`冲突诊断（${report.conflicts.length}）`} defaultOpen>
          {report.conflicts.map((c, i) => (
            <div key={i} className="conflict-card">
              <div className="conflict-title">⚠ {c.title}</div>
              <p>{c.detail}</p>
              <div className="conflict-sources">
                {c.sourceNames.map((n) => (
                  <Badge key={n} tone="bad">{n}</Badge>
                ))}
                {c.discrepancy !== undefined && (
                  <span className="mono small bad-text">残差 Δ = {fracString(c.discrepancy)} V（必须为 0）</span>
                )}
              </div>
            </div>
          ))}
        </Section>
      )}

      {report.params.length > 0 && (
        <Section title={`自由参数（${report.params.length} 个）· 探针区分确定量与参数量`} defaultOpen>
          <p className="muted small">
            方程组相容但欠定：以下参数可任取精确有理数，所有含参数的量都是一族解。
            填入赋值后下方表格给出<b>该赋值下的具体预览</b>（明确标注），
            系统不会把自由项擅自当作 0 来冒充唯一解。
          </p>
          <div className="param-list">
            {report.params.map((p) => (
              <div key={p.token} className="param-card">
                <div className="param-head">
                  <Badge tone="warn">{p.token}</Badge>
                  <b>{p.label}</b>
                </div>
                <p className="muted small">{p.description}</p>
                <div className="editor-row">
                  <label>赋值（精确）</label>
                  <input
                    className="input mono"
                    placeholder="如 0、-1/2、3/1000"
                    value={wb.assignments[p.token] ?? ''}
                    onChange={(e) => wb.setAssignment(p.token, e.target.value)}
                  />
                </div>
              </div>
            ))}
          </div>
          {wb.evalError && <p className="bad-text small">赋值解析失败：{wb.evalError}</p>}
          <div className="button-row">
            <button
              className="btn secondary small-btn"
              onClick={() => {
                for (const p of report.params) wb.setAssignment(p.token, '0');
              }}
            >
              全部填 0 作示例赋值
            </button>
            <button className="btn ghost small-btn" onClick={wb.clearAssignments}>清除赋值（回到符号解）</button>
          </div>
        </Section>
      )}

      <Section title="求解规模与分数消元" defaultOpen={false}>
        <div className="stat-grid">
          <Stat label="未知量" value={`${report.matrixInfo.totalUnknowns}`} sub={`电位 ${report.matrixInfo.voltageUnknowns} + 源电流 ${report.matrixInfo.sourceCurrentUnknowns}`} />
          <Stat label="方程" value={`${report.matrixInfo.totalRows}`} sub={`KCL ${report.matrixInfo.kclRows} + 电压约束 ${report.matrixInfo.constraintRows}`} />
          <Stat label="RREF 秩" value={`${report.stats.rank}`} sub={`自由列 ${report.params.length}`} />
          <Stat label="分数运算" value={`${report.stats.fractionOps}`} sub={`单元格更新 ${report.stats.cellUpdates}`} />
          <Stat label="最大分数位长" value={`${report.stats.maxFractionBits} bit`} sub={`消元 ${report.stats.elapsedMs} ms`} />
          <Stat label="求解总耗时" value={`${report.solveMs} ms`} sub={`行交换 ${report.stats.rowSwaps}`} />
        </div>
        <p className="muted small organization-note">{report.organizationNote}</p>
      </Section>

      <Section title="节点电位（精确有理数）" defaultOpen>
        <DataTable
          head={['电气节点', '电位 V（相对 GND）', '赋值数值预览']}
          rows={report.nodes.map((n) => [
            <span key="id" className="mono">{n.nodeId}</span>,
            <AffineView key="v" expr={n.voltage} unit="V" numeric={ev ? ev.nodeVoltages[n.nodeId] : null} />,
            n.isGround ? <span key="g" className="muted">参考节点</span> : ev ? <AffineView key="n" expr={n.voltage} unit="V" /> : <span key="na" className="muted">待赋值参数</span>,
          ])}
        />
      </Section>

      <Section title="元件电流与功率（p→q 正方向）" defaultOpen>
        <DataTable
          head={['元件', '支路电压 Vp−Vq', '同向电流 i', '吸收功率 P=u·i']}
          rows={report.branches.map((b) => [
            <span key="b" className="branch-name">
              <Badge tone={b.branch.kind === 'R' ? 'info' : b.branch.kind === 'I' ? 'warn' : 'bad'}>
                {b.branch.kind}
              </Badge>
              <span className="mono">{b.branch.name}</span>
              <span className="muted small">{b.branch.valueText}{b.branch.kind === 'R' ? 'Ω' : b.branch.kind === 'I' ? 'A' : 'V'}</span>
            </span>,
            <AffineView key="u" expr={b.voltage} unit="V" numeric={ev?.branchVoltages[b.branch.id] ?? null} />,
            <AffineView key="i" expr={b.current} unit="A" numeric={ev?.branchCurrents[b.branch.id] ?? null} />,
            <PolyView key="p" poly={b.power} unit="W" numeric={ev?.branchPowers[b.branch.id] ?? null} />,
          ])}
        />
        <div className="power-sum">
          <span>所有元件吸收功率之和：</span>
          <PolyView poly={report.totalPower} unit="W" numeric={ev ? ev.totalPower : null} />
          <Badge tone={report.totalPower.size === 0 ? 'ok' : 'warn'}>
            {report.totalPower.size === 0 ? '恒为 0（功率守恒）' : polyText(report.totalPower)}
          </Badge>
        </div>
      </Section>

      <Section title={`逐节点 KCL（每个非地节点出流和 = 0，共 ${report.kcl.length}）`} defaultOpen>
        <div className="kcl-list">
          {report.kcl.map((row) => (
            <div key={row.nodeId} className="kcl-card">
              <div className="kcl-head">
                <b>{row.label}</b>
                <Badge tone={row.residual.size === 0 ? 'ok' : 'bad'}>
                  残差 {row.residual.size === 0 ? '0（精确）' : polyText(row.residual)}
                </Badge>
                {ev && <Badge tone="muted">数值残差 {fracString(ev.kclResidual[row.nodeId])} A</Badge>}
              </div>
              <div className="kcl-eq mono">{row.equationText}</div>
              <div className="kcl-items">
                {row.items.map((it) => (
                  <span key={it.branchId} className="kcl-item">
                    {it.sign === 1 ? '流出' : '流入'} · {it.name}: <span className="mono">{it.current.text}</span>
                    {it.current.determined && <span className="muted"> = {fracString(it.current.c)} A</span>}
                  </span>
                ))}
                {row.items.length === 0 && <span className="muted">该节点无支路连接（纯导线/孤立点）。</span>}
              </div>
            </div>
          ))}
        </div>
      </Section>

      {report.warnings.length > 0 && (
        <Section title={`几何/连接提示（${report.warnings.length}）`} defaultOpen={false}>
          <ul className="warning-list">
            {report.warnings.map((w, i) => (
              <li key={i}>⚠ {w}</li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="本次求解网表（草稿与网表分离的快照）" defaultOpen={false}>
        <p className="muted small">
          网表由当前草稿的连接身份并查集重建；拖动图形不会改变它，删除导线后重新求解即得到新的实际连通分量。
        </p>
        <div className="netlist-block">
          <div className="netlist-col">
            <h4>电气节点（{report.netlist.nodes.length}）</h4>
            {report.netlist.nodes.map((n) => (
              <div key={n.id} className="net-line">
                <span className="mono">{n.id}</span> {n.label}
                <span className="muted small"> [{n.portKeys.join(', ')}]</span>
              </div>
            ))}
          </div>
          <div className="netlist-col">
            <h4>支路（{report.netlist.branches.length}）</h4>
            {report.netlist.branches.map((b) => (
              <div key={b.id} className="net-line mono">
                {b.kind} <b>{b.name}</b> {b.p} → {b.q}，{b.valueText}
                {b.kind === 'R' ? 'Ω' : b.kind === 'I' ? 'A（同向）' : 'V（约束）'}
              </div>
            ))}
          </div>
        </div>
      </Section>
    </div>
  );
}

function StatusBanner({ status }: { status: SolveReport['status'] }) {
  if (status === 'unique') {
    return (
      <div className="status-banner status-ok">
        <Badge tone="ok">唯一解</Badge>
        <span>所有节点电位与源电流都由精确分数唯一确定；探针显示确定量。</span>
      </div>
    );
  }
  if (status === 'multiple') {
    return (
      <div className="status-banner status-warn">
        <Badge tone="warn">相容多解</Badge>
        <span>方程相容但存在自由参数（浮动域公共电位或源电流分配）；结果以参数式给出，可赋值预览。</span>
      </div>
    );
  }
  return (
    <div className="status-banner status-bad">
      <Badge tone="bad">不相容</Badge>
      <span>电压约束相互矛盾（如不等电动势的理想电压源并联/冲突回路）；下方已指出具体冲突源，不存在合法解。</span>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat-card">
      <div className="stat-label">{label}</div>
      <div className="stat-value mono">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
