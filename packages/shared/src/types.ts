export type UserRole = 'superadmin' | 'admin' | 'employee';

export type TenantStatus = 'active' | 'suspended';

export type TimeoutAction = 'flag' | 'auto_close';

export type PunchType = 'in' | 'out';

export type PunchStatus = 'accepted' | 'pending' | 'rejected';

export type PunchSource = 'self' | 'admin';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  short_name?: string | null;
  status: TenantStatus;
  plan: string;
  timezone: string;
  address?: string | null;
  gst_number?: string | null;
  email?: string | null;
  logo_r2_key?: string | null;
  logo_url?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Superadmin {
  id: string;
  name: string;
  email: string;
  active: number;
  created_at: string;
}

export interface TenantAdmin {
  id: string;
  tenant_id: string;
  name: string;
  phone: string;
  must_change_pin: number;
  failed_pin_count: number;
  locked_until: string | null;
  active: number;
  created_at: string;
}

export type EmployeeGender = 'female' | 'male' | 'other';

export interface Employee {
  id: string;
  tenant_id: string;
  emp_code: string;
  name: string;
  phone: string;
  gender?: EmployeeGender | null;
  date_of_birth?: string | null;
  date_of_joining?: string | null;
  email?: string | null;
  emergency_contact?: string | null;
  profile_photo_url?: string | null;
  must_change_pin: number;
  failed_pin_count: number;
  locked_until: string | null;
  shift_id: string | null;
  face_consent_at: string | null;
  active: number;
  created_at: string;
  location_ids?: string[];
  face_count?: number;
  pending_face_count?: number;
  rereg_requested?: number;
  wfh_allowed?: number;
  gps_required?: number | null;
  photo_required?: number | null;
  avg_face_quality?: number | null;
}

export interface EmployeeFace {
  id: string;
  tenant_id: string;
  employee_id: string;
  descriptor: number[];
  photo_url?: string;
  photo_r2_key: string;
  status?: 'approved' | 'pending';
  quality_score?: number | null;
  created_at: string;
}

export interface Location {
  id: string;
  tenant_id: string;
  name: string;
  lat: number;
  lng: number;
  radius_m: number;
  static_ips?: string | null;
  active: number;
  created_at: string;
}

export interface Shift {
  id: string;
  tenant_id: string;
  name: string;
  start_time: string; // HH:mm in tenant local time
  end_time: string;   // HH:mm in tenant local time
  earliest_in_min: number;
  grace_late_min: number;
  punch_out_window_min: number;
  timeout_hours: number;
  timeout_action: TimeoutAction;
  created_at: string;
}

export interface TenantSettings {
  tenant_id: string;
  match_threshold: number;
  min_gps_accuracy_m: number;
  liveness_required: number;
  selfie_retention_days: number;
  one_punch_per_day: number;
  allow_self_face_reg: number;
  lookalike_margin: number;
  min_face_det_score: number;
  min_face_size_px: number;
  min_brightness: number;
  max_blur: number;
  audit_sample_pct: number;
  rereg_avg_dist_limit: number;
  rereg_pending_count_limit: number;
  rereg_spread_max: number;
  rereg_spread_min: number;
  weekly_off_days: string;
  emp_code_start: string;
  block_shared_device: number;
  require_device_approval: number;
  sa_gps_control: number;
  sa_photo_control: number;
  sa_wifi_ip_control: number;
  sa_leave_control: number;
  gps_required: number;
  photo_required: number;
  emp_gps_override: number;
  emp_photo_override: number;
  half_day_enabled: number;
  half_day_hours: number;
  full_day_hours: number;
  updated_at: string;
}

export interface DeviceRecord {
  id: string;
  tenant_id: string;
  employee_id: string;
  device_id: string;
  first_seen_at: string;
  last_seen_at: string;
  ua: string | null;
  platform: string | null;
  screen: string | null;
  tz: string | null;
  language: string | null;
  dpr: number | null;
}

export interface Punch {
  id: string;
  tenant_id: string;
  employee_id: string;
  employee_name?: string;
  emp_code?: string;
  type: PunchType;
  server_time: string;
  effective_time: string;
  status: PunchStatus;
  reason: string | null;
  source: PunchSource;
  location_id: string | null;
  location_name?: string | null;
  lat: number | null;
  lng: number | null;
  gps_accuracy_m: number | null;
  distance_m: number | null;
  match_score: number | null;
  liveness_passed: number | null;
  selfie_r2_key: string | null;
  selfie_url?: string | null;
  device_id: string | null;
  new_device: number;
  flags: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
  best_distance?: number | null;
  nearest_other_distance?: number | null;
  nearest_other_employee_id?: string | null;
  face_det_score?: number | null;
  face_size_px?: number | null;
  brightness?: number | null;
  blur_score?: number | null;
  liveness_ms?: number | null;
  phone_model?: string | null;
  platform?: string | null;
  review_outcome?: 'approved' | 'rejected' | null;
  audit_sampled?: number;
  audit_result?: 'genuine' | 'wrong_person' | null;
}

