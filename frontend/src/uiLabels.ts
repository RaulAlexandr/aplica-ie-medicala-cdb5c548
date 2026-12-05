const ROLE_LABELS: Record<string, string> = { clinic_manager: 'Manager', administrator: 'Administrator', doctor: 'Medic', assistant: 'Asistent', reception: 'Recepție' };
// Server enum values stay untouched; only the visible text is Romanian.
const STATUS_LABELS: Record<string, string> = {
  scheduled: 'programată', confirmed: 'confirmată', arrived: 'sosită', in_progress: 'în desfășurare', completed: 'finalizată',
  cancelled: 'anulată', no_show: 'neprezentare', pending: 'în așteptare', running: 'în desfășurare', paused: 'în pauză', draft: 'ciornă', finalized: 'finalizată',
};
export const roleLabel = (role: string) => ROLE_LABELS[role] ?? role.replace('_', ' ');
export const statusLabel = (status: string) => STATUS_LABELS[status] ?? status.replace('_', ' ');
const NOTE_TYPE_LABELS: Record<string, string> = { note: 'Notă clinică', finding: 'Constatare', alert: 'Alertă', diagnosis: 'Diagnostic', treatment_plan: 'Plan de tratament' };
export const noteTypeLabel = (type: string) => NOTE_TYPE_LABELS[type] ?? type.replace('_', ' ');
const EVENT_TYPE_LABELS: Record<string, string> = { appointment: 'Programare', performed_procedure: 'Manoperă efectuată', clinical_note: 'Notă clinică', patient_revision: 'Revizie pacient', alert: 'Alertă' };
export const eventTypeLabel = (type: string) => EVENT_TYPE_LABELS[type] ?? type.replace('_', ' ');
