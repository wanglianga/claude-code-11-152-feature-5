/** 应用外壳：顶部工具条、画布、右侧标签页（检查/求解/实验簿/基准）、快捷键与全局提示。 */
import { useEffect } from 'react';
import { WorkbenchProvider, useWorkbench, type Tool } from './state/Workbench';
import { DiagnosisProvider } from './state/DiagnosisSession';
import CircuitCanvas from './canvas/CircuitCanvas';
import InspectorPanel from './panels/InspectorPanel';
import SolvePanel from './panels/SolvePanel';
import NotebookPanel from './panels/NotebookPanel';
import BenchmarkPanel from './panels/BenchmarkPanel';
import DiagnosisPanel from './panels/DiagnosisPanel';

const TOOLS: { tool: Tool; label: string; title: string; color?: string }[] = [
  { tool: 'select', label: '选择/拖动', title: '选择、拖动元件与导线，Delete 删除' },
  { tool: 'wire', label: '导线', title: '在两个连接点之间接线（端点/结点才连通）' },
  { tool: 'probe', label: '探针', title: '点击节点/端子/导线测量电位' },
  { tool: 'place-R', label: '电阻 R', title: '放置正有理电阻', color: '#1d4ed8' },
  { tool: 'place-I', label: '电流源 I', title: '放置独立电流源（箭头为 p→q）', color: '#b45309' },
  { tool: 'place-V', label: '电压源 V', title: '放置理想电压源（+ 端为 p）', color: '#be123c' },
  { tool: 'place-J', label: '结点', title: '放置显式连接结点' },
  { tool: 'place-GND', label: '接地', title: '放置接地符号（GND 0V）' },
];

function Shell() {
  const wb = useWorkbench();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) wb.redo();
        else wb.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        wb.redo();
        return;
      }
      if (typing) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && wb.selection) {
        e.preventDefault();
        wb.deleteSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wb]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">⚡</span>
          <div className="brand-text">
            <h1>直流电路工作台</h1>
            <span>React + SVG 画布 · TypeScript 精确有理数求解 · IndexedDB 实验簿</span>
          </div>
        </div>

        <div className="tool-bar" role="toolbar" aria-label="画布工具">
          {TOOLS.map((t) => (
            <button
              key={t.tool}
              className={`tool-btn ${wb.tool === t.tool ? 'active' : ''}`}
              title={t.title}
              onClick={() => wb.setTool(t.tool)}
            >
              {t.color && <span className="tool-dot" style={{ background: t.color }} />}
              {t.label}
            </button>
          ))}
        </div>

        <div className="top-actions">
          <button className="btn ghost small-btn" onClick={wb.undo} disabled={!wb.canUndo} title="撤销 Ctrl+Z">
            ↶ 撤销
          </button>
          <button className="btn ghost small-btn" onClick={wb.redo} disabled={!wb.canRedo} title="重做 Ctrl+Shift+Z">
            ↷ 重做
          </button>
          <span className="v-divider" />
          <button className="btn secondary small-btn" onClick={wb.resetBasicSample}>
            基础分压样例
          </button>
          <button className="btn danger ghost small-btn" onClick={wb.clearCanvas}>
            清空画布
          </button>
        </div>
      </header>

      <div className="workspace">
        <div className="canvas-pane">
          <CircuitCanvas />
        </div>
        <aside className="side-pane">
          <nav className="tabbar">
            <button className={`tab ${wb.tab === 'inspect' ? 'active' : ''}`} onClick={() => wb.setTab('inspect')}>
              检查/探针
              {wb.probes.length > 0 && <span className="tab-badge">{wb.probes.length}</span>}
            </button>
            <button className={`tab ${wb.tab === 'solve' ? 'active' : ''}`} onClick={() => wb.setTab('solve')}>
              求解报告
            </button>
            <button className={`tab ${wb.tab === 'notebook' ? 'active' : ''}`} onClick={() => wb.setTab('notebook')}>
              实验簿
            </button>
            <button className={`tab ${wb.tab === 'bench' ? 'active' : ''}`} onClick={() => wb.setTab('bench')}>
              64节点基准
            </button>
            <button className={`tab ${wb.tab === 'diagnosis' ? 'active' : ''}`} onClick={() => wb.setTab('diagnosis')}>
              主动诊断
            </button>
          </nav>
          <div className="tab-content">
            {wb.tab === 'inspect' && <InspectorPanel />}
            {wb.tab === 'solve' && <SolvePanel />}
            {wb.tab === 'notebook' && <NotebookPanel />}
            {wb.tab === 'bench' && <BenchmarkPanel />}
            {wb.tab === 'diagnosis' && (
              <DiagnosisProvider>
                <DiagnosisPanel />
              </DiagnosisProvider>
            )}
          </div>
        </aside>
      </div>

      {wb.toast && <div className="toast">{wb.toast}</div>}
    </div>
  );
}

export default function App() {
  return (
    <WorkbenchProvider>
      <Shell />
    </WorkbenchProvider>
  );
}
