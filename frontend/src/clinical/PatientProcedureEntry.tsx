import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage, getAppointment, listAppointments, listProcedures, type Appointment } from '../api/client';
import type { ToothId } from '../odontogram/types';
import { ProcedureForm } from './ProcedureForm';
import type { PerformedProcedure, VisitSummary } from './api';
import { statusLabel } from '../uiLabels';

const closedStatuses = new Set(['completed', 'cancelled', 'no_show']);

/** Brings the panel into view and moves keyboard focus to its first field (used when the panel opens far below the odontogram). */
export function revealAndFocus(panel: Pick<HTMLElement, 'scrollIntoView' | 'querySelector'> | null) {
  if (!panel) return;
  panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  panel.querySelector<HTMLElement>('select, input, textarea')?.focus?.({ preventScroll: true });
}
const appointmentKey = (appointmentId: string) => ['appointment', appointmentId] as const;

function visitLabel(appointment: Appointment) {
  const date = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeStyle: 'short', timeZone: appointment.timezone }).format(new Date(appointment.local_start));
  return `${date} · ${appointment.appointment_type} · ${statusLabel(appointment.status)}`;
}

export function PatientProcedureEntry({ patientId, patientName, appointmentSearchTerm, appointmentId, initialTooth, onCancel, onSaved }: {
  patientId: string;
  patientName: string;
  appointmentSearchTerm: string;
  appointmentId?: string;
  initialTooth: ToothId;
  onCancel: () => void;
  onSaved: (procedure: PerformedProcedure) => void | Promise<void>;
}) {
  const client = useQueryClient();
  const [selectedAppointmentId, setSelectedAppointmentId] = useState(appointmentId ?? '');
  const [saving, setSaving] = useState(false);
  const lastEligibleVisitSnapshot = useRef<Appointment | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const selectedAppointment = useQuery({
    queryKey: appointmentKey(selectedAppointmentId),
    queryFn: () => getAppointment(selectedAppointmentId),
    enabled: Boolean(selectedAppointmentId),
    retry: false,
  });
  const returnedAppointment = selectedAppointment.data;
  const isSelectedAppointmentInvalid = Boolean(selectedAppointmentId && returnedAppointment && (
    returnedAppointment.patient_id !== patientId || closedStatuses.has(returnedAppointment.status)
  ));
  useEffect(() => {
    if (returnedAppointment?.patient_id === patientId && !closedStatuses.has(returnedAppointment.status)) {
      lastEligibleVisitSnapshot.current = returnedAppointment;
    }
  }, [patientId, returnedAppointment]);
  const previousPatientAppointment = lastEligibleVisitSnapshot.current;
  const appointmentForForm = returnedAppointment?.patient_id === patientId && !closedStatuses.has(returnedAppointment.status)
    ? returnedAppointment
    : previousPatientAppointment?.patient_id === patientId && previousPatientAppointment.id === selectedAppointmentId
      ? previousPatientAppointment
      : undefined;
  const canSaveForAppointment = Boolean(
    selectedAppointment.isSuccess && !selectedAppointment.isFetching && !selectedAppointment.isError &&
    returnedAppointment?.id === selectedAppointmentId && returnedAppointment.patient_id === patientId &&
    !closedStatuses.has(returnedAppointment.status),
  );
  // S4: opening the panel from a tooth must visibly do something, even when it renders far below the fold.
  useEffect(() => { revealAndFocus(panelRef.current); }, []);
  const eligibleVisits = useQuery({
    queryKey: ['patient-procedure-entry-visits', patientId, appointmentSearchTerm],
    queryFn: async () => (await listAppointments({ patient_search: appointmentSearchTerm }))
      .filter(appointment => appointment.patient_id === patientId && !closedStatuses.has(appointment.status)),
    enabled: Boolean(appointmentSearchTerm) && (!selectedAppointmentId || selectedAppointment.isError || isSelectedAppointmentInvalid),
  });
  const catalog = useQuery({
    queryKey: ['visit-procedure-catalog'],
    queryFn: () => listProcedures(undefined, true, 100, 0),
    enabled: Boolean(appointmentForForm),
  });

  // Once the visit is verified and the form is mounted, the first field of the form takes the focus.
  const formReady = Boolean(appointmentForForm && catalog.data);
  useEffect(() => { if (formReady) revealAndFocus(panelRef.current); }, [formReady]);

  async function saved(procedure: PerformedProcedure) {
    const key = ['visit-summary', procedure.appointment_id] as const;
    client.setQueryData<VisitSummary>(key, current => {
      if (!current || current.performed_procedures.some(item => item.id === procedure.id)) return current;
      const unresolved = current.unresolved_procedures.some(item => item.id === procedure.id)
        ? current.unresolved_procedures
        : [...current.unresolved_procedures, { id: procedure.id, procedure_name: procedure.procedure_name, status: procedure.status, executed_by: procedure.executed_by_id }];
      return {
        ...current,
        performed_procedures: [...current.performed_procedures, procedure],
        unresolved_procedures: unresolved,
        can_close_visit: false,
      };
    });
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ['performed-procedures'] }),
      client.invalidateQueries({ queryKey: ['patient-record', patientId] }),
      client.invalidateQueries({ queryKey: ['patient-timeline', patientId] }),
    ]);
    await onSaved(procedure);
  }

  const appointmentChoice = <>
    <label>Alege o vizită eligibilă<select aria-label="Vizita manoperei" value={selectedAppointmentId} onChange={event => setSelectedAppointmentId(event.target.value)}>
      <option value="">Alege o vizită</option>
      {eligibleVisits.data?.map(visit => <option key={visit.id} value={visit.id}>{visitLabel(visit)}</option>)}
    </select></label>
    {eligibleVisits.isLoading && <p className="muted">Se încarcă vizitele pentru {patientName}…</p>}
    {eligibleVisits.isError && <p className="error" role="alert">Vizitele nu au putut fi încărcate: {apiErrorMessage(eligibleVisits.error)}</p>}
    {!eligibleVisits.isLoading && !eligibleVisits.isError && eligibleVisits.data?.length === 0 && <p className="muted">Pacientul nu are nicio vizită eligibilă. Alege sau creează mai întâi o vizită din calendar.</p>}
    <Link className="button secondary" to="/appointments">Deschide calendarul</Link>
  </>;

  return <section ref={panelRef} className="card clinical-record-section t07-entry-panel" aria-label="Adaugă manoperă pentru dintele selectat">
    <div className="detail-heading"><div><p className="eyebrow">MANOPERĂ EFECTUATĂ</p><h2>Manoperă pentru dintele FDI {initialTooth}</h2></div>
      <button type="button" className="secondary" disabled={saving} onClick={onCancel}>Renunță</button>
    </div>
    {(selectedAppointment.isLoading || selectedAppointment.isFetching) && selectedAppointmentId && <p className="muted" role="status">Se verifică vizita aleasă… Salvarea este dezactivată până se termină verificarea.</p>}
    {selectedAppointment.isError && <p className="error" role="alert">Vizita aleasă nu a putut fi verificată: {apiErrorMessage(selectedAppointment.error)} Salvarea este dezactivată până când verificarea reușește. <button type="button" className="secondary" onClick={() => void selectedAppointment.refetch()}>Reîncearcă verificarea vizitei</button></p>}
    {returnedAppointment?.patient_id !== undefined && returnedAppointment.patient_id !== patientId && <p className="error" role="alert">Vizita aleasă aparține altui pacient. Alege o vizită pentru {patientName}.</p>}
    {returnedAppointment && returnedAppointment.patient_id === patientId && closedStatuses.has(returnedAppointment.status) && <p className="error" role="alert">Această vizită este {statusLabel(returnedAppointment.status)} și nu poate primi o manoperă nouă. Alege altă vizită.</p>}
    {!selectedAppointmentId && appointmentChoice}
    {selectedAppointmentId && !selectedAppointment.isFetching && (isSelectedAppointmentInvalid || (selectedAppointment.isError && !returnedAppointment)) && appointmentChoice}
    {appointmentForForm && <>
      <p className="t07-verified-visit"><strong>Pacient:</strong> {patientName} · <strong>Vizită aleasă:</strong> {visitLabel(appointmentForForm)}</p>
      {!isSelectedAppointmentInvalid && <button type="button" className="secondary t07-change-visit" disabled={saving} onClick={() => setSelectedAppointmentId('')}>Alege altă vizită</button>}
      {catalog.isLoading && <p className="muted">Se încarcă catalogul de proceduri active…</p>}
      {catalog.isError && <p className="error" role="alert">Catalogul de proceduri nu a putut fi încărcat: {apiErrorMessage(catalog.error)}</p>}
      {catalog.data && <ProcedureForm
        key={`${patientId}:${selectedAppointmentId}:${initialTooth}`}
        appointment={appointmentForForm}
        patientName={patientName}
        catalog={catalog.data}
        initialTooth={initialTooth}
        onSaved={saved}
        onCancel={onCancel}
        onSubmittingChange={setSaving}
        canSubmit={canSaveForAppointment}
      />}
    </>}
  </section>;
}
