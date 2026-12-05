/** “实验簿”页：IndexedDB 保存/载入实验，内置四案（含交叉对照）现场求解对照。 */
import { useMemo, useState } from 'react';
import { useWorkbench } from '../state/Workbench';
import { Section, Badge } from '../components/ui';
import { solveDraft, polyText } from '../core/solver';
import type { SolveReport } from '../core/solver';
import { portKey } from '../core/types';
import { fracString } from '../core/rational';
import type { ExperimentRecord } from '../db/notebook';

export default function NotebookPanel() {
  const wb = useWorkbench();
  const [title, setTitle] = useState('');
  const [compareUserIds, setCompareUserIds] = useState<string[]>([]);

  const builtins = wb.experiments.filter((e) => e.kind === 'builtin');
  const users = wb.experiments.filter((e) => e.kind === 'user');
  const compareRecords = useMemo(
    () => [...builtins, ...users.filter((u) => compareUserIds.includes(u.id))],
    [builtins, users, compareUserIds],
  );

  return (
    <div className="panel-scroll">
      <Section title="保存当前电路到实验簿（IndexedDB）" defaultOpen>
        <p className="muted small">
          保存的是连接身份（元件/结点/接地/导线引用）与精确数值字符串；测量结果不入库，每次对照都由有理数核心重新求解。
        </p>
        <div className="save-row">
          <input
            className="input"
            placeholder="实验名称，如：交叉线误接对照"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void wb.saveCurrentExperiment(title).then(() => setTitle(''));
            }}
          />
          <button
            className="btn primary"
            onClick={() => void wb.saveCurrentExperiment(title).then(() => setTitle(''))}
          >
            保存
          </button>
        </div>
      </Section>

      <Section title={`内置对照案例（${builtins.length}）`} defaultOpen>
        <div className="exp-list">
          {builtins.map((rec) => (
            <ExperimentCard key={rec.id} rec={rec} onLoad={() => wb.loadExperiment(rec)} />
          ))}
        </div>
      </Section>

      <Section title={`我的实验（${users.length}）`} defaultOpen={users.length > 0}>
        {users.length === 0 && <p className="muted">还没有保存的实验。在画布搭好电路后，用上方表单保存。</p>}
        <div className="exp-list">
          {users.map((rec) => (
            <div key={rec.id} className="exp-card">
              <div className="exp-head">
                <b>{rec.title}</b>
                <Badge tone="muted">{new Date(rec.updatedAt).toLocaleString('zh-CN', { hour12: false })}</Badge>
              </div>
              <div className="exp-actions">
                <button className="btn primary small-btn" onClick={() => wb.loadExperiment(rec)}>载入画布</button>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={compareUserIds.includes(rec.id)}
                    onChange={(e) =>
                      setCompareUserIds((ids) => (e.target.checked ? [...ids, rec.id] : ids.filter((x) => x !== rec.id)))
                    }
                  />
                  加入对照
                </label>
                <button className="btn danger ghost small-btn" onClick={() => void wb.removeExperiment(rec.id)}>删除</button>
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="四案对照：全部现场求解（无预填测量值）" defaultOpen>
        <p className="muted small">
          下列卡片直接对实验簿中的草稿调用精确求解核心；可看到交叉无结点与加结点的电压差异、浮环自由电位、
          并联同压源电流分配自由度、矛盾源冲突。
        </p>
        <div className="compare-grid">
          {compareRecords.map((rec) => (
            <CompareCard key={rec.id} rec={rec} />
          ))}
        </div>
      </Section>
    </div>
  );
}

function ExperimentCard({ rec, onLoad }: { rec: ExperimentRecord; onLoad: () => void }) {
  return (
    <div className="exp-card builtin">
      <div className="exp-head">
        <b>{rec.title}</b>
        <Badge tone={rec.category === 'conflict' ? 'bad' : rec.category === 'float' || rec.category === 'parallel' ? 'warn' : 'ok'}>
          {categoryName(rec.category)}
        </Badge>
      </div>
      <p className="exp-desc">{rec.description}</p>
      <div className="exp-actions">
        <button className="btn primary small-btn" onClick={onLoad}>载入画布并求解</button>
        <span className="muted small">{rec.draft.components.length} 元件 · {rec.draft.wires.length} 导线 · {rec.draft.junctions.length} 结点</span>
      </div>
    </div>
  );
}

function categoryName(c?: string): string {
  switch (c) {
    case 'cross':
      return '交叉';
    case 'float':
      return '浮支路';
    case 'parallel':
      return '同压源';
    case 'conflict':
      return '矛盾源';
    default:
      return '实验';
  }
}

function CompareCard({ rec }: { rec: ExperimentRecord }) {
  const result = useMemo(() => {
    try {
      return { report: solveDraft(rec.draft), error: null as string | null };
    } catch (e) {
      return { report: null as SolveReport | null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [rec.draft]);

  if (result.error || !result.report) {
    return (
      <div className="compare-card compare-bad">
        <div className="compare-title">{rec.title}</div>
        <p className="bad-text small">构建/求解失败：{result.error}</p>
      </div>
    );
  }
  const r = result.report;
  return (
    <div className={`compare-card compare-${r.status}`}>
      <div className="compare-title">
        {rec.title}
        <Badge tone={r.status === 'unique' ? 'ok' : r.status === 'multiple' ? 'warn' : 'bad'}>
          {r.status === 'unique' ? '唯一' : r.status === 'multiple' ? `多解·${r.params.length}参数` : '不相容'}
        </Badge>
      </div>
      <CompareFacts rec={rec} r={r} />
      {r.conflicts.length > 0 && (
        <ul className="compare-conflicts">
          {r.conflicts.map((c, i) => (
            <li key={i}>⚠ {c.title}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function nodeVoltageByRef(r: SolveReport, ref: Parameters<typeof portKey>[0]): string | null {
  const nid = r.netlist.portNode.get(portKey(ref));
  if (!nid) return null;
  const n = r.nodes.find((x) => x.nodeId === nid);
  if (!n) return null;
  return n.voltage.determined ? fracString(n.voltage.c) : n.voltage.text;
}

function CompareFacts({ rec, r }: { rec: ExperimentRecord; r: SolveReport }) {
  const key = rec.builtinKey;
  if (key === 'case-cross-no-junction') {
    return (
      <ul className="fact-list">
        <li>交叉点 WA_MID×WB_MID 几何交叉但无结点，<b>未接通</b>（警告 {r.netlist.crossings.filter((c) => c.wireA !== c.wireB).length} 处）。</li>
        <li>A 中点 RA1.q 电位：<b className="mono">{nodeVoltageByRef(r, { kind: 'terminal', compId: 'RA1', side: 'q' })} V</b>（期望 5）。</li>
        <li>B 中点 RB1.q 电位：<b className="mono">{nodeVoltageByRef(r, { kind: 'terminal', compId: 'RB1', side: 'q' })} V</b>（期望 10）。</li>
      </ul>
    );
  }
  if (key === 'case-cross-with-junction') {
    return (
      <ul className="fact-list">
        <li>显式结点 JX 把四根导线接入同一节点，两中点真实合并。</li>
        <li>JX 电位：<b className="mono">{nodeVoltageByRef(r, { kind: 'junction', junctionId: 'JX' })} V</b>（期望 15/2 = 7.5）。</li>
      </ul>
    );
  }
  if (key === 'case-floating-branch') {
    return (
      <ul className="fact-list">
        <li>浮环 f1：<b className="mono">{nodeVoltageByRef(r, { kind: 'junction', junctionId: 'JF1' })} V</b>；f2：<b className="mono">{nodeVoltageByRef(r, { kind: 'junction', junctionId: 'JF2' })} V</b>（含公共自由参数）。</li>
        <li>RF 电流 {fracString(r.branches.find((b) => b.branch.id === 'RF')!.current.c)} A；VF 同向电流 {fracString(r.branches.find((b) => b.branch.id === 'VF')!.current.c)} A。</li>
        <li>全电路吸收功率和：{r.totalPower.size === 0 ? '0（精确）' : `含参数 ${polyText(r.totalPower)}`}。</li>
      </ul>
    );
  }
  if (key === 'case-parallel-same-v') {
    const v1 = r.branches.find((b) => b.branch.id === 'V1')!;
    const v2 = r.branches.find((b) => b.branch.id === 'V2')!;
    return (
      <ul className="fact-list">
        <li>上节点 JA = {nodeVoltageByRef(r, { kind: 'junction', junctionId: 'JA' })} V（确定）；RL 电流 {fracString(r.branches.find((b) => b.branch.id === 'RL')!.current.c)} A。</li>
        <li>V1 同向电流：<b className="mono">{v1.current.text} A</b>；V2：<b className="mono">{v2.current.text} A</b>（分配自由度，不置 0 冒充唯一）。</li>
      </ul>
    );
  }
  if (key === 'case-conflict-v') {
    return (
      <ul className="fact-list">
        <li>12V 与 5V 并联约束矛盾，RREF 出现 0≠非零行。</li>
        <li>冲突源：{r.conflicts.flatMap((c) => c.sourceNames).join('、')}；差值 {r.conflicts[0]?.discrepancy ? fracString(r.conflicts[0].discrepancy) : '?'} V。</li>
      </ul>
    );
  }
  // 用户实验通用摘要
  return (
    <ul className="fact-list">
      <li>电气节点 {r.netlist.nodes.length}，支路 {r.netlist.branches.length}，秩 {r.stats.rank}。</li>
      {r.nodes.slice(0, 6).map((n) => (
        <li key={n.nodeId} className="mono small">
          {n.label}：{n.voltage.text} V
        </li>
      ))}
    </ul>
  );
}
