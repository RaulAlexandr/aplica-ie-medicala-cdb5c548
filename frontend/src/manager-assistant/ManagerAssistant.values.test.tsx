import TestRenderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../api/client';
import * as reportsApi from '../reports/api';
import * as assistantApi from './api';
import { ManagerAssistant } from './ManagerAssistant';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const text = (node: TestRenderer.ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
const EMPTY = 'Nicio valoare în perioadă';
const report = (indicator: string, value: unknown, unit = 'u') => ({ mode: 'simulated' as const, clarification: null, report: {
  indicator, value, unit, definition: 'Definiție T24.',
  period: { from: '2026-10-25', to: '2026-10-26', timezone: 'Europe/Bucharest' },
  filters: { doctor_id: null, room_id: null, site_id: null }, undefined_reason: null,
  records_url: `/api/reports/${indicator}/records?from=2026-10-25&to=2026-10-26`,
} });

beforeEach(() => {
  vi.spyOn(client, 'listDoctors').mockResolvedValue([]);
  vi.spyOn(client, 'listRooms').mockResolvedValue([]);
  vi.spyOn(client, 'listLocations').mockResolvedValue([]);
});
afterEach(() => vi.restoreAllMocks());

async function answerFor(indicator: string, value: unknown, unit?: string) {
  vi.spyOn(assistantApi, 'askManagerAssistant').mockResolvedValue(report(indicator, value, unit));
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<ManagerAssistant />); await flush(); });
  await act(async () => { await renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }); });
  return { renderer, article: text(renderer.root.findByType('article')) };
}
const noRawJson = (article: string) => { expect(article).not.toMatch(/[{}[\]"]/); };

describe('ManagerAssistant composite values', () => {
  it('shows room occupancy as labelled minutes and percent', async () => {
    const { article } = await answerFor('room_occupancy', { scheduled_minutes: 90, available_minutes: 480, occupancy_percent: 18.75 }, 'minute și %');
    expect(article).toContain('Ocupare: 18.75 %');
    expect(article).toContain('Minute programate: 90');
    expect(article).toContain('Minute disponibile: 480');
    noRawJson(article);
  });

  it('shows net receipts per method with the existing Romanian method labels', async () => {
    const { article } = await answerFor('receipts_net_by_method', { card: '150.00', cash: '-20.00', other: '5.00' }, 'RON pe metodă');
    expect(article).toContain('Card: 150.00 RON');
    expect(article).toContain('Numerar: -20.00 RON');
    expect(article).toContain('Altă metodă: 5.00 RON');
    noRawJson(article);
  });

  it('shows financial reversals with count, total and reversed kinds in Romanian', async () => {
    const { article } = await answerFor('financial_reversals', { count: 2, amount: '70.00', by_reversed_kind: { payment: '50.00', refund: '20.00' } }, 'mișcări și RON');
    expect(article).toContain('2 stornări, total 70.00 RON');
    expect(article).toContain('Încasare: 50.00 RON');
    expect(article).toContain('Rambursare: 20.00 RON');
    noRawJson(article);
  });

  it('shows consumptions per item and source like the T24 page', async () => {
    const { article } = await answerFor('consumptions', [
      { item_id: 'i1', item_name: 'Mănuși fictive', unit: 'buc', source_type: 't18', quantity: '3.000', estimated_quantity: '2.000', actual_quantity: '3.000' },
      { item_id: 'i2', item_name: 'Alcool fictiv', unit: 'ml', source_type: 'direct', quantity: '10.000', estimated_quantity: null, actual_quantity: '10.000' },
    ], 'cantitate (3 zecimale)');
    expect(article).toContain('Mănuși fictive · Manoperă (T18) · 3.000 buc · Estimat 2.000 · Real 3.000');
    expect(article).toContain('Alcool fictiv · Consum direct (Stocuri) · 10.000 ml');
    noRawJson(article);
  });

  it('shows uncontinued treatment items with their ages', async () => {
    const { article } = await answerFor('treatment_items_uncontinued', { count: 2, ages_days: [3, 41] }, 'itemi și zile');
    expect(article).toContain('2 itemi');
    expect(article).toContain('Vechime (zile): 3, 41');
    noRawJson(article);
  });

  it.each([
    ['receipts_net_by_method', {}],
    ['consumptions', []],
    ['financial_reversals', { count: 0, amount: '0.00', by_reversed_kind: {} }],
    ['treatment_items_uncontinued', { count: 0, ages_days: [] }],
  ])('shows an empty %s as "Nicio valoare în perioadă", not {} / [] / 0', async (indicator, value) => {
    const { renderer, article } = await answerFor(indicator, value);
    expect(text(renderer.root.findByProps({ className: 'manager-assistant-value' }))).toBe(EMPTY);
    expect(article).not.toMatch(/\{\}|\[\]/);
    expect(article).not.toContain('Nedefinit');
  });

  it('keeps "Nedefinit" for undefined values, distinct from zero', async () => {
    const undefinedAnswer = await answerFor('cancellation_rate', { status: 'undefined', reason: 'Nu există programări în perioadă.' }, '%');
    expect(text(undefinedAnswer.renderer.root.findByProps({ className: 'manager-assistant-value' }))).toBe('Nedefinit');
    undefinedAnswer.renderer.unmount();
    vi.restoreAllMocks();
    vi.spyOn(client, 'listDoctors').mockResolvedValue([]);
    vi.spyOn(client, 'listRooms').mockResolvedValue([]);
    vi.spyOn(client, 'listLocations').mockResolvedValue([]);
    const zero = await answerFor('cancellation_rate', 0, '%');
    expect(text(zero.renderer.root.findByProps({ className: 'manager-assistant-value' }))).toBe('0 %');
    expect(zero.article).not.toContain('Nedefinit');
    expect(zero.article).not.toContain(EMPTY);
  });
});

describe('ManagerAssistant records', () => {
  it('shows record dates in Romanian local format and statuses/entities in Romanian', async () => {
    const { renderer } = await answerFor('receipts_net_by_method', { card: '10.00' });
    vi.spyOn(reportsApi, 'getReportRecords').mockResolvedValue({ indicator: 'receipts_net_by_method', total: 3, limit: 50, offset: 0, records: [
      { id: 'a', entity: 'appointment', date: '2026-10-25T10:00:00+02:00', status: 'no_show', amount: '30', patient_name: 'Ana Fictiv' },
      { id: 'b', entity: 'patient_financial_entry', date: '2026-10-25T23:30:00+02:00', status: 'payment', amount: '10.00', patient_name: 'Ion Fictiv' },
      { id: 'c', entity: 'working_hours', date: '2026-10-26T00:00:00+02:00', status: 'active', amount: '480', patient_name: null },
    ] });
    await act(async () => { renderer.root.findByType('a').props.onClick({ preventDefault: vi.fn() }); await flush(); });
    const list = text(renderer.root.findByProps({ 'aria-label': 'Înregistrări T24' }));
    expect(list).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(list).toContain('25 oct. 2026, 10:00');
    expect(list).toContain('25 oct. 2026, 23:30');
    expect(list).toContain('Programare');
    expect(list).toContain('neprezentare');
    expect(list).toContain('Încasare');
    expect(list).toContain('Program de lucru');
    expect(list).toContain('activ');
    expect(list).not.toMatch(/no_show|payment|working_hours|patient_financial_entry|appointment\b/);
  });
});
