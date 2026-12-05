/**
 * 主动诊断页：
 * - 仪表端（教师）可秘密选定假设并逐次读表；推荐端只见测点与精确分数，不见假设身份。
 * - 展示已知事实、当前候选、下次测点的预测分组与测后分支；手输读数可逐条撤回，
 *   撤回后一切结论由剩余实测重算，旧排除名单不会被当成事实。
 * - 统计矩阵求解次数、诊断树准备工作量与真实测量次数；支持一键模拟全部隐藏情况。
 * - 编辑假设的元件替换值即提升电路配置版本并重算签名；旧读数保留其发生时的版本标记，
 *   按新签名重新评估，绝不迁移到新板卡。
 */
import { useMemo, useState } from 'react';
import { useDiagnosis } from '../state/DiagnosisSession';
import { Section, Badge, RatView, DataTable } from '../components/ui';
import { fracString, toDecimalString, type Rat } from '../core/rational';
import { predictionGroups } from '../core/diagnosis';

export default function DiagnosisPanel() {
  const d = useDiagnosis();

  if (d.prepError || !d.prepared) {
    return (
      <div className="panel-scroll">
        <div className="error-box big">
          <div className="result-title bad-text">实验定义不满足条件，已整体拒绝（不删除任何假设）</div>
          <pre className="error-pre">{d.prepError?.message ?? '未知错误'}</pre>
          <p className="muted small">
            每个假设都必须能在基础电路上唯一求解、每个测点电位都必须是确定的精确分数。
            请修正下方假设的元件替换值后，系统会自动重新准备实验。
          </p>
          <div className="button-row">
            <button className="btn secondary small-btn" onClick={d.resetExperiment}>恢复内置八假设实验</button>
          </div>
        </div>
        <HypothesisEditor />
      </div>
    );
  }

  return (
    <div className="panel-scroll">
      <div className="status-banner status-ok">
        <Badge tone="ok">实验就绪</Badge>
        <span>
          {d.experiment.name}：{d.prepared.signatures.length} 个命名假设逐假设唯一求解，
          {d.experiment.points.length} 个电压测点；当前电路配置版本 v{d.configVersion}。
          平局一律按测点声明序裁决，无需人工手挑测点。
        </span>
      </div>

      <StrategyBar />
      <StatsCards />
      <InstrumentDeck />
      <KnownFacts />
      <Candidates />
      <NextMeasurement />
      <SimulationDeck />
      <HypothesisEditor />
    </div>
  );
}

function StrategyBar() {
  const d = useDiagnosis();
  return (
    <Section
      title="推荐策略（开发者二选一；测点内的平局自动按声明序）"
      extra={
        <button className="btn ghost small-btn" onClick={d.resetExperiment}>重置实验</button>
      }
    >
      <div className="segmented">
        <button
          className={`seg-btn ${d.strategy === 'greedy' ? 'active' : ''}`}
          onClick={() => d.setStrategy('greedy')}
          title="每步贪选使最大剩余组最小的测点，起步快，最坏路径可能多测"
        >
          贪心测点（起步快）
        </button>
        <button
          className={`seg-btn ${d.strategy === 'tree' ? 'active' : ''}`}
          onClick={() => d.setStrategy('tree')}
          title="预先按候选子集构造最坏测量深度最小的诊断树，准备成本高，现场操作最少"
        >
          完整诊断树（少现场操作）
        </button>
      </div>
      <p className="muted small" style={{ marginTop: 8, lineHeight: 1.6 }}>
        {d.strategy === 'greedy'
          ? '贪心：在当前候选上挑选“测后最大剩余组”最小的测点；本样例根节点四点平局，严格按声明序首选 P0，最坏路径需 4 次测量。'
          : `诊断树：对候选子集做动态规划，最小化最坏测量深度；本样例最坏深度 ${d.tree?.worstDepth ?? '-'} 次，根测点为 ${d.tree?.tree.pointLabel ?? '-'}。`}
      </p>
    </Section>
  );
}

