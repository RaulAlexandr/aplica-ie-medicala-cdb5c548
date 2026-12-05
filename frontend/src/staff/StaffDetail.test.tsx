import TestRenderer, { act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import * as client from '../api/client';
import { StaffDetail } from './StaffDetail';

const member = (overrides: Partial<client.StaffDetail> = {}): client.StaffDetail => ({
  id: 'staff-1', clinic_id: 'clinic-1', full_name: 'Dr. Fictiv', email: 'fictiv@example.com', role: 'doctor',
  specialization: null, phone: null, is_active: false, deactivated_at: '2030-01-01T10:00:00Z',
  created_at: '2029-12-01T10:00:00Z', updated_at: '2030-01-01T10:00:00Z', upcoming_appointment_count: 0,
  history: [{ action: 'deactivated', occurred_at: '2030-01-01T10:00:00Z', actor_id: 'manager-1', actor_name: 'Manager Fictiv' }],
  ...overrides,
});

function textOf(node: TestRenderer.ReactTestInstance): string {
  return node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('');
}

function buttons(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root.findAllByType('button').map(textOf);
}

function button(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const match = renderer.root.findAllByType('button').find(item => textOf(item) === label);
  if (!match) throw new Error(`button ${label} not found; have ${buttons(renderer).join(', ')}`);
  return match;
}

const manager = { id: 'manager-1', clinic_id: 'clinic-1', full_name: 'Manager Fictiv', email: 'manager@example.test', role: 'clinic_manager' };
const access = {
  staff_id: 'staff-1', role: 'doctor', editable: true,
  domains: { patients: true, appointments: true, odontogram: false, feedback: true },
  medical: { medical_alerts: true, patient_medical: true, procedure_details: true },
  locked: ['medical_alerts'],
};

beforeEach(() => {
  vi.spyOn(client.api, 'get').mockResolvedValue({ data: access });
});
afterEach(() => vi.restoreAllMocks());

async function render(): Promise<TestRenderer.ReactTestRenderer> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<MemoryRouter><QueryClientProvider client={queryClient}><StaffDetail staffId="staff-1" user={manager} /></QueryClientProvider></MemoryRouter>);
    await Promise.resolve();
  });
  await flush();
  return renderer!;
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

describe('staff reactivation UI', () => {
  it('asks for confirmation before reactivating and shows the traceable history', async () => {
    const getStaff = vi.spyOn(client, 'getStaff').mockResolvedValueOnce(member()).mockResolvedValue(member({
      is_active: true,
      history: [
        { action: 'reactivated', occurred_at: '2030-01-02T10:00:00Z', actor_id: 'manager-1', actor_name: 'Manager Fictiv' },
        { action: 'deactivated', occurred_at: '2030-01-01T10:00:00Z', actor_id: 'manager-1', actor_name: 'Manager Fictiv' },
      ],
    }));
    const reactivate = vi.spyOn(client, 'reactivateStaff').mockResolvedValue(member({ is_active: true }));
    const renderer = await render();
    expect(getStaff).toHaveBeenCalledWith('staff-1');
    expect(textOf(renderer.root.findByType('ul'))).toContain('Dezactivat · ');
    expect(textOf(renderer.root.findByType('ul'))).toContain('Manager Fictiv');

    await act(async () => { button(renderer, 'Reactivează').props.onClick(); });
    expect(reactivate).not.toHaveBeenCalled();
    expect(textOf(renderer.root.findByProps({ role: 'group' }))).toContain('se autentifică din nou');

    await act(async () => { button(renderer, 'Renunță').props.onClick(); });
    expect(buttons(renderer)).toEqual(['Reactivează']);
    expect(reactivate).not.toHaveBeenCalled();

    await act(async () => { button(renderer, 'Reactivează').props.onClick(); });
    await act(async () => { button(renderer, 'Confirmă reactivarea').props.onClick(); });
    await flush();
    expect(reactivate).toHaveBeenCalledTimes(1);
    expect(reactivate.mock.calls[0][0]).toBe('staff-1');
    expect(textOf(renderer.root.findByProps({ role: 'status' }))).toContain('a fost reactivat');
    expect(buttons(renderer)).not.toContain('Reactivează');
    expect(textOf(renderer.root.findByType('ul'))).toContain('Reactivat · ');
    renderer.unmount();
  });

  it('offers no reactivation for active or management accounts and reports server refusals', async () => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member({ is_active: true }));
    let renderer = await render();
    expect(buttons(renderer)).not.toContain('Reactivează');
    renderer.unmount();

    vi.spyOn(client, 'getStaff').mockResolvedValue(member({ role: 'clinic_manager' }));
    renderer = await render();
    expect(buttons(renderer)).not.toContain('Reactivează');
    renderer.unmount();

    vi.spyOn(client, 'getStaff').mockResolvedValue(member());
    vi.spyOn(client, 'reactivateStaff').mockRejectedValue(new Error('Staff member is already active'));
    vi.spyOn(client, 'apiErrorMessage').mockReturnValue('Staff member is already active');
    renderer = await render();
    await act(async () => { button(renderer, 'Reactivează').props.onClick(); });
    await act(async () => { button(renderer, 'Confirmă reactivarea').props.onClick(); });
    await flush();
    expect(textOf(renderer.root.findByProps({ role: 'status' }))).toBe('Staff member is already active');
    renderer.unmount();
  });
});

