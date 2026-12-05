import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiErrorMessage, getClinic, type Patient, type User } from '../api/client';
import { allowsDomain } from '../access';
import { clinicLocalToUtc } from '../timezone';
import { ClinicalNotesPanel } from './ClinicalNotesPanel';
import { PatientOdontogram } from '../odontogram/PatientOdontogram';
import { PeriodontalSection } from '../periodontal/PeriodontalSection';
import { TreatmentPlansPanel } from '../treatment-plans/TreatmentPlansPanel';
import { DocumentsPanel } from '../documents/DocumentsPanel';
import { AIEntryPanel } from '../ai-entry/AIEntryPanel';
import { getPatientRecord, getPatientRevisions, listPatientTimeline, type PatientTimelineEvent } from './api';

const pageSize = 20;
const alertFields = ['allergies', 'medical_alerts'];
const medicalFields = [
  'medications', 'chronic_diseases', 'pregnancy_status', 'smoking_status', 'previous_surgeries',
  'relevant_medical_conditions', 'notes',
];

function nextDate(value: string) {
  const day = new Date(`${value}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

import { eventTypeLabel, noteTypeLabel, statusLabel } from '../uiLabels';

function timelineBounds(start: string, end: string, timezone: string) {
  return {
    start_date: start ? clinicLocalToUtc(`${start}T00:00`, timezone) : undefined,
    end_date: end ? new Date(new Date(clinicLocalToUtc(`${nextDate(end)}T00:00`, timezone)).getTime() - 1).toISOString() : undefined,
  };
}

function formatClinicDate(value: string | null | undefined, timezone?: string) {
  if (!value) return 'Neînregistrat';
  if (!timezone) return 'Ora clinicii nu este disponibilă';
  return new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(value));
}

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return <div className="clinical-field"><dt>{label}</dt><dd>{value?.trim() || 'Neînregistrat'}</dd></div>;
}

function TimelineSection({ patientId, timezone }: { patientId: string; timezone?: string }) {
  const [eventType, setEventType] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(0);
  let bounds = { start_date: undefined as string | undefined, end_date: undefined as string | undefined };
  let dateError = '';
  try {
    if (!timezone) throw new Error('Fusul orar al clinicii nu este disponibil.');
    bounds = timelineBounds(startDate, endDate, timezone);
  } catch (error) {
    dateError = error instanceof Error ? error.message : 'Ora locală aleasă nu este validă.';
  }
  const query = useQuery({
    queryKey: ['patient-timeline', patientId, eventType, bounds.start_date, bounds.end_date, page],
    queryFn: () => listPatientTimeline(patientId, { event_type: eventType || undefined, ...bounds, limit: pageSize, offset: page * pageSize }),
    enabled: Boolean(timezone) && !dateError && (!startDate || !endDate || startDate <= endDate),
  });
  const changeFilter = (update: () => void) => { update(); setPage(0); };
  return <section className="card clinical-record-section">
    <div className="detail-heading"><div><p className="eyebrow">EVENIMENTE SALVATE PE SERVER</p><h2>Cronologie</h2></div></div>
    <div className="clinical-filters timeline-filters">
      <label>Tip eveniment<select value={eventType} onChange={event => changeFilter(() => setEventType(event.target.value))}><option value="">Toate evenimentele</option><option value="appointment">Programare</option><option value="performed_procedure">Manoperă efectuată</option><option value="clinical_note">Notă clinică</option><option value="patient_revision">Revizie pacient</option><option value="alert">Alertă</option></select></label>
      <label>De la data clinicii<input type="date" value={startDate} onChange={event => changeFilter(() => setStartDate(event.target.value))} /></label>
      <label>Până la data clinicii<input type="date" value={endDate} onChange={event => changeFilter(() => setEndDate(event.target.value))} /></label>
    </div>
    {dateError && <p className="error" role="alert">{dateError}</p>}
    {startDate && endDate && startDate > endDate && <p className="error" role="alert">Data de sfârșit trebuie să fie egală sau ulterioară datei de început.</p>}
    {query.isLoading && <p className="muted">Se încarcă cronologia…</p>}
    {query.isError && <p className="error" role="alert">{apiErrorMessage(query.error)}</p>}
    {!dateError && !query.isLoading && !query.isError && query.data?.length === 0 && <p className="muted">Niciun eveniment din cronologie nu corespunde filtrelor.</p>}
    <div className="clinical-list">{query.data?.map(event => <TimelineItem key={event.id} event={event} timezone={timezone} />)}</div>
    <div className="pagination">
      <button className="secondary" disabled={page === 0} onClick={() => setPage(value => Math.max(0, value - 1))}>Anterior</button>
      <span>Pagina {page + 1}</span>
      <button className="secondary" disabled={(query.data?.length ?? 0) < pageSize} onClick={() => setPage(value => value + 1)}>Următor</button>
    </div>
  </section>;
}

function TimelineItem({ event, timezone }: { event: PatientTimelineEvent; timezone?: string }) {
  return <article className="clinical-list-item">
    <div className="detail-heading"><div><p className="eyebrow">{eventTypeLabel(event.event_type)}</p><h3>{event.title}</h3></div></div>
    {event.description && <p className="clinical-note-text">{event.description}</p>}
    <p className="muted">Petrecut {formatClinicDate(event.occurred_at, timezone)} · Înregistrat {formatClinicDate(event.recorded_at, timezone)}{event.actor_name ? ` · ${event.actor_name}` : ''}{event.source ? ` · ${event.source}` : ''}</p>
    {event.entity_type === 'appointment' && event.entity_id && <Link to={`/appointments/${event.entity_id}/visit`}>Deschide vizita</Link>}
  </article>;
}

export function ClinicalPatientRecord({ patientId, patient, appointmentId, user }: {
  patientId: string;
  patient?: Pick<Patient, 'first_name' | 'last_name' | 'phone' | 'email'>;
  appointmentId?: string;
  user: User;
}) {
  const canReadRecord = allowsDomain(user, 'clinical_record');
  const showOdontogram = allowsDomain(user, 'odontogram');
  const showPeriodontal = allowsDomain(user, 'periodontal') && ['doctor', 'clinic_manager', 'administrator'].includes(user.role);
  const showPlans = allowsDomain(user, 'treatment_plans');
  const showDocuments = allowsDomain(user, 'documents');
  const hasSections = canReadRecord || showOdontogram || showPeriodontal || showPlans || showDocuments;
  const showAlerts = user.access?.medical.medical_alerts !== false;
  const showMedical = user.access?.medical.patient_medical !== false;
  const showProcedureDetails = user.access?.medical.procedure_details !== false;
  const clinic = useQuery({ queryKey: ['clinic'], queryFn: getClinic, enabled: hasSections });
  const timezone = clinic.data?.timezone;
  const record = useQuery({ queryKey: ['patient-record', patientId], queryFn: () => getPatientRecord(patientId), enabled: canReadRecord });
  const revisions = useQuery({ queryKey: ['patient-revisions', patientId], queryFn: () => getPatientRevisions(patientId), enabled: canReadRecord });
  const [showPatientRevisions, setShowPatientRevisions] = useState(false);

  if (!hasSections) return null;
  const patientFields = canReadRecord ? record.data?.patient : undefined;
  const contact = patient ?? patientFields;
  const visibleRevisions = revisions.data?.filter(revision =>
    (showAlerts || !alertFields.includes(revision.field)) && (showMedical || !medicalFields.includes(revision.field)));
  return <div className="clinical-record">
    {canReadRecord && record.isLoading && <section className="card"><p className="muted">Se încarcă fișa clinică…</p></section>}
    {canReadRecord && record.isError && <section className="card"><p className="error" role="alert">{apiErrorMessage(record.error)}</p><button className="secondary" onClick={() => void record.refetch()}>Reîncarcă fișa clinică</button></section>}
    {canReadRecord && record.data && <>
      <section className="card clinical-record-section">
        <div className="detail-heading"><div><p className="eyebrow">VIZUALIZARE CLINICĂ AUTORIZATĂ</p><h2>Fișă medicală</h2></div></div>
        <dl className="clinical-fields">
          <Field label="Data nașterii" value={patientFields?.date_of_birth} />
          <Field label="Sex" value={patientFields?.sex} />
          {showAlerts && patientFields?.allergies?.trim() && <Field label="Alergii" value={patientFields?.allergies} />}
          {showMedical && patientFields?.medications?.trim() && <Field label="Medicație" value={patientFields?.medications} />}
          {showMedical && patientFields?.chronic_diseases?.trim() && <Field label="Boli cronice" value={patientFields?.chronic_diseases} />}
          {showMedical && patientFields?.pregnancy_status?.trim() && <Field label="Status sarcină" value={patientFields?.pregnancy_status} />}
          {showMedical && patientFields?.smoking_status?.trim() && <Field label="Status fumător" value={patientFields?.smoking_status} />}
          {showMedical && patientFields?.relevant_medical_conditions?.trim() && <Field label="Afecțiuni relevante" value={patientFields?.relevant_medical_conditions} />}
          {showAlerts && patientFields?.medical_alerts?.trim() && <Field label="Alerte medicale" value={patientFields?.medical_alerts} />}
        </dl>
        <button className="link clinical-link" onClick={() => setShowPatientRevisions(value => !value)}>{showPatientRevisions ? 'Ascunde reviziile pacientului' : 'Citește reviziile pacientului'}</button>
        {showPatientRevisions && <section className="clinical-history" aria-label="Revizii pacient">
          {revisions.isLoading && <p className="muted">Se încarcă reviziile pacientului…</p>}
          {revisions.isError && <p className="error" role="alert">{apiErrorMessage(revisions.error)}</p>}
          {visibleRevisions?.length === 0 && <p className="muted">Nicio revizie a pacientului înregistrată.</p>}
          {visibleRevisions?.map(revision => <p key={revision.id}><strong>{revision.field}</strong>: {revision.previous_value ?? '—'} → {revision.new_value ?? '—'} · {revision.actor_id} · {formatClinicDate(revision.occurred_at, timezone)}</p>)}
        </section>}
      </section>

      <section className="card clinical-record-section">
        <div className="detail-heading"><div><p className="eyebrow">ALERTE SALVATE</p><h2>Alerte clinice</h2></div></div>
        {record.data.alerts.length === 0 && <p className="muted">Nicio alertă clinică finalizată.</p>}
        <div className="clinical-list">{record.data.alerts.map(alert => <article className="clinical-list-item alert-item" key={alert.id}><strong>{alert.title || noteTypeLabel(alert.note_type)}</strong><p className="clinical-note-text">{alert.content}</p><p className="muted">{alert.author_name} · {formatClinicDate(alert.created_at, timezone)}</p></article>)}</div>
      </section>

      <section className="card clinical-record-section">
        <div className="detail-heading"><div><p className="eyebrow">VIZITE ȘI MANOPERE</p><h2>Proceduri și vizite</h2></div></div>
        {record.data.performed_procedures.length === 0 && <p className="muted">Nicio procedură înregistrată încă.</p>}
        <div className="clinical-list">{record.data.performed_procedures.map(procedure => <article className="clinical-list-item detail-heading" key={procedure.id}>
          <div>
            <h3>{procedure.procedure_code} · {procedure.procedure_name}</h3>
            <p className="muted">
              {statusLabel(procedure.status)}
              {showProcedureDetails && <> · {procedure.tooth_fdi ? `FDI ${procedure.tooth_fdi}` : 'Fără dinte'}{procedure.tooth_surface ? ` · ${procedure.tooth_surface}` : ''}</>}
              {' · '}{formatClinicDate(procedure.created_at, timezone)}
            </p>
          </div>
          <Link className="button secondary" to={`/appointments/${procedure.appointment_id}/visit`}>Deschide vizita</Link>
        </article>)}</div>
      </section>
    </>}
    {showPlans && timezone && <TreatmentPlansPanel key={`${patientId}:treatment-plans`} patientId={patientId} timezone={timezone} />}
    {showDocuments && timezone && <DocumentsPanel key={`${patientId}:documents`} patientId={patientId} timezone={timezone} />}
    {canReadRecord && record.data && <AIEntryPanel key={`${patientId}:${appointmentId ?? 'patient'}:ai-entry`} patientId={patientId} appointmentId={appointmentId} user={user} />}
    {showPeriodontal && timezone && <PeriodontalSection key={`${patientId}:periodontal`} patientId={patientId} user={user} timezone={timezone} />}
    {showOdontogram && timezone && <PatientOdontogram
      key={`${patientId}:odontogram`}
      patientId={patientId}
      user={user}
      timezone={timezone}
      patientName={contact ? `${contact.first_name} ${contact.last_name}` : undefined}
      appointmentSearchTerm={contact ? (contact.phone || contact.email || contact.last_name) : undefined}
      appointmentId={appointmentId}
    />}
    {canReadRecord && timezone && <ClinicalNotesPanel key={`${patientId}:${appointmentId ?? 'patient'}`} patientId={patientId} appointmentId={appointmentId} user={user} timezone={timezone} />}
    {canReadRecord && <TimelineSection key={`${patientId}:timeline`} patientId={patientId} timezone={timezone} />}
    {!timezone && <p className="error" role="alert">Fusul orar al clinicii nu a putut fi încărcat{clinic.isError ? `: ${apiErrorMessage(clinic.error)}` : '.'} Datele clinice în ora clinicii sunt ascunse până când acest context devine disponibil. <button className="secondary" onClick={() => void clinic.refetch()}>Reîncearcă</button></p>}
  </div>;
}
