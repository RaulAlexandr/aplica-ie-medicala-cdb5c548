import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../api/client';
import * as assistantApi from './api';
import { ManagerAssistant } from './ManagerAssistant';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = (node: TestRenderer.ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
afterEach(() => vi.restoreAllMocks());

describe('ManagerAssistant', () => {
  it('sends the explicit T24 intent and filters, then shows the source and applied period', async () => {
    vi.spyOn(client, 'listDoctors').mockResolvedValue([{ id: 'doctor-1', full_name: 'Dr. Test' }] as never);
    vi.spyOn(client, 'listRooms').mockResolvedValue([{ id: 'room-1', name: 'Cabinet 1' }] as never);
    vi.spyOn(client, 'listLocations').mockResolvedValue([{ id: 'site-1', name: 'Sediu 1', is_active: true }] as never);
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue({ mode: 'simulated', clarification: null, report: {
      indicator: 'appointments_total', value: 3, unit: 'programări', definition: 'Definiție T24.',
      period: { from: '2026-10-25', to: '2026-10-25', timezone: 'Europe/Bucharest' },
      filters: { doctor_id: 'doctor-1', room_id: null, site_id: null }, undefined_reason: null,
      records_url: '/api/reports/appointments_total/records?from=2026-10-25&to=2026-10-25',
    } });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
    const labels = renderer.root.findAllByType('select');
    act(() => labels[0].props.onChange({ target: { value: 'appointments_total' } }));
    act(() => labels[1].props.onChange({ target: { value: 'doctor-1' } }));
    const form = renderer.root.findByType('form');
    await act(async () => { await form.props.onSubmit({ preventDefault: vi.fn() }); });
    expect(assistantApi.askManagerAssistant).toHaveBeenCalledWith(expect.objectContaining({
      question: 'indicator:appointments_total', doctor_id: 'doctor-1',
    }));
    expect(text(renderer.root)).toContain('3 programări');
    expect(text(renderer.root)).toContain('Europe/Bucharest');
    expect(text(renderer.root)).toContain('Definiție T24.');
    expect(renderer.root.findAllByType('a').some(link => link.props.href.includes('/api/reports/appointments_total/records'))).toBe(true);
    await act(async () => renderer.unmount());
  });

  it('shows explicit simulator clarification without a numeric answer', async () => {
    vi.spyOn(client, 'listDoctors').mockResolvedValue([]);
    vi.spyOn(client, 'listRooms').mockResolvedValue([]);
    vi.spyOn(client, 'listLocations').mockResolvedValue([]);
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue({
      mode: 'simulated', report: null, clarification: 'Alegeți o cheie T24 acceptată.',
    });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
    await act(async () => { await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
    expect(renderer.root.findByProps({ role: 'status' }).children.join('')).toContain('cheie T24');
    expect(renderer.root.findAllByProps({ className: 'manager-assistant-answer' })).toHaveLength(0);
    await act(async () => renderer.unmount());
  });

  it('requires a room before requesting room occupancy', async () => {
    vi.spyOn(client, 'listDoctors').mockResolvedValue([]);
    vi.spyOn(client, 'listRooms').mockResolvedValue([]);
    vi.spyOn(client, 'listLocations').mockResolvedValue([]);
    const ask = vi.spyOn(assistantApi, 'askManagerAssistant');
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
    act(() => renderer.root.findAllByType('select')[0].props.onChange({ target: { value: 'room_occupancy' } }));
    await act(async () => { await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
    expect(ask).not.toHaveBeenCalled();
    expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('cabinet');
    await act(async () => renderer.unmount());
  });

  it('preserves a T24 undefined result and its reason instead of showing zero', async () => {
    vi.spyOn(client, 'listDoctors').mockResolvedValue([]);
    vi.spyOn(client, 'listRooms').mockResolvedValue([{ id: 'room-1', name: 'Cabinet 1' }] as never);
    vi.spyOn(client, 'listLocations').mockResolvedValue([]);
    vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue({ mode: 'simulated', clarification: null, report: {
      indicator: 'room_occupancy', value: { status: 'undefined', reason: 'Programul nu este configurat.' },
      unit: 'minute și %', definition: 'Definiție T24.',
      period: { from: '2026-10-25', to: '2026-10-25', timezone: 'Europe/Bucharest' },
      filters: { doctor_id: null, room_id: 'room-1' }, undefined_reason: 'Programul nu este configurat.',
      records_url: '/api/reports/room_occupancy/records',
    } });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
    const selects = renderer.root.findAllByType('select');
    act(() => {
      selects[0].props.onChange({ target: { value: 'room_occupancy' } });
      selects[2].props.onChange({ target: { value: 'room-1' } });
    });
    await act(async () => { await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
    expect(text(renderer.root)).toContain('Nedefinit');
    expect(text(renderer.root)).toContain('Programul nu este configurat.');
    expect(text(renderer.root)).not.toMatch(/0 minute/);
    await act(async () => renderer.unmount());
  });
});
