import { AxiosError } from 'axios';
import { Calendar } from './Calendar';
import { AvailabilitySettings } from './AvailabilitySettings';
import { VisitPage } from './clinical/VisitPage';
import { ClinicalPatientRecord } from './clinical/ClinicalPatientRecord';
import { PatientAccountPanel } from './finance/PatientAccountPanel';
import { DailyReportPage } from './finance/DailyReportPage';
import { FormTemplateEditor, PatientFormsPanel } from './forms/Forms';
import { WaitlistPanel } from './waitlist/Waitlist';
import { EquipmentPage } from './equipment/EquipmentPage';
import { PatientCommsPanel } from './comms/PatientComms';
import { CommsPage } from './comms/CommsPage';
import { FeedbackPage, PublicCampaignUnsubscribePage, PublicFeedbackPage } from './feedback/FeedbackPage';
import { ReportsPage } from './reports/ReportsPage';
import { EstimatesPage } from './estimates/EstimatesPage';
import { ManagerAssistant } from './manager-assistant/ManagerAssistant';
import { StaffDetail } from './staff/StaffDetail';
import { TeamPage } from './team/TeamPage';
import { CabinetReadyPage } from './cabinet_ready/CabinetReadyPage';
import { CollabNavLink, CollabPage } from './collab/CollabPage';
import { locationLabel, ruleOf } from './catalog/locations';
import { CatalogProcedureForm } from './catalog/CatalogProcedureForm';
import { InventoryPage } from './inventory/InventoryPage';
import { MaterialsPage } from './materials/MaterialsPage';
import { SterilizationPage } from './sterilization/SterilizationPage';
import { SterilizationPatientTrace } from './sterilization/TracePanels';
import { canSeeSterilization } from './sterilization/api';
import { AccessLogPage } from './security/AccessLogPage';
import { SessionsPage } from './security/SessionsPage';
import { AutomationsPage } from './automations/AutomationsPage';
import { PortalApp } from './portal/PortalApp';
import { PatientPortalSection } from './portal/PatientPortalSection';
import { RescheduleRequestsPage } from './portal/RescheduleRequestsPage';
import { ImportExportPage } from './import-export/ImportExportPage';
import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { acceptInvitation, activateProcedure, apiErrorMessage, Clinic, countPatients, countProcedures, createAppointment, createInvitation, createPatient, createRoom, deactivateProcedure, deactivateStaff, Doctor, exportPatientData, getClinic, getLocationPreferences, getPatient, getProcedure, Invitation, listAppointments, listDoctors, listInvitations, listLocations, listPatients, listProcedures, listRooms, listRoomsAtLocation, listStaff, login, logout, me, Patient, ProcedureCatalog, register, reissueInvitation, revokeInvitation, Room, saveLocation, saveLocationPreferences, Staff, updateClinic, updateLocation, updatePatient, updateRoom, User } from './api/client';
import { clinicHour, greetingForHour } from './timezone';
import { roleLabel } from './uiLabels';
import { allowsDomain, type Access } from './access';

const managementRoles = ['clinic_manager', 'administrator'];
const staffRoles = ['clinic_manager', 'doctor', 'assistant', 'reception', 'administrator'];
const clinicalRoles = ['doctor', 'clinic_manager', 'administrator'];
const cashRoles = ['reception', 'clinic_manager', 'administrator'];
const portalRequestRoles = ['reception', 'clinic_manager', 'administrator'];
const waitlistRoles = ['reception', 'clinic_manager', 'administrator', 'assistant'];
const canEditPatients = (role: string) => managementRoles.includes(role) || role === 'doctor';
function ErrorState({ error }: { error: unknown }) { return <p className="error" role="alert">{apiErrorMessage(error)}</p>; }
function QueryState({ loading, empty, error }: { loading: boolean; empty: boolean; error: unknown }) { if (loading) return <p className="muted">Se încarcă…</p>; if (error) return <ErrorState error={error} />; if (empty) return <p className="muted">Nu există încă nimic de afișat.</p>; return null; }

function Auth({ onDone }: { onDone: () => void }) {
  const [registerMode, setRegisterMode] = useState(false);
  const [form, setForm] = useState({ clinic_name: '', full_name: '', email: '', password: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) { e.preventDefault(); setBusy(true); setError(null); try { if (registerMode) await register(form); else await login(form.email, form.password); onDone(); } catch (err) { setError(err); } finally { setBusy(false); } }
  return <main className="auth"><form className="card" onSubmit={submit}><p className="eyebrow">DENTACARE</p><h1>{registerMode ? 'Creează clinica' : 'Bine ai revenit'}</h1>{registerMode && <><label>Numele clinicii<input required value={form.clinic_name} onChange={e => setForm({ ...form, clinic_name: e.target.value })} /></label><label>Numele tău<input required value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })} /></label></>}<label>Email<input type="email" required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label><label>Parolă<input type="password" minLength={12} required value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></label>{error !== null && <ErrorState error={error} />}<button disabled={busy}>{busy ? 'Se procesează…' : registerMode ? 'Creează clinica' : 'Autentificare'}</button><button type="button" className="link" onClick={() => { setRegisterMode(!registerMode); setError(null); }}>{registerMode ? 'Ai deja un cont?' : 'Înregistrează o clinică nouă'}</button></form></main>;
}

