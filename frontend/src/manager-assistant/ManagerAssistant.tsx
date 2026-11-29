import { FormEvent, useEffect, useState } from 'react';
import { api, apiErrorMessage, ClinicLocation, Doctor, listDoctors, listLocations, listRooms, Room } from '../api/client';
import { askManagerAssistant, ManagerAnswer, managerIndicators } from './api';
import './manager-assistant.css';

const isoToday = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; };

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
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([listDoctors(), listRooms(), listLocations()]).then(([doctorRows, roomRows, siteRows]) => {
      if (active) { setDoctors(doctorRows); setRooms(roomRows); setSites(siteRows); }
    }).catch((err: unknown) => { if (active) setError(apiErrorMessage(err)); });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setAnswer(null);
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

  const selectedLabel = managerIndicators.find(([key]) => key === indicator)?.[1] ?? indicator;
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
      <h2>{selectedLabel}</h2>
      <p className="manager-assistant-value">{answer.report.value && typeof answer.report.value === 'object' && 'status' in answer.report.value && answer.report.value.status === 'undefined'
        ? 'Nedefinit' : answer.report.value && typeof answer.report.value === 'object'
          ? JSON.stringify(answer.report.value) : String(answer.report.value)} <span>{answer.report.unit}</span></p>
      {answer.report.undefined_reason && <p>{answer.report.undefined_reason}</p>}
      <p>{answer.report.definition}</p>
      <p>Perioada aplicată: {answer.report.period.from} – {answer.report.period.to} ({answer.report.period.timezone}).</p>
      <p>Filtre: medic {answer.report.filters.doctor_id ?? 'toți'}, cabinet {answer.report.filters.room_id ?? 'toate'}
        {` · sediu ${answer.report.filters.site_id ?? 'toate'}`}.</p>
      <a href={new URL(answer.report.records_url, new URL(api.defaults.baseURL ?? window.location.origin).origin).toString()}>Verifică înregistrările T24</a>
    </article>}
  </section>;
}
