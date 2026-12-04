import { api } from '../api/client';
import type { ClinicalNote } from '../clinical/api';

export type AiEntrySource = { kind: 'text' | 'dictation' | 'document'; document_id: string | null; fingerprint: string; content: string };
export type AiEntryProposal = {
  id: string; patient_id: string; appointment_id: string | null; author_id: string; source: AiEntrySource;
  note_type: ClinicalNote['note_type']; content: string; status: 'proposed' | 'confirmed' | 'discarded';
  note_id: string | null; note: ClinicalNote | null; created_at: string; discarded_at: string | null;
};
export type AiEntryInput = {
  source_kind: AiEntrySource['kind']; appointment_id?: string; document_id?: string; content: string;
};
export type AiEntryConfirmation = { note_type: ClinicalNote['note_type']; content: string };

const base = '/ai-entry';
export async function listAiEntryProposals(patientId: string) {
  return (await api.get<AiEntryProposal[]>(`${base}/patients/${patientId}/proposals`)).data;
}
export async function createAiEntryProposal(patientId: string, input: AiEntryInput) {
  return (await api.post<AiEntryProposal>(`${base}/patients/${patientId}/proposals`, input)).data;
}
export async function confirmAiEntryProposal(proposalId: string, input: AiEntryConfirmation) {
  return (await api.post<AiEntryProposal>(`${base}/proposals/${proposalId}/confirm`, input)).data;
}
export async function discardAiEntryProposal(proposalId: string) {
  return (await api.post<AiEntryProposal>(`${base}/proposals/${proposalId}/discard`)).data;
}
