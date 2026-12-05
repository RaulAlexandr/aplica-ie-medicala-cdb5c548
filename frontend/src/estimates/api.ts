import { api } from '../api/client';

export type Period = { from: string; to: string; timezone: string };
export type Cohort = { service_id: string; code: string; service: string; n: number; estimate: number | null; unit: string; state: string; evaluation: { n: number; mae: number | null; baseline_mae: number | null }; cohort: string };
export type Durations = { period: Period; minimum_observations: number; baseline: string; cohorts: Cohort[] };
export type Estimate = { n: number; estimate: number | null; unit: string; state: string; definition: string; baseline: string; evaluation: { n: number; mae: number | null; baseline_mae: number | null }; period: Period };
export type MaterialEstimate = { period: Period; method: string; estimated_not_actual: boolean; actuals_note: string; appointments: Array<{ id: string; local_date: string; status: string; procedures: Array<{ procedure_name: string; recipe_version?: number | null; recipe_missing: boolean; lines: Array<{ item_id: string; item_name: string; unit: string; estimated_quantity: string; available: string; reserved: string; shortage: string }> }> }>; unknown: Record<string, { count: number }>; shortages: Array<{ item_id: string; item_name: string; unit: string; quantity: string }>; lots: Array<{ item_id: string; item_name: string; unit: string; lot_id: string; expires_on: string | null; on_hand: string }> };

export async function getDurations(from: string, to: string, filters: Record<string, string>) { return (await api.get<Durations>('/estimates/durations', { params: { from_date: from, to_date: to, ...filters } })).data; }
export async function getDelays(from: string, to: string, filters: Record<string, string>) { return (await api.get<Estimate>('/estimates/delays', { params: { from_date: from, to_date: to, ...filters } })).data; }
export async function getMaterialEstimate(from: string, horizon: number) { return (await api.get<MaterialEstimate>('/estimates/materials', { params: { from_date: from, horizon_days: horizon } })).data; }