describe('F15 access in staff detail', () => {
  const switches = (r: TestRenderer.ReactTestRenderer) => r.root.findAllByType('input').filter(input => input.props.type === 'checkbox');
  const toggle = (r: TestRenderer.ReactTestRenderer, label: string) => {
    const row = r.root.findAllByType('label').find(node => textOf(node) === label);
    if (!row) throw new Error(`Missing access checkbox: ${label}`);
    return row.findByType('input');
  };

  it('shows only keys returned by the API in four groups, including the locked doctor alert', async () => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member());
    const r = await render();
    expect(client.api.get).toHaveBeenCalledWith('/staff/members/staff-1/access');
    expect(r.root.findAllByType('h3').map(textOf)).toEqual(['Date medicale', 'Fișa pacientului', 'Operațional', 'Management']);
    expect(switches(r)).toHaveLength(7);
    expect(toggle(r, 'Odontogramă').props.checked).toBe(false);
    const alerts = toggle(r, 'Alerte medicale');
    expect(alerts.props.checked).toBe(true);
    expect(alerts.props.disabled).toBe(true);
    expect(textOf(r.root.findByProps({ id: alerts.props['aria-describedby'] }))).toContain('siguranța pacientului');
    r.unmount();
  });

  it('saves one key at a time, showing pending state and using the confirmed response', async () => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member());
    let finish!: (value: { data: typeof access }) => void;
    const put = vi.spyOn(client.api, 'put').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const r = await render();
    const change = toggle(r, 'Pacienți').props.onChange;
    await act(async () => {
      change({ target: { checked: false } });
      change({ target: { checked: false } });
    });
    await flush();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith('/staff/members/staff-1/access', { domains: { patients: false } });
    expect(textOf(r.root)).toContain('Se salvează…');
    expect(toggle(r, 'Pacienți').props.disabled).toBe(true);
    expect(toggle(r, 'Pacienți').props.checked).toBe(true);
    await act(async () => finish({ data: { ...access, domains: { ...access.domains, patients: false } } }));
    await flush();
    expect(toggle(r, 'Pacienți').props.checked).toBe(false);
    expect(toggle(r, 'Programări').props.checked).toBe(true);
    expect(toggle(r, 'Pacienți').props.disabled).toBe(false);
    r.unmount();
  });

  it('keeps the previous value when a medical patch fails and can retry', async () => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member());
    const put = vi.spyOn(client.api, 'put')
      .mockRejectedValueOnce(new Error('Salvarea a eșuat'))
      .mockResolvedValueOnce({ data: { ...access, medical: { ...access.medical, patient_medical: false } } });
    const r = await render();
    const change = async () => {
      await act(async () => toggle(r, 'Istoric și date medicale').props.onChange({ target: { checked: false } }));
      await flush();
    };
    await change();
    expect(textOf(r.root.findByProps({ role: 'alert' }))).toContain('Salvarea a eșuat');
    expect(toggle(r, 'Istoric și date medicale').props.checked).toBe(true);
    await change();
    expect(put).toHaveBeenLastCalledWith('/staff/members/staff-1/access', { medical: { patient_medical: false } });
    expect(toggle(r, 'Istoric și date medicale').props.checked).toBe(false);
    expect(r.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    r.unmount();
  });

  it.each(['clinic_manager', 'administrator', 'self'])('shows a message without controls for %s', async role => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member({ role }));
    vi.mocked(client.api.get).mockResolvedValue({ data: { ...access, role, editable: false } });
    const r = await render();
    expect(textOf(r.root)).toContain('Accesul acestui membru nu poate fi modificat.');
    expect(switches(r)).toHaveLength(0);
    r.unmount();
  });

  it.each([403, 404])('shows an access load error without controls on HTTP %s', async status => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member());
    vi.mocked(client.api.get).mockRejectedValue(new AxiosError('Acces indisponibil', undefined, undefined, undefined,
      { status, data: { detail: 'Acces indisponibil' } } as AxiosError['response']));
    const r = await render();
    expect(textOf(r.root.findByProps({ role: 'alert' }))).toContain('Acces indisponibil');
    expect(switches(r)).toHaveLength(0);
    r.unmount();
  });

  it('rejects a response for a different member and never offers their switches', async () => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member());
    vi.mocked(client.api.get).mockResolvedValue({ data: { ...access, staff_id: 'other-staff' } });
    const r = await render();
    expect(textOf(r.root.findByProps({ role: 'alert' }))).toContain('Răspunsul privind accesul nu este valid');
    expect(switches(r)).toHaveLength(0);
    r.unmount();
  });

  it('does not request access when the member is outside the active clinic', async () => {
    vi.spyOn(client, 'getStaff').mockResolvedValue(member({ clinic_id: 'clinic-2' }));
    const r = await render();
    expect(textOf(r.root.findByProps({ role: 'alert' }))).toContain('Membru inexistent sau fără acces');
    expect(client.api.get).not.toHaveBeenCalled();
    expect(switches(r)).toHaveLength(0);
    r.unmount();
  });
});
