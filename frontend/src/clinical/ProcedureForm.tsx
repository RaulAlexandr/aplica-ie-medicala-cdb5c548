import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { apiErrorMessage } from '../api/client';
import type { Appointment, ProcedureCatalog } from '../api/client';
import { ADULT_TOOTH_IDS, formatFdi, type ToothId, type ToothSurface } from '../odontogram/types';
import { surfacesForTooth } from '../odontogram/surfaces';
import { allowsTooth, locationLabel, locationProblem, requiresTooth, ruleOf } from '../catalog/locations';
import { createPerformedProcedure, type PerformedProcedure, type PerformedProcedureCreate } from './api';
import './t07.css';
import { statusLabel } from '../uiLabels';

const SURFACE_LABELS: Record<ToothSurface, string> = {
  mesial: 'Mezială', distal: 'Distală', buccal: 'Bucală', lingual: 'Linguală', palatal: 'Palatinală',
  occlusal: 'Ocluzală', incisal: 'Incizală', vestibular: 'Vestibulară', labial: 'Labială',
  approximal: 'Aproximală', interproximal: 'Interproximală',
};

export function ProcedureForm({ appointment, patientName, catalog, initialTooth, onSaved, onCancel, onSubmittingChange, canSubmit = true }: {
  appointment: Appointment;
  patientName: string;
  catalog: ProcedureCatalog[];
  initialTooth?: ToothId;
  onSaved: (procedure: PerformedProcedure) => void | Promise<void>;
  onCancel?: () => void;
  onSubmittingChange?: (submitting: boolean) => void;
  canSubmit?: boolean;
}) {
  const [procedureId, setProcedureId] = useState('');
  const [tooth, setTooth] = useState<ToothId | ''>(initialTooth ?? '');
  const [surfaces, setSurfaces] = useState<ToothSurface[]>([]);
  const [notes, setNotes] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const submitLock = useRef(false);
  const mutation = useMutation({ mutationFn: (payload: PerformedProcedureCreate) => createPerformedProcedure(payload), retry: false });
  const selectedProcedure = catalog.find(item => item.id === procedureId);
  const rule = ruleOf(selectedProcedure);
  const allowedSurfaces = tooth && allowsTooth(rule) ? surfacesForTooth(tooth).map(item => item.id) : [];
  const locationIssue = selectedProcedure ? locationProblem(rule, tooth, surfaces.length) : null;

  function chooseProcedure(id: string) {
    setProcedureId(id);
    // A service recorded without a tooth never keeps a stale tooth/surface selection.
    if (!allowsTooth(ruleOf(catalog.find(item => item.id === id)))) { setTooth(''); setSurfaces([]); }
  }

  function toggleSurface(surface: ToothSurface) {
    setSurfaces(current => current.includes(surface) ? current.filter(item => item !== surface) : [...current, surface]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current || mutation.isPending || !procedureId || !canSubmit || locationIssue) return;
    submitLock.current = true;
    onSubmittingChange?.(true);
    setRefreshError('');
    const payload: PerformedProcedureCreate = {
      appointment_id: appointment.id,
      procedure_catalog_id: procedureId,
      ...(tooth ? { tooth_fdi: tooth } : {}),
      ...(surfaces.length ? { tooth_surface: surfaces.join(',') } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
    try {
      const saved = await mutation.mutateAsync(payload);
      setProcedureId('');
      setTooth('');
      setSurfaces([]);
      setNotes('');
      try {
        await onSaved(saved);
      } catch {
        setRefreshError('Manopera a fost salvată. Reîncarcă dosarul sau vizita dacă lista nu se actualizează.');
      }
    } catch {
      // Keep all inputs intact. Do not automatically retry an uncertain create request.
    } finally {
      submitLock.current = false;
      onSubmittingChange?.(false);
    }
  }

  const visitDate = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeStyle: 'short', timeZone: appointment.timezone }).format(new Date(appointment.local_start));
  const selectedSurfaceLabel = surfaces.length ? surfaces.map(surface => SURFACE_LABELS[surface]).join(', ') : 'Nicio suprafață selectată';

  return <form className="card clinical-form t07-procedure-form" onSubmit={submit}>
    <h2>Adaugă manoperă efectuată</h2>
    <dl className="t07-procedure-context">
      <div><dt>Pacient</dt><dd>{patientName}</dd></div>
      <div><dt>Vizită aleasă</dt><dd>{visitDate} · {appointment.appointment_type} · {statusLabel(appointment.status)}</dd></div>
      <div><dt>Procedură aleasă din catalog</dt><dd>{selectedProcedure ? `${selectedProcedure.code} · ${selectedProcedure.name}` : 'Alege o procedură'}</dd></div>
      <div><dt>Localizare</dt><dd>{tooth ? `FDI ${formatFdi(tooth)} · ${selectedSurfaceLabel}` : 'Niciun dinte selectat'}</dd></div>
    </dl>
    <label>Procedură din catalogul activ<select required value={procedureId} onChange={event => chooseProcedure(event.target.value)}>
      <option value="">Alege o procedură</option>
      {catalog.map(item => {
        const itemRule = ruleOf(item);
        // With a tooth already chosen (tooth → procedure path), services recorded without a tooth are not offered.
        const blocked = Boolean(tooth) && !allowsTooth(itemRule);
        return <option key={item.id} value={item.id} disabled={blocked}>{item.code} · {item.name} · {item.base_price} {item.currency}{itemRule !== 'any' ? ` · ${locationLabel(itemRule)}` : ''}</option>;
      })}
    </select></label>
    <div className="grid two clinical-form-grid">
      <label>Dinte FDI ({!allowsTooth(rule) ? 'nefolosit de acest serviciu' : requiresTooth(rule) ? 'obligatoriu' : 'opțional'})<select aria-label="Dintele manoperei" value={tooth} disabled={!allowsTooth(rule)} onChange={event => { setTooth(event.target.value as ToothId | ''); setSurfaces([]); }}>
        <option value="" disabled={requiresTooth(rule)}>Fără dinte</option>{ADULT_TOOTH_IDS.map(id => <option key={id} value={id}>{formatFdi(id)} · FDI {id}</option>)}
      </select></label>
      <fieldset className="t07-surface-field" disabled={!tooth || !allowsTooth(rule)}>
        <legend>Suprafețe ({rule === 'tooth_surface' ? 'cel puțin una obligatorie' : 'opționale'})</legend>
        {allowedSurfaces.length ? <div className="t07-surface-options">{allowedSurfaces.map(surface => <label key={surface}>
          <input type="checkbox" checked={surfaces.includes(surface)} onChange={() => toggleSurface(surface)} />{SURFACE_LABELS[surface]}
        </label>)}</div> : <span className="muted">Alege mai întâi un dinte.</span>}
      </fieldset>
    </div>
    <label>Note manoperă (opțional)<textarea maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
    {catalog.length === 0 && <p className="muted">Nu există proceduri active în catalog.</p>}
    {mutation.isError && <p className="error" role="alert">{apiErrorMessage(mutation.error)} Formularul a fost păstrat. Verifică vizita înainte de a trimite din nou.</p>}
    {refreshError && <p className="error" role="alert">{refreshError}</p>}
    {locationIssue && <p className="error" role="note" aria-label="Regula de localizare">{locationIssue}</p>}
    <p className="muted">Salvarea creează doar o manoperă în așteptare. Pornește cronometrul explicit din lista vizitei.</p>
    <button disabled={mutation.isPending || !procedureId || !canSubmit || Boolean(locationIssue)}>{mutation.isPending ? 'Se salvează…' : 'Salvează manopera'}</button>
    {onCancel && <button type="button" className="secondary" disabled={mutation.isPending} onClick={onCancel}>Renunță</button>}
  </form>;
}
