/** “基准”页：生成 64 节点电压源树，记录未知数/分数消元/源电流回流与校验。 */
import { useWorkbench } from '../state/Workbench';
import { Section, Badge, DataTable } from '../components/ui';
import { fracString } from '../core/rational';

export default function BenchmarkPanel() {
  const wb = useWorkbench();
  const rec = wb.benchmarkRecord;

  return (
    <div className="panel-scroll">
      <Section title="64 节点电压源树 · 规模与求解工作量" defaultOpen>
        <p className="muted small">
          生成 64 个树节点：64 个理想电压源沿树连到地（构成以 GND 为根的树），
          每个节点另有一只对地电阻；含显式母线结点与 320 根导线。
          联合 MNA 未知量为 128（64 个节点电位 + 64 个必须回收的源电流），
          方程为 128（64 条 KCL + 64 条电压约束）。
          基准同时用“电压约束化简 + 叶子向根回流”独立回收全部 64 个源电流并与 MNA 精确对照。
        </p>
        <div className="button-row">
          <button className="btn primary" disabled={wb.benchmarkBusy} onClick={() => void wb.runBenchmark(64)}>
            {wb.benchmarkBusy ? '精确消元中…' : '运行 64 节点基准'}
          </button>
          <button className="btn secondary" onClick={() => wb.loadTreeDraft(64)}>
            载入网络到画布
          </button>
        </div>
        {wb.benchmarkBusy && <div className="loading-line">正在执行 BigInt 分数高斯-若尔当消元与树回流…</div>}
      </Section>

      {rec ? (
        <>
          <Section title="校验结论" defaultOpen>
            <div className="check-grid">
              <Check ok={rec.checks.mnaStatusUnique} label="MNA 唯一解（秩 128）" />
              <Check ok={rec.checks.kclResidualsAllZero} label="逐节点 KCL 符号残差全为 0" />
              <Check ok={rec.checks.totalPowerZero} label="全元件吸收功率和为 0" />
              <Check ok={rec.checks.groundKclZero} label={`地 KCL 残差 ${rec.recovery.groundKclResidual}`} />
              <Check ok={rec.checks.recoveryMatchesMna} label={`回流源电流与 MNA 一致 ${rec.checks.sourceCurrentsMatched}/${rec.checks.sourceCurrentsTotal}`} />
            </div>
          </Section>

          <Section title="方程未知数与分数消元（联合 MNA）" defaultOpen>
            <div className="stat-grid">
              <Stat2 label="未知量总数" value={rec.matrix.totalUnknowns} sub={`电位 ${rec.matrix.voltageUnknowns} + 源电流 ${rec.matrix.sourceCurrentUnknowns}`} />
              <Stat2 label="方程总数" value={rec.matrix.totalRows} sub={`KCL ${rec.matrix.kclRows} + 约束 ${rec.matrix.constraintRows}`} />
              <Stat2 label="RREF 秩 / 自由列" value={`${rec.elimination.rank} / 0`} />
              <Stat2 label="分数运算次数" value={rec.elimination.fractionOps} sub={`单元格更新 ${rec.elimination.cellUpdates}；消元 ${rec.elimination.eliminations} 次`} />
              <Stat2 label="主元归一化单元格" value={rec.elimination.normalizationCells} sub={`行交换 ${rec.elimination.rowSwaps}`} />
              <Stat2 label="分数最大位长" value={`${rec.elimination.maxFractionBits} bit`} sub={`消元耗时 ${rec.elimination.elapsedMs} ms`} />
            </div>
          </Section>

          <Section title="超节点化简 + 树回流（源电流回收，不省略）" defaultOpen>
            <div className="stat-grid">
              <Stat2 label="电压约束直接确定电位" value={rec.n} sub="超节点后电位未知量为 0" />
              <Stat2 label="回流源电流步数" value={rec.recovery.currents.length} sub="叶子 → 根递推" />
              <Stat2 label="回流分数运算" value={rec.recovery.rationalOps} sub={`最大位长 ${rec.recovery.maxFractionBits} bit；${rec.recovery.elapsedMs} ms`} />
            </div>
            <DataTable
              head={['源', '回流电流 p→q (A)', 'MNA 电流 (A)']}
              rows={rec.recovery.currents.slice(0, 12).map((c) => {
                const mnaBranch = rec.report?.branches.find((b) => b.branch.id === c.sourceId);
                return [
                  <span key="id" className="mono">{c.sourceId}</span>,
                  <span key="r" className="mono">{c.current}</span>,
                  <span key="m" className="mono">{mnaBranch?.current.determined ? fracString(mnaBranch.current.c) : '含参数'}</span>,
                ];
              })}
            />
            <p className="muted small">仅展示前 12 个；全部 64 个源电流已在 IndexedDB 基准记录与 reports/benchmark-64.md 中完整保存。</p>
          </Section>

          <Section title="节点电位样例（精确分数 V）" defaultOpen={false}>
            <DataTable
              head={['树节点', '电位']}
              rows={rec.voltageSamples.map((v) => [
                <span key="n" className="mono">{v.nodeId}</span>,
                <span key="v" className="mono">{v.value} V</span>,
              ])}
            />
          </Section>

          <Section title="网络规模与持久化" defaultOpen={false}>
            <ul className="fact-list">
              <li>元件 {rec.draftStats.components}（64 V + 64 R），显式结点 {rec.draftStats.junctions}，接地符号 {rec.draftStats.grounds}，导线 {rec.draftStats.wires}。</li>
              <li>求解后电气节点 {rec.draftStats.electricalNodes}（含 GND）。</li>
              <li>运行时间（生成时间戳）：{rec.generatedAt}</li>
              <li>本次记录已写入 IndexedDB「基准历史」；测试同时生成 reports/benchmark-64.json 与 benchmark-64.md。</li>
            </ul>
            <BenchmarkHistory />
          </Section>
        </>
      ) : (
        <Section title="基准历史" defaultOpen>
          <BenchmarkHistory />
        </Section>
      )}
    </div>
  );
}

function BenchmarkHistory() {
  const wb = useWorkbench();
  if (wb.benchmarkHistory.length === 0) return <p className="muted small">暂无历史记录，点击上方按钮运行。</p>;
  return (
    <DataTable
      head={['记录', '时间', '节点', '未知量', '校验']}
      rows={wb.benchmarkHistory.slice(0, 8).map((h) => [
        <span key="id" className="mono small">{h.id}</span>,
        <span key="t" className="small">{new Date(h.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>,
        <span key="n" className="mono">{h.summary.n}</span>,
        <span key="u" className="mono">{h.summary.matrix.totalUnknowns}</span>,
        <Badge key="c" tone={h.summary.checks.recoveryMatchesMna && h.summary.checks.kclResidualsAllZero ? 'ok' : 'bad'}>
          {h.summary.checks.sourceCurrentsMatched}/{h.summary.checks.sourceCurrentsTotal} 一致
        </Badge>,
      ])}
    />
  );
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <div className={`check-item ${ok ? 'check-ok' : 'check-bad'}`}>
      <span className="check-mark">{ok ? '✓' : '✗'}</span>
      <span>{label}</span>
    </div>
  );
}

function Stat2({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="stat-card">
      <div className="stat-label">{label}</div>
      <div className="stat-value mono">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}