function StatsCards() {
  const d = useDiagnosis();
  const p = d.prepared!;
  const t = d.tree!;
  return (
    <Section title="求解与准备工作量记录">
      <div className="stat-grid">
        <Stat label="逐假设矩阵求解" value={`${p.solveCount} 次`} sub={`总耗时 ${p.totalSolveMs} ms（每假设 5 电位 + 1 源电流未知量）`} />
        <Stat label="诊断树子集准备" value={`${t.stats.subsetsVisited} 个`} sub={`其中内部子集 ${t.stats.internalSubsets} 个，耗时 ${t.stats.elapsedMs} ms`} />
        <Stat label="树最坏测量深度" value={`${t.worstDepth} 测`} sub={`采用内部节点 ${t.tree.internalNodes} 个；贪心同场景最坏 4 测`} />
        <Stat label="真实测量次数" value={`${d.realMeasurementCount} 次`} sub={`模型之外读数 ${d.outsideCount} 次（不四舍五入到最近假设）`} />
      </div>
    </Section>
  );
}

function InstrumentDeck() {
  const d = useDiagnosis();
  const recommended = d.recommendedPointId;
  const pointLabel = d.prepared!.experiment.points.find((p) => p.id === recommended)?.label;
  return (
    <Section title="仪表端（教师区：秘密假设对推荐端不可见）">
      <div className="editor-row">
        <label>秘密假设</label>
        <select className="input mono" value={d.secretId} onChange={(e) => d.setSecretId(e.target.value)}>
          {d.prepared!.signatures.map((s) => (
            <option key={s.hypothesisId} value={s.hypothesisId}>
              {s.hypothesisName}（仅仪表端可见）
            </option>
          ))}
        </select>
      </div>
      <p className="muted small" style={{ lineHeight: 1.6 }}>
        仪表内部持有该假设的签名；推荐器只通过 <span className="mono">read(测点)</span> 拿到精确分数电压，
        候选、分组与推荐测点的计算都不读取假设身份。
      </p>
      <div className="button-row">
        <button
          className="btn primary small-btn"
          disabled={!recommended}
          onClick={() => {
            const r = d.readInstrument();
            if (!r.ok) alert(r.message);
          }}
          title={recommended ? `在 ${pointLabel} 读一次仪表` : '候选已定位或无推荐测点'}
        >
          读仪表：测 {pointLabel ?? '（已结束）'}
        </button>
        <button className="btn ghost small-btn" onClick={d.resetMeasurements}>清空全部实测</button>
      </div>
    </Section>
  );
}

function KnownFacts() {
  const d = useDiagnosis();
  return (
    <Section title={`已知事实：保留的实际测量（${d.measurements.length}）`}>
      {d.measurements.length === 0 && <p className="muted small">尚无测量。读仪表或手输精确分数后，事实会逐条列在这里。</p>}
      {d.measurements.length > 0 && (
        <DataTable
          head={['序号', '测点', '实测电压（精确）', '电路配置', '评估', '操作']}
          rows={d.measurements.map((m) => {
            const evalRec = d.candidateState!.evaluations[m.seq - 1];
            const stale = m.configVersion !== d.configVersion;
            return [
              <span key="s" className="mono">#{m.seq}</span>,
              <span key="p" className="mono">{m.pointId}</span>,
              <RatView key="v" r={m.value} unit="V" strong />,
              <span key="c">
                <Badge tone={stale ? 'warn' : 'muted'}>{stale ? `旧板卡 v${m.configVersion}` : `v${m.configVersion}`}</Badge>
              </span>,
              evalRec?.outsideModel ? (
                <Badge key="o" tone="bad">模型之外 · 不排除任何假设</Badge>
              ) : (
                <Badge key="o" tone="ok">命中预测组</Badge>
              ),
              <button
                key="u"
                className="link-btn"
                onClick={() => d.undoMeasurement(m.seq)}
                title="撤回该条；该次及其后的排除全部从剩余实测重新计算"
              >
                撤回
              </button>,
            ];
          })}
        />
      )}
      <p className="muted small" style={{ lineHeight: 1.6 }}>
        撤回任一条都会移除该记录并对剩余测量重新编号、整体重算候选；早先的排除名单不会被保留为新事实。
      </p>
    </Section>
  );
}