export interface FaceStatsDailyRow {
  tenant_id: string;
  day: string;
  punches: number;
  accepted: number;
  pending: number;
  rejected: number;
  pending_approved: number;
  pending_rejected: number;
  near_threshold: number;
  avg_best_distance: number | null;
  p50: number | null;
  p90: number | null;
  audit_sampled: number;
  audit_wrong_person: number;
  lookalike_flags: number;
}

export interface ScoreHistBucketRow {
  tenant_id: string;
  week: string;
  bucket: string;
  accepted_n: number;
  pending_approved_n: number;
  pending_rejected_n: number;
  audit_wrong_n: number;
}

export interface FaceBreakdownRow {
  tenant_id: string;
  week: string;
  dimension: 'hour' | 'location' | 'phone_model';
  key: string;
  punches: number;
  pending_rate: number;
  avg_best_distance: number | null;
}

export interface EmployeeFaceHealthRow {
  tenant_id: string;
  employee_id: string;
  employee_name?: string;
  emp_code?: string;
  avg_best_10: number | null;
  mismatch_10: number;
  trend_90d: number | null;
  reg_spread: number | null;
  reg_min_gap: number | null;
  confusable_with: string | null;
  confusable_with_name?: string | null;
  confusable_distance: number | null;
  rereg_flag: number;
  rereg_reason: string | null;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  tenant_id: string | null;
  actor_type: UserRole | 'system';
  actor_id: string;
  actor_name?: string | null;
  action: string;
  punch_id: string | null;
  employee_id: string | null;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  created_at: string;
}

export type GreetingEffect = 'both' | 'confetti' | 'balloons' | 'none';

export interface TenantGreeting {
  id: string;
  tenant_id: string | null;
  tenant_name?: string | null;
  title: string;
  message: string | null;
  show_date: string;
  end_date?: string | null;
  effect: GreetingEffect;
  active: number;
  created_by_role: 'admin' | 'superadmin';
  created_at: string;
}

export interface SessionUser {
  sub: string;
  role: UserRole;
  acting_as_superadmin?: boolean;
  tenant_id: string | null;
  tenant_slug: string | null;
  tenant_name: string | null;
  tenant_short_name?: string | null;
  tenant_address?: string | null;
  tenant_gst?: string | null;
  tenant_logo_url?: string | null;
  timezone: string;
  name: string;
  must_change_pin: boolean;
  can_switch_role?: boolean;
  date_of_birth?: string | null;
  date_of_joining?: string | null;
  email?: string | null;
  emergency_contact?: string | null;
  profile_photo_url?: string | null;
  is_birthday_today?: boolean;
  active_greetings?: Array<{
    id: string;
    title: string;
    message: string | null;
    effect: GreetingEffect;
    show_date: string;
    end_date?: string | null;
  }>;
}

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export const DEFAULT_SETTINGS: Omit<TenantSettings, 'tenant_id' | 'updated_at'> = {
  match_threshold: 0.5,
  min_gps_accuracy_m: 50,
  liveness_required: 1,
  selfie_retention_days: 90,
  one_punch_per_day: 1,
  allow_self_face_reg: 0,
  lookalike_margin: 0,
  min_face_det_score: 0.5,
  min_face_size_px: 80,
  min_brightness: 45,
  max_blur: 25,
  audit_sample_pct: 5,
  rereg_avg_dist_limit: 0.45,
  rereg_pending_count_limit: 3,
  rereg_spread_max: 0.4,
  rereg_spread_min: 0.1,
  weekly_off_days: '0',
  emp_code_start: 'EMP001',
  block_shared_device: 1,
  require_device_approval: 1,
  sa_gps_control: 0,
  sa_photo_control: 0,
  sa_wifi_ip_control: 0,
  sa_leave_control: 0,
  gps_required: 1,
  photo_required: 1,
  emp_gps_override: 0,
  emp_photo_override: 0,
  half_day_enabled: 0,
  half_day_hours: 4,
  full_day_hours: 8,
};

export type BuiltinLeaveType = 'el' | 'cl' | 'ml' | 'menstrual';

export type LeaveType = BuiltinLeaveType | (string & {});

export type CustomLeaveTypeColor =
  | 'blue'
  | 'amber'
  | 'emerald'
  | 'rose'
  | 'purple'
  | 'indigo'
  | 'teal'
  | 'cyan';

export type LeaveCreditMode = 'annual' | 'monthly';

export type LeaveRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export type LeaveHalfDaySession = 'first_half' | 'second_half';

