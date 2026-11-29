import TestRenderer, { act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../api/client';
import { StaffOnboarding } from '../App';

const staff: client.Staff[] = [{
  id: 'staff-1', clinic_id: 'clinic-1', full_name: 'Asistent Fictiv', email: 'asistent@example.com', role: 'assistant',
  specialization: null, phone: null, is_active: true, deactivated_at: null, created_at: '2030-01-01T00:00:00Z', updated_at: '2030-01-01T00:00:00Z',
}];

function textOf(node: TestRenderer.ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

describe('staff deactivation UI', () => {
  afterEach(() => vi.restoreAllMocks());

  it('confirms deactivation after the staff list reflects the server result', async () => {
    let finishRefresh!: (value: client.Staff[]) => void;
    const refreshed = new Promise<client.Staff[]>(resolve => { finishRefresh = resolve; });
    vi.spyOn(client, 'listStaff').mockResolvedValueOnce(staff).mockReturnValueOnce(refreshed);
    vi.spyOn(client, 'listInvitations').mockResolvedValue([]);
    vi.spyOn(client, 'deactivateStaff').mockResolvedValue({ staff: { ...staff[0], is_active: false }, affected_appointments: [] });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<MemoryRouter><QueryClientProvider client={queryClient}><StaffOnboarding /></QueryClientProvider></MemoryRouter>);
      await Promise.resolve();
    });
    await flush();

    const deactivate = renderer.root.findAllByType('button').find(button => textOf(button) === 'Dezactivează');
    expect(deactivate).toBeDefined();
    await act(async () => { deactivate!.props.onClick(); });
    await flush();

    expect(textOf(renderer.root)).toContain('Activ');
    expect(textOf(renderer.root)).not.toContain('Membrul personalului a fost dezactivat.');

    await act(async () => { finishRefresh([{ ...staff[0], is_active: false }]); await refreshed; });
    await flush();
    expect(textOf(renderer.root)).toContain('Inactiv');
    expect(textOf(renderer.root)).toContain('Membrul personalului a fost dezactivat.');
    renderer.unmount();
    queryClient.clear();
  });
});
