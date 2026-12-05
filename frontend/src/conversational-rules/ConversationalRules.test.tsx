import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as automationApi from '../automations/api';
import * as conversationalApi from './api';
import { ConversationalRules } from './ConversationalRules';

vi.mock('../automations/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../automations/api')>();
  return { ...actual, activateAutomation: vi.fn(), stopAutomation: vi.fn() };
});
vi.mock('./api', () => ({
  proposeConversationalRule: vi.fn(), editConversationalProposal: vi.fn(),
  previewConversationalProposal: vi.fn(), approveConversationalProposal: vi.fn(),
}));

const definition = {
  name: 'Verificare materiale · 7 zile', trigger: 'materials_horizon_review', trigger_config: { horizon_days: 7 },
  conditions: [], action: { target_type: 'role' as const, target_value: 'clinic_manager', title_template: 'Verifică {{stock.item}} pentru {{days}} zile', due_in_days: 0 }, mode: 'approval' as const,
};
const proposal = { id: 'proposal-1', status: 'draft' as const, intent: { kind: 'materials_horizon_review' as const, trigger: 'stock_below_minimum' as const, materials_horizon_days: 7 as const, requires_manager_confirmation: true as const }, definition, created_at: '2026-11-29T08:00:00Z' };
const preview = { source: 'simulated' as const, mode: 'simulated' as const, trigger: 'materials_horizon_review' as const, horizon_days: 7 as const, from_date: '2026-12-01', to_date: '2026-12-07', matches: 1, items: [{ item_id: 'item-1', 'stock.item': 'Material fictiv', days: 7 as const, needed: '4.000', shortage: '3.000', appointment_count: 1, title: 'Verifică Material fictiv pentru 7 zile' }] };
const rule = { ...definition, id: 'rule-1', version_id: 'version-1', version: 1, active: false, start_at: null, cursor_at: null, created_at: '2026-11-29T08:00:00Z' };
const allText = (node: TestRenderer.ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : allText(child)).join('');
const button = (tree: TestRenderer.ReactTestRenderer, label: string) => tree.root.findAllByType('button').find(item => allText(item).trim() === label)!;

afterEach(() => vi.clearAllMocks());

describe('ConversationalRules', () => {
  it('previews the actual seven-day calculation before approval and keeps the created rule off', async () => {
    vi.mocked(conversationalApi.proposeConversationalRule).mockResolvedValue(proposal);
    vi.mocked(conversationalApi.previewConversationalProposal).mockResolvedValue(preview);
    vi.mocked(conversationalApi.approveConversationalProposal).mockResolvedValue(rule);
    vi.mocked(automationApi.activateAutomation).mockResolvedValue({ ...rule, active: true } as never);
    const tree = TestRenderer.create(<ConversationalRules />);
    await act(async () => { button(tree, 'Propune configurația').props.onClick(); await Promise.resolve(); });
    expect(conversationalApi.proposeConversationalRule).toHaveBeenCalledWith(expect.objectContaining({ description: 'Verifică materialele pentru șapte zile' }));
    expect(button(tree, 'Aprobă și creează regula T25').props.disabled).toBe(true);
    await act(async () => { button(tree, 'Previzualizează necesarul pe 7 zile').props.onClick(); await Promise.resolve(); });
    expect(conversationalApi.previewConversationalProposal).toHaveBeenCalledWith('proposal-1');
    expect(allText(tree.root)).toContain('2026-12-01 – 2026-12-07');
    expect(allText(tree.root)).toContain('Material fictiv');
    expect(allText(tree.root)).toContain('lipsă 3.000');
    await act(async () => { button(tree, 'Aprobă și creează regula T25').props.onClick(); await Promise.resolve(); });
    expect(conversationalApi.approveConversationalProposal).toHaveBeenCalledTimes(1);
    expect(allText(tree.root)).toContain('este oprită');
    await act(async () => { button(tree, 'Activează regula').props.onClick(); await Promise.resolve(); });
    expect(automationApi.activateAutomation).toHaveBeenCalledWith('rule-1');
    tree.unmount();
  });

  it('shows the simulator refusal without inventing a rule', async () => {
    vi.mocked(conversationalApi.proposeConversationalRule).mockResolvedValue({ status: 'clarification', mode: 'simulated', unsupported_reason: 'Cerere nesuportată.' });
    const tree = TestRenderer.create(<ConversationalRules />);
    await act(async () => { button(tree, 'Propune configurația').props.onClick(); await Promise.resolve(); });
    expect(allText(tree.root)).toContain('Cerere nesuportată.');
    expect(tree.root.findAllByType('button').some(item => allText(item) === 'Aprobă și creează regula T25')).toBe(false);
    tree.unmount();
  });
});

