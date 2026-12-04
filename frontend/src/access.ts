export const medicalLabels = {
  medical_alerts: 'Alerte medicale',
  patient_medical: 'Istoric și date medicale',
  procedure_details: 'Detalii ale manoperelor',
};

export const patientRecordLabels = {
  clinical_record: 'Note și cronologie clinică',
  odontogram: 'Odontogramă',
  periodontal: 'Evaluare parodontală',
  treatment_plans: 'Planuri de tratament',
  documents: 'Documente și imagini',
};

export const operationalLabels = {
  patients: 'Pacienți',
  appointments: 'Programări',
  procedures: 'Catalog de proceduri',
  waitlist: 'Lista de așteptare',
  team: 'Echipă',
  equipment: 'Echipamente',
  inventory: 'Stocuri',
  materials: 'Materiale',
  cabinet_ready: 'Pregătirea cabinetului',
  sterilization: 'Sterilizare',
  portal_requests: 'Cereri portal',
};

export const managementLabels = {
  finance: 'Încasări',
  reports: 'Rapoarte',
  estimates: 'Estimări',
  manager_assistant: 'Asistent manager',
  comms: 'Comunicare',
  access_log: 'Jurnal de acces',
  automations: 'Automatizări',
  import_export: 'Import și export',
  feedback: 'Feedback',
};

export type DomainKey = keyof typeof patientRecordLabels | keyof typeof operationalLabels | keyof typeof managementLabels;
type MedicalKey = keyof typeof medicalLabels;
export type Access = {
  domains: Partial<Record<DomainKey, boolean>>;
  medical: Partial<Record<MedicalKey, boolean>>;
};

export function allowsDomain(user: { access?: Access }, key: DomainKey): boolean {
  return user.access?.domains[key] !== false;
}
