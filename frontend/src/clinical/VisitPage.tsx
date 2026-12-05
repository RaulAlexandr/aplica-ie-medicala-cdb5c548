import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { VisitFinanceCard } from '../finance/VisitFinanceCard';
import { apiErrorMessage, getAppointment, listProcedures, updateAppointmentStatus, type Appointment, type User } from '../api/client';
import { ProcedureCard } from './ProcedureCard';
import { getVisitSummary, type PerformedProcedure, type VisitSummary } from './api';
import { ProcedureForm } from './ProcedureForm';
import { SterilizationVisitPanel } from '../sterilization/TracePanels';
import { statusLabel } from '../uiLabels';

const clinicalRoles = new Set(['doctor', 'clinic_manager', 'administrator']);
const appointmentManagerRoles = new Set(['clinic_manager', 'doctor', 'reception', 'administrator']);
const closedStatuses = new Set(['completed', 'cancelled', 'no_show']);
const nextStatus: Record<string, string | undefined> = {
  scheduled: 'confirmed',
  confirmed: 'arrived',
  arrived: 'in_progress',
};
// The next status button appears under the cursor, so a double click must not reach it.
const STATUS_COOLDOWN_MS = 1500;

function AppointmentStatus({ appointment, canManage, canCloseVisit, isSummaryLoading, hasSummary, onChanged }: {
  appointment: Appointment;
  canManage: boolean;
  canCloseVisit: boolean;
  isSummaryLoading: boolean;
  hasSummary: boolean;
  onChanged: () => Promise<void>;
}) {
  const locked = useRef(false); // synchronous: `isPending` changes only after the next render
  const applied = useRef(false);
  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [coolingDown, setCoolingDown] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);
  function startCooldown() {
    if (!mounted.current) return;
    if (timer.current !== null) clearTimeout(timer.current);
    setCoolingDown(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      locked.current = false;
      setCoolingDown(false);
    }, STATUS_COOLDOWN_MS);
  }
  const statusMutation = useMutation({
    mutationFn: (status: string) => updateAppointmentStatus(appointment.id, status),
    onSuccess: async () => {
      applied.current = true;
      startCooldown();
      try {
        await onChanged();
      } finally {
        startCooldown(); // counted again from when the refreshed button is on screen
      }
    },
    onError: () => { if (!applied.current) locked.current = false; },
  });
  function changeStatus(status: string) {
    if (locked.current) return;
    locked.current = true;
    applied.current = false;
    statusMutation.mutate(status);
  }
  const busy = statusMutation.isPending || coolingDown;
  const next = nextStatus[appointment.status];
  const canClose = canManage && appointment.status === 'in_progress' && canCloseVisit;
  const blockedByProcedures = appointment.status === 'in_progress' && hasSummary && !canCloseVisit;
  return <section className="card visit-status-panel">
    <div className="detail-heading"><div><p className="eyebrow">STAREA VIZITEI</p><h2>{statusLabel(appointment.status)}</h2></div><span className="clinical-status">{statusLabel(appointment.status)}</span></div>
    {canManage && next && <div className="clinical-actions"><button disabled={busy} onClick={() => changeStatus(next)}>{statusMutation.isPending ? 'Se salvează…' : `Marchează ${statusLabel(next)}`}</button><p className="muted">Starea programării avansează câte un pas permis.</p></div>}
    {canManage && appointment.status === 'in_progress' && <div className="visit-close-action">
      <button disabled={!canClose || busy || isSummaryLoading} onClick={() => changeStatus('completed')}>{statusMutation.isPending ? 'Se închide…' : 'Închide vizita'}</button>
      {isSummaryLoading && <p className="muted">Se verifică manoperele nerezolvate…</p>}
      {!isSummaryLoading && !hasSummary && <p className="error" role="status">Starea de pregătire a vizitei nu este disponibilă. Reîncarcă rezumatul înainte de închidere.</p>}
      {blockedByProcedures && <p className="error" role="status">Rezolvă fiecare manoperă în așteptare, în desfășurare sau în pauză înainte de a închide această vizită.</p>}
      {canClose && <p className="muted">Toate manoperele sunt rezolvate. Închiderea programării este o acțiune separată.</p>}
    </div>}
    {statusMutation.isError && <p className="error" role="alert">{apiErrorMessage(statusMutation.error)}</p>}
  </section>;
}

