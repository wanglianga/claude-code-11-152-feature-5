import { describe, it, expect } from 'vitest';
import { buildNetlist } from './netlist';
import { buildBasicDividerDraft } from './samples';
import { portKey } from './types';

describe('身份连通性与删线重建', () => {
  it('基础样例合并为 3 个电气节点（GND + A + M）', () => {
    const net = buildNetlist(buildBasicDividerDraft());
    expect(net.nodes).toHaveLength(3);
    expect(net.groundNodeId).toBe('GND');
    // 两个接地符号并入同一 GND
    expect(net.portNode.get(portKey({ kind: 'ground', groundId: 'G1' }))).toBe('GND');
    expect(net.portNode.get(portKey({ kind: 'ground', groundId: 'G2' }))).toBe('GND');
    // 电源 q 与 R2 q 都在 GND
    expect(net.portNode.get(portKey({ kind: 'terminal', compId: 'V1', side: 'q' }))).toBe('GND');
    expect(net.portNode.get(portKey({ kind: 'terminal', compId: 'R2', side: 'q' }))).toBe('GND');
  });

  it('删除 R1q->JMid 导线后立即重建连通分量：JMid 与 R1.q 分离', () => {
    const draft = buildBasicDividerDraft();
    const before = buildNetlist(draft);
    expect(before.portNode.get(portKey({ kind: 'junction', junctionId: 'JMid' }))).toBe(
      before.portNode.get(portKey({ kind: 'terminal', compId: 'R1', side: 'q' })),
    );

    draft.wires = draft.wires.filter((w) => w.id !== 'W_R1q');
    const after = buildNetlist(draft);
    const jm = after.portNode.get(portKey({ kind: 'junction', junctionId: 'JMid' }));
    const r1q = after.portNode.get(portKey({ kind: 'terminal', compId: 'R1', side: 'q' }));
    expect(jm).toBeTruthy();
    expect(r1q).toBeTruthy();
    expect(jm).not.toBe(r1q);
    // R2.p 仍与 JMid 相连
    expect(after.portNode.get(portKey({ kind: 'terminal', compId: 'R2', side: 'p' }))).toBe(jm);
  });

  it('删除探针目标结点后，其 portNode 解析为空（明确断开，不按屏幕位置改接）', () => {
    const draft = buildBasicDividerDraft();
    draft.junctions = draft.junctions.filter((j) => j.id !== 'JMid');
    // 保留引用 JMid 的导线：构建器应把它们标记为 dangling 并忽略，而不是崩溃或乱接。
    const net = buildNetlist(draft);
    expect(net.danglingWires.sort()).toEqual(['W_R1q', 'W_R2p']);
    expect(net.portNode.get(portKey({ kind: 'junction', junctionId: 'JMid' }))).toBeUndefined();
    // 屏幕上 JMid 原位置附近仍有 R2.p 等端口，但身份解析绝不把探针改接到那里。
    const r2p = net.portNode.get(portKey({ kind: 'terminal', compId: 'R2', side: 'p' }));
    expect(r2p).toBeDefined();
  });

  it('拖动元件只改坐标，不改变节点身份', () => {
    const draft = buildBasicDividerDraft();
    const n1 = buildNetlist(draft);
    const map1 = [...n1.portNode.entries()].sort();
    const c = draft.components.find((x) => x.id === 'R1')!;
    c.x += 300;
    c.y -= 120;
    c.rotation = 90;
    const n2 = buildNetlist(draft);
    const map2 = [...n2.portNode.entries()].sort();
    expect(map2).toEqual(map1);
  });
});
