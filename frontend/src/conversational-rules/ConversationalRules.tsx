import { useRef, useState } from 'react';
import type { Staff } from '../api/client';
import { activateAutomation, stopAutomation } from '../automations/api';
import type { AutomationDefinition, AutomationRule } from '../automations/api';
import { approveConversationalProposal, editConversationalProposal, previewConversationalProposal, proposeConversationalRule } from './api';
import type { ConversationalProposal, MaterialsPreview } from './api';
import './conversational-rules.css';

const roles = [['clinic_manager', 'Manager clinică'], ['administrator', 'Administrator'], ['doctor', 'Medic'], ['assistant', 'Asistent'], ['reception', 'Recepție']] as const;
const initialDefinition: AutomationDefinition = {
  name: 'Verificare necesar materiale · 7 zile', trigger: 'materials_horizon_review',
  trigger_config: { horizon_days: 7 }, conditions: [],
  action: { target_type: 'role', target_value: 'clinic_manager', title_template: 'Verifică {{stock.item}} pentru {{days}} zile', due_in_days: 0 },
  mode: 'approval',
};

function ErrorMessage({ error }: { error: unknown }) {
  return <p role="alert" className="error">{error instanceof Error ? error.message : 'Operația nu a reușit.'}</p>;
}

export function ConversationalRules({ staff = [], onChanged }: { staff?: Staff[]; onChanged?: () => void }) {
  const requestId = useRef<string | null>(null);
  const [description, setDescription] = useState('Verifică materialele pentru șapte zile');
  const [proposal, setProposal] = useState<ConversationalProposal | null>(null);
  const [definition, setDefinition] = useState<AutomationDefinition>(initialDefinition);
  const [dirty, setDirty] = useState(false);
  const [clarification, setClarification] = useState('');
  const [preview, setPreview] = useState<MaterialsPreview | null>(null);
  const [rule, setRule] = useState<AutomationRule | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<unknown>(null);

  const edit = (next: AutomationDefinition) => { setDefinition(next); setDirty(true); setPreview(null); };
  const propose = async () => {
    setBusy('propose'); setError(null); setClarification('');
    try {
      requestId.current ??= crypto.randomUUID();
      const result = await proposeConversationalRule({ description, client_request_id: requestId.current });
      if (result.status === 'clarification') setClarification(result.unsupported_reason);
      else { setProposal(result); setDefinition(result.definition); setDirty(false); setPreview(null); }
    } catch (cause) { setError(cause); } finally { setBusy(''); }
  };
  const save = async () => {
    if (!proposal) return;
    setBusy('save'); setError(null);
    try { setProposal(await editConversationalProposal(proposal.id, definition)); setDirty(false); setPreview(null); }
    catch (cause) { setError(cause); } finally { setBusy(''); }
  };
  const simulate = async () => {
    if (!proposal || dirty) return;
    setBusy('preview'); setError(null); setPreview(null);
    try { setPreview(await previewConversationalProposal(proposal.id)); }
    catch (cause) { setError(cause); } finally { setBusy(''); }
  };
  const approve = async () => {
    if (!proposal || !preview || dirty) return;
    setBusy('approve'); setError(null);
    try { setRule(await approveConversationalProposal(proposal.id)); onChanged?.(); }
    catch (cause) { setError(cause); } finally { setBusy(''); }
  };
  const startOrStop = async () => {
    if (!rule) return;
    setBusy('active'); setError(null);
    try { setRule(rule.active ? await stopAutomation(rule.id) : await activateAutomation(rule.id)); onChanged?.(); }
    catch (cause) { setError(cause); } finally { setBusy(''); }
  };
  const reset = () => {
    requestId.current = null; setDescription(''); setProposal(null); setDefinition(initialDefinition);
    setDirty(false); setClarification(''); setPreview(null); setRule(null); setError(null);
  };
  const setAction = (patch: Partial<AutomationDefinition['action']>) => edit({ ...definition, action: { ...definition.action, ...patch } });
  const target = definition.action.target_type === 'user' ? `user:${definition.action.target_value}` : `role:${definition.action.target_value}`;

  return <section className="card conversational-rules" aria-labelledby="conversational-rules-title">
    <h2 id="conversational-rules-title">Configurează o regulă prin conversație</h2>
    <p className="muted">Sursă: simulator determinist. Verifică datele calculate de T18 înainte de aprobare.</p>
    {!proposal && !rule && <>
      <label>Cererea ta<textarea maxLength={1000} value={description} onChange={event => { setDescription(event.target.value); requestId.current = null; }} /></label>
      <button disabled={busy === 'propose' || !description.trim()} onClick={() => void propose()}>{busy === 'propose' ? 'Se interpretează…' : 'Propune configurația'}</button>
      {clarification && <p role="status">{clarification}</p>}
    </>}
    {proposal && !rule && <>
      <div className="conversation-intent"><strong>Intenție simulată</strong><span>Verificare necesar materiale · {proposal.intent.materials_horizon_days} zile</span></div>
      <label>Numele regulii<input maxLength={160} value={definition.name} onChange={event => edit({ ...definition, name: event.target.value })} /></label>
      <p><strong>Verificare:</strong> T18 calculează necesarul și lipsa pe {proposal.definition.trigger_config?.horizon_days ?? 7} zile locale; apare câte o potrivire pentru fiecare material cu deficit.</p>
      <label>Responsabil<select value={target} onChange={event => { const [type, value] = event.target.value.split(':'); edit({ ...definition, action: { ...definition.action, target_type: type as 'role' | 'user', target_value: value } }); }}>
        <optgroup label="Rol">{roles.map(([value, label]) => <option key={value} value={`role:${value}`}>{label}</option>)}</optgroup>
        <optgroup label="Persoană">{staff.filter(person => person.is_active).map(person => <option key={person.id} value={`user:${person.id}`}>{person.full_name} · {person.role}</option>)}</optgroup>
      </select></label>
      <label>Titlul sarcinii<input maxLength={200} value={definition.action.title_template} onChange={event => setAction({ title_template: event.target.value })} /></label>
      <label>Termen după declanșare (zile)<input type="number" min={0} max={365} value={definition.action.due_in_days} onChange={event => setAction({ due_in_days: Number(event.target.value) })} /></label>
      <label>Mod de execuție<select value={definition.mode} onChange={event => edit({ ...definition, mode: event.target.value as AutomationDefinition['mode'] })}><option value="approval">Cere aprobarea managerului la fiecare sarcină</option><option value="automatic">Creează sarcina automat</option></select></label>
      {definition.mode === 'automatic' && <p className="muted">După activare, fiecare deficit creează automat o sarcină internă. Regula rămâne oprită până o activezi.</p>}
      {dirty && <button disabled={busy === 'save'} onClick={() => void save()}>{busy === 'save' ? 'Se salvează…' : 'Salvează configurația'}</button>}
      {error !== null && <ErrorMessage error={error} />}
      <div className="conversation-actions"><button className="secondary" disabled={busy === 'preview' || dirty} onClick={() => void simulate()}>{busy === 'preview' ? 'Se calculează…' : 'Previzualizează necesarul pe 7 zile'}</button><button disabled={!preview || dirty || busy === 'approve'} onClick={() => void approve()}>{busy === 'approve' ? 'Se aprobă…' : 'Aprobă și creează regula T25'}</button><button className="secondary" onClick={reset}>Renunță</button></div>
      {preview && <section className="conversation-preview" aria-live="polite"><h3>Previzualizare fără efecte · {preview.from_date} – {preview.to_date}</h3><p>Mod simulat · orizont {preview.horizon_days} zile · {preview.matches} materiale cu lipsă.</p>{preview.items.map(item => <p key={item.item_id}><strong>{item['stock.item']}</strong>: necesar {item.needed}, lipsă {item.shortage}; {item.appointment_count} programări afectate. Sarcină: „{item.title}”.</p>)}{preview.matches === 0 && <p>Nu există deficit de material în intervalul de 7 zile.</p>}</section>}
    </>}
    {rule && <div className="conversation-rule-status" role="status"><p>Regula T25 „{rule.name}” a fost creată și este {rule.active ? 'activă' : 'oprită'}.</p><p>Orizont verificat: {rule.trigger_config?.horizon_days ?? 7} zile locale · mod: {rule.mode === 'approval' ? 'cu aprobare' : 'automat'}.</p><button disabled={busy === 'active'} onClick={() => void startOrStop()}>{rule.active ? 'Oprește regula' : 'Activează regula'}</button><button className="secondary" onClick={reset}>Configurează altă regulă</button></div>}
    {error !== null && !proposal && !rule && <ErrorMessage error={error} />}
  </section>;
}
