import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../api/client';
import * as documentsApi from '../documents/api';
import * as aiApi from './api';
import { AIEntryPanel } from './AIEntryPanel';

const doctor: User = { id: 'doctor-1', clinic_id: 'clinic-1', full_name: 'Dr Fictiv', email: 'doctor@example.com', role: 'doctor' };
const proposal: aiApi.AiEntryProposal = {
  id: 'proposal-1', patient_id: 'patient-1', appointment_id: 'visit-1', author_id: doctor.id,
  source: { kind: 'dictation', document_id: null, fingerprint: 'abc123', content: 'finding: transcript demonstrativ' }, note_type: 'note',
  content: 'Text demonstrativ', status: 'proposed', note_id: null, note: null,
  created_at: '2026-11-29T10:00:00Z', discarded_at: null,
};
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
const tree = (user = doctor) => <QueryClientProvider client={client()}><AIEntryPanel patientId="patient-1" appointmentId="visit-1" user={user} /></QueryClientProvider>;
const flush = () => new Promise(resolve => setTimeout(resolve, 10));

afterEach(() => vi.restoreAllMocks());

describe('AIEntryPanel', () => {
  it('lets the clinician edit a simulated proposal and confirms only a T05 draft', async () => {
    let saved: aiApi.AiEntryProposal[] = [];
    let createCount = 0;
    vi.spyOn(aiApi, 'listAiEntryProposals').mockImplementation(async () => saved);
    const create = vi.spyOn(aiApi, 'createAiEntryProposal').mockImplementation(async () => {
      createCount += 1;
      const created = createCount === 1 ? proposal : { ...proposal, id: 'proposal-2', status: 'proposed' as const };
      saved = [created, ...saved];
      return created;
    });
    vi.spyOn(aiApi, 'confirmAiEntryProposal').mockImplementation(async () => {
      const confirmed = {
      ...proposal, status: 'confirmed', content: 'Text revizuit', note_id: 'note-1',
      note: { id: 'note-1' } as aiApi.AiEntryProposal['note'],
      } as aiApi.AiEntryProposal;
      saved = [confirmed];
      return confirmed;
    });
    vi.spyOn(aiApi, 'discardAiEntryProposal').mockImplementation(async id => {
      const discarded = saved.find(item => item.id === id)!;
      discarded.status = 'discarded';
      return discarded;
    });
    const renderer = TestRenderer.create(tree());
    await act(async () => { await flush(); });
    const sourceText = renderer.root.findByType('textarea');
    await act(async () => { sourceText.props.onChange({ target: { value: 'Text clinic' } }); });
    const prepare = renderer.root.findAllByType('button').find(button => button.props.children === 'Pregătește propunerea simulată');
    await act(async () => { prepare!.props.onClick(); await flush(); });
    expect(create).toHaveBeenCalledWith('patient-1', {
      source_kind: 'text', appointment_id: 'visit-1', document_id: undefined, content: 'note: Text clinic',
    });
    const textareas = renderer.root.findAllByType('textarea');
    await act(async () => { textareas[1].props.onChange({ target: { value: 'Text revizuit' } }); });
    const confirm = renderer.root.findAllByType('button').find(button => button.props.children === 'Confirmă și creează ciorna');
    await act(async () => { confirm!.props.onClick(); await flush(); });
    expect(aiApi.confirmAiEntryProposal).toHaveBeenCalledWith('proposal-1', { note_type: 'note', content: 'Text revizuit' });
    expect(JSON.stringify(renderer.toJSON())).toContain('Ciornă clinică creată');
    renderer.unmount();
    const reloaded = TestRenderer.create(tree());
    await act(async () => { await flush(); });
    expect(JSON.stringify(reloaded.toJSON())).toContain('Ciornă clinică creată');
    const reloadedSource = reloaded.root.findByType('textarea');
    await act(async () => { reloadedSource.props.onChange({ target: { value: 'Altă propunere fictivă' } }); });
    const prepareAgain = reloaded.root.findAllByType('button').find(button => button.props.children === 'Pregătește propunerea simulată');
    await act(async () => { prepareAgain!.props.onClick(); await flush(); });
    const discardAgain = reloaded.root.findAllByType('button').find(button => button.props.children === 'Respinge propunerea');
    expect(discardAgain).toBeDefined();
    await act(async () => { discardAgain!.props.onClick(); await flush(); });
    expect(JSON.stringify(reloaded.toJSON())).toContain('Propunere respinsă; nu s-a creat nicio notă clinică.');
    reloaded.unmount();
  });

  it('does not expose the entry flow to non-clinical roles', () => {
    const renderer = TestRenderer.create(tree({ ...doctor, role: 'assistant' }));
    expect(renderer.toJSON()).toBeNull();
    renderer.unmount();
  });

  const render = async () => {
    const renderer = TestRenderer.create(tree());
    await act(async () => { await flush(); });
    return renderer;
  };
  const text = (renderer: TestRenderer.ReactTestRenderer) => JSON.stringify(renderer.toJSON());

  it('is in Romanian, shows the empty state and keeps prefix plus text within the server limit', async () => {
    vi.spyOn(aiApi, 'listAiEntryProposals').mockResolvedValue([]);
    const renderer = await render();
    expect(text(renderer)).toContain('Mod simulat');
    expect(text(renderer)).toContain('Nu există încă propuneri salvate.');
    expect(text(renderer)).not.toMatch(/Clinical|proposal|Source/);
    const limit = renderer.root.findByType('textarea').props.maxLength;
    expect('treatment_plan: '.length + limit).toBeLessThanOrEqual(5000);
    renderer.unmount();
  });

  it('shows load errors and requires a chosen active document for the document source', async () => {
    vi.spyOn(aiApi, 'listAiEntryProposals').mockRejectedValue(new Error('boom'));
    vi.spyOn(documentsApi, 'listPatientDocuments').mockResolvedValue([]);
    const renderer = await render();
    expect(renderer.root.findAll(node => node.props.role === 'alert').length).toBeGreaterThan(0);
    await act(async () => { renderer.root.findAllByType('select')[0].props.onChange({ target: { value: 'document' } }); await flush(); });
    await act(async () => { renderer.root.findByType('textarea').props.onChange({ target: { value: 'extras' } }); });
    expect(text(renderer)).toContain('Pacientul nu are documente active.');
    expect(renderer.root.findAllByType('button')[0].props.disabled).toBe(true);
    renderer.unmount();
  });
});
