import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import * as clientApi from '../api/client';
import * as commsApi from './api';
import { CommsPage } from './CommsPage';

afterEach(() => vi.restoreAllMocks());

it('waits for the saved settings before showing editable quiet-window inputs', async () => {
  vi.spyOn(clientApi, 'getClinic').mockResolvedValue({ timezone: 'Europe/Bucharest' } as never);
  vi.spyOn(commsApi, 'listTemplates').mockResolvedValue([]);
  let resolveSettings!: (value: Awaited<ReturnType<typeof commsApi.getCommSettings>>) => void;
  const pendingSettings = new Promise<Awaited<ReturnType<typeof commsApi.getCommSettings>>>(resolve => { resolveSettings = resolve; });
  vi.spyOn(commsApi, 'getCommSettings').mockReturnValue(pendingSettings);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<QueryClientProvider client={client}><CommsPage /></QueryClientProvider>); });
  await act(async () => { renderer.root.findAll(n => n.type === 'button' && n.children.join('') === 'Setări')[0].props.onClick(); });
  expect(renderer.root.findAllByProps({ 'aria-label': 'Setări comunicare' })).toHaveLength(0);
  await act(async () => {
    resolveSettings({ reminder_hours: 24, quiet_start: '20:00:00', quiet_end: '08:00:00', clinic_phone: null, allowed_variables: [] });
    await pendingSettings;
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const settingsForm = renderer.root.findByProps({ 'aria-label': 'Setări comunicare' });
  const times = settingsForm.findAll(n => n.type === 'input' && n.props.type === 'time');
  expect(times.map(input => input.props.value)).toEqual(['20:00', '08:00']);
});

it('saves both quiet-window values when the edits are batched', async () => {
  vi.spyOn(clientApi, 'getClinic').mockResolvedValue({ timezone: 'Europe/Bucharest' } as never);
  vi.spyOn(commsApi, 'listTemplates').mockResolvedValue([]);
  vi.spyOn(commsApi, 'getCommSettings').mockResolvedValue({ reminder_hours: 24, quiet_start: '20:00:00', quiet_end: '08:00:00', clinic_phone: null, allowed_variables: [] });
  const save = vi.spyOn(commsApi, 'saveCommSettings').mockResolvedValue({ reminder_hours: 24, quiet_start: '00:00:00', quiet_end: '00:00:00', clinic_phone: null, allowed_variables: [] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<QueryClientProvider client={client}><CommsPage /></QueryClientProvider>); });
  await act(async () => { renderer.root.findAll(n => n.type === 'button' && n.children.join('') === 'Setări')[0].props.onClick(); });
  const waitFor = async (condition: () => boolean, what: string) => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      let ready = false;
      await act(async () => { ready = condition(); if (!ready) await new Promise(resolve => setTimeout(resolve, 5)); });
      if (ready) return;
    }
    throw new Error(`Timed out waiting for ${what}`);
  };
  const getForm = () => renderer.root.findAllByProps({ 'aria-label': 'Setări comunicare' })[0];
  const getTimes = () => getForm()?.findAll(n => n.type === 'input' && n.props.type === 'time') ?? [];
  await waitFor(() => getTimes()[0]?.props.value === '20:00' && getTimes()[1]?.props.value === '08:00', 'settings loaded');
  const [start, end] = getTimes();
  await act(async () => {
    start.props.onChange({ target: { value: '00:00' } });
    end.props.onChange({ target: { value: '00:00' } });
  });
  await waitFor(() => getTimes()[0]?.props.value === '00:00' && getTimes()[1]?.props.value === '00:00', 'both quiet-window edits');
  await act(async () => { getForm()!.props.onSubmit({ preventDefault() {} }); });
  expect(save).toHaveBeenCalledWith({ reminder_hours: 24, quiet_start: '00:00:00', quiet_end: '00:00:00', clinic_phone: null });
});
