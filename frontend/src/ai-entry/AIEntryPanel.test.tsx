import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../api/client';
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
    const prepare = renderer.root.findAllByType('button').find(button => button.props.children === 'Prepare simulated proposal');
    await act(async () => { prepare!.props.onClick(); await flush(); });
    expect(create).toHaveBeenCalledWith('patient-1', {
      source_kind: 'text', appointment_id: 'visit-1', document_id: undefined, content: 'note: Text clinic',
    });
    const textareas = renderer.root.findAllByType('textarea');
    await act(async () => { textareas[1].props.onChange({ target: { value: 'Text revizuit' } }); });
    const confirm = renderer.root.findAllByType('button').find(button => button.props.children === 'Confirm and create T05 draft');
    await act(async () => { confirm!.props.onClick(); await flush(); });
    expect(aiApi.confirmAiEntryProposal).toHaveBeenCalledWith('proposal-1', { note_type: 'note', content: 'Text revizuit' });
    expect(JSON.stringify(renderer.toJSON())).toContain('T05 draft created');
    renderer.unmount();
    const reloaded = TestRenderer.create(tree());
    await act(async () => { await flush(); });
    expect(JSON.stringify(reloaded.toJSON())).toContain('T05 draft created');
    const reloadedSource = reloaded.root.findByType('textarea');
    await act(async () => { reloadedSource.props.onChange({ target: { value: 'Altă propunere fictivă' } }); });
    const prepareAgain = reloaded.root.findAllByType('button').find(button => button.props.children === 'Prepare simulated proposal');
    await act(async () => { prepareAgain!.props.onClick(); await flush(); });
    const discardAgain = reloaded.root.findAllByType('button').find(button => button.props.children === 'Discard proposal');
    expect(discardAgain).toBeDefined();
    await act(async () => { discardAgain!.props.onClick(); await flush(); });
    expect(JSON.stringify(reloaded.toJSON())).toContain('Proposal discarded; no clinical note was created.');
    reloaded.unmount();
  });

  it('does not expose the entry flow to non-clinical roles', () => {
    const renderer = TestRenderer.create(tree({ ...doctor, role: 'assistant' }));
    expect(renderer.toJSON()).toBeNull();
    renderer.unmount();
  });
});