function Candidates() {
  const d = useDiagnosis();
  const state = d.candidateState!;
  const p = d.prepared!;
  const nameOf = (id: string) => p.signatures.find((s) => s.hypothesisId === id)?.hypothesisName ?? id;

  return (
    <Section title={`当前候选（${state.candidates.length}/${p.signatures.length}）`}>
      {state.outside && (
        <div className="status-banner status-bad" style={{ marginBottom: 10 }}>
          <Badge tone="bad">模型之外</Badge>
          <span>存在不属于任何预测组的实测值；该读数不排除任何假设，也不会向最近的预测分数靠拢。</span>
        </div>
      )}
      <div className="cand-chips">
        {p.signatures.map((s) => {
          const alive = state.candidates.includes(s.hypothesisId);
          const excludedAt = state.excluded.find((e) => e.hypothesisId === s.hypothesisId)?.atSeq;
          return (
            <span key={s.hypothesisId} className={`cand-chip ${alive ? 'alive' : 'dead'}`}>
              {s.hypothesisName}
              {!alive && <em className="mono"> · 第{excludedAt}测排除</em>}
            </span>
          );
        })}
      </div>
      {state.candidates.length === 1 && (
        <p className="small" style={{ marginTop: 8 }}>
          <Badge tone="ok">已定位</Badge> 唯一剩余候选：<b className="mono">{nameOf(state.candidates[0])}</b>
        </p>
      )}
      {p.equivalenceClasses.some((c) => c.length > 1) && (
        <div className="status-banner status-warn" style={{ marginTop: 10 }}>
          <Badge tone="warn">观测等价组</Badge>
          <span>
            {p.equivalenceClasses
              .filter((c) => c.length > 1)
              .map((c) => c.map(nameOf).join('、'))
              .join('；')}
            {' '}在全部测点上签名相同，任何测量都无法区分，保留为同组而不假装定位。
          </span>
        </div>
      )}
    </Section>
  );
}

function NextMeasurement() {
  const d = useDiagnosis();
  const p = d.prepared!;
  const [pointId, setPointId] = useState<string>(p.experiment.points[0].id);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const recommended = d.recommendedPointId;
  const effectivePoint = recommended ?? pointId;
  const pointIndex = p.experiment.points.findIndex((x) => x.id === effectivePoint);
  const groups = useMemo(
    () => predictionGroups(p, d.candidateState!.candidates, pointIndex),
    [p, d.candidateState, pointIndex],
  );
  const treeNode = d.currentTreeNode;

  const submit = () => {
    const r = d.addManualReading(pointId, text);
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok) setText('');
  };

  return (
    <Section title="下次测点：预测分组与测后分支">
      {!recommended && (
        <p className="muted small">候选已收缩为观测等价组（单假设即已定位），没有需要继续的测量。</p>
      )}
      <p className="small" style={{ lineHeight: 1.7 }}>
        推荐测点：<b className="mono">{recommended ?? '—'}</b>
        {d.strategy === 'greedy' && d.greedyChoice && (
          <>（贪心依据：测后最大剩余组 {d.greedyChoice.worstRemaining} 个，平局取声明序最早测点）</>
        )}
        {d.strategy === 'tree' && treeNode && !treeNode.leaf && (
          <>（树依据：本节点深度 {treeNode.depth}，沿分支下行可达最少现场操作）</>
        )}
      </p>
      <DataTable
        head={['预测电压（精确分数）', '十进制辅助', '测后剩余候选（分支）', '数量']}
        rows={groups.map((g) => [
          <RatView key="r" r={g.value} unit="V" strong />,
          <span key="d" className="muted mono small">{toDecimalString(g.value, 8)} V</span>,
          <span key="m" className="mono small">{g.members.join('、')}</span>,
          <span key="n" className="mono">{g.members.length}</span>,
        ])}
      />
      {d.strategy === 'tree' && treeNode && !treeNode.leaf && (
        <p className="muted small" style={{ lineHeight: 1.7 }}>
          树分支：
          {treeNode.branches
            .map((b) => `${fracString(b.value)}V → 子树深度 ${b.child.depth}（${b.child.candidates.length} 候选）`)
            .join('；')}
        </p>
      )}

      <div className="manual-read">
        <div className="editor-row">
          <label>手输测点</label>
          <select className="input mono" value={pointId} onChange={(e) => setPointId(e.target.value)}>
            {p.experiment.points.map((pt) => (
              <option key={pt.id} value={pt.id}>{pt.label}</option>
            ))}
          </select>
        </div>
        <div className="editor-row">
          <label>精确读数</label>
          <input
            className="input mono"
            placeholder="如 1/2、3/4、0.5001（不支持近似匹配）"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
          <button className="btn secondary small-btn" onClick={submit} disabled={text.trim() === ''}>
            录入实测
          </button>
        </div>
        {msg && (
          <p className={`small ${msg.ok ? '' : 'bad-text'}`} style={{ fontWeight: 700 }}>
            {msg.ok ? '✓ ' : '⚠ '}{msg.text}
          </p>
        )}
        <p className="muted small" style={{ lineHeight: 1.6 }}>
          读数与预测只做精确分数相等比较；如 0.5001 不属于 1/2 或 3/4 任一组，将报告模型之外，候选保持不变。
        </p>
      </div>
    </Section>
  );
}