export interface LeavePolicy {
  tenant_id: string;
  el_credit_mode: LeaveCreditMode;
  el_annual_quota: number;
  el_monthly_credit: number;
  el_label?: string;
  el_short?: string;
  cl_credit_mode: LeaveCreditMode;
  cl_annual_quota: number;
  cl_monthly_credit: number;
  cl_label?: string;
  cl_short?: string;
  ml_credit_mode: LeaveCreditMode;
  ml_annual_quota: number;
  ml_monthly_credit: number;
  ml_label?: string;
  ml_short?: string;
  menstrual_leave_enabled: number;
  menstrual_monthly_credit: number;
  menstrual_label?: string;
  menstrual_short?: string;
  mandatory_leave_limit: number;
  last_monthly_credit_ym: string | null;
  updated_at: string;
}

export const DEFAULT_LEAVE_POLICY: Omit<
  LeavePolicy,
  'tenant_id' | 'last_monthly_credit_ym' | 'updated_at'
> = {
  el_credit_mode: 'annual',
  el_annual_quota: 18,
  el_monthly_credit: 1.5,
  el_label: 'Earned Leave',
  el_short: 'EL',
  cl_credit_mode: 'annual',
  cl_annual_quota: 12,
  cl_monthly_credit: 1,
  cl_label: 'Casual Leave',
  cl_short: 'CL',
  ml_credit_mode: 'annual',
  ml_annual_quota: 7,
  ml_monthly_credit: 0.5,
  ml_label: 'Medical Leave',
  ml_short: 'ML',
  menstrual_leave_enabled: 0,
  menstrual_monthly_credit: 1,
  menstrual_label: 'Menstrual Leave (Women)',
  menstrual_short: 'MENS',
  mandatory_leave_limit: 10,
};

export interface CustomLeaveType {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  short_name: string;
  color: CustomLeaveTypeColor;
  credit_mode: LeaveCreditMode;
  annual_quota: number;
  monthly_credit: number;
  sort_order: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface MandatoryHoliday {
  id: string;
  tenant_id: string;
  year: number;
  holiday_date: string; // YYYY-MM-DD
  name: string;
  created_at: string;
}

export interface EmployeeLeaveBalanceRow {
  id: string;
  tenant_id: string;
  employee_id: string;
  year: number;
  el_allocated: number;
  cl_allocated: number;
  ml_allocated: number;
  menstrual_allocated: number;
  el_monthly_rate: number | null;
  cl_monthly_rate: number | null;
  ml_monthly_rate: number | null;
  menstrual_monthly_rate: number | null;
  el_archived_used?: number;
  cl_archived_used?: number;
  ml_archived_used?: number;
  menstrual_archived_used?: number;
  last_credited_ym: string | null;
  updated_at: string;
}

export interface LeaveTypeBalanceSummary {
  allocated: number;
  used: number;
  pending: number;
  remaining: number;
  available: number;
  monthly_rate: number | null;
}

export interface EmployeeLeaveBalanceSummary {
  employee_id: string;
  emp_code?: string;
  name?: string;
  gender?: EmployeeGender | null;
  year: number;
  el: LeaveTypeBalanceSummary;
  cl: LeaveTypeBalanceSummary;
  ml: LeaveTypeBalanceSummary;
  menstrual: LeaveTypeBalanceSummary;
  custom?: Record<string, LeaveTypeBalanceSummary>;
  last_credited_ym: string | null;
}

export interface LeaveRequest {
  id: string;
  tenant_id: string;
  employee_id: string;
  employee_name?: string;
  emp_code?: string;
  leave_type: LeaveType;
  from_date: string;
  to_date: string;
  year: number;
  days_count: number;
  calendar_days: number;
  is_half_day: number;
  half_day_session: LeaveHalfDaySession | null;
  excluded_days_note: string | null;
  apply_comment: string;
  status: LeaveRequestStatus;
  review_comment: string | null;
  reviewed_by: string | null;
  reviewed_by_name?: string | null;
  reviewed_at: string | null;
  can_admin_cancel?: boolean;
  shift_start_time?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApprovedLeaveAttendanceEntry {
  leave_request_id: string;
  employee_id: string;
  employee_name?: string;
  emp_code?: string;
  phone?: string;
  date_ymd: string; // YYYY-MM-DD in tenant timezone
  date: string; // DD-MM-YYYY
  sort_time_iso: string;
  leave_type: LeaveType;
  leave_short: string;
  leave_full: string;
  is_half_day: boolean;
  half_day_session: LeaveHalfDaySession | null;
  days_value: number; // 0.5 or 1
  apply_comment: string;
  review_comment: string | null;
  reviewed_at: string | null;
  reviewed_by_name?: string | null;
  can_admin_cancel?: boolean;
}