it('shows a failed activation and allows retrying while the rule stays off', async () => {
  vi.mocked(conversationalApi.proposeConversationalRule).mockResolvedValue(proposal);
  vi.mocked(conversationalApi.previewConversationalProposal).mockResolvedValue({ ...preview, matches: 0, items: [] });
  vi.mocked(conversationalApi.approveConversationalProposal).mockResolvedValue(rule);
  vi.mocked(automationApi.activateAutomation)
    .mockRejectedValueOnce(new Error('Responsabilul nu mai este activ.'))
    .mockResolvedValueOnce({ ...rule, active: true });
  const tree = TestRenderer.create(<ConversationalRules />);
  const click = async (label: string) => {
    await act(async () => { button(tree, label).props.onClick(); });
  };
  await click('Propune configurația');
  await click('Previzualizează necesarul pe 7 zile');
  expect(allText(tree.root)).toContain('Nu există deficit de material');
  await click('Aprobă și creează regula T25');
  await click('Activează regula');
  expect(allText(tree.root.findByProps({ role: 'alert' }))).toContain('Responsabilul nu mai este activ.');
  expect(allText(tree.root)).toContain('este oprită');
  await click('Activează regula');
  expect(allText(tree.root)).toContain('este activă');
  expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  tree.unmount();
});

it('requires a new preview after an edit and shows the loading state through save', async () => {
  vi.mocked(conversationalApi.proposeConversationalRule).mockResolvedValue(proposal);
  vi.mocked(conversationalApi.previewConversationalProposal).mockResolvedValue(preview);
  const updated = { ...proposal, definition: { ...definition, name: 'Necesar materiale fictive' } };
  let finishSave: (value: typeof updated) => void = () => {};
  vi.mocked(conversationalApi.editConversationalProposal).mockReturnValue(new Promise(resolve => {
    finishSave = resolve;
  }));
  const tree = TestRenderer.create(<ConversationalRules />);
  const click = async (label: string) => {
    await act(async () => { button(tree, label).props.onClick(); });
  };
  await click('Propune configurația');
  await click('Previzualizează necesarul pe 7 zile');
  expect(button(tree, 'Aprobă și creează regula T25').props.disabled).toBe(false);

  act(() => {
    tree.root.findByProps({ value: definition.name }).props.onChange({ target: { value: updated.definition.name } });
  });
  expect(button(tree, 'Previzualizează necesarul pe 7 zile').props.disabled).toBe(true);
  expect(button(tree, 'Aprobă și creează regula T25').props.disabled).toBe(true);
  await click('Salvează configurația');
  expect(button(tree, 'Se salvează…').props.disabled).toBe(true);
  expect(conversationalApi.editConversationalProposal).toHaveBeenCalledWith(proposal.id, updated.definition);
  await act(async () => { finishSave(updated); });
  expect(button(tree, 'Aprobă și creează regula T25').props.disabled).toBe(true);
  await click('Previzualizează necesarul pe 7 zile');
  expect(button(tree, 'Aprobă și creează regula T25').props.disabled).toBe(false);
  tree.unmount();
});
