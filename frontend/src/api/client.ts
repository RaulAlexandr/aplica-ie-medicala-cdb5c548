import axios, { AxiosError, CanceledError, InternalAxiosRequestConfig } from 'axios';
import { medicalLabels, type Access } from '../access';

export type User = { id: string; clinic_id: string; full_name: string; email: string; role: string; access?: Access };
export type Doctor = { id: string; full_name: string; role: string };
export type Patient = { id: string; clinic_id: string; first_name: string; last_name: string; date_of_birth: string | null; sex: string | null; phone: string | null; email: string | null; address: string | null; emergency_contact: string | null; occupation: string | null; allergies: string | null; medications: string | null; chronic_diseases: string | null; pregnancy_status: string | null; smoking_status: string | null; previous_surgeries: string | null; relevant_medical_conditions: string | null; medical_alerts: string | null; has_medical_alerts?: boolean; notes: string | null; created_at: string; updated_at: string };
export type Room = { id: string; clinic_id: string; name: string; is_active: boolean; location_id?: string };
export type ClinicLocation = { id: string; clinic_id: string; name: string; address: string | null; phone: string | null; timezone: string | null; is_active: boolean };
export type LocationPreferences = { default_location_id: string | null; all_locations: boolean; location_ids: string[] };
export type Clinic = { id: string; name: string; timezone: string; created_at: string; updated_at: string };
export type Staff = { id: string; clinic_id: string; full_name: string; email: string; role: string; specialization: string | null; phone: string | null; is_active: boolean; deactivated_at: string | null; created_at: string; updated_at: string };
export type StaffHistoryEntry = { action: 'created_from_invitation' | 'deactivated' | 'reactivated' | string; occurred_at: string; actor_id: string; actor_name: string | null };
export type StaffDetail = Staff & { upcoming_appointment_count: number; history?: StaffHistoryEntry[] };
export type StaffAccess = Access & { staff_id: string; role: string; editable: boolean; locked: string[] };
export type Invitation = { id: string; email: string; full_name: string; role: string; expires_at: string; revoked_at: string | null; accepted_at: string | null; created_at: string; invitation_url: string | null };
export type Appointment = { id: string; clinic_id: string; patient_id: string; doctor_id: string; assistant_id: string | null; room_id: string; starts_at: string; ends_at: string; local_start: string; local_end: string; timezone: string; duration_minutes: number; appointment_type: string; status: string; notes: string | null; patient_name: string | null; doctor_name: string | null; assistant_name: string | null; room_name: string | null };
export type AuthResponse = { access_token: string; refresh_token: string; token_type: string };
export type ProcedureCatalog = { id: string; clinic_id: string; code: string; name: string; description: string | null; category: string | null; default_duration_minutes: number; base_price: string; currency: string; allowed_location?: 'any' | 'no_tooth' | 'tooth' | 'tooth_surface'; is_active: boolean; created_at: string; updated_at: string };
export type AppointmentFilters = { day?: string; week_start?: string; room_id?: string; location_id?: string; doctor_id?: string; assistant_id?: string; status?: string; patient_search?: string; appointment_type?: string };
export type WorkingHours = { id: string; day_of_week: number; start_time: string; end_time: string; is_active: boolean };
export type AffectedAppointment = { id: string; starts_at: string; ends_at: string; status: string; appointment_type: string };
export type WorkingHoursChange = { working_hours: WorkingHours[]; affected_appointments: AffectedAppointment[] };
export type Unavailability = { id: string; resource_type: string; resource_id: string; starts_at: string; ends_at: string; reason: string | null; created_at: string };
export type UnavailabilityChange = { unavailability: Unavailability; affected_appointments: AffectedAppointment[] };

type RequestConfig = InternalAxiosRequestConfig & { _retry?: boolean; _sessionGeneration?: number; _controller?: AbortController };
type SessionHandlers = { onSessionCleared?: () => void };

export const api = axios.create({ baseURL: import.meta.env.VITE_API_URL ?? 'http://localhost:8000/api' });
let sessionGeneration = 0;
let refreshing: Promise<string> | null = null;
let refreshGeneration: number | null = null;
let sessionHandlers: SessionHandlers = {};
const activeControllers = new Set<AbortController>();