export function Layout({ user, children, onLogout }: { user: User; children: ReactNode; onLogout: () => Promise<void> }) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { key } = useLocation();
  useEffect(() => setMobileNavOpen(false), [key]);
  return <div className="shell">
    <aside>
      <p className="eyebrow">DENTACARE</p>
      <h2>{user.full_name}</h2>
      <p className="role">{roleLabel(user.role)}</p>
      <button className="nav-toggle" aria-expanded={mobileNavOpen} aria-controls="primary-navigation" onClick={() => setMobileNavOpen(open => !open)}>Meniu</button>
      <nav id="primary-navigation" className={mobileNavOpen ? 'is-open' : ''}>
        <Link to="/">Prezentare generală</Link>
        {allowsDomain(user, 'patients') && staffRoles.includes(user.role) && <Link to="/patients">Pacienți</Link>}
        {allowsDomain(user, 'appointments') && staffRoles.includes(user.role) && <Link to="/appointments">Programări</Link>}
        {staffRoles.includes(user.role) && <Link to="/security/sessions">Sesiunile mele</Link>}
        {allowsDomain(user, 'procedures') && staffRoles.includes(user.role) && <Link to="/procedures">Catalog de proceduri</Link>}
        {allowsDomain(user, 'waitlist') && waitlistRoles.includes(user.role) && <Link to="/waitlist">Lista de așteptare</Link>}
        {allowsDomain(user, 'team') && staffRoles.includes(user.role) && <Link to="/team">Echipă</Link>}
        {allowsDomain(user, 'equipment') && staffRoles.includes(user.role) && <Link to="/equipment">Echipamente</Link>}
        {allowsDomain(user, 'inventory') && staffRoles.includes(user.role) && <Link to="/inventory">Stocuri</Link>}
        {staffRoles.includes(user.role) && <CollabNavLink />}
        {allowsDomain(user, 'materials') && staffRoles.includes(user.role) && <Link to="/materials">Materiale</Link>}
        {allowsDomain(user, 'cabinet_ready') && staffRoles.includes(user.role) && <Link to="/cabinet-ready">Cabinet Ready</Link>}
        {allowsDomain(user, 'sterilization') && canSeeSterilization(user.role) && <Link to="/sterilization">Sterilizare</Link>}
        {allowsDomain(user, 'finance') && cashRoles.includes(user.role) && <Link to="/finance/daily">Încasări zi</Link>}
        {allowsDomain(user, 'portal_requests') && portalRequestRoles.includes(user.role) && <Link to="/portal-requests">Cereri portal</Link>}
        {allowsDomain(user, 'reports') && managementRoles.includes(user.role) && <Link to="/reports">Rapoarte</Link>}
        {allowsDomain(user, 'estimates') && managementRoles.includes(user.role) && <Link to="/estimates">Estimări</Link>}
        {allowsDomain(user, 'manager_assistant') && managementRoles.includes(user.role) && <Link to="/manager-assistant">Asistent manager</Link>}
        {allowsDomain(user, 'comms') && managementRoles.includes(user.role) && <Link to="/comms">Comunicare</Link>}
        {allowsDomain(user, 'access_log') && managementRoles.includes(user.role) && <Link to="/security/access-log">Jurnal de acces</Link>}
        {allowsDomain(user, 'automations') && managementRoles.includes(user.role) && <Link to="/automations">Automatizări</Link>}
        {allowsDomain(user, 'import_export') && managementRoles.includes(user.role) && <Link to="/import-export">Import și export</Link>}
        {allowsDomain(user, 'feedback') && ['clinic_manager', 'doctor', 'administrator'].includes(user.role) && <Link to="/feedback">Feedback</Link>}
        {managementRoles.includes(user.role) && <><Link to="/setup">Configurare clinică</Link><Link to="/staff">Personal</Link></>}
      </nav>
      <button className="link logout" onClick={() => void onLogout()}>Deconectare</button>
    </aside>
    <main className="content">{children}</main>
  </div>;
}

export function PatientForm({ initial, onSaved, access }: { initial?: Patient; onSaved: (patient: Patient) => void; access?: Access }) {
  const canEditAlerts = access?.medical.medical_alerts !== false;
  const canEditMedical = access?.medical.patient_medical !== false;
  const [form, setForm] = useState<Partial<Patient>>({ first_name: initial?.first_name ?? '', last_name: initial?.last_name ?? '', phone: initial?.phone ?? '', email: initial?.email ?? '', allergies: initial?.allergies ?? '', medications: initial?.medications ?? '', medical_alerts: initial?.medical_alerts ?? '', notes: initial?.notes ?? '' });
  const submitLocked = useRef(false);
  const mutation = useMutation({
    mutationFn: async () => {
      const payload = { ...form };
      if (!canEditAlerts) {
        delete payload.allergies;
        delete payload.medical_alerts;
      }
      if (!canEditMedical) {
        delete payload.medications;
        delete payload.notes;
      }
      if (!payload.email?.trim()) {
        if (initial) payload.email = null;
        else delete payload.email;
      }
      return initial ? updatePatient(initial.id, payload) : createPatient(payload as Pick<Patient, 'first_name' | 'last_name'>);
    },
    onSuccess: onSaved,
  });
  const submit = () => {
    if (submitLocked.current) return;
    submitLocked.current = true;
    mutation.mutate(undefined, { onSettled: () => { submitLocked.current = false; } });
  };
  const set = (key: keyof Patient, value: string) => setForm(current => ({ ...current, [key]: value }));
  return <form className="card" onSubmit={e => { e.preventDefault(); submit(); }}>
    <h2>{initial ? 'Editează pacientul' : 'Pacient nou'}</h2>
    <div className="grid two">
      <label>Prenume<input required value={form.first_name ?? ''} onChange={e => set('first_name', e.target.value)} /></label>
      <label>Nume<input required value={form.last_name ?? ''} onChange={e => set('last_name', e.target.value)} /></label>
      <label>Telefon<input value={form.phone ?? ''} onChange={e => set('phone', e.target.value)} /></label>
      <label>Email<input type="email" value={form.email ?? ''} onChange={e => set('email', e.target.value)} /></label>
    </div>
    {canEditAlerts && <label>Alergii<textarea value={form.allergies ?? ''} onChange={e => set('allergies', e.target.value)} /></label>}
    {canEditMedical && <label>Medicamente<textarea value={form.medications ?? ''} onChange={e => set('medications', e.target.value)} /></label>}
    {canEditAlerts && <label>Alerte medicale<textarea value={form.medical_alerts ?? ''} onChange={e => set('medical_alerts', e.target.value)} /></label>}
    {canEditMedical && <label>Note<textarea value={form.notes ?? ''} onChange={e => set('notes', e.target.value)} /></label>}
    {mutation.isError && <ErrorState error={mutation.error} />}
    <button disabled={mutation.isPending}>{mutation.isPending ? 'Se salvează…' : 'Salvează pacientul'}</button>
  </form>;
}

function Patients({ user }: { user: User }) {
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const query = useQuery({ queryKey: ['patients', search], queryFn: () => listPatients(search, 100) });
  const client = useQueryClient();
  return <>
    <header><div><p className="eyebrow">DOSARE CLINICE</p><h1>Pacienți</h1></div>{staffRoles.includes(user.role) && <button onClick={() => setShowForm(!showForm)}>{showForm ? 'Închide' : 'Pacient nou'}</button>}</header>
    {showForm && <PatientForm access={user.access} onSaved={() => { setShowForm(false); client.invalidateQueries({ queryKey: ['patients'] }); }} />}
    <section className="card">
      <label>Caută pacienți<input placeholder="Nume, telefon sau email" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <QueryState loading={query.isLoading} empty={!query.isLoading && !query.isError && query.data?.length === 0} error={query.error} />
      {!query.isLoading && !query.isError && <div className="list">{query.data?.map(p => <article key={p.id}><Link to={`/patients/${p.id}`}><strong>{p.first_name} {p.last_name}</strong></Link><span>{p.phone || p.email || 'Fără date de contact'}</span></article>)}</div>}
    </section>
  </>;
}

function PatientDetailRoute({ user }: { user: User }) {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  return <PatientDetail key={id} id={id} appointmentId={searchParams.get('appointment_id') ?? undefined} user={user} />;
}