function VisitWorkspace({ appointmentId, user }: { appointmentId: string; user: User }) {
  const client = useQueryClient();
  const canManageProcedures = clinicalRoles.has(user.role);
  const appointmentQuery = useQuery({ queryKey: ['appointment', appointmentId], queryFn: () => getAppointment(appointmentId) });
  const summaryQuery = useQuery({
    queryKey: ['visit-summary', appointmentId],
    queryFn: () => getVisitSummary(appointmentId),
    enabled: appointmentQuery.isSuccess && (canManageProcedures || appointmentManagerRoles.has(user.role)),
  });
  const catalogQuery = useQuery({
    queryKey: ['visit-procedure-catalog'],
    queryFn: () => listProcedures(undefined, true, 100, 0),
    enabled: canManageProcedures && appointmentQuery.isSuccess && !closedStatuses.has(appointmentQuery.data.status),
  });
  const refreshVisit = async () => {
    await Promise.all([
      appointmentQuery.refetch(),
      summaryQuery.refetch(),
      client.invalidateQueries({ queryKey: ['performed-procedures'] }),
      client.invalidateQueries({ queryKey: ['patient-record'] }),
      client.invalidateQueries({ queryKey: ['patient-notes'] }),
      client.invalidateQueries({ queryKey: ['patient-timeline'] }),
    ]);
  };
  const procedureSaved = async (procedure: PerformedProcedure) => {
    client.setQueryData<VisitSummary>(['visit-summary', appointmentId], current => {
      if (!current || current.performed_procedures.some(item => item.id === procedure.id)) return current;
      const unresolved = current.unresolved_procedures.some(item => item.id === procedure.id)
        ? current.unresolved_procedures
        : [...current.unresolved_procedures, { id: procedure.id, procedure_name: procedure.procedure_name, status: procedure.status, executed_by: procedure.executed_by_id }];
      return { ...current, performed_procedures: [...current.performed_procedures, procedure], unresolved_procedures: unresolved, can_close_visit: false };
    });
    await refreshVisit();
  };
  if (appointmentQuery.isLoading) return <p className="muted">Se încarcă programarea…</p>;
  if (appointmentQuery.isError || !appointmentQuery.data) return <p className="error" role="alert">{apiErrorMessage(appointmentQuery.error)}</p>;
  const appointment = appointmentQuery.data;
  const procedures = summaryQuery.data?.performed_procedures ?? [];
  const isVisitClosed = closedStatuses.has(appointment.status);

  return <>
    <Link to="/appointments">← Calendar</Link>
    <header className="clinical-page-header"><div><p className="eyebrow">VIZITĂ DE TRATAMENT</p><h1>{summaryQuery.data?.patient_name ?? appointment.patient_name ?? 'Pacient'}</h1><p className="muted">{new Date(appointment.local_start).toLocaleString('ro-RO', { timeZone: appointment.timezone })} · {appointment.appointment_type}</p></div><div className="clinical-actions"><Link className="button secondary" to={`/patients/${appointment.patient_id}?appointment_id=${appointment.id}`}>Fișa pacientului</Link></div></header>
    <div className="visit-layout">
      <section>
        <AppointmentStatus appointment={appointment} canManage={appointmentManagerRoles.has(user.role)} canCloseVisit={summaryQuery.data?.can_close_visit ?? false} isSummaryLoading={summaryQuery.isFetching} hasSummary={Boolean(summaryQuery.data)} onChanged={refreshVisit} />
        <section className="card">
          <div className="detail-heading"><div><p className="eyebrow">MANOPERE</p><h2>Manopere efectuate</h2></div><span className="muted">{procedures.length} salvate</span></div>
          {summaryQuery.isLoading && <p className="muted">Se încarcă rezumatul vizitei…</p>}
          {summaryQuery.isError && <p className="error" role="alert">{apiErrorMessage(summaryQuery.error)}</p>}
          {canManageProcedures && !summaryQuery.isLoading && !summaryQuery.isError && procedures.length === 0 && <p className="muted">Nicio manoperă înregistrată pentru această vizită.</p>}
          {canManageProcedures && <div className="clinical-list">{procedures.map(procedure => <ProcedureCard key={procedure.id} procedure={procedure} user={user} timezone={appointment.timezone} isVisitClosed={isVisitClosed} onChanged={refreshVisit} />)}</div>}
          {!canManageProcedures && <p className="muted">Detaliile manoperelor și ale notelor clinice sunt disponibile rolurilor clinice.</p>}
        </section>
        {canManageProcedures && !isVisitClosed && catalogQuery.data && <ProcedureForm
          key={appointmentId}
          appointment={appointment}
          patientName={appointment.patient_name ?? 'Pacient'}
          catalog={catalogQuery.data}
          onSaved={procedureSaved}
        />}
        {canManageProcedures && catalogQuery.isLoading && <p className="muted">Se încarcă catalogul de proceduri…</p>}
        {canManageProcedures && catalogQuery.isError && <p className="error" role="alert">{apiErrorMessage(catalogQuery.error)}</p>}
      </section>
      <section className="visit-summary card">
        <p className="eyebrow">PROGRAMARE</p>
        <h2>Rezumatul vizitei</h2>
        <p><strong>Data:</strong> {new Date(appointment.local_start).toLocaleString('ro-RO', { timeZone: appointment.timezone })}</p>
        <p><strong>Medic:</strong> {appointment.doctor_name ?? '—'}</p>
        <p><strong>Cabinet:</strong> {appointment.room_name ?? '—'}</p>
        <p><strong>Stare:</strong> {statusLabel(appointment.status)}</p>
        <p><strong>Fus orar:</strong> {appointment.timezone}</p>
        {canManageProcedures && summaryQuery.data?.unresolved_procedures.length ? <div className="notice-text"><strong>Necesită rezolvare:</strong><ul>{summaryQuery.data.unresolved_procedures.map(item => <li key={item.id}>{item.procedure_name} · {statusLabel(item.status)}</li>)}</ul></div> : null}
        {summaryQuery.isError && <button className="secondary" onClick={() => void summaryQuery.refetch()}>Reîncarcă rezumatul</button>}
        <SterilizationVisitPanel key={`${appointmentId}:sterilization`} appointmentId={appointment.id} role={user.role} closed={isVisitClosed} procedures={procedures.map(item => ({ id: item.id, procedure_name: item.procedure_name }))} />
        <VisitFinanceCard key={`${appointmentId}:finance`} appointmentId={appointment.id} refreshKey={procedures.map(item => `${item.id}:${item.status}:${item.current_price}`).join('|')} />
      </section>
    </div>
  </>;
}

export function VisitPage({ user }: { user: User }) {
  const { appointmentId = '' } = useParams();
  if (!appointmentId) return <p className="error" role="alert">Lipsește identificatorul programării.</p>;
  return <VisitWorkspace key={appointmentId} appointmentId={appointmentId} user={user} />;
}