export function configureSessionHandlers(handlers: SessionHandlers): void { sessionHandlers = handlers; }

const saveTokens = (data: AuthResponse): void => {
  localStorage.setItem('access_token', data.access_token);
  localStorage.setItem('refresh_token', data.refresh_token);
};

export function clearAuthenticatedSession(): void {
  sessionGeneration += 1;
  for (const controller of activeControllers) controller.abort();
  activeControllers.clear();
  refreshing = null;
  refreshGeneration = null;
  localStorage.removeItem('access_token');
  localStorage.removeItem('refresh_token');
  sessionHandlers.onSessionCleared?.();
  window.dispatchEvent(new CustomEvent('dentacare:session-cleared'));
}

api.interceptors.request.use((config) => {
  const controller = new AbortController();
  const requestConfig = config as RequestConfig;
  requestConfig._sessionGeneration = sessionGeneration;
  const existingSignal = config.signal;
  if (existingSignal) {
    const signal = existingSignal;
    if (signal.aborted) controller.abort();
    else if (signal.addEventListener) signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  activeControllers.add(controller);
  requestConfig._controller = controller;
  controller.signal.addEventListener('abort', () => activeControllers.delete(controller), { once: true });
  config.signal = controller.signal;
  const token = localStorage.getItem('access_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => {
    const requestConfig = response.config as RequestConfig;
    if (requestConfig._controller) activeControllers.delete(requestConfig._controller);
    if (requestConfig._sessionGeneration !== sessionGeneration) throw new CanceledError('Session ended');
    return response;
  },
  async (error: AxiosError) => {
    const original = error.config as RequestConfig | undefined;
    if (!original) throw error;
    if (original._controller) activeControllers.delete(original._controller);
    if (original._sessionGeneration !== sessionGeneration) throw new CanceledError('Session ended');
    if (error.response?.status === 401 && original._retry) {
      clearAuthenticatedSession();
      throw error;
    }
    const url = original.url ?? '';
    const isAuthEndpoint = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'].some((route) => url.includes(route));
    if (error.response?.status !== 401 || original._retry || isAuthEndpoint) throw error;

    const refreshToken = localStorage.getItem('refresh_token');
    if (!refreshToken) {
      clearAuthenticatedSession();
      throw error;
    }
    const requestGeneration = sessionGeneration;
    original._retry = true;
    if (!refreshing || refreshGeneration !== requestGeneration) {
      refreshGeneration = requestGeneration;
      const refreshRequest = axios.post<AuthResponse>(`${api.defaults.baseURL}/auth/refresh`, { refresh_token: refreshToken });
      refreshing = refreshRequest
        .then(({ data }) => {
          if (requestGeneration !== sessionGeneration) throw new CanceledError('Session ended');
          saveTokens(data);
          return data.access_token;
        })
        .catch((refreshError) => {
          if (requestGeneration === sessionGeneration) clearAuthenticatedSession();
          throw refreshError;
        })
        .finally(() => {
          if (refreshGeneration === requestGeneration) {
            refreshing = null;
            refreshGeneration = null;
          }
        });
    }
    const accessToken = await refreshing;
    if (requestGeneration !== sessionGeneration) throw new CanceledError('Session ended');
    original.headers.Authorization = `Bearer ${accessToken}`;
    return api(original);
  },
);

const GENERIC_INVALID = 'Datele introduse nu sunt valide.';
const VALUE_ERROR_PREFIX = 'Value error, ';
type ValidationItem = { type?: string; msg?: unknown; ctx?: Record<string, unknown> };

// "caractere" takes "de" after numbers of 20 and above (160 de caractere, 3 caractere).
const characters = (n: number) => `${n} ${n === 1 ? 'caracter' : n % 100 === 0 || n % 100 >= 20 ? 'de caractere' : 'caractere'}`;
const limit = (ctx: ValidationItem['ctx'], key: string): number | string | undefined => {
  const value = ctx?.[key];
  return typeof value === 'number' || typeof value === 'string' ? value : undefined;
};

// Pydantic 422 items: Romanian text written by the server (ValueError) is kept, English built-in texts are translated by `type`.
function validationMessage(item: ValidationItem): string {
  if (item.type === 'value_error' || (typeof item.msg === 'string' && item.msg.startsWith(VALUE_ERROR_PREFIX))) {
    const text = typeof item.msg === 'string' ? item.msg.replace(VALUE_ERROR_PREFIX, '') : '';
    return text || GENERIC_INVALID;
  }
  const max = limit(item.ctx, 'max_length'), min = limit(item.ctx, 'min_length');
  switch (item.type) {
    case 'string_too_long': return max === undefined ? 'Textul este prea lung.' : `Textul este prea lung (maximum ${characters(Number(max))}).`;
    case 'string_too_short':
      if (min === undefined) return 'Textul este prea scurt.';
      return Number(min) <= 1 ? 'Câmpul nu poate fi gol.' : `Textul este prea scurt (minimum ${characters(Number(min))}).`;
    case 'missing': return 'Câmpul este obligatoriu.';
    case 'greater_than': return limit(item.ctx, 'gt') === undefined ? 'Valoarea este prea mică.' : `Valoarea trebuie să fie mai mare decât ${limit(item.ctx, 'gt')}.`;
    case 'greater_than_equal': return limit(item.ctx, 'ge') === undefined ? 'Valoarea este prea mică.' : `Valoarea trebuie să fie cel puțin ${limit(item.ctx, 'ge')}.`;
    case 'less_than_equal': return limit(item.ctx, 'le') === undefined ? 'Valoarea este prea mare.' : `Valoarea trebuie să fie cel mult ${limit(item.ctx, 'le')}.`;
    case 'decimal_max_digits': return limit(item.ctx, 'max_digits') === undefined ? 'Numărul are prea multe cifre.' : `Numărul are prea multe cifre (maximum ${limit(item.ctx, 'max_digits')}).`;
    case 'decimal_max_places': return limit(item.ctx, 'decimal_places') === undefined ? 'Numărul are prea multe zecimale.' : `Numărul are prea multe zecimale (maximum ${limit(item.ctx, 'decimal_places')}).`;
    case 'uuid_parsing': return 'Identificatorul nu este valid.';
    default: return GENERIC_INVALID;
  }
}

const NO_SERVER_RESPONSE = 'Nu s-a putut contacta serverul. Verifică conexiunea și încearcă din nou.';

export function apiErrorMessage(error: unknown): string {
  if (error instanceof AxiosError) {
    const detail = error.response?.data?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return [...new Set(detail.map(validationMessage))].join(' ');
    if (!error.response && error.code !== AxiosError.ERR_CANCELED) return NO_SERVER_RESPONSE;
  }
  return error instanceof Error ? error.message : 'Serverul a returnat o eroare. Încearcă din nou.';
}

export async function login(email: string, password: string) { const { data } = await api.post<AuthResponse>('/auth/login', { email, password }); saveTokens(data); return data; }
export async function register(input: { clinic_name: string; full_name: string; email: string; password: string }) { const { data } = await api.post<AuthResponse>('/auth/register', input); saveTokens(data); return data; }
export async function logout(): Promise<void> {
  const refreshToken = localStorage.getItem('refresh_token');
  const accessToken = localStorage.getItem('access_token');
  clearAuthenticatedSession();
  if (!refreshToken) return;
  try {
    await axios.post(`${api.defaults.baseURL}/auth/logout`, { refresh_token: refreshToken }, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined });
  } catch {
    // Local session clearing is authoritative when the server session is already expired.
  }
}
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAccess(value: unknown): value is Access {
  return isObject(value) && [value.domains, value.medical].every(group =>
    isObject(group) && Object.values(group).every(flag => typeof flag === 'boolean'));
}

export async function me() {
  const { data } = await api.get<User>('/auth/me');
  if (data.access !== undefined && !isAccess(data.access)) throw new Error('Drepturile sesiunii nu sunt valide.');
  return data;
}
export type AccessLogEntry = { id: string; patient_id: string; actor_id: string; action: string; occurred_at: string };
export async function listAccessLog(filters: { patient_id?: string; actor_id?: string; start?: string; end?: string; offset?: number } = {}) {
  return (await api.get<{ items: AccessLogEntry[]; has_more: boolean; limit: number; offset: number }>('/security/access-log', { params: filters })).data;
}
export type ActiveSession = { session_id: string; created_at: string; last_used_at: string; current: boolean };
export async function listSessions() { return (await api.get<ActiveSession[]>('/security/sessions')).data; }
export async function closeSession(id: string) { await api.delete(`/security/sessions/${id}`); }
export async function closeOtherSessions() { await api.delete('/security/sessions/others'); }
export async function changePassword(current_password: string, new_password: string) { await api.post('/auth/change-password', { current_password, new_password }); }
export async function unlockStaffLogin(id: string) { await api.post(`/security/staff/${id}/unlock`); }
export async function exportPatientData(id: string) { return (await api.get<Blob>(`/security/patients/${id}/export`, { responseType: 'blob' })).data; }
export async function listDoctors() { return (await api.get<Doctor[]>('/staff/doctors')).data; }
export async function listPatients(search?: string, limit = 100, offset = 0) { return (await api.get<Patient[]>('/patients', { params: { ...(search ? { search } : {}), limit, offset } })).data; }
export async function countPatients() { return (await api.get<number>('/patients/count')).data; }
export async function getPatient(id: string) { return (await api.get<Patient>(`/patients/${id}`)).data; }
export async function createPatient(input: Partial<Patient> & Pick<Patient, 'first_name' | 'last_name'>) { return (await api.post<Patient>('/patients', input)).data; }
export async function updatePatient(id: string, input: Partial<Patient>) { return (await api.patch<Patient>(`/patients/${id}`, input)).data; }
export async function listRooms() { return (await api.get<Room[]>('/rooms')).data; }
export async function listRoomsAtLocation(location_id: string) { return (await api.get<Room[]>('/rooms', { params: { location_id } })).data; }
export async function getClinic() { return (await api.get<Clinic>('/clinic')).data; }
export async function updateClinic(input: Pick<Clinic, 'name' | 'timezone'>) { return (await api.patch<Clinic>('/clinic', input)).data; }
export async function createRoom(name: string, location_id?: string) { return (await api.post<Room>('/rooms', { name, ...(location_id ? { location_id } : {}) })).data; }
export async function updateRoom(id: string, input: { name?: string; is_active?: boolean; location_id?: string }) { return (await api.patch<{ room: Room; affected_appointments: Array<{ id: string; starts_at: string; status: string }> }>(`/rooms/${id}`, input)).data; }
export async function listLocations() { return (await api.get<ClinicLocation[]>('/locations')).data; }
export async function saveLocation(input: { name: string; address?: string; phone?: string; timezone?: string; is_active?: boolean }) { return (await api.post<ClinicLocation>('/locations', input)).data; }
export async function updateLocation(id: string, input: { name: string; address?: string; phone?: string; timezone?: string; is_active?: boolean }) { return (await api.patch<ClinicLocation>(`/locations/${id}`, input)).data; }
export async function getLocationPreferences() { return (await api.get<LocationPreferences>('/locations/preferences')).data; }
export async function saveLocationPreferences(input: Omit<LocationPreferences, 'default_location_id'> & { default_location_id: string }) { return (await api.put<LocationPreferences>('/locations/preferences', input)).data; }
export async function listStaff() { return (await api.get<Staff[]>('/staff')).data; }
export async function getStaff(id: string) { return (await api.get<StaffDetail>(`/staff/members/${id}`)).data; }

function parseStaffAccess(data: unknown, id: string): StaffAccess {
  const invalidMessage = 'Răspunsul privind accesul nu este valid.';
  if (!isObject(data)) throw new Error(invalidMessage);
  const { staff_id, role, editable, locked } = data;
  if (
    staff_id !== id || typeof role !== 'string' || typeof editable !== 'boolean' ||
    !Array.isArray(locked) || !locked.every(key => typeof key === 'string') ||
    !isAccess(data) || !Object.keys(medicalLabels).every(key => Object.prototype.hasOwnProperty.call(data.medical, key))
  ) {
    throw new Error(invalidMessage);
  }
  return { staff_id, role, editable, locked, domains: data.domains, medical: data.medical };
}

export async function getStaffAccess(id: string) {
  return parseStaffAccess((await api.get<unknown>(`/staff/members/${encodeURIComponent(id)}/access`)).data, id);
}

export async function updateStaffAccess(id: string, patch: Partial<Access>) {
  return parseStaffAccess((await api.put<unknown>(`/staff/members/${encodeURIComponent(id)}/access`, patch)).data, id);
}
export async function createInvitation(input: { email: string; full_name: string; role: string }) { return (await api.post<Invitation>('/staff/invitations', input)).data; }
export async function listInvitations() { return (await api.get<Invitation[]>('/staff/invitations')).data; }
export async function revokeInvitation(id: string) { return (await api.post<Invitation>(`/staff/invitations/${id}/revoke`)).data; }
export async function reissueInvitation(id: string) { return (await api.post<Invitation>(`/staff/invitations/${id}/reissue`)).data; }
export async function reactivateStaff(id: string) { return (await api.post<Staff>(`/staff/${id}/reactivate`)).data; }
export async function deactivateStaff(id: string) { return (await api.post<{ staff: Staff; affected_appointments: Array<{ id: string; starts_at: string; status: string }> }>(`/staff/${id}/deactivate`)).data; }
export async function acceptInvitation(token: string, password: string) { return (await api.post<Staff>('/staff/invitations/accept', { password }, { params: { token } })).data; }
export async function listAppointments(filters: AppointmentFilters = {}) { return (await api.get<Appointment[]>('/appointments', { params: Object.fromEntries(Object.entries(filters).filter(([, value]) => value)) })).data; }
export async function getAppointment(id: string) { return (await api.get<Appointment>(`/appointments/${id}`)).data; }
export async function createAppointment(input: Record<string, unknown>) { return (await api.post<Appointment>('/appointments', input)).data; }
export async function updateAppointment(id: string, input: Record<string, unknown>) { return (await api.patch<Appointment>(`/appointments/${id}`, input)).data; }
export async function updateAppointmentStatus(id: string, status: string) { return (await api.patch<Appointment>(`/appointments/${id}/status`, { status })).data; }
export async function rescheduleAppointment(id: string, input: Record<string, unknown>) { return (await api.post<Appointment>(`/appointments/${id}/reschedule`, input)).data; }
export async function listWorkingHours() { return (await api.get<WorkingHours[]>('/availability/working-hours')).data; }
export async function replaceWorkingHours(input: Array<Omit<WorkingHours, 'id'>>) { return (await api.put<WorkingHoursChange>('/availability/working-hours', input)).data; }
export async function listUnavailability() { return (await api.get<Unavailability[]>('/availability/unavailability')).data; }
export async function createUnavailability(input: { resource_type: string; resource_id: string; starts_at: string; ends_at: string; reason?: string }) { return (await api.post<UnavailabilityChange>('/availability/unavailability', input)).data; }
export async function deleteUnavailability(id: string) { await api.delete(`/availability/unavailability/${id}`); }
export async function listProcedures(search?: string, active?: boolean | null, limit = 50, offset = 0) { return (await api.get<ProcedureCatalog[]>('/procedures', { params: { ...(search ? { search } : {}), active, limit, offset } })).data; }
export async function countProcedures(search?: string, active?: boolean | null) { return (await api.get<number>('/procedures/count', { params: { ...(search ? { search } : {}), active } })).data; }
export async function getProcedure(id: string) { return (await api.get<ProcedureCatalog>(`/procedures/${id}`)).data; }
export async function createProcedure(input: Omit<ProcedureCatalog, 'id' | 'clinic_id' | 'created_at' | 'updated_at' | 'is_active' | 'base_price'> & { base_price: string }) { return (await api.post<ProcedureCatalog>('/procedures', input)).data; }
export async function updateProcedure(id: string, input: Partial<Omit<ProcedureCatalog, 'id' | 'clinic_id' | 'created_at' | 'updated_at'>>) { return (await api.patch<ProcedureCatalog>(`/procedures/${id}`, input)).data; }
export async function activateProcedure(id: string) { return (await api.post<ProcedureCatalog>(`/procedures/${id}/activate`)).data; }
export async function deactivateProcedure(id: string) { return (await api.post<ProcedureCatalog>(`/procedures/${id}/deactivate`)).data; }