// A 4xx answer is final (missing, foreign-clinic or malformed id): never retry it and never reveal which case it is.
const PATIENT_UNAVAILABLE = 'Pacient inexistent sau fără acces';
const isClientError = (error: unknown) => error instanceof AxiosError && (error.response?.status ?? 0) >= 400 && (error.response?.status ?? 0) < 500;

export function PatientDetail({ user, id, appointmentId }: { user: User; id: string; appointmentId?: string }) {
  const [editing, setEditing] = useState(false);
  const [exportError, setExportError] = useState('');
  const query = useQuery({ queryKey: ['patient', id], queryFn: () => getPatient(id), retry: (count, error) => !isClientError(error) && count < 2 });
  const client = useQueryClient();
  async function downloadExport(patientId: string) {
    setExportError('');
    try {
      const blob = await exportPatientData(patientId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `dentacare-patient-${patientId}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) { setExportError(apiErrorMessage(error)); }
  }
  if (query.isLoading) return <p className="muted">Se încarcă pacientul…</p>;
  if (query.isError && isClientError(query.error)) return <><Link to="/patients">← Pacienți</Link><p className="error" role="alert">{PATIENT_UNAVAILABLE}</p></>;
  if (query.isError || !query.data) return <ErrorState error={query.error} />;
  if (editing) return <><Link to="/patients">← Pacienți</Link><PatientForm initial={query.data} access={user.access} onSaved={() => { setEditing(false); client.invalidateQueries({ queryKey: ['patient', id] }); }} /></>;
  const p = query.data;
  const alerts = user.access?.medical.medical_alerts === false ? [] : [p.allergies, p.medical_alerts].filter(value => value?.trim());
  const medical = user.access?.medical.patient_medical === false ? [] : [
    p.medications, p.chronic_diseases, p.relevant_medical_conditions, p.previous_surgeries,
    p.pregnancy_status?.trim() && `Sarcină: ${p.pregnancy_status}`,
    p.smoking_status?.trim() && `Fumat: ${p.smoking_status}`,
  ].filter(value => value?.trim());
  const redactedAlert = alerts.length === 0 && p.has_medical_alerts === true;
  return <>
    <header><div><p className="eyebrow">DETALII PACIENT</p><h1>{p.first_name} {p.last_name}</h1></div><div className="actions">{user.role === 'clinic_manager' && <button className="secondary" onClick={() => void downloadExport(p.id)}>Exportă JSON</button>}{canEditPatients(user.role) && <button onClick={() => setEditing(true)}>Editează pacientul</button>}</div></header>
    {exportError && <p className="error" role="alert">{exportError}</p>}
    <section className="card">
      <h2>Contact</h2>
      <p>{p.phone || 'Fără telefon'} · {p.email || 'Fără email'}</p>
      <p>{p.address || 'Nicio adresă înregistrată'}{p.emergency_contact ? ` · Contact de urgență: ${p.emergency_contact}` : ''}</p>
      {(alerts.length > 0 || medical.length > 0 || redactedAlert) && <>
        <h2>Alerte clinice</h2>
        {redactedAlert && <p>Alertă medicală (fără detalii)</p>}
        {[...alerts, ...medical].map((value, index) => <p key={index}>{value}</p>)}
      </>}
      {user.access?.medical.patient_medical !== false && p.notes?.trim() && <><h2>Note</h2><p>{p.notes}</p></>}
    </section>
    {allowsDomain(user, 'finance') && staffRoles.includes(user.role) && <PatientAccountPanel key={`${id}:account`} patientId={id} />}
    {allowsDomain(user, 'comms') && staffRoles.includes(user.role) && <PatientCommsPanel key={`${id}:comms`} patientId={id} canRecord={['clinic_manager', 'doctor', 'reception', 'administrator'].includes(user.role)} />}
    {staffRoles.includes(user.role) && <PatientFormsPanel key={`${id}:forms`} patientId={id} canReview={clinicalRoles.includes(user.role)} />}
    {allowsDomain(user, 'sterilization') && <SterilizationPatientTrace key={`${id}:sterilization`} patientId={id} role={user.role} />}
    {staffRoles.includes(user.role) && <PatientPortalSection key={`${id}:portal`} patient={p} canClinical={clinicalRoles.includes(user.role)} access={user.access} />}
    {clinicalRoles.includes(user.role) && <ClinicalPatientRecord key={id} patientId={id} patient={p} appointmentId={appointmentId} user={user} />}
  </>;
}

function AppointmentForm({ onSaved }: { onSaved: () => void }) {
  const patients = useQuery({ queryKey: ['patients', 'appointment'], queryFn: () => listPatients(undefined, 100) });
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: listDoctors });
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: listRooms });
  const mutation = useMutation({ mutationFn: createAppointment, onSuccess: onSaved });
  const [patientSearch, setPatientSearch] = useState('');
  const searchedPatients = useQuery({ queryKey: ['patients', 'appointment-search', patientSearch], queryFn: () => listPatients(patientSearch, 100), enabled: patientSearch.length > 0 });
  const [form, setForm] = useState({ patient_id: '', doctor_id: '', room_id: '', starts_at: '', duration_minutes: 30, appointment_type: 'Consultation', status: 'scheduled', notes: '' });
  const patientOptions = patientSearch ? searchedPatients.data : patients.data;
  function submit(e: FormEvent) { e.preventDefault(); if (!form.starts_at) return; mutation.mutate({ ...form, starts_at: new Date(form.starts_at).toISOString(), duration_minutes: Number(form.duration_minutes), assistant_id: null }); }
  return <form className="card" onSubmit={submit}>
    <h2>Programare nouă</h2>
    <label>Găsește pacientul<input placeholder="Scrie un nume, telefon sau email" value={patientSearch} onChange={e => setPatientSearch(e.target.value)} /></label>
    <label>Pacient<select required value={form.patient_id} onChange={e => setForm({ ...form, patient_id: e.target.value })}><option value="">Alege pacientul</option>{patientOptions?.map(p => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}</option>)}</select></label>
    <label>Medic<select required value={form.doctor_id} onChange={e => setForm({ ...form, doctor_id: e.target.value })}><option value="">Alege medicul autorizat</option>{doctors.data?.map((doctor: Doctor) => <option key={doctor.id} value={doctor.id}>{doctor.full_name} ({roleLabel(doctor.role)})</option>)}</select></label>
    <label>Cabinet<select required value={form.room_id} onChange={e => setForm({ ...form, room_id: e.target.value })}><option value="">Alege cabinetul activ</option>{rooms.data?.filter(r => r.is_active).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>{rooms.data?.every(r => !r.is_active) && <span className="muted">Niciun cabinet activ. Roagă un manager de clinică să configureze un cabinet.</span>}</label>
    <label>Început<input type="datetime-local" required value={form.starts_at} onChange={e => setForm({ ...form, starts_at: e.target.value })} /></label>
    <label>Durată (minute)<input type="number" min={5} max={1440} required value={form.duration_minutes} onChange={e => setForm({ ...form, duration_minutes: Number(e.target.value) })} /></label>
    {[patients, doctors, rooms, searchedPatients].some(q => q.isError) && <ErrorState error={[patients, doctors, rooms, searchedPatients].find(q => q.isError)?.error} />}
    {mutation.isError && <ErrorState error={mutation.error} />}
    <button disabled={mutation.isPending}>{mutation.isPending ? 'Se programează…' : 'Creează programarea'}</button>
  </form>;
}

function Appointments({ user }: { user: User }) {
  const canManage = ['clinic_manager', 'doctor', 'reception', 'administrator'].includes(user.role);
  return <Calendar canManage={canManage} />;
}

export function Procedures({ user }: { user: User }) {
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(50);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ProcedureCatalog | undefined>(undefined);
  const client = useQueryClient();
  // List and count use different key roots; refresh both (and other catalog lists) after a change.
  const invalidateCatalog = () => { client.invalidateQueries({ queryKey: ['procedures'] }); client.invalidateQueries({ queryKey: ['procedures-count'] }); };
  const query = useQuery({
    queryKey: ['procedures', search, activeFilter, page, limit],
    queryFn: () => listProcedures(search || undefined, activeFilter === 'all' ? null : activeFilter === 'active', limit, page * limit)
  });
  const countQuery = useQuery({
    queryKey: ['procedures-count', search, activeFilter],
    queryFn: () => countProcedures(search || undefined, activeFilter === 'all' ? null : activeFilter === 'active')
  });
  const activateMutation = useMutation({
    mutationFn: activateProcedure,
    onSuccess: () => { invalidateCatalog(); },
    onError: (error) => { invalidateCatalog(); }
  });
  const deactivateMutation = useMutation({
    mutationFn: deactivateProcedure,
    onSuccess: () => { invalidateCatalog(); },
    onError: (error) => { invalidateCatalog(); }
  });
  const canEdit = managementRoles.includes(user.role);

  useEffect(() => {
    setPage(0);
  }, [search, activeFilter]);

  const handleActivate = (id: string) => {
    activateMutation.mutate(id, {
      onSuccess: () => {},
      onError: (error) => {}
    });
  };

  const handleDeactivate = (id: string) => {
    deactivateMutation.mutate(id, {
      onSuccess: () => {},
      onError: (error) => {}
    });
  };

  const totalPages = query.data ? Math.ceil(query.data.length / limit) : 0;

  return <>
    <header><div><p className="eyebrow">CATALOG DE PROCEDURI</p><h1>Catalog de proceduri</h1></div>{canEdit && <button onClick={() => { setShowForm(!showForm); setEditing(undefined); }}>{showForm ? 'Închide' : 'Procedură nouă'}</button>}</header>
    {showForm && <CatalogProcedureForm key={editing?.id ?? 'new'} initial={editing} onSaved={() => { setShowForm(false); setEditing(undefined); invalidateCatalog(); }} onCancel={() => { setShowForm(false); setEditing(undefined); }} />}
    <section className="card">
      <label>Caută proceduri<input placeholder="Cod, denumire, categorie sau descriere" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <label>Filtru:
        <select value={activeFilter} onChange={e => setActiveFilter(e.target.value as 'all' | 'active' | 'inactive')}>
          <option value="all">Toate</option>
          <option value="active">Doar active</option>
          <option value="inactive">Doar inactive</option>
        </select>
      </label>
      <QueryState loading={query.isLoading} empty={!query.isLoading && !query.isError && query.data?.length === 0} error={query.error} />
      {!query.isLoading && !query.isError && query.data && <>
        <div className="list">
          {query.data.map(p => <article key={p.id} className="list-row">
            <span><Link to={`/procedures/${p.id}`}><strong>{p.code}</strong> - {p.name}</Link><br /><span className="muted">{p.category || 'Fără categorie'} · {p.default_duration_minutes} min · {p.base_price} {p.currency} · {p.is_active ? 'Activă' : 'Inactivă'} · {locationLabel(ruleOf(p))}</span></span>
            {canEdit && <>
              <button className="secondary" onClick={() => { setEditing(p); setShowForm(true); }}>Editează</button>
              {p.is_active ? <button className="secondary" onClick={() => handleDeactivate(p.id)} disabled={deactivateMutation.isPending}>Dezactivează</button> : <button className="secondary" onClick={() => handleActivate(p.id)} disabled={activateMutation.isPending}>Activează</button>}
            </>}
          </article>)}
        </div>
        {countQuery.data !== undefined && <div className="pagination">
          <button className="secondary" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>Anterior</button>
          <span>Pagina {page + 1} din {Math.ceil(countQuery.data / limit)}</span>
          <button className="secondary" disabled={(page + 1) * limit >= countQuery.data} onClick={() => setPage(p => p + 1)}>Următor</button>
        </div>}
      </>}
      {activateMutation.isError && <ErrorState error={activateMutation.error} />}
      {deactivateMutation.isError && <ErrorState error={deactivateMutation.error} />}
      {activateMutation.isPending && <p className="muted">Se activează…</p>}
      {deactivateMutation.isPending && <p className="muted">Se dezactivează…</p>}
    </section>
  </>;
}

export function ProcedureDetail({ user }: { user: User }) {
  const { id = '' } = useParams();
  const query = useQuery({ queryKey: ['procedure', id], queryFn: () => getProcedure(id) });
  const client = useQueryClient();
  if (query.isLoading) return <p className="muted">Se încarcă procedura…</p>;
  if (query.isError || !query.data) return <ErrorState error={query.error} />;
  const p = query.data;
  const canEdit = managementRoles.includes(user.role);
  return <>
    <Link to="/procedures">← Proceduri</Link>
    <section className="card">
      <p className="eyebrow">DETALII PROCEDURĂ</p>
      <h1>{p.code} - {p.name}</h1>
      <p><strong>Categorie:</strong> {p.category || 'Fără categorie'}</p>
      <p><strong>Durată:</strong> {p.default_duration_minutes} minute</p>
      <p><strong>Preț:</strong> {p.base_price} {p.currency}</p>
      <p><strong>Localizări permise:</strong> {locationLabel(ruleOf(p))}</p>
      <p><strong>Stare:</strong> {p.is_active ? 'Activă' : 'Inactivă'}</p>
      <p><strong>Descriere:</strong></p>
      <p>{p.description || 'Fără descriere'}</p>
      {canEdit && <button onClick={() => client.invalidateQueries({ queryKey: ['procedure', id] })}>Reîncarcă</button>}
    </section>
  </>;
}

export function ClinicSettings() {
  const query = useQuery({ queryKey: ['clinic'], queryFn: getClinic });
  const mutation = useMutation({ mutationFn: updateClinic, onSuccess: () => query.refetch() });
  const [form, setForm] = useState<Pick<Clinic, 'name' | 'timezone'> | null>(null);
  useEffect(() => { if (query.data) setForm({ name: query.data.name, timezone: query.data.timezone }); }, [query.data]);
  if (query.isLoading || !form) return <p className="muted">Se încarcă setările clinicii…</p>;
  return <section className="card">
    <h2>Setările clinicii</h2>
    <p className="muted">Schimbarea fusului orar modifică doar contextul de afișare; momentele programărilor salvate rămân neschimbate.</p>
    <form onSubmit={e => { e.preventDefault(); mutation.mutate(form); }}>
      <label>Nume afișat<input required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
      <label>Fus orar<input required value={form.timezone} onChange={e => setForm({ ...form, timezone: e.target.value })} /></label>
      {mutation.isError && <ErrorState error={mutation.error} />}
      <button disabled={mutation.isPending}>Salvează setările</button>
    </form>
  </section>;
}

export function Rooms() {
  const client = useQueryClient();
  const [roomSiteFilter, setRoomSiteFilter] = useState('');
  const query = useQuery({ queryKey: ['rooms', roomSiteFilter], queryFn: () => roomSiteFilter ? listRoomsAtLocation(roomSiteFilter) : listRooms() });
  const locations = useQuery({ queryKey: ['locations'], queryFn: listLocations });
  const preferences = useQuery({ queryKey: ['location-preferences'], queryFn: getLocationPreferences });
  const [name, setName] = useState('');
  const [locationId, setLocationId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editingName, setEditingName] = useState('');
  const [editingLocationId, setEditingLocationId] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => { if (preferences.data?.default_location_id) setLocationId(current => current || preferences.data!.default_location_id!); }, [preferences.data]);
  const createLocked = useRef(false);
  const create = useMutation({ mutationFn: () => createRoom(name, locationId || undefined), onSuccess: () => { setName(''); setMessage('Cabinetul a fost creat.'); client.invalidateQueries({ queryKey: ['rooms'] }); }, onError: error => setMessage(apiErrorMessage(error)) });
  const submitCreate = () => {
    if (createLocked.current) return;
    createLocked.current = true;
    create.mutate(undefined, { onSettled: () => { createLocked.current = false; } });
  };
  const update = useMutation({ mutationFn: ({ id, input }: { id: string; input: { name?: string; is_active?: boolean; location_id?: string } }) => updateRoom(id, input), onSuccess: data => { if (data.affected_appointments.length) setMessage(`Mutarea este refuzată: cabinetul are programări viitoare (${data.affected_appointments.map(item => `${new Date(item.starts_at).toLocaleString()} · ${item.id.slice(0, 8)}`).join(', ')}).`); else { setEditingId(''); setMessage('Cabinetul a fost actualizat.'); client.invalidateQueries({ queryKey: ['rooms'] }); } }, onError: error => setMessage(apiErrorMessage(error)) });
  return <section className="card">
    <h2>Cabinete de tratament</h2>
    <label>Filtru sediu<select aria-label="Filtru sediu cabinete" value={roomSiteFilter} onChange={e => setRoomSiteFilter(e.target.value)}><option value="">Toate sediile</option>{locations.data?.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
    <form className="inline-form" onSubmit={e => { e.preventDefault(); submitCreate(); }}>
      <input required placeholder="Numele noului cabinet" value={name} onChange={e => setName(e.target.value)} />
      <select aria-label="Sediul cabinetului" required value={locationId} onChange={e => setLocationId(e.target.value)}><option value="">Alege sediul</option>{locations.data?.filter(site => site.is_active).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select>
      <button disabled={create.isPending}>Creează cabinetul</button>
    </form>
    {message && <p className="notice-text" role="alert">{message}</p>}
    {query.isError && <ErrorState error={query.error} />}
    <div className="list">
      {query.data?.map(room => <article key={room.id}>
        {editingId === room.id ?
          <>
            <input value={editingName} onChange={e => setEditingName(e.target.value)} />
            <select aria-label={`Sediul pentru ${room.name}`} value={editingLocationId} onChange={e => setEditingLocationId(e.target.value)}>{locations.data?.filter(site => site.is_active).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select>
            <button className="secondary" onClick={() => update.mutate({ id: room.id, input: { name: editingName, location_id: editingLocationId } })}>Salvează cabinetul</button>
            <button className="secondary" onClick={() => setEditingId('')}>Renunță</button>
          </> :
          <>
            <span><strong>{room.name}</strong> · {locations.data?.find(site => site.id === room.location_id)?.name ?? 'Sediu indisponibil'} · {room.is_active ? 'Activ' : 'Inactiv'}</span>
            <span>
              <button className="secondary" onClick={() => { setEditingId(room.id); setEditingName(room.name); setEditingLocationId(room.location_id ?? ''); }}>Editează</button>
              <button className="secondary" onClick={() => update.mutate({ id: room.id, input: { is_active: !room.is_active } })}>{room.is_active ? 'Dezactivează' : 'Activează'}</button>
            </span>
          </>}
        </article>)
      }
    </div>
  </section>;
}

function ClinicLocations() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['locations'], queryFn: listLocations });
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [timezone, setTimezone] = useState('');
  const [message, setMessage] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editingName, setEditingName] = useState('');
  const [editingAddress, setEditingAddress] = useState('');
  const [editingPhone, setEditingPhone] = useState('');
  const [editingTimezone, setEditingTimezone] = useState('');
  const refresh = () => { void client.invalidateQueries({ queryKey: ['locations'] }); };
  const create = useMutation({ mutationFn: () => saveLocation({ name, address: address || undefined, phone: phone || undefined, timezone: timezone || undefined }), onSuccess: () => { setName(''); setAddress(''); setPhone(''); setTimezone(''); setMessage('Sediul a fost creat.'); refresh(); }, onError: error => setMessage(apiErrorMessage(error)) });
  const toggle = useMutation({ mutationFn: (site: NonNullable<typeof query.data>[number]) => updateLocation(site.id, { name: site.name, address: site.address ?? undefined, phone: site.phone ?? undefined, timezone: site.timezone ?? undefined, is_active: !site.is_active }), onSuccess: refresh, onError: error => setMessage(apiErrorMessage(error)) });
  const update = useMutation({ mutationFn: () => updateLocation(editingId, { name: editingName, address: editingAddress || undefined, phone: editingPhone || undefined, timezone: editingTimezone || undefined }), onSuccess: () => { setEditingId(''); setMessage('Datele sediului au fost actualizate.'); refresh(); }, onError: error => setMessage(apiErrorMessage(error)) });
  return <section className="card"><h2>Sedii</h2><p className="muted">Sediul este un filtru și un context de lucru. În versiunea 1 nu schimbă permisiunile existente. Toate sediile folosesc fusul orar al clinicii.</p>
    <form className="inline-form" onSubmit={event => { event.preventDefault(); create.mutate(); }}><input required aria-label="Numele sediului" placeholder="Numele sediului" value={name} onChange={event => setName(event.target.value)} /><input aria-label="Adresa sediului" placeholder="Adresă" value={address} onChange={event => setAddress(event.target.value)} /><input aria-label="Telefonul sediului" placeholder="Telefon" value={phone} onChange={event => setPhone(event.target.value)} /><input aria-label="Fusul orar al sediului" placeholder="Fus orar opțional" value={timezone} onChange={event => setTimezone(event.target.value)} /><button disabled={create.isPending}>Adaugă sediu</button></form>
    {message && <p role="alert" className="notice-text">{message}</p>}{query.isError && <ErrorState error={query.error} />}
    <div className="list">{query.data?.map(site => <article key={site.id}>{editingId === site.id ? <><input aria-label="Numele sediului" value={editingName} onChange={event => setEditingName(event.target.value)} /><input aria-label="Adresa sediului" value={editingAddress} onChange={event => setEditingAddress(event.target.value)} /><input aria-label="Telefonul sediului" value={editingPhone} onChange={event => setEditingPhone(event.target.value)} /><input aria-label="Fusul orar al sediului" placeholder="Fusul clinicii dacă rămâne gol" value={editingTimezone} onChange={event => setEditingTimezone(event.target.value)} /><button className="secondary" disabled={update.isPending} onClick={() => update.mutate()}>Salvează</button><button className="secondary" onClick={() => setEditingId('')}>Renunță</button></> : <><span><strong>{site.name}</strong>{site.address ? ` · ${site.address}` : ''} · {site.is_active ? 'Activ' : 'Arhivat'}</span><span><button className="secondary" onClick={() => { setEditingId(site.id); setEditingName(site.name); setEditingAddress(site.address ?? ''); setEditingPhone(site.phone ?? ''); setEditingTimezone(site.timezone ?? ''); }}>Editează</button><button className="secondary" disabled={toggle.isPending} onClick={() => toggle.mutate(site)}>{site.is_active ? 'Arhivează' : 'Reactivează'}</button></span></>}</article>)}</div>
    <MyLocationSettings />
  </section>;
}

function MyLocationSettings() {
  const client = useQueryClient();
  const locations = useQuery({ queryKey: ['locations'], queryFn: listLocations });
  const preferences = useQuery({ queryKey: ['location-preferences'], queryFn: getLocationPreferences });
  const [allLocations, setAllLocations] = useState(true);
  const [locationIds, setLocationIds] = useState<string[]>([]);
  const [defaultLocationId, setDefaultLocationId] = useState('');
  useEffect(() => { if (preferences.data) { setAllLocations(preferences.data.all_locations); setLocationIds(preferences.data.location_ids); setDefaultLocationId(preferences.data.default_location_id ?? ''); } }, [preferences.data]);
  const save = useMutation({ mutationFn: () => saveLocationPreferences({ all_locations: allLocations, location_ids: allLocations ? [] : locationIds, default_location_id: defaultLocationId }), onSuccess: value => client.setQueryData(['location-preferences'], value) });
  const active = locations.data?.filter(site => site.is_active) ?? [];
  const options = allLocations ? active : active.filter(site => locationIds.includes(site.id));
  return <section className="card"><h3>Sediile mele de lucru</h3><p className="muted">Aceste preferințe controlează contextul inițial și filtrele afișate, nu permisiunile asupra datelor.</p>
    <label><input type="checkbox" checked={allLocations} onChange={event => { const enabled = event.target.checked; setAllLocations(enabled); if (!enabled && !locationIds.length && active[0]) { setLocationIds([active[0].id]); setDefaultLocationId(active[0].id); } }} />Lucrez în toate sediile</label>
    {!allLocations && active.map(site => <label key={site.id}><input type="checkbox" checked={locationIds.includes(site.id)} onChange={event => setLocationIds(current => event.target.checked ? [...new Set([...current, site.id])] : current.filter(id => id !== site.id))} />{site.name}</label>)}
    <label>Sediu implicit<select value={defaultLocationId} onChange={event => setDefaultLocationId(event.target.value)}>{options.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
    <button disabled={save.isPending || !defaultLocationId || (!allLocations && !locationIds.includes(defaultLocationId))} onClick={() => save.mutate()}>Salvează preferințele</button>
    {save.isError && <ErrorState error={save.error} />}
  </section>;
}

function Setup({ user }: { user: User }) {
  const rooms = useQuery({ queryKey: ['rooms'], queryFn: listRooms });
  return <>
    <header><div><p className="eyebrow">CONFIGURARE INIȚIALĂ</p><h1>Configurare clinică</h1></div></header>
    <ClinicSettings />
    <ClinicLocations />
    <AvailabilitySettings />
    <Rooms />
    <FormTemplateEditor />
    <section className="card notice">
      <h2>Pasul următor</h2>
      <p>{rooms.data?.length ? 'Invită medicul, asistentul și recepționerul din secțiunea Personal.' : 'Creează cel puțin un cabinet de tratament activ înainte de a face programări.'}</p>
      <Link className="button" to="/staff">Deschide înrolarea personalului</Link>
    </section>
  </>;
}

export function InvitationLinkNotice({ link, onCopy }: { link: string; onCopy: () => void }) {
  return <div className="invite-link">
    <label>Link nou de invitație — copiază-l acum<input readOnly value={link} onFocus={e => e.currentTarget.select()} /></label>
    <button onClick={onCopy}>Copiază linkul</button>
  </div>;
}

export function StaffOnboarding() {
  const client = useQueryClient();
  const staff = useQuery({ queryKey: ['staff'], queryFn: listStaff });
  const invitations = useQuery({ queryKey: ['invitations'], queryFn: listInvitations });
  const [form, setForm] = useState({ email: '', full_name: '', role: 'doctor' });
  const [latestInvitation, setLatestInvitation] = useState<Invitation | null>(null);
  const [message, setMessage] = useState('');
  const [inviteError, setInviteError] = useState('');
  const inviteLocked = useRef(false);
  const invite = useMutation({ mutationFn: () => createInvitation(form), onSuccess: data => { setLatestInvitation(data); setForm({ email: '', full_name: '', role: 'doctor' }); setInviteError(''); setMessage('Invitația a fost creată. Secretul este afișat doar acum; copiază-l înainte de a părăsi pagina.'); client.invalidateQueries({ queryKey: ['invitations'] }); }, onError: error => { setInviteError(apiErrorMessage(error)); setMessage(''); } });
  const submitInvite = () => {
    if (inviteLocked.current) return;
    inviteLocked.current = true;
    setInviteError('');
    setMessage('');
    invite.mutate(undefined, { onSettled: () => { inviteLocked.current = false; } });
  };
  const reissue = useMutation({ mutationFn: reissueInvitation, onSuccess: data => { setLatestInvitation(data); setMessage('Invitația a fost reemisă. Linkul anterior este revocat; copiază acum noul link.'); client.invalidateQueries({ queryKey: ['invitations'] }); }, onError: error => setMessage(apiErrorMessage(error)) });
  const revoke = useMutation({ mutationFn: revokeInvitation, onSuccess: () => { setMessage('Invitația a fost revocată.'); client.invalidateQueries({ queryKey: ['invitations'] }); }, onError: error => setMessage(apiErrorMessage(error)) });
  const deactivate = useMutation({ mutationFn: deactivateStaff, onSuccess: async data => { if (data.affected_appointments.length) setMessage(`Nu se poate dezactiva ${data.staff.full_name}. Programări viitoare: ${data.affected_appointments.map(item => `${new Date(item.starts_at).toLocaleString()} (${item.id.slice(0, 8)})`).join(', ')}`); else { await client.invalidateQueries({ queryKey: ['staff'] }); setMessage('Membrul personalului a fost dezactivat.'); } }, onError: error => setMessage(apiErrorMessage(error)) });
  async function copyLink(invitation: Invitation) {
    if (!invitation.invitation_url) { setMessage('Linkul original nu mai este disponibil. Reemite invitația pentru a crea un link nou.'); return; }
    const link = `${window.location.origin}${invitation.invitation_url}`;
    try { await navigator.clipboard.writeText(link); setMessage('Linkul invitației a fost copiat. Nu a fost trimis niciun email.'); } catch { setMessage(`Clipboardul nu este disponibil. Selectează și copiază manual acest link: ${link}`); }
  }
  return <>
    <header><div><p className="eyebrow">PERSOANE ȘI ACCES</p><h1>Înrolarea personalului</h1></div></header>
    {message && <p className="notice-text" role="alert">{message}</p>}
    <section className="card">
      <h2>Invită personal</h2>
      <p className="muted">Linkul se folosește o singură dată și expiră după trei zile. Destinatarul își alege singur parola.</p>
      <form className="grid two" onSubmit={e => { e.preventDefault(); submitInvite(); }}>
        <label>Nume complet<input required value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })} /></label>
        <label>Email<input required type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
        <label>Rol<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
          <option value="doctor">Medic</option>
          <option value="assistant">Asistent</option>
          <option value="reception">Recepționer</option>
        </select></label>
        <div>{inviteError && <p className="error" role="alert">{inviteError}</p>}<button disabled={invite.isPending}>{invite.isPending ? 'Se creează invitația…' : 'Creează linkul de invitație'}</button></div>
      </form>
      {latestInvitation?.invitation_url && <InvitationLinkNotice link={`${window.location.origin}${latestInvitation.invitation_url}`} onCopy={() => void copyLink(latestInvitation)} />}
      <p className="muted">După reîncărcare, linkurile originale de invitație nu mai pot fi recuperate. Folosește Reemite pentru a genera un link nou.</p>
    </section>
    <section className="card">
      <h2>Personal activ și inactiv</h2>
      {staff.isError && <ErrorState error={staff.error} />}
      {staff.data?.map(person => <article className="list-row" key={person.id}><span><Link to={`/staff/${person.id}`}><strong>{person.full_name}</strong></Link><br />{person.email} · {roleLabel(person.role)} · {person.is_active ? 'Activ' : 'Inactiv'}</span>{person.is_active && !managementRoles.includes(person.role) && <button className="secondary" onClick={() => deactivate.mutate(person.id)}>Dezactivează</button>}</article>)}
    </section>
    <section className="card">
      <h2>Istoric invitații</h2>
      {invitations.data?.map(inv => <article className="list-row" key={inv.id}><span><strong>{inv.full_name}</strong> · {roleLabel(inv.role)}<br /><span className="muted">{inv.accepted_at ? 'Acceptată' : inv.revoked_at ? 'Revocată' : `Expiră ${new Date(inv.expires_at).toLocaleString()}`}</span></span>{!inv.accepted_at && !inv.revoked_at && <><button className="secondary" onClick={() => reissue.mutate(inv.id)}>Reemite</button><button className="secondary" onClick={() => revoke.mutate(inv.id)}>Revocă</button></>}</article>)}
    </section>
  </>;
}

function InvitationAccept() {
  const params = new URLSearchParams(useLocation().search);
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const mutation = useMutation({ mutationFn: () => acceptInvitation(token, password), onSuccess: () => setDone(true) });
  return <main className="auth">
    <form className="card" onSubmit={e => { e.preventDefault(); mutation.mutate(); }}>
      <p className="eyebrow">INVITAȚIE DENTACARE</p>
      <h1>Activează contul de personal</h1>
      {done ? <><p>Contul tău este activ. Te poți autentifica acum.</p><Link className="button" to="/">Mergi la autentificare</Link></> : <>
        <label>Parolă<input required minLength={12} type="password" value={password} onChange={e => setPassword(e.target.value)} /></label>
        {mutation.isError && <ErrorState error={mutation.error} />}
        <button disabled={mutation.isPending || !token}>Setează parola și activează</button>
      </>}
    </form>
  </main>;
}

export function Home({ user }: { user: User }) {
  const showPatients = allowsDomain(user, 'patients');
  const showAppointments = allowsDomain(user, 'appointments');
  const count = useQuery({ queryKey: ['patient-count'], queryFn: countPatients, enabled: showPatients });
  const appointments = useQuery({ queryKey: ['appointments'], queryFn: () => listAppointments(), enabled: showAppointments });
  const clinic = useQuery({ queryKey: ['clinic'], queryFn: getClinic });
  // The greeting follows the clinic wall clock; until the clinic is known, fall back to a neutral greeting.
  const greeting = clinic.data ? greetingForHour(clinicHour(clinic.data.timezone)) : 'Bine ai venit';
  return <>
    <header><div><p className="eyebrow">PREZENTAREA CLINICII</p><h1>{greeting}, {user.full_name.split(' ')[0]}</h1></div></header>
    <section className="stats">
      {showPatients && <div className="card"><span>Pacienți</span><strong>{count.isLoading ? '\u2014' : count.data}</strong></div>}
      {showAppointments && <div className="card"><span>Programări</span><strong>{appointments.isLoading ? '\u2014' : appointments.data?.length}</strong></div>}
      <div className="card"><span>Clinică</span><strong className="small">{clinic.data?.name ?? '\u2014'}</strong></div>
    </section>
    {managementRoles.includes(user.role) && <section className="card notice">
      <h2>Acțiuni de configurare</h2>
      <p>Configurează fusul orar al clinicii, adaugă cabinete active și înrolează personalul înainte de a face programări.</p>
      <Link className="button" to="/setup">Deschide configurarea clinicii</Link>
    </section>}
  </>;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => { const handler = () => { setUser(null); navigate('/'); }; window.addEventListener('dentacare:session-cleared', handler); return () => window.removeEventListener('dentacare:session-cleared', handler); }, [navigate]);
  useEffect(() => { if (localStorage.getItem('access_token')) me().then(setUser).catch(() => setUser(null)).finally(() => setLoading(false)); else setLoading(false); }, []);
  if (location.pathname.startsWith('/feedback/')) return <PublicFeedbackPage />;
  if (location.pathname.startsWith('/campaigns/unsubscribe/')) return <PublicCampaignUnsubscribePage />;
  if (location.pathname === '/staff/invitations/accept') return <InvitationAccept />;
  if (/^\/portal(\/|$)/.test(location.pathname)) return <PortalApp />;
  if (loading) return <main className="auth"><p>Se încarcă sesiunea…</p></main>;
  if (!user) return <Auth onDone={() => me().then(setUser).catch(() => setUser(null))} />;
  const signOut = async () => { try { await logout(); } catch (error) { console.error('Server-side logout failed; local session was cleared.', error); } finally { setUser(null); navigate('/'); } };
  return <Layout user={user} onLogout={signOut}>
    <Routes>
      <Route path="/" element={<Home user={user} />} />
      <Route path="/patients" element={allowsDomain(user, 'patients') && staffRoles.includes(user.role) ? <Patients user={user} /> : <Navigate to="/" />} />
      <Route path="/patients/:id" element={allowsDomain(user, 'patients') && staffRoles.includes(user.role) ? <PatientDetailRoute user={user} /> : <Navigate to="/" />} />
      <Route path="/appointments" element={allowsDomain(user, 'appointments') && staffRoles.includes(user.role) ? <Appointments user={user} /> : <Navigate to="/" />} />
      <Route path="/waitlist" element={allowsDomain(user, 'waitlist') && waitlistRoles.includes(user.role) ? <WaitlistPanel canSchedule={cashRoles.includes(user.role)} /> : <Navigate to="/" />} />
      <Route path="/team" element={allowsDomain(user, 'team') && staffRoles.includes(user.role) ? <TeamPage user={user} /> : <Navigate to="/" />} />
      <Route path="/equipment" element={allowsDomain(user, 'equipment') && staffRoles.includes(user.role) ? <EquipmentPage user={user} /> : <Navigate to="/" />} />
      <Route path="/inventory" element={allowsDomain(user, 'inventory') && staffRoles.includes(user.role) ? <InventoryPage role={user.role} /> : <Navigate to="/" />} />
      <Route path="/messages" element={staffRoles.includes(user.role) ? <CollabPage user={user} /> : <Navigate to="/" />} />
      <Route path="/materials" element={allowsDomain(user, 'materials') && staffRoles.includes(user.role) ? <MaterialsPage role={user.role} /> : <Navigate to="/" />} />
      <Route path="/cabinet-ready" element={allowsDomain(user, 'cabinet_ready') && staffRoles.includes(user.role) ? <CabinetReadyPage user={user} /> : <Navigate to="/" />} />
      <Route path="/sterilization" element={allowsDomain(user, 'sterilization') && canSeeSterilization(user.role) ? <SterilizationPage user={user} /> : <Navigate to="/" />} />
      <Route path="/appointments/:appointmentId/visit" element={allowsDomain(user, 'appointments') && staffRoles.includes(user.role) ? <VisitPage user={user} /> : <Navigate to="/" />} />
      <Route path="/procedures" element={allowsDomain(user, 'procedures') && staffRoles.includes(user.role) ? <Procedures user={user} /> : <Navigate to="/" />} />
      <Route path="/procedures/:id" element={allowsDomain(user, 'procedures') && staffRoles.includes(user.role) ? <ProcedureDetail user={user} /> : <Navigate to="/" />} />
      <Route path="/finance/daily" element={allowsDomain(user, 'finance') && cashRoles.includes(user.role) ? <DailyReportPage /> : <Navigate to="/" />} />
      <Route path="/comms" element={allowsDomain(user, 'comms') && managementRoles.includes(user.role) ? <CommsPage /> : <Navigate to="/" />} />
      <Route path="/portal-requests" element={allowsDomain(user, 'portal_requests') && portalRequestRoles.includes(user.role) ? <RescheduleRequestsPage /> : <Navigate to="/" />} />
      <Route path="/feedback" element={allowsDomain(user, 'feedback') && ['clinic_manager', 'doctor', 'administrator'].includes(user.role) ? <FeedbackPage role={user.role} /> : <Navigate to="/" />} />
      <Route path="/reports" element={allowsDomain(user, 'reports') && managementRoles.includes(user.role) ? <ReportsPage /> : <Navigate to="/" />} />
      <Route path="/estimates" element={allowsDomain(user, 'estimates') && managementRoles.includes(user.role) ? <EstimatesPage /> : <Navigate to="/" />} />
      <Route path="/manager-assistant" element={allowsDomain(user, 'manager_assistant') && managementRoles.includes(user.role) ? <ManagerAssistant /> : <Navigate to="/" />} />
      <Route path="/security/access-log" element={allowsDomain(user, 'access_log') && managementRoles.includes(user.role) ? <AccessLogPage /> : <Navigate to="/" />} />
      <Route path="/security/sessions" element={staffRoles.includes(user.role) ? <SessionsPage /> : <Navigate to="/" />} />
      <Route path="/automations" element={allowsDomain(user, 'automations') && managementRoles.includes(user.role) ? <AutomationsPage /> : <Navigate to="/" />} />
      <Route path="/import-export" element={allowsDomain(user, 'import_export') && managementRoles.includes(user.role) ? <ImportExportPage /> : <Navigate to="/" />} />
      <Route path="/setup" element={managementRoles.includes(user.role) ? <Setup user={user} /> : <Navigate to="/" />} />
      <Route path="/staff" element={managementRoles.includes(user.role) ? <StaffOnboarding /> : <Navigate to="/" />} />
      <Route path="/staff/:id" element={managementRoles.includes(user.role) ? <StaffDetail user={user} /> : <Navigate to="/" />} />
      <Route path="*" element={<Navigate to="/" />} />
    </Routes>
  </Layout>;
}
