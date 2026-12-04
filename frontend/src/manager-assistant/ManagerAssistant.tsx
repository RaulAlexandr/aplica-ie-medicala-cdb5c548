import { FormEvent, useEffect, useState } from 'react';
import { apiErrorMessage, ClinicLocation, Doctor, listDoctors, listLocations, listRooms, Room } from '../api/client';
import { getReportRecords, ReportRecords } from '../reports/api';
import { KIND_LABELS, METHOD_LABELS } from '../finance/api';
import { formatClinicDateTime } from '../finance/PatientAccountPanel';
import { eventTypeLabel, statusLabel } from '../uiLabels';
import { askManagerAssistant, ManagerAnswer, managerIndicators } from './api';
import './manager-assistant.css';

const isoToday = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; };

const EMPTY = 'Nicio valoare în perioadă';
// T24 record entities/statuses that the shared label maps do not cover.
const LOCAL_LABELS: Record<string, string> = {
  working_hours: 'Program de lucru', patient_financial_entry: 'Înregistrare financiară', treatment_plan_item: 'Item de tratament',
  inventory_movement: 'Mișcare de stoc', active: 'activ', unknown: 'necunoscut',
};
const kindLabel = (kind: string) => (KIND_LABELS as Record<string, string>)[kind] ?? LOCAL_LABELS[kind];
const recordStatus = (status: string) => kindLabel(status) ?? statusLabel(status);
const recordEntity = (entity: string) => LOCAL_LABELS[entity] ?? eventTypeLabel(entity);
type Row = Record<string, unknown>;

// Readable lines for a composite T24 value; [] = empty in the period, null = scalar.
function valueLines(indicator: string, value: unknown): string[] | null {
  if (Array.isArray(value)) return (value as Row[]).map(group => `${group.item_name} · ${group.source_type === 't18' ? 'Manoperă (T18)' : 'Consum direct (Stocuri)'} · ${group.quantity} ${group.unit}`
    + (group.source_type === 't18' ? ` · Estimat ${group.estimated_quantity ?? '0.000'} · Real ${group.actual_quantity}` : ''));
  if (!value || typeof value !== 'object') return null;
  const row = value as Row;
  if (indicator === 'room_occupancy') return [`Ocupare: ${row.occupancy_percent} %`, `Minute programate: ${row.scheduled_minutes}`, `Minute disponibile: ${row.available_minutes}`];
  if (indicator === 'financial_reversals') return row.count ? [`${row.count} stornări, total ${row.amount} RON`,
    ...Object.entries(row.by_reversed_kind as Row).map(([kind, amount]) => `${kindLabel(kind) ?? kind}: ${amount} RON`)] : [];
  if (indicator === 'treatment_items_uncontinued') return row.count ? [`${row.count} itemi`, `Vechime (zile): ${(row.ages_days as number[]).join(', ')}`] : [];
  if (indicator === 'receipts_net_by_method') return Object.entries(row).map(([method, amount]) => `${(METHOD_LABELS as Record<string, string>)[method] ?? method}: ${amount} RON`);
  // shortcut: unknown composite shapes fall back to key: value lines, add a case when T24 adds a new composite indicator
  return Object.entries(row).map(([key, item]) => `${key}: ${String(item)}`);
}

