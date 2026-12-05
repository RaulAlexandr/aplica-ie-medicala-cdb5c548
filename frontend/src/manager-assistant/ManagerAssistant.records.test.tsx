import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../api/client';
import * as reportsApi from '../reports/api';
import * as assistantApi from './api';
import { ManagerAssistant } from './ManagerAssistant';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = (node: TestRenderer.ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
const answer: assistantApi.ManagerAnswer = { mode: 'simulated', clarification: null, report: {
  indicator: 'appointments_total', value: 3, unit: 'programări', definition: 'Definiție T24.',
  period: { from: '2026-10-25', to: '2026-10-26', timezone: 'Europe/Bucharest' },
  filters: { doctor_id: 'doctor-1', room_id: null, site_id: null }, undefined_reason: null,
  records_url: '/api/reports/appointments_total/records?from=2026-10-25&to=2026-10-26&doctor_id=doctor-1',
} };

beforeEach(() => {
  vi.spyOn(client, 'listDoctors').mockResolvedValue([{ id: 'doctor-1', full_name: 'Dr. Test' }] as never);
  vi.spyOn(client, 'listRooms').mockResolvedValue([]);
  vi.spyOn(client, 'listLocations').mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

async function ask() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
  await act(async () => { await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
  return renderer;
}

describe('ManagerAssistant answer', () => {
  it('offers exactly the 15 T24 indicators', async () => {
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue(answer);
    const renderer = await ask();
    expect(renderer.root.findAllByType('select')[0].findAllByType('option')).toHaveLength(15);
  });

  it('keeps the answered indicator label after the selection changes, and names the filters', async () => {
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue(answer);
    const renderer = await ask();
    act(() => renderer.root.findAllByType('select')[0].props.onChange({ target: { value: 'consumptions' } }));
    expect(text(renderer.root.findByType('h2'))).toBe('Programări totale');
    expect(text(renderer.root.findByType('article'))).toContain('medic Dr. Test');
  });

  it('loads the T24 records through the authenticated client with the applied period and filters', async () => {
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue(answer);
    const records = vi.spyOn(reportsApi, 'getReportRecords').mockResolvedValue({
      indicator: 'appointments_total', total: 1, limit: 50, offset: 0,
      records: [{ id: 'a', entity: 'appointment', date: '2026-10-25T10:00:00', status: 'completed', amount: null, patient_name: 'Ana Fictiv' }],
    });
    const renderer = await ask();
    const preventDefault = vi.fn();
    await act(async () => { renderer.root.findByType('a').props.onClick({ preventDefault }); await flush(); });
    expect(preventDefault).toHaveBeenCalled();
    expect(records).toHaveBeenCalledWith('appointments_total', '2026-10-25', '2026-10-26', { doctor_id: 'doctor-1' });
    expect(text(renderer.root)).toContain('Ana Fictiv');
    expect(text(renderer.root)).toContain('1 din 1');
  });

  it('renders an answer when the API base URL is relative', async () => {
    const original = client.api.defaults.baseURL;
    client.api.defaults.baseURL = '/api';
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue(answer);
    try {
      expect(text((await ask()).root)).toContain('3 programări');
    } finally { client.api.defaults.baseURL = original; }
  });

  it('shows the loading state and then the API error without an answer', async () => {
    let reject!: (reason: Error) => void;
    vi.spyOn(assistantApi, 'askManagerAssistant').mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
    act(() => { void renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
    expect(renderer.root.findByType('button').props.disabled).toBe(true);
    expect(text(renderer.root.findByType('button'))).toBe('Se calculează…');
    await act(async () => { reject(new Error('indisponibil')); await flush(); });
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(renderer.root.findAllByType('article')).toHaveLength(0);
  });
});
