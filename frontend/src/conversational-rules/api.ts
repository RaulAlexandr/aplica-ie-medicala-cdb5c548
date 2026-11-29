import { api } from '../api/client';
import type { AutomationDefinition, AutomationRule } from '../automations/api';

export type ConversationalProposal = {
  id: string;
  status: 'draft' | 'approved';
  intent: { kind: 'materials_horizon_review'; trigger: 'stock_below_minimum'; materials_horizon_days: 7; requires_manager_confirmation: true };
  definition: AutomationDefinition;
  created_at: string;
};
export type ProposalResult = ConversationalProposal | { status: 'clarification'; mode: 'simulated'; unsupported_reason: string };
export type MaterialsPreview = {
  source: 'simulated'; mode: 'simulated'; trigger: 'materials_horizon_review'; horizon_days: 7;
  from_date: string; to_date: string; matches: number;
  items: Array<{ item_id: string; 'stock.item': string; days: 7; needed: string; shortage: string; appointment_count: number; title: string }>;
};

export const proposeConversationalRule = async (body: { description: string; client_request_id: string }) =>
  (await api.post<ProposalResult>('/conversational-rules/proposals', body)).data;
export const editConversationalProposal = async (id: string, definition: AutomationDefinition) =>
  (await api.put<ConversationalProposal>(`/conversational-rules/proposals/${id}`, definition)).data;
export const previewConversationalProposal = async (id: string) =>
  (await api.post<MaterialsPreview>(`/conversational-rules/proposals/${id}/simulate`, {})).data;
export const approveConversationalProposal = async (id: string) =>
  (await api.post<AutomationRule>(`/conversational-rules/proposals/${id}/approve`, {})).data;
