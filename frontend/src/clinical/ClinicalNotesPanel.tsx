import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage, type User } from '../api/client';
import { ClinicalNoteEditor } from './ClinicalNoteEditor';
import { noteTypeLabel, statusLabel } from '../uiLabels';
import { finalizeClinicalNote, getClinicalNote, getClinicalNoteRevisions, listPatientClinicalNotes, type ClinicalNote } from './api';

const pageSize = 20;

function NoteCard({ note, timezone, onChanged, onEdit }: {
  note: ClinicalNote;
  timezone: string;
  onChanged: () => Promise<void>;
  onEdit: () => void;
}) {
  const [showRevisions, setShowRevisions] = useState(false);
  const revisions = useQuery({ queryKey: ['clinical-note-revisions', note.id], queryFn: () => getClinicalNoteRevisions(note.id), enabled: showRevisions });
  const finalize = useMutation({ mutationFn: () => finalizeClinicalNote(note.id), onSuccess: onChanged });
  const date = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(note.created_at));
  return <article className="clinical-list-item">
    <div className="detail-heading"><div><p className="eyebrow">{noteTypeLabel(note.note_type)}</p><h3>{note.title || 'Înregistrare clinică fără titlu'}</h3></div><span className={`clinical-status ${note.status === 'finalized' ? 'complete' : ''}`}>{statusLabel(note.status)}</span></div>
    <p className="muted">{date} · {note.author_name}{note.is_alert ? ' · Alertă' : ''}</p>
    <p className="clinical-note-text">{note.content}</p>
    {(note.tooth_fdi || note.tooth_surface) && <p className="muted">{note.tooth_fdi ? `FDI ${note.tooth_fdi}` : ''}{note.tooth_surface ? ` · ${note.tooth_surface}` : ''}</p>}
    {note.status === 'draft' && <div className="clinical-actions">
      <button className="secondary" onClick={onEdit}>Redeschide ciorna</button>
      <button disabled={finalize.isPending} onClick={() => finalize.mutate()}>{finalize.isPending ? 'Se finalizează…' : 'Finalizează nota'}</button>
    </div>}
    {finalize.isError && <p className="error" role="alert">{apiErrorMessage(finalize.error)}</p>}
    <button className="link clinical-link" onClick={() => setShowRevisions(value => !value)}>{showRevisions ? 'Ascunde reviziile' : 'Citește reviziile'}</button>
    {showRevisions && <section className="clinical-history" aria-label={`Revizii pentru ${note.title || note.note_type}`}>
      {revisions.isLoading && <p className="muted">Se încarcă reviziile…</p>}
      {revisions.isError && <p className="error" role="alert">{apiErrorMessage(revisions.error)}</p>}
      {revisions.data?.length === 0 && <p className="muted">Nicio revizie înregistrată.</p>}
      {revisions.data?.map(revision => <p key={revision.id}><strong>{revision.field}</strong>: {revision.previous_value ?? '—'} → {revision.new_value ?? '—'} · {revision.actor_name} · {new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(revision.occurred_at))}</p>)}
    </section>}
  </article>;
}

function ReopenDraft({ noteId, patientId, user, onSaved, onCancel }: {
  noteId: string;
  patientId: string;
  user: User;
  onSaved: (note: ClinicalNote) => void;
  onCancel: () => void;
}) {
  const query = useQuery({ queryKey: ['clinical-note', noteId], queryFn: () => getClinicalNote(noteId) });
  if (query.isLoading) return <p className="muted">Se încarcă ciorna salvată…</p>;
  if (query.isError || !query.data) return <p className="error" role="alert">{apiErrorMessage(query.error)}</p>;
  if (query.data.patient_id !== patientId || query.data.status !== 'draft' || query.data.author_id !== user.id) return <p className="error" role="alert">Această ciornă nu mai poate fi editată.</p>;
  return <ClinicalNoteEditor key={query.data.id} patientId={patientId} user={user} initial={query.data} onSaved={onSaved} onCancel={onCancel} />;
}

export function ClinicalNotesPanel({ patientId, appointmentId, user, timezone }: {
  patientId: string;
  appointmentId?: string;
  user: User;
  timezone: string;
}) {
  const client = useQueryClient();
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState('');
  const [noteType, setNoteType] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['patient-notes', patientId, status, noteType, page],
    queryFn: () => listPatientClinicalNotes(patientId, { status: status || undefined, note_type: noteType || undefined, limit: pageSize, offset: page * pageSize }),
  });
  const refresh = async () => {
    setCreating(false);
    setEditingNoteId(null);
    await Promise.all([
      query.refetch(),
      client.invalidateQueries({ queryKey: ['patient-record', patientId] }),
      client.invalidateQueries({ queryKey: ['patient-timeline', patientId] }),
    ]);
  };
  useEffect(() => setPage(0), [status, noteType]);

  return <section className="card clinical-record-section">
    <div className="detail-heading"><div><p className="eyebrow">NOTE ȘI CONSTATĂRI CLINICE</p><h2>Înregistrări clinice</h2></div><button onClick={() => { setCreating(value => !value); setEditingNoteId(null); }}>{creating ? 'Închide formularul' : 'Notă sau constatare nouă'}</button></div>
    {creating && <ClinicalNoteEditor key={`${patientId}:${appointmentId ?? 'patient'}`} patientId={patientId} appointmentId={appointmentId} user={user} onSaved={refresh} onCancel={() => setCreating(false)} />}
    {editingNoteId && <ReopenDraft key={`${patientId}:${editingNoteId}`} noteId={editingNoteId} patientId={patientId} user={user} onSaved={refresh} onCancel={() => setEditingNoteId(null)} />}
    <div className="clinical-filters">
      <label>Tip<select value={noteType} onChange={event => setNoteType(event.target.value)}><option value="">Toate tipurile</option><option value="note">Notă clinică</option><option value="finding">Constatare</option><option value="alert">Alertă</option><option value="diagnosis">Diagnostic</option><option value="treatment_plan">Plan de tratament</option></select></label>
      <label>Stare<select value={status} onChange={event => setStatus(event.target.value)}><option value="">Toate stările</option><option value="draft">Ciorne vizibile pentru tine</option><option value="finalized">Finalizate</option></select></label>
    </div>
    {query.isLoading && <p className="muted">Se încarcă înregistrările clinice…</p>}
    {query.isError && <p className="error" role="alert">{apiErrorMessage(query.error)}</p>}
    {!query.isLoading && !query.isError && query.data?.length === 0 && <p className="muted">Nicio înregistrare clinică nu corespunde filtrelor.</p>}
    <div className="clinical-list">{query.data?.filter(note => note.id !== editingNoteId).map(note => <NoteCard key={note.id} note={note} timezone={timezone} onChanged={refresh} onEdit={() => { setCreating(false); setEditingNoteId(note.id); }} />)}</div>
    <div className="pagination">
      <button className="secondary" disabled={page === 0} onClick={() => setPage(value => Math.max(0, value - 1))}>Anterior</button>
      <span>Pagina {page + 1}</span>
      <button className="secondary" disabled={(query.data?.length ?? 0) < pageSize} onClick={() => setPage(value => value + 1)}>Următor</button>
    </div>
  </section>;
}
