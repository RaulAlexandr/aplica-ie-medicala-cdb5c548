import { useEffect, useState } from 'react';
import { apiErrorMessage, listDoctors, listProcedures, listRooms } from '../api/client';
import type { Doctor, ProcedureCatalog, Room } from '../api/client';
import { getDelays, getDurations, getMaterialEstimate, type Cohort, type Estimate, type MaterialEstimate } from './api';
import './estimates.css';

const localDate = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
const today = () => localDate(new Date());
const daysAgo = (days: number) => { const value = new Date(); value.setDate(value.getDate() - days); return localDate(value); };
const show = (value: number | null, unit: string) => value === null ? 'Date insuficiente' : `${Math.round(value)} ${unit}`;

export function EstimatesPage() {
  const [from, setFrom] = useState(daysAgo(89));
  const [to, setTo] = useState(today());
  const [horizon, setHorizon] = useState(7);
  const [doctorId, setDoctorId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [procedureId, setProcedureId] = useState('');
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [procedures, setProcedures] = useState<ProcedureCatalog[]>([]);
  const [durations, setDurations] = useState<Cohort[]>([]);
  const [delay, setDelay] = useState<Estimate | null>(null);
  const [materials, setMaterials] = useState<MaterialEstimate | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => { void Promise.all([listDoctors(), listRooms(), listProcedures(undefined, true, 100, 0)]).then(([d, r, p]) => { setDoctors(d); setRooms(r); setProcedures(p); }).catch(e => setError(apiErrorMessage(e))); }, []);
  async function load() {
    setLoading(true); setError('');
    const filters = { ...(doctorId ? { doctor_id: doctorId } : {}), ...(roomId ? { room_id: roomId } : {}), ...(procedureId ? { procedure_catalog_id: procedureId } : {}) };
    try {
      const delayFilters = { ...(doctorId ? { doctor_id: doctorId } : {}), ...(roomId ? { room_id: roomId } : {}) };
      const [d, l, m] = await Promise.all([getDurations(from, to, filters), getDelays(from, to, delayFilters), getMaterialEstimate(to, horizon)]);
      setDurations(d.cohorts); setDelay(l); setMaterials(m);
    } catch (e) { setError(apiErrorMessage(e)); }
    finally { setLoading(false); }
  }
  return <section className="estimates-page" aria-label="Estimări statistice">
    <header><p className="eyebrow">T30 · ESTIMĂRI STATISTICE</p><h1>Estimări</h1><p>Statistici explicabile din datele clinicii; fără AI.</p></header>
    <div className="estimates-filters">
      <label>De la<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>Până la<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <label>Medic<select value={doctorId} onChange={e => setDoctorId(e.target.value)}><option value="">Toți medicii</option>{doctors.map(x => <option key={x.id} value={x.id}>{x.full_name}</option>)}</select></label>
      <label>Cabinet<select value={roomId} onChange={e => setRoomId(e.target.value)}><option value="">Toate cabinetele</option>{rooms.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Serviciu<select value={procedureId} onChange={e => setProcedureId(e.target.value)}><option value="">Toate serviciile</option>{procedures.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label>Orizont materiale<select value={horizon} onChange={e => setHorizon(Number(e.target.value))}><option value={7}>7 zile</option><option value={14}>14 zile</option><option value={30}>30 zile</option><option value={90}>90 zile</option></select></label>
      <button type="button" onClick={load} disabled={loading || !from || !to}>{loading ? 'Se încarcă…' : 'Calculează'}</button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {delay && <div className="estimates-grid">
      <article className="card"><h2>Întârziere operațională</h2><p className="estimate-value">{show(delay.estimate, delay.unit)}</p><p>n = {delay.n}. {delay.definition}</p><p>Bază: {delay.baseline}.</p><p>Eșantion evaluare: {delay.evaluation.n}; MAE: {show(delay.evaluation.mae, delay.unit)}; bază MAE: {show(delay.evaluation.baseline_mae, delay.unit)}.</p></article>
      {durations.map(row => <article className="card" key={row.service_id}><h2>Durată · {row.service}</h2><p className="estimate-value">{show(row.estimate, row.unit)}</p><p>n = {row.n}; minimum 3. {row.cohort}</p><p>Evaluare n = {row.evaluation.n}; MAE: {show(row.evaluation.mae, row.unit)}; bază: {show(row.evaluation.baseline_mae, row.unit)}.</p></article>)}
      {durations.length === 0 && <article className="card"><h2>Durate</h2><p>Date insuficiente pentru o cohortă în perioada aleasă.</p></article>}
      {materials && <article className="card"><h2>Necesar materiale · {materials.period.from} – {materials.period.to}</h2><p>{materials.method}</p><p>{materials.actuals_note}</p>{materials.shortages.length === 0 ? <p>Nu sunt deficite în necesarul calculat.</p> : <ul>{materials.shortages.map(item => <li key={item.item_id}>{item.item_name}: deficit {item.quantity} {item.unit}</li>)}</ul>}<h3>Necesar pe programare</h3>{materials.appointments.map(appointment => <div key={appointment.id}><strong>{appointment.local_date}</strong>{appointment.procedures.flatMap(procedure => procedure.lines.map((line, index) => <p key={`${procedure.procedure_name}-${line.item_id}-${index}`}>{procedure.procedure_name} · {line.item_name}: estimat {line.estimated_quantity} {line.unit}; disponibil {line.available}; rezervat {line.reserved}; deficit {line.shortage}.</p>))}</div>)}<h3>Stoc pe lot</h3>{materials.lots.map(lot => <p key={lot.lot_id}>{lot.item_name}: {lot.on_hand} {lot.unit}; expiră {lot.expires_on ?? 'fără expirare'}.</p>)}<p>Programări: {materials.appointments.length}; intrări fără rețetă: {materials.unknown.procedures_without_recipe?.count ?? 0}.</p></article>}
    </div>}
  </section>;
}
