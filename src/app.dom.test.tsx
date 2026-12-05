// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import App from './App';

async function waitFor(pred: () => boolean, timeout = 15000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`等待超时: ${label}`);
}

function clickButtonByText(text: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮: ${text}`);
  return btn;
}

/** 在指定容器内查找按钮（同一文件多个用例各自挂载独立 React 根时避免串到旧实例）。 */
function clickButtonIn(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`容器内找不到按钮: ${text}`);
  return btn;
}

describe('App 浏览器 DOM 集成（jsdom + IndexedDB）', () => {
  it('启动应用 → 实验簿播种并现场对照四案 → 运行 64 节点基准', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await act(async () => {
      createRoot(container).render(<App />);
    });

    // 默认在“求解报告”页，基础样例已求解：1/200 A（5mA）出现在表格。
    await waitFor(() => container.textContent?.includes('逐节点 KCL') ?? false, 5000, '求解页渲染');
    expect(container.textContent).toContain('1/200');

    // 切换到实验簿：Provider 挂载后自动 seedBuiltinCases 写入 IndexedDB。
    await act(async () => {
      clickButtonByText('实验簿').click();
      await new Promise((r) => setTimeout(r, 50));
    });
    await waitFor(() => container.textContent?.includes('交叉无结点') ?? false, 10000, '内置案例播种');
    // 对照卡片现场求解（非预填）：交叉案 5V/10V，加结点案 15/2 V。
    await waitFor(() => container.textContent?.includes('15/2') ?? false, 10000, '交叉加结点对照求解');
    expect(container.textContent).toContain('期望 5');
    expect(container.textContent).toContain('期望 10');
    expect(container.textContent).toContain('多解·1参数');
    expect(container.textContent).toContain('不相容');
    // 矛盾案点名冲突源（标题/诊断中的源名）
    expect(container.textContent).toContain('电动势不一致');
    expect(container.textContent).toContain('V2 5V');

    // 切到基准页并通过 UI 运行 64 节点基准。
    await act(async () => {
      clickButtonByText('64节点基准').click();
      await new Promise((r) => setTimeout(r, 50));
    });
    await act(async () => {
      clickButtonByText('运行 64 节点基准').click();
    });
    await waitFor(
      () => container.textContent?.includes('回流源电流与 MNA 一致 64/64') ?? false,
      20000,
      '64 节点基准完成',
    );
    expect(container.textContent).toContain('128');
    expect(container.textContent).toContain('KCL 64 + 约束 64');

    // 切回检查页，探针空状态可见。
    await act(async () => {
      clickButtonByText('检查/探针').click();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(container.textContent).toContain('尚无探针');
    container.remove();
  }, 60000);

  it('主动诊断页：秘密仪表逐测定位、手输模型之外、撤回重算、一键模拟', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await act(async () => {
      createRoot(container).render(<App />);
    });

    await act(async () => {
      clickButtonIn(container, '主动诊断').click();
      await new Promise((r) => setTimeout(r, 60));
    });
    await waitFor(() => container.textContent?.includes('实验就绪') ?? false, 5000, '诊断实验准备');
    expect(container.textContent).toContain('H0000');
    expect(container.textContent).toContain('H1011');

    // 一键模拟全部八个隐藏情况：贪心最坏 4 测、诊断树最坏 3 测。
    await act(async () => {
      clickButtonIn(container, '模拟整棵树').click();
      await new Promise((r) => setTimeout(r, 60));
    });
    await waitFor(() => container.textContent?.includes('贪心实测次数') ?? false, 5000, '模拟结果渲染');
    expect(container.textContent).toContain('诊断树最坏');

    // 仪表端默认秘密假设 H0000：连续读表直到候选定位（贪心路径 4 次）。
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        clickButtonIn(container, '读仪表').click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    await waitFor(() => container.textContent?.includes('已定位') ?? false, 5000, '候选定位');
    expect(container.textContent).toContain('假设 0000');
    expect(container.textContent).toContain('真实测量次数');

    // 手输一个不属于任何预测组的读数（候选已定位，先清空再来，验证模型之外路径）。
    await act(async () => {
      clickButtonIn(container, '清空全部实测').click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const manualInput = container.querySelector('input[placeholder*="1/2"]') as HTMLInputElement;
    expect(manualInput).toBeTruthy();
    await act(async () => {
      // React 18 需经原型上的原生 value setter 赋值才会触发 onChange。
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(manualInput, '0.5001');
      manualInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      clickButtonIn(container, '录入实测').click();
      await new Promise((r) => setTimeout(r, 30));
    });
    // 事实表出现一条读数，且评估为模型之外（不是页脚说明文字）。
    expect(container.textContent).toContain('模型之外 · 不排除任何假设');
    // 模型之外不排除任何假设：8 个候选全部存活。
    expect(container.querySelectorAll('.cand-chip.alive').length).toBe(8);

    // 撤回该条后结论重算：事实清空、模型之外标记消失。
    const undoBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '撤回') as HTMLButtonElement;
    expect(undoBtn).toBeTruthy();
    await act(async () => {
      undoBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).not.toContain('模型之外 · 不排除任何假设');
    expect(container.querySelectorAll('.cand-chip.alive').length).toBe(8);
    container.remove();
  }, 60000);
});