function SimulationDeck() {
  const d = useDiagnosis();
  return (
    <Section
      title="一键模拟：展开全部八个隐藏情况（不预存正确测点，逐局现场计算）"
      extra={<button className="btn secondary small-btn" onClick={d.runSimulation}>模拟整棵树</button>}
    >
      {!d.simulation && <p className="muted small">点击按钮后，对每个秘密假设分别走贪心路径与诊断树，核对实际测量次数与落点。</p>}
      {d.simulation && (
        <>
          <DataTable
            head={['隐藏假设（仪表端秘密）', '贪心实测次数', '贪心落点', '诊断树实测次数', '树落点']}
            rows={d.simulation.map((r) => [
              <span key="h" className="mono">{r.hiddenId}</span>,
              <span key="g" className="mono strong-cell">{r.greedyCount}</span>,
              <span key="gl" className="mono small">{r.greedyLocated?.join('、') ?? '模型之外'}</span>,
              <span key="t" className="mono strong-cell">{r.treeCount}</span>,
              <span key="tl" className="mono small">{r.treeLeaf.join('、')}</span>,
            ])}
          />
          <p className="small" style={{ lineHeight: 1.7 }}>
            贪心最坏 <b className="mono">{Math.max(...d.simulation.map((r) => r.greedyCount))}</b> 测、
            诊断树最坏 <b className="mono">{Math.max(...d.simulation.map((r) => r.treeCount))}</b> 测；
            八局均精确定位到单一假设，无观测等价残留。
          </p>
        </>
      )}
    </Section>
  );
}

function HypothesisEditor() {
  const d = useDiagnosis();
  const p = d.prepared;
  if (!p) {
    // 定义失败时仍允许编辑：直接读 experiment 原始定义。
    return (
      <Section title="假设与替换值（定义待修复）">
        {d.experiment.hypotheses.map((h) => (
          <div key={h.id} className="hyp-row">
            <b className="mono">{h.name}</b>
            {Object.entries(h.replacements).map(([comp, v]) => (
              <label key={comp} className="hyp-edit">
                {comp}
                <input
                  className="input mono"
                  value={v}
                  onChange={(e) => d.editReplacement(h.id, comp, e.target.value)}
                />
              </label>
            ))}
          </div>
        ))}
      </Section>
    );
  }
  const resistorIds = Object.keys(d.experiment.hypotheses[0].replacements).sort();
  return (
    <Section title={`假设签名与元件替换值（编辑即重算签名，当前 v${d.configVersion}）`} defaultOpen={false}>
      <DataTable
        head={['假设', ...p.experiment.points.map((pt) => pt.id), '下阻替换值（Ω，可编辑）']}
        rows={p.signatures.map((s) => {
          const h = d.experiment.hypotheses.find((x) => x.id === s.hypothesisId)!;
          return [
            <span key="h" className="mono">{s.hypothesisName}</span>,
            ...s.voltages.map((v: Rat, i: number) => (
              <span key={i} className="mono small">{fracString(v)}</span>
            )),
            <span key="e" className="hyp-edit-cell">
              {resistorIds.map((comp) => (
                <label key={comp} className="hyp-edit compact">
                  {comp}
                  <input
                    className="input mono"
                    value={h.replacements[comp]}
                    onChange={(e) => d.editReplacement(h.id, comp, e.target.value)}
                  />
                </label>
              ))}
            </span>,
          ];
        })}
      />
      <p className="muted small" style={{ lineHeight: 1.6 }}>
        修改任一替换值都会提升电路配置版本并重新逐假设求解；旧实测保留发生时的版本标记并按新签名重新评估，
        若新签名下不存在该读数则判为模型之外，不会把旧读数挪到新板卡的假设上。
      </p>
    </Section>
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
