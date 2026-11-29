import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage, type User } from '../api/client';
import { listPatientDocuments } from '../documents/api';
import { confirmAiEntryProposal, createAiEntryProposal, discardAiEntryProposal, listAiEntryProposals, type AiEntryProposal, type AiEntrySource } from './api';

const noteTypes = ['note', 'finding', 'alert', 'diagnosis', 'treatment_plan'] as const;
const labels: Record<typeof noteTypes[number], string> = {
  note: 'Clinical note', finding: 'Finding', alert: 'Alert', diagnosis: 'Diagnosis', treatment_plan: 'Treatment plan',
};

export function AIEntryPanel({ patientId, appointmentId, user }: {
  patientId: string; appointmentId?: string; user: User;
}) {
  const queryClient = useQueryClient();
  const allowed = ['doctor', 'clinic_manager', 'administrator'].includes(user.role);
  const [sourceKind, setSourceKind] = useState<AiEntrySource['kind']>('text');
  const [documentId, setDocumentId] = useState('');
  const [inputText, setInputText] = useState('');
  const [noteType, setNoteType] = useState<typeof noteTypes[number]>('note');
  const [activeId, setActiveId] = useState('');
  const [editedContent, setEditedContent] = useState('');
  const [editedType, setEditedType] = useState<typeof noteTypes[number]>('note');
  const docs = useQuery({ queryKey: ['ai-entry-documents', patientId], queryFn: () => listPatientDocuments(patientId), enabled: allowed && sourceKind === 'document' });
  const proposals = useQuery({ queryKey: ['ai-entry-proposals', patientId], queryFn: () => listAiEntryProposals(patientId), enabled: allowed });
  const active = useMemo(() => proposals.data?.find(item => item.id === activeId) ?? proposals.data?.find(item => item.status === 'proposed') ?? proposals.data?.[0], [activeId, proposals.data]);
  useEffect(() => {
    if (active && active.id !== activeId) {
      setActiveId(active.id);
      setEditedContent(active.content);
      setEditedType(active.note_type as typeof noteTypes[number]);
    }
  }, [active, activeId]);
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['ai-entry-proposals', patientId] }); };
  const create = useMutation({
    mutationFn: () => createAiEntryProposal(patientId, {
      source_kind: sourceKind, appointment_id: appointmentId, document_id: sourceKind === 'document' ? documentId : undefined,
      content: `${noteType}: ${inputText.trim()}`,
    }),
    onSuccess: async proposal => {
      setActiveId(proposal.id); setEditedContent(proposal.content); setEditedType(proposal.note_type as typeof noteTypes[number]);
      setInputText(''); await refresh();
    },
  });
  const confirm = useMutation({ mutationFn: () => confirmAiEntryProposal(active!.id, { note_type: editedType, content: editedContent }), onSuccess: async () => {
    await refresh();
    await Promise.all(['patient-notes', 'patient-record', 'patient-timeline'].map(queryKey => queryClient.invalidateQueries({ queryKey: [queryKey, patientId] })));
  } });
  const discard = useMutation({ mutationFn: () => discardAiEntryProposal(active!.id), onSuccess: refresh });
  if (!allowed) return null;
  const activeDocuments = docs.data?.filter(document => document.status === 'active') ?? [];
  return <section className="card clinical-record-section" aria-label="Simulated AI clinical entry">
    <div className="detail-heading"><div><p className="eyebrow">SIMULATED, CLINICIAN CONTROLLED</p><h2>Clinical entry proposal</h2></div></div>
    <p className="muted">The simulator does not transcribe audio, read files, or use an external AI service. It only echoes a clinician supplied text/transcript/excerpt; review and edit before creating a T05 draft.</p>
    <div className="clinical-filters">
      <label>Source<select value={sourceKind} onChange={event => setSourceKind(event.target.value as AiEntrySource['kind'])}>
        <option value="text">Text entered by clinician</option><option value="dictation">Demonstration transcript (manual)</option><option value="document">T11 document (manual excerpt)</option>
      </select></label>
      {sourceKind === 'document' && <label>T11 document<select value={documentId} onChange={event => setDocumentId(event.target.value)}>
        <option value="">Choose active document</option>{activeDocuments.map(document => <option key={document.id} value={document.id}>{document.original_filename}</option>)}
      </select></label>}
      <label>Draft type<select value={noteType} onChange={event => setNoteType(event.target.value as typeof noteType)}>{noteTypes.map(type => <option key={type} value={type}>{labels[type]}</option>)}</select></label>
    </div>
    {sourceKind === 'document' && <p className="muted">Open the original in the Documents section. The excerpt here is typed by you; no document text is extracted.</p>}
    {sourceKind === 'document' && docs.isLoading && <p className="muted">Loading T11 documents…</p>}
    {sourceKind === 'document' && !docs.isLoading && !docs.isError && activeDocuments.length === 0 && <p className="muted">No active T11 documents are available for this patient.</p>}
    <label>Text, demonstration transcript, or manually supplied excerpt<textarea value={inputText} maxLength={5000} onChange={event => setInputText(event.target.value)} /></label>
    <button disabled={create.isPending || !inputText.trim() || (sourceKind === 'document' && !documentId)} onClick={() => create.mutate()}>{create.isPending ? 'Preparing proposal…' : 'Prepare simulated proposal'}</button>
    {create.isError && <p className="error" role="alert">{apiErrorMessage(create.error)}</p>}
    {docs.isError && sourceKind === 'document' && <p className="error" role="alert">{apiErrorMessage(docs.error)}</p>}
    {proposals.isError && <p className="error" role="alert">{apiErrorMessage(proposals.error)}</p>}
    {proposals.isLoading && <p className="muted">Loading your proposals…</p>}
    {!proposals.isLoading && !proposals.isError && proposals.data?.length === 0 && <p className="muted">No saved proposals yet.</p>}
    {(proposals.data?.length ?? 0) > 0 && <label>Saved proposals<select value={active?.id ?? ''} onChange={event => {
      const selected = proposals.data?.find(item => item.id === event.target.value);
      setActiveId(event.target.value); setEditedContent(selected?.content ?? ''); setEditedType(selected?.note_type as typeof noteTypes[number] ?? 'note');
    }}>{proposals.data?.map(item => <option key={item.id} value={item.id}>{new Date(item.created_at).toLocaleString()} · {item.status} · {item.source.kind}</option>)}</select></label>}
    {active && <article className="clinical-list-item" data-testid="ai-entry-proposal">
      <p className="muted">Source: {active.source.kind}{active.source.document_id ? ` · document ${active.source.document_id}` : ''} · fingerprint {active.source.fingerprint.slice(0, 12)} · author {active.author_id}</p>
      <p className="clinical-note-text">Clinician supplied source: {active.source.content}</p>
      {active.status === 'proposed' ? <>
        <label>Proposed note type<select value={editedType} onChange={event => setEditedType(event.target.value as typeof editedType)}>{noteTypes.map(type => <option key={type} value={type}>{labels[type]}</option>)}</select></label>
        <label>Review and edit proposal<textarea value={editedContent} maxLength={5000} onChange={event => setEditedContent(event.target.value)} /></label>
        <div className="clinical-actions">
          <button disabled={confirm.isPending || !editedContent.trim()} onClick={() => confirm.mutate()}>{confirm.isPending ? 'Creating T05 draft…' : 'Confirm and create T05 draft'}</button>
          <button className="secondary" disabled={discard.isPending} onClick={() => discard.mutate()}>Discard proposal</button>
        </div>
        {confirm.isError && <p className="error" role="alert">{apiErrorMessage(confirm.error)}</p>}
        {discard.isError && <p className="error" role="alert">{apiErrorMessage(discard.error)}</p>}
      </> : active.status === 'confirmed' ? <p role="status">T05 draft created. Its normal author-only edit and finalize controls are in Clinical notes. Note ID: {active.note_id}</p> : <p role="status">Proposal discarded; no clinical note was created.</p>}
    </article>}
  </section>;
}
