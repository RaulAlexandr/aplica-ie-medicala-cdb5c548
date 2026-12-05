import { useId, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { managementLabels, medicalLabels, operationalLabels, patientRecordLabels, type Access } from '../access';
import { apiErrorMessage, getStaffAccess, updateStaffAccess, type Staff, type User } from '../api/client';
import './staff-access.css';

const groups = [
  { title: 'Date medicale', kind: 'medical', labels: medicalLabels },
  { title: 'Fișa pacientului', kind: 'domains', labels: patientRecordLabels },
  { title: 'Operațional', kind: 'domains', labels: operationalLabels },
  { title: 'Management', kind: 'domains', labels: managementLabels },
] as const;

export function StaffAccessPanel({ person, user }: { person: Staff; user: User }) {
  const headingId = useId();
  const client = useQueryClient();
  const saving = useRef(false);
  const queryKey = ['staff-access', user.clinic_id, user.id, person.id];
  const query = useQuery({ queryKey, queryFn: () => getStaffAccess(person.id), retry: false });
  const access = query.isSuccess ? query.data : undefined;
  const editable = access?.editable && user.id !== person.id && !['clinic_manager', 'administrator'].includes(person.role);
  const save = useMutation({
    mutationFn: ({ kind, key, checked }: { kind: keyof Access; key: string; checked: boolean }) =>
      updateStaffAccess(person.id, { [kind]: { [key]: checked } }),
    onSuccess: async data => {
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, current => current ? data : undefined);
    },
  });
  const change = async (kind: keyof Access, key: string, checked: boolean) => {
    if (saving.current) return;
    saving.current = true;
    try {
      await save.mutateAsync({ kind, key, checked });
    } catch {
      // The mutation error is rendered beside the affected checkbox.
    } finally {
      saving.current = false;
    }
  };

  return <section aria-labelledby={headingId} className="staff-access">
    <h2 id={headingId}>Acces</h2>
    {query.isPending && <p role="status">Se încarcă drepturile de acces…</p>}
    {query.isError && <>
      <p className="error" role="alert">{apiErrorMessage(query.error)}</p>
      <button type="button" className="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>Reîncearcă încărcarea</button>
    </>}
    {access && !editable && <p className="muted">Accesul acestui membru nu poate fi modificat.</p>}
    {access && editable && <div className="grid staff-access-grid">
      {groups.map(({ title, kind, labels }) => {
        const flags: Record<string, boolean | undefined> = access[kind];
        const visible = Object.entries(labels).filter(([key]) => typeof flags[key] === 'boolean');
        if (visible.length === 0) return null;
        return <section className="card" key={title}>
          <h3>{title}</h3>
          {visible.map(([key, label]) => {
            const locked = access.locked.includes(key);
            const current = save.variables?.key === key;
            const descriptionId = `${headingId}-${key}`;
            return <div className="staff-access-row" key={key}>
              <label>
                <input type="checkbox" checked={flags[key] === true} disabled={locked || save.isPending || query.isFetching}
                  aria-describedby={locked ? descriptionId : undefined}
                  onChange={event => {
                    if (!locked && !query.isFetching && flags[key] !== event.target.checked) {
                      void change(kind, key, event.target.checked);
                    }
                  }} />
                {label}
              </label>
              {locked && <p className="muted" id={descriptionId}>{key === 'medical_alerts' && access.role === 'doctor'
                ? 'Alertele rămân active pentru medici, pentru siguranța pacientului.'
                : 'Această permisiune este fixă pentru rolul membrului.'}</p>}
              {current && save.isPending && <p className="muted" role="status">Se salvează…</p>}
              {current && save.isError && <p className="error" role="alert">{apiErrorMessage(save.error)}</p>}
            </div>;
          })}
        </section>;
      })}
    </div>}
  </section>;
}
