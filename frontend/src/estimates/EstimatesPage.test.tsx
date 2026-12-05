import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../api/client';
import * as estimateApi from './api';
import { EstimatesPage } from './EstimatesPage';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = (node: TestRenderer.ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');

afterEach(() => vi.restoreAllMocks());

describe('EstimatesPage', () => {
  it('loads selectable filters and labels cold-start estimates as insufficient data', async () => {
    vi.spyOn(client, 'listDoctors').mockResolvedValue([{ id: 'd1', full_name: 'Medic fictiv' }] as never);
    vi.spyOn(client, 'listRooms').mockResolvedValue([{ id: 'r1', name: 'Cabinet fictiv' }] as never);
    vi.spyOn(client, 'listProcedures').mockResolvedValue([{ id: 'p1', name: 'Serviciu fictiv' }] as never);
    vi.spyOn(estimateApi, 'getDurations').mockResolvedValue({ period: { from: '2026-11-01', to: '2026-11-29', timezone: 'Europe/Bucharest' }, minimum_observations: 3, baseline: 'default', cohorts: [] });
    const delays = vi.spyOn(estimateApi, 'getDelays').mockResolvedValue({ n: 0, estimate: null, unit: 'secunde', state: 'insufficient_data', definition: 'Primul tratament', baseline: 'zero', evaluation: { n: 0, mae: null, baseline_mae: null }, period: { from: '2026-11-01', to: '2026-11-29', timezone: 'Europe/Bucharest' } });
    vi.spyOn(estimateApi, 'getMaterialEstimate').mockResolvedValue({ period: { from: '2026-11-29', to: '2026-12-05', timezone: 'Europe/Bucharest' }, method: 'Determinist T18', estimated_not_actual: true, actuals_note: 'Estimări de rețetă', appointments: [], unknown: { procedures_without_recipe: { count: 0 } }, shortages: [], lots: [] });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => { renderer = TestRenderer.create(<EstimatesPage />); await flush(); });
    expect(renderer.root.findAllByType('option').map(text)).toEqual(expect.arrayContaining(['Medic fictiv', 'Cabinet fictiv', 'Serviciu fictiv']));
    await act(async () => { renderer.root.findAllByType('button')[0].props.onClick(); await flush(); });
    expect(delays).toHaveBeenCalledWith(expect.any(String), expect.any(String), {});
    expect(text(renderer.root)).toContain('Date insuficiente');
    expect(text(renderer.root)).toContain('Estimări de rețetă');
    await act(async () => renderer.unmount());
  });
});
