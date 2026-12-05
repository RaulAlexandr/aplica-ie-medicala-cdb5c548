import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage, type User } from '../api/client';
import { listPatientDocuments } from '../documents/api';
import { confirmAiEntryProposal, createAiEntryProposal, discardAiEntryProposal, listAiEntryProposals, type AiEntryProposal, type AiEntrySource } from './api';

const noteTypes = ['note', 'finding', 'alert', 'diagnosis', 'treatment_plan'] as const;
const labels: Record<typeof noteTypes[number], string> = {
  note: 'Notă clinică', finding: 'Constatare', alert: 'Alertă', diagnosis: 'Diagnostic', treatment_plan: 'Plan de tratament',
};
const kindLabels = { text: 'Text', dictation: 'Transcript demonstrativ', document: 'Document' };
const statusLabels = { proposed: 'De verificat', confirmed: 'Confirmată', discarded: 'Respinsă' };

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
    if (!activeId && active) {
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
  return <section className="card clinical-record-section" aria-label="Introducere clinică asistată (simulată)">
    <div className="detail-heading"><div><p className="eyebrow">MOD SIMULAT, VERIFICAT DE CLINICIAN</p><h2>Propunere de consemnare clinică</h2></div></div>
    <p className="muted">Mod simulat: nu transcrie audio, nu citește fișiere și nu folosește un serviciu AI extern. Doar reia textul introdus de dumneavoastră; verificați și editați înainte de a crea ciorna.</p>
    <div className="clinical-filters">
      <label>Sursa<select value={sourceKind} onChange={event => setSourceKind(event.target.value as AiEntrySource['kind'])}>
        <option value="text">Text introdus de clinician</option><option value="dictation">Transcript demonstrativ (manual)</option><option value="document">Document din fișă (extras manual)</option>
      </select></label>
      {sourceKind === 'document' && <label>Document<select value={documentId} onChange={event => setDocumentId(event.target.value)}>
        <option value="">Alegeți un document activ</option>{activeDocuments.map(document => <option key={document.id} value={document.id}>{document.original_filename}</option>)}
      </select></label>}
      <label>Tipul ciornei<select value={noteType} onChange={event => setNoteType(event.target.value as typeof noteType)}>{noteTypes.map(type => <option key={type} value={type}>{labels[type]}</option>)}</select></label>
    </div>
    {sourceKind === 'document' && <p className="muted">Deschideți originalul din secțiunea de documente. Extrasul este scris de dumneavoastră; nu se extrage text din document.</p>}
    {sourceKind === 'document' && docs.isLoading && <p className="muted">Se încarcă documentele…</p>}
    {sourceKind === 'document' && !docs.isLoading && !docs.isError && activeDocuments.length === 0 && <p className="muted">Pacientul nu are documente active.</p>}
    <label>Text, transcript demonstrativ sau extras scris manual<textarea value={inputText} maxLength={4984} onChange={event => setInputText(event.target.value)} /></label>
    <button disabled={create.isPending || !inputText.trim() || (sourceKind === 'document' && !documentId)} onClick={() => create.mutate()}>{create.isPending ? 'Se pregătește propunerea…' : 'Pregătește propunerea simulată'}</button>
    {create.isError && <p className="error" role="alert">{apiErrorMessage(create.error)}</p>}
    {docs.isError && sourceKind === 'document' && <p className="error" role="alert">{apiErrorMessage(docs.error)}</p>}
    {proposals.isError && <p className="error" role="alert">{apiErrorMessage(proposals.error)}</p>}
    {proposals.isLoading && <p className="muted">Se încarcă propunerile…</p>}
    {!proposals.isLoading && !proposals.isError && proposals.data?.length === 0 && <p className="muted">Nu există încă propuneri salvate.</p>}
    {(proposals.data?.length ?? 0) > 0 && <label>Propuneri salvate<select value={active?.id ?? ''} onChange={event => {
      const selected = proposals.data?.find(item => item.id === event.target.value);
      setActiveId(event.target.value); setEditedContent(selected?.content ?? ''); setEditedType(selected?.note_type as typeof noteTypes[number] ?? 'note');
    }}>{proposals.data?.map(item => <option key={item.id} value={item.id}>{new Date(item.created_at).toLocaleString('ro-RO')} · {statusLabels[item.status]} · {kindLabels[item.source.kind]}</option>)}</select></label>}
    {active && <article className="clinical-list-item" data-testid="ai-entry-proposal">
      <p className="muted">Sursa: {kindLabels[active.source.kind]}{active.source.document_id ? ` · document ${active.source.document_id}` : ''} · amprentă {active.source.fingerprint.slice(0, 12)} · autor {active.author_id}</p>
      <p className="clinical-note-text">Sursa introdusă de clinician: {active.source.content}</p>
      {active.status === 'proposed' ? <>
        <label>Tipul propus al notei<select value={editedType} onChange={event => setEditedType(event.target.value as typeof editedType)}>{noteTypes.map(type => <option key={type} value={type}>{labels[type]}</option>)}</select></label>
        <label>Verificați și editați propunerea<textarea value={editedContent} maxLength={5000} onChange={event => setEditedContent(event.target.value)} /></label>
        <div className="clinical-actions">
          <button disabled={confirm.isPending || !editedContent.trim()} onClick={() => confirm.mutate()}>{confirm.isPending ? 'Se creează ciorna…' : 'Confirmă și creează ciorna'}</button>
          <button className="secondary" disabled={discard.isPending} onClick={() => discard.mutate()}>Respinge propunerea</button>
        </div>
        {confirm.isError && <p className="error" role="alert">{apiErrorMessage(confirm.error)}</p>}
        {discard.isError && <p className="error" role="alert">{apiErrorMessage(discard.error)}</p>}
      </> : active.status === 'confirmed' ? <p role="status">Ciornă clinică creată. O editați și o finalizați din secțiunea de note clinice (doar autorul). ID notă: {active.note_id}</p> : <p role="status">Propunere respinsă; nu s-a creat nicio notă clinică.</p>}
    </article>}
  </section>;
}