export function ManagerAssistant() {
  const [indicator, setIndicator] = useState<(typeof managerIndicators)[number][0]>('appointments_total');
  const [from, setFrom] = useState(isoToday);
  const [to, setTo] = useState(isoToday);
  const [doctorId, setDoctorId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [sites, setSites] = useState<ClinicLocation[]>([]);
  const [answer, setAnswer] = useState<ManagerAnswer | null>(null);
  const [error, setError] = useState('');
  const [records, setRecords] = useState<ReportRecords | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([listDoctors(), listRooms(), listLocations()]).then(([doctorRows, roomRows, siteRows]) => {
      if (active) { setDoctors(doctorRows); setRooms(roomRows); setSites(siteRows); }
    }).catch((err: unknown) => { if (active) setError(apiErrorMessage(err)); });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setAnswer(null); setRecords(null);
    if (indicator === 'room_occupancy' && !roomId) {
      setError('Selectează un cabinet pentru calculul ocupării.');
      return;
    }
    setLoading(true);
    try {
      setAnswer(await askManagerAssistant({
        question: `indicator:${indicator}`, from, to,
        ...(doctorId ? { doctor_id: doctorId } : {}),
        ...(roomId ? { room_id: roomId } : {}),
        ...(siteId ? { site_id: siteId } : {}),
      }));
    } catch (err) { setError(apiErrorMessage(err)); }
    finally { setLoading(false); }
  }

  async function showRecords(report: NonNullable<ManagerAnswer['report']>) {
    setError('');
    const { doctor_id, room_id, site_id } = report.filters;
    try {
      setRecords(await getReportRecords(report.indicator, report.period.from, report.period.to, {
        ...(doctor_id ? { doctor_id } : {}), ...(room_id ? { room_id } : {}), ...(site_id ? { site_id } : {}),
      }));
    } catch (err) { setError(apiErrorMessage(err)); }
  }

  const answeredLabel = managerIndicators.find(([key]) => key === answer?.report?.indicator)?.[1] ?? answer?.report?.indicator;
  const filterName = (id: string | null | undefined, rows: { id: string; name?: string; full_name?: string }[], all: string) => {
    const row = rows.find(item => item.id === id);
    return id ? row?.full_name ?? row?.name ?? id : all;
  };
  return <section className="manager-assistant" aria-label="Asistentul managerului">
    <header><p className="eyebrow">T28 · CONSULTARE T24</p><h1>Asistentul managerului</h1>
      <p>Simulator determinist. Răspunsurile sunt preluate din rapoartele T24 și trebuie verificate.</p></header>
    <form className="manager-assistant-form" onSubmit={event => void submit(event)}>
      <label>Ce indicator vrei să consulți?
        <select value={indicator} onChange={event => setIndicator(event.target.value as typeof indicator)}>
          {managerIndicators.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <div className="manager-assistant-period">
        <label>De la<input required type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label>Până la<input required type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
      </div>
      <label>Medic<select value={doctorId} onChange={event => setDoctorId(event.target.value)}>
        <option value="">Toți medicii</option>{doctors.map(doctor => <option key={doctor.id} value={doctor.id}>{doctor.full_name}</option>)}
      </select></label>
      <label>Cabinet<select value={roomId} onChange={event => setRoomId(event.target.value)}>
        <option value="">Toate cabinetele</option>{rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
      </select></label>
      <label>Sediu<select value={siteId} onChange={event => setSiteId(event.target.value)}>
        <option value="">Toate sediile</option>{sites.filter(site => site.is_active).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
      </select></label>
      <button disabled={loading || !from || !to}>{loading ? 'Se calculează…' : 'Întreabă despre indicator'}</button>
    </form>
    {error && <p className="manager-assistant-error" role="alert">{error}</p>}
    {answer?.clarification && <p className="manager-assistant-clarification" role="status">{answer.clarification}</p>}
    {answer?.report && <article className="manager-assistant-answer" aria-live="polite">
      <h2>{answeredLabel}</h2>
      {(() => {
        const { value, unit } = answer.report;
        if (value === null || (typeof value === 'object' && 'status' in value && value.status === 'undefined')) return <p className="manager-assistant-value">Nedefinit</p>;
        const lines = valueLines(answer.report.indicator, value);
        if (lines === null) return <p className="manager-assistant-value">{String(value)} <span>{unit}</span></p>;
        if (lines.length === 0) return <p className="manager-assistant-value">{EMPTY}</p>;
        return <ul className="manager-assistant-lines" aria-label={`Valoare ${answeredLabel}`}>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>;
      })()}
      {answer.report.undefined_reason && <p>{answer.report.undefined_reason}</p>}
      <p>{answer.report.definition}</p>
      <p>Perioada aplicată: {answer.report.period.from} – {answer.report.period.to} ({answer.report.period.timezone}).</p>
      <p>{`Filtre: medic ${filterName(answer.report.filters.doctor_id, doctors, 'toți')}, cabinet ${filterName(answer.report.filters.room_id, rooms, 'toate')} · sediu ${filterName(answer.report.filters.site_id, sites, 'toate')}.`}</p>
      {/* The records endpoint needs the bearer token, so a plain navigation would be refused. */}
      <a href={answer.report.records_url} onClick={event => { event.preventDefault(); void showRecords(answer.report!); }}>Verifică înregistrările T24</a>
      {records && <>
        {/* shortcut: first page only (50 rows), add paging when managers need to audit longer lists */}
        <p>Înregistrări afișate: {`${records.records.length} din ${records.total}`}.</p>
        <ul aria-label="Înregistrări T24">
          {records.records.map(record => <li key={`${record.entity}:${record.id}:${record.date}`}>
            {[formatClinicDateTime(record.date, answer.report!.period.timezone), record.item_name ?? recordEntity(record.entity), record.patient_name, recordStatus(record.status), record.amount, record.unit].filter(Boolean).join(' · ')}
          </li>)}
        </ul>
      </>}
    </article>}
  </section>;
}
