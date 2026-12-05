import { api } from '../api/client';

export const managerIndicators = [
  ['appointments_total', 'Programări totale'],
  ['appointments_cancelled', 'Programări anulate'],
  ['appointments_no_show', 'Neprezentări'],
  ['appointments_completed', 'Programări finalizate'],
  ['cancellation_rate', 'Rata anulărilor'],
  ['no_show_rate', 'Rata neprezentărilor'],
  ['room_occupancy', 'Ocuparea cabinetului'],
  ['procedure_estimated_duration', 'Durată estimată a manoperelor'],
  ['procedure_measured_duration', 'Durată măsurată a manoperelor'],
  ['procedure_manual_duration', 'Manopere cu durată manuală'],
  ['treatment_items_uncontinued', 'Itemi de tratament necontinuați'],
  ['services_performed', 'Servicii efectuate'],
  ['receipts_net_by_method', 'Încasări nete pe metodă'],
  ['financial_reversals', 'Stornări financiare'],
  ['consumptions', 'Consumuri'],
] as const;

export type ManagerAnswer = {
  mode: 'simulated';
  clarification: string | null;
  report: {
    indicator: string;
    value: unknown;
    unit: string;
    definition: string;
    period: { from: string; to: string; timezone: string };
    filters: { doctor_id: string | null; room_id: string | null; site_id?: string | null };
    undefined_reason: string | null;
    records_url: string;
  } | null;
};

export async function askManagerAssistant(input: {
  question: string; from: string; to: string;
  doctor_id?: string; room_id?: string; site_id?: string;
}) {
  return (await api.post<ManagerAnswer>('/manager-assistant/question', input)).data;
}
