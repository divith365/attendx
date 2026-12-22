'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Ban,
  Camera,
  CameraOff,
  Check,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Home,
  Hourglass,
  KeyRound,
  MapPin,
  MapPinOff,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Settings,
  Smartphone,
  Trash2,
  Upload,
  UserCheck,
  UserX,
} from 'lucide-react';
import {
  computeNextEmpCode,
  DEFAULT_EMP_CODE_START,
  DEFAULT_SETTINGS,
  formatDateTimeDDMMYYYY12Hr,
  formatDisplayDateTime,
  formatDobDisplay,
  isValidDateOfBirth,
  isValidEmail,
  isValidEmpCodeStart,
  MIN_REGISTRATION_QUALITY_SCORE,
  normalizeDateInput,
  normalizeTenDigitPhone,
  PHONE_FORMAT_ERROR,
  previewEmpCodeSequence,
  resolveEmployeePunchRequirements,
  sanitizeTenDigitPhoneInput,
  type DeviceRecord,
  type Employee,
  type Location,
  type Shift,
  type TenantSettings,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { CompactSearchInput, matchesSearchQuery } from '@/components/CompactSearchInput';
import {
  nextEmployeeSortDir,
  SortableEmployeeHeader,
  sortByEmployeeName,
  type EmployeeSortDir,
} from '@/components/SortableEmployeeHeader';
import { FaceGuideAvatar } from '@/components/FaceGuideAvatar';
import { PinInput } from '@/components/PinInput';
import { TRUSTWORK_BRAND } from '@/components/TrustWorkBrandBar';
import {
  BulkEmployeeImportModal,
  downloadEmployeeImportTemplate,
} from '@/components/admin/BulkEmployeeImportModal';
import { getQualityBadge, REGISTRATION_POSE_STEPS } from '@/lib/face-quality-ui';
import { autoFitSheetColumns } from '@/lib/excel';
import {
  addCompanyPdfHeader,
  addTrustWorkPdfFooter,
  loadTenantLogoForPdf,
  loadTrustWorkLogoDataUrl,
} from '@/lib/pdf-branding';
import {
  checkLiveRegistrationQuality,
  extractVerifiedRegistrationFace,
  getFaceApi,
  type FrameQualityReport,
} from '@/lib/face-api-client';

interface CapturedFace {
  blob: Blob;
  previewUrl: string;
  descriptor: number[];
  qualityScore: number;
}

interface ExistingFaceItem {
  id: string;
  photo_url: string;
  status: 'pending' | 'approved';
  quality_score: number | null;
  created_at: string;
}

type EmployeeOnboardingFilter =
  | 'all'
  | 'waiting_login'
  | 'pin_set'
  | 'pending_approval'
  | 'needs_faces'
  | 'wfh'
  | 'inactive';

function matchesOnboardingFilter(
  emp: Employee & { rereg_flag?: number },
  filter: EmployeeOnboardingFilter
): boolean {
  if (filter === 'waiting_login') return emp.active === 1 && emp.must_change_pin === 1;
  if (filter === 'pin_set') return emp.active === 1 && emp.must_change_pin === 0;
  if (filter === 'pending_approval') return emp.active === 1 && (emp.pending_face_count || 0) > 0;
  if (filter === 'needs_faces') {
    return (
      emp.active === 1 &&
      ((emp.face_count || 0) < 3 || emp.rereg_flag === 1 || emp.rereg_requested === 1)
    );
  }
  if (filter === 'wfh') return emp.active === 1 && emp.wfh_allowed === 1;
  if (filter === 'inactive') return emp.active === 0;
  return true;
}

const DEFAULT_TENANT_SETTINGS: TenantSettings = {
  tenant_id: '',
  ...DEFAULT_SETTINGS,
  updated_at: '',
};

type OverrideChoice = 'inherit' | '1' | '0';

function toOverrideChoice(v: number | null | undefined): OverrideChoice {
  if (v === 1) return '1';
  if (v === 0) return '0';
  return 'inherit';
}

function fromOverrideChoice(c: OverrideChoice): 0 | 1 | null {
  if (c === '1') return 1;
  if (c === '0') return 0;
  return null;
}

export function EmployeesTab({
  employees,
  shifts,
  locations,
  settings,
  timezone,
  empCodeStart = DEFAULT_EMP_CODE_START,
  tenantName = 'Organization',
  tenantAddress,
  tenantGst,
  tenantLogoUrl,
  onReload,
  onManualPunch,
}: {
  employees: Array<
    Employee & { shift_name?: string | null; rereg_flag?: number; rereg_reason?: string | null }
  >;
  shifts: Shift[];
  locations: Location[];
  settings?: TenantSettings;
  timezone: string;
  empCodeStart?: string;
  tenantName?: string;
  tenantAddress?: string | null;
  tenantGst?: string | null;
  tenantLogoUrl?: string | null;
  onReload: () => Promise<void>;
  onManualPunch?: (employeeId: string) => void;
}) {
  const activeSettings = settings ?? DEFAULT_TENANT_SETTINGS;
  const tenantCaps = resolveEmployeePunchRequirements(activeSettings, null);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [onboardingFilter, setOnboardingFilter] = useState<EmployeeOnboardingFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [employeeSort, setEmployeeSort] = useState<EmployeeSortDir>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkWorking, setBulkWorking] = useState(false);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);

  const activeEmpCodeStart = empCodeStart || DEFAULT_EMP_CODE_START;
  const nextAutoEmpCode = computeNextEmpCode(
    activeEmpCodeStart,
    employees.map((e) => e.emp_code)
  );
  const [empCodeEdited, setEmpCodeEdited] = useState(false);
  const [showStartCodeDesigner, setShowStartCodeDesigner] = useState(false);
  const [startCodeDraft, setStartCodeDraft] = useState(activeEmpCodeStart);
  const [savingStartCode, setSavingStartCode] = useState(false);

  const [form, setForm] = useState({
    emp_code: nextAutoEmpCode,
    name: '',
    phone: '',
    gender: '' as '' | 'female' | 'male' | 'other',
    date_of_birth: '',
    pin: '123456',
    shift_id: shifts[0]?.id || '',
    location_ids: [] as string[],
    wfh_allowed: 0 as 0 | 1,
  });

  useEffect(() => {
    setStartCodeDraft(activeEmpCodeStart);
  }, [activeEmpCodeStart]);

  useEffect(() => {
    if (!empCodeEdited) {
      setForm((prev) =>
        prev.emp_code === nextAutoEmpCode ? prev : { ...prev, emp_code: nextAutoEmpCode }
      );
    }
  }, [nextAutoEmpCode, empCodeEdited, showAdd]);

  // Edit employee modal
  const [editEmp, setEditEmp] = useState<Employee | null>(null);
  const [editForm, setEditForm] = useState({
    emp_code: '',
    name: '',
    phone: '',
    gender: '' as '' | 'female' | 'male' | 'other',
    date_of_birth: '',
    date_of_joining: '',
    email: '',
    emergency_contact: '',
    shift_id: '',
    location_ids: [] as string[],
    wfh_allowed: 0 as 0 | 1,
    active: 1,
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [hoveredPhoto, setHoveredPhoto] = useState<{
    url: string;
    name: string;
    x: number;
    y: number;
  } | null>(null);

  // Face capture modal
  const [faceEmp, setFaceEmp] = useState<Employee | null>(null);
  const [showFaceCamera, setShowFaceCamera] = useState(false);
  const [existingFaces, setExistingFaces] = useState<ExistingFaceItem[]>([]);
  const [loadingExistingFaces, setLoadingExistingFaces] = useState(false);
  const [reviewingFaces, setReviewingFaces] = useState(false);
  const [liveQuality, setLiveQuality] = useState<FrameQualityReport | null>(null);
  const [captureWarning, setCaptureWarning] = useState<string | null>(null);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [captured, setCaptured] = useState<CapturedFace[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [savingFaces, setSavingFaces] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Reset PIN modal
  const [resetPinEmp, setResetPinEmp] = useState<Employee | null>(null);
  const [resetPinValue, setResetPinValue] = useState('123456');
  const [resettingPin, setResettingPin] = useState(false);

  // Devices modal
  const [deviceEmp, setDeviceEmp] = useState<Employee | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);

  // Confirmation modal for single/bulk deactivate (Yes/Cancel) and permanent delete (type DELETE)
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'deactivate' | 'delete'; mode: 'single'; emp: Employee }
    | { kind: 'deactivate' | 'delete'; mode: 'bulk'; ids: string[] }
    | null
  >(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingTarget, setDeletingTarget] = useState(false);

  // Unified Settings Modal (single employee OR bulk selected employees)
  const [settingsModal, setSettingsModal] = useState<
    | { mode: 'single'; emp: Employee }
    | { mode: 'bulk'; ids: string[] }
    | null
  >(null);
  const [singleSettingsDraft, setSingleSettingsDraft] = useState<{
    shift_id: string;
    wfh_allowed: 0 | 1;
    gps_required: OverrideChoice;
    photo_required: OverrideChoice;
  }>({ shift_id: '', wfh_allowed: 0, gps_required: 'inherit', photo_required: 'inherit' });
  const [savingEmpSettings, setSavingEmpSettings] = useState(false);
  const [bulkSettingsDraft, setBulkSettingsDraft] = useState<{
    applyActive: boolean;
    active: 0 | 1;
    applyShift: boolean;
    shift_id: string;
    applyWfh: boolean;
    wfh_allowed: 0 | 1;
    applyGps: boolean;
    gps_required: OverrideChoice;
    applyPhoto: boolean;
    photo_required: OverrideChoice;
  }>({
    applyActive: false,
    active: 1,
    applyShift: false,
    shift_id: '',
    applyWfh: false,
    wfh_allowed: 1,
    applyGps: false,
    gps_required: 'inherit',
    applyPhoto: false,
    photo_required: 'inherit',
  });
  const [confirmingBulkSettings, setConfirmingBulkSettings] = useState(false);

  const handleSaveStartCode = async () => {
    const trimmed = startCodeDraft.trim();
    if (!isValidEmpCodeStart(trimmed)) {
      setError(
        'First employee code must be 1–24 characters and end with a number (e.g. EMP001 or ACME-101).'
      );
      return;
    }
    setError(null);
    setSavingStartCode(true);
    try {
      await apiRequest('/api/admin/settings/emp-code-start', {
        method: 'PATCH',
        body: JSON.stringify({ emp_code_start: trimmed }),
      });
      setEmpCodeEdited(false);
      setShowStartCodeDesigner(false);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update starting employee code');
    } finally {
      setSavingStartCode(false);
    }
  };

  const findPhoneConflict = (phone10: string, excludeId?: string) =>
    employees.find(
      (emp) => emp.id !== excludeId && (normalizeTenDigitPhone(emp.phone) || emp.phone) === phone10
    );

  const getPhoneFieldIssue = (rawPhone: string, excludeId?: string): string | null => {
    if (!rawPhone) return null;
    if (!/^[6-9]/.test(rawPhone)) {
      return PHONE_FORMAT_ERROR;
    }
    if (rawPhone.length < 10) {
      return null;
    }
    const norm = normalizeTenDigitPhone(rawPhone);
    if (!norm) return PHONE_FORMAT_ERROR;
    const conflict = findPhoneConflict(norm, excludeId);
    if (conflict) {
      return `Phone already registered to ${conflict.name} (${conflict.emp_code}).`;
    }
    return null;
  };

  const addPhoneIssue = getPhoneFieldIssue(form.phone);
  const editPhoneIssue = getPhoneFieldIssue(editForm.phone, editEmp?.id);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const validPhone = normalizeTenDigitPhone(form.phone);
    if (!validPhone) {
      setError(PHONE_FORMAT_ERROR);
      return;
    }
    const conflict = findPhoneConflict(validPhone);
    if (conflict) {
      setError(`Phone number already registered to ${conflict.name} (${conflict.emp_code}).`);
      return;
    }
    try {
      await apiRequest('/api/admin/employees', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          gender: form.gender || null,
          date_of_birth: form.date_of_birth || null,
          phone: validPhone,
          shift_id: form.shift_id || null,
        }),
      });
      setShowAdd(false);
      setShowStartCodeDesigner(false);
      setEmpCodeEdited(false);
      setForm({
        emp_code: '',
        name: '',
        phone: '',
        gender: '',
        date_of_birth: '',
        pin: '123456',
        shift_id: shifts[0]?.id || '',
        location_ids: [],
        wfh_allowed: 0,
      });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create employee');
    }
  };

  const toggleLocation = (locId: string) => {
    setForm((prev) => ({
      ...prev,
      location_ids: prev.location_ids.includes(locId)
        ? prev.location_ids.filter((id) => id !== locId)
        : [...prev.location_ids, locId],
    }));
  };

  const openEditModal = (emp: Employee) => {
    setError(null);
    setEditEmp(emp);
    setEditForm({
      emp_code: emp.emp_code,
      name: emp.name,
      phone: sanitizeTenDigitPhoneInput(emp.phone) || emp.phone,
      gender: emp.gender || '',
      date_of_birth: formatDobDisplay(emp.date_of_birth),
      date_of_joining: formatDobDisplay(emp.date_of_joining),
      email: emp.email || '',
      emergency_contact: emp.emergency_contact || '',
      shift_id: emp.shift_id || '',
      location_ids: emp.location_ids || [],
      wfh_allowed: emp.wfh_allowed === 1 ? 1 : 0,
      active: emp.active,
    });
  };

  const toggleEditLocation = (locId: string) => {
    setEditForm((prev) => ({
      ...prev,
      location_ids: prev.location_ids.includes(locId)
        ? prev.location_ids.filter((id) => id !== locId)
        : [...prev.location_ids, locId],
    }));
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editEmp) return;
    setError(null);
    const validPhone = normalizeTenDigitPhone(editForm.phone);
    if (!validPhone) {
      setError(PHONE_FORMAT_ERROR);
      return;
    }
    const trimmedDob = editForm.date_of_birth.trim();
    if (trimmedDob && !isValidDateOfBirth(trimmedDob)) {
      setError('Date of birth must be a valid DD-MM or DD-MM-YYYY date');
      return;
    }
    const trimmedDoj = editForm.date_of_joining.trim();
    if (trimmedDoj && !normalizeDateInput(trimmedDoj)) {
      setError('Date of joining must be a valid DD-MM-YYYY date');
      return;
    }
    const trimmedEmail = editForm.email.trim();
    if (trimmedEmail && !isValidEmail(trimmedEmail)) {
      setError('Please enter a valid email address (e.g. name@company.com)');
      return;
    }
    const trimmedEmergency = editForm.emergency_contact.trim();
    if (trimmedEmergency && !normalizeTenDigitPhone(trimmedEmergency)) {
      setError(PHONE_FORMAT_ERROR);
      return;
    }
    const conflict = findPhoneConflict(validPhone, editEmp.id);
    if (conflict) {
      setError(`Phone number already registered to ${conflict.name} (${conflict.emp_code}).`);
      return;
    }
    setSavingEdit(true);
    try {
      await apiRequest(`/api/admin/employees/${editEmp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          emp_code: editForm.emp_code,
          name: editForm.name,
          phone: validPhone,
          gender: editForm.gender || null,
          date_of_birth: trimmedDob || null,
          date_of_joining: editForm.date_of_joining.trim() || null,
          email: trimmedEmail || null,
          emergency_contact: trimmedEmergency || null,
          shift_id: editForm.shift_id || null,
          location_ids: editForm.location_ids,
          wfh_allowed: editForm.wfh_allowed,
          active: editForm.active,
        }),
      });
      setEditEmp(null);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update employee');
    } finally {
      setSavingEdit(false);
    }
  };

  const startRegistrationCamera = async (facing: 'environment' | 'user') => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    await getFaceApi();
    let stream: MediaStream;
    let activeFacing: 'environment' | 'user' = facing;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch {
      // Fallback to front/default camera on devices without a rear camera
      activeFacing = 'user';
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    }

    const trackFacing = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
    if (trackFacing === 'user' || trackFacing === 'environment') {
      activeFacing = trackFacing;
    }

    streamRef.current = stream;
    setCameraFacing(activeFacing);
    setLiveQuality(null);

    setTimeout(() => {
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }
    }, 100);
  };

  const openFaceModal = async (emp: Employee, reviewOnly = false) => {
    setError(null);
    setCaptureWarning(null);
    setLiveQuality(null);
    setFaceEmp(emp);
    setCaptured([]);
    setExistingFaces([]);
    setLoadingExistingFaces(true);

    const isTouchDevice =
      typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
    const initialFacing: 'environment' | 'user' = isTouchDevice ? 'environment' : 'user';
    setCameraFacing(initialFacing);

    const shouldStartCamera = !reviewOnly && (emp.pending_face_count || 0) === 0;
    setShowFaceCamera(shouldStartCamera);

    apiRequest<{ faces: ExistingFaceItem[] }>(
      `/api/admin/employees/${emp.id}`
    )
      .then((res) => setExistingFaces(res.faces || []))
      .catch(() => setExistingFaces([]))
      .finally(() => setLoadingExistingFaces(false));

    if (shouldStartCamera) {
      try {
        await startRegistrationCamera(initialFacing);
      } catch (err) {
        setCaptureWarning(
          err instanceof Error ? err.message : 'Unable to start camera/face models'
        );
      }
    }
  };

  const handleEnableFaceCamera = async () => {
    setShowFaceCamera(true);
    setCaptureWarning(null);
    try {
      await startRegistrationCamera(cameraFacing);
    } catch (err) {
      setCaptureWarning(
        err instanceof Error ? err.message : 'Unable to start camera/face models'
      );
    }
  };

  const handleSwitchCamera = async () => {
    const nextFacing: 'environment' | 'user' =
      cameraFacing === 'environment' ? 'user' : 'environment';
    setCaptureWarning(null);
    try {
      await startRegistrationCamera(nextFacing);
    } catch (err) {
      setCaptureWarning(
        err instanceof Error ? err.message : 'Unable to switch camera'
      );
    }
  };

  const allFacesCaptured = captured.length >= 5;

  useEffect(() => {
    if (!faceEmp || !showFaceCamera || allFacesCaptured) {
      if (allFacesCaptured || !showFaceCamera) setLiveQuality(null);
      return;
    }
    let active = true;
    const timer = window.setInterval(async () => {
      if (!active || !videoRef.current || videoRef.current.readyState < 2) return;
      try {
        const q = await checkLiveRegistrationQuality(videoRef.current);
        if (active) setLiveQuality(q);
      } catch {
        // Ignore transient frame errors while model loads
      }
    }, 650);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [faceEmp, showFaceCamera, allFacesCaptured]);

  const refreshModalFaces = async (employeeId: string) => {
    const res = await apiRequest<{ faces: ExistingFaceItem[] }>(
      `/api/admin/employees/${employeeId}`
    );
    setExistingFaces(res.faces || []);
  };

  const handleDeleteExistingFaces = async () => {
    if (!faceEmp) return;
    if (!window.confirm(`Delete all registered face photos for ${faceEmp.name}?`)) return;
    await apiRequest(`/api/admin/employees/${faceEmp.id}/faces`, { method: 'DELETE' });
    setExistingFaces([]);
    await onReload();
  };

  const handleApprovePendingFaces = async () => {
    if (!faceEmp) return;
    setReviewingFaces(true);
    setError(null);
    try {
      await apiRequest(`/api/admin/employees/${faceEmp.id}/faces/approve`, {
        method: 'POST',
      });
      setFaceEmp({ ...faceEmp, rereg_requested: 0 });
      await Promise.all([refreshModalFaces(faceEmp.id), onReload()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to approve face photos');
    } finally {
      setReviewingFaces(false);
    }
  };

  const handleRejectPendingFaces = async () => {
    if (!faceEmp) return;
    if (
      !window.confirm(
        `Reject pending self-registered photos for ${faceEmp.name}? They will need to submit fresh photos.`
      )
    ) {
      return;
    }
    setReviewingFaces(true);
    setError(null);
    try {
      await apiRequest(`/api/admin/employees/${faceEmp.id}/faces/reject`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await Promise.all([refreshModalFaces(faceEmp.id), onReload()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reject face photos');
    } finally {
      setReviewingFaces(false);
    }
  };

  const handleRequestRereg = async () => {
    if (!faceEmp) return;
    if (
      !window.confirm(
        `Ask ${faceEmp.name} to submit fresh face photos? Their existing approved photos will keep working for daily punching until new photos are approved.`
      )
    ) {
      return;
    }
    setReviewingFaces(true);
    setError(null);
    try {
      await apiRequest(`/api/admin/employees/${faceEmp.id}/request-rereg`, {
        method: 'POST',
      });
      setFaceEmp({ ...faceEmp, rereg_requested: 1 });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to request re-registration');
    } finally {
      setReviewingFaces(false);
    }
  };

  const closeFaceModal = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    captured.forEach((c) => URL.revokeObjectURL(c.previewUrl));
    setFaceEmp(null);
    setShowFaceCamera(false);
    setExistingFaces([]);
    setLiveQuality(null);
    setCaptureWarning(null);
    setCaptured([]);
  };

  const capturePhoto = async () => {
    if (!videoRef.current || captured.length >= 5 || !liveQuality?.ok) return;
    setError(null);
    setCaptureWarning(null);
    setCapturing(true);
    try {
      const video = videoRef.current;
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 480;
      const scale = vw > 800 ? 800 / vw : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vw * scale);
      canvas.height = Math.round(vh * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const { descriptor, quality } = await extractVerifiedRegistrationFace(
        canvas,
        captured.map((c) => c.descriptor)
      );
      if (quality.qualityScore < MIN_REGISTRATION_QUALITY_SCORE) {
        throw new Error(
          `Photo quality score ${quality.qualityScore}/100 is below ${MIN_REGISTRATION_QUALITY_SCORE}. Improve lighting, hold steady, and move slightly closer.`
        );
      }
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode photo'))),
          'image/jpeg',
          0.8
        )
      );
      const previewUrl = URL.createObjectURL(blob);
      setCaptured((prev) => [
        ...prev,
        { blob, previewUrl, descriptor, qualityScore: quality.qualityScore },
      ]);
    } catch (err) {
      setCaptureWarning(err instanceof Error ? err.message : 'Face quality check failed');
    } finally {
      setCapturing(false);
    }
  };

  const saveFaces = async () => {
    if (!faceEmp) return;
    if (captured.length !== 5) {
      setError('Capture 5 valid face photos before saving.');
      return;
    }
    setSavingFaces(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('consent', 'true');
      fd.append('descriptors', JSON.stringify(captured.map((c) => c.descriptor)));
      fd.append('quality_scores', JSON.stringify(captured.map((c) => c.qualityScore)));
      captured.forEach((c, idx) => fd.append('photos', c.blob, `face-${idx + 1}.jpg`));
      await apiRequest(`/api/admin/employees/${faceEmp.id}/faces`, {
        method: 'POST',
        body: fd,
      });
      closeFaceModal();
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save face data');
    } finally {
      setSavingFaces(false);
    }
  };

  const handleResetPin = (emp: Employee) => {
    setError(null);
    setResetPinValue('123456');
    setResetPinEmp(emp);
  };

  const submitResetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPinEmp) return;
    if (!/^\d{6}$/.test(resetPinValue)) {
      setError('Temporary PIN must be 6 digits');
      return;
    }
    setError(null);
    setResettingPin(true);
    try {
      await apiRequest(`/api/admin/employees/${resetPinEmp.id}/reset-pin`, {
        method: 'POST',
        body: JSON.stringify({ pin: resetPinValue }),
      });
      setResetPinEmp(null);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reset PIN');
    } finally {
      setResettingPin(false);
    }
  };

  const handleDeactivate = (emp: Employee) => {
    setError(null);
    setDeleteConfirmText('');
    setConfirmAction({ kind: 'deactivate', mode: 'single', emp });
  };

  const handlePermanentDelete = (emp: Employee) => {
    setError(null);
    setDeleteConfirmText('');
    setConfirmAction({ kind: 'delete', mode: 'single', emp });
  };

  const submitConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmAction) return;
    if (confirmAction.kind === 'delete' && deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      return;
    }
    setDeletingTarget(true);
    setError(null);
    try {
      if (confirmAction.kind === 'deactivate') {
        if (confirmAction.mode === 'single') {
          await apiRequest(`/api/admin/employees/${confirmAction.emp.id}`, {
            method: 'DELETE',
          });
          setSelectedIds((prev) => prev.filter((id) => id !== confirmAction.emp.id));
        } else {
          await apiRequest('/api/admin/employees/bulk-status', {
            method: 'POST',
            body: JSON.stringify({ employee_ids: confirmAction.ids, active: 0 }),
          });
          setSelectedIds([]);
        }
      } else {
        if (confirmAction.mode === 'single') {
          await apiRequest(`/api/admin/employees/${confirmAction.emp.id}/permanent`, {
            method: 'DELETE',
          });
          setSelectedIds((prev) => prev.filter((id) => id !== confirmAction.emp.id));
        } else {
          await apiRequest('/api/admin/employees/bulk-delete', {
            method: 'POST',
            body: JSON.stringify({ employee_ids: confirmAction.ids }),
          });
          setSelectedIds([]);
        }
      }
      setConfirmAction(null);
      setDeleteConfirmText('');
      await onReload();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : `Failed to ${confirmAction.kind === 'delete' ? 'delete' : 'deactivate'} employee(s)`
      );
    } finally {
      setDeletingTarget(false);
    }
  };

  const handleActivate = async (emp: Employee) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/employees/${emp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: 1 }),
      });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to activate employee');
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleEmployeeSort = () => setEmployeeSort((prev) => nextEmployeeSortDir(prev));
  const filteredEmployees = sortByEmployeeName(
    employees.filter(
      (e) =>
        matchesOnboardingFilter(e, onboardingFilter) &&
        matchesSearchQuery(searchQuery, [e.name, e.phone, e.emp_code, e.id])
    ),
    employeeSort,
    (e) => e.name
  );
  const onboardingCounts = {
    all: employees.length,
    waiting_login: employees.filter((e) => matchesOnboardingFilter(e, 'waiting_login')).length,
    pin_set: employees.filter((e) => matchesOnboardingFilter(e, 'pin_set')).length,
    pending_approval: employees.filter((e) => matchesOnboardingFilter(e, 'pending_approval')).length,
    needs_faces: employees.filter((e) => matchesOnboardingFilter(e, 'needs_faces')).length,
    wfh: employees.filter((e) => matchesOnboardingFilter(e, 'wfh')).length,
    inactive: employees.filter((e) => matchesOnboardingFilter(e, 'inactive')).length,
  };

  const allSelected =
    filteredEmployees.length > 0 &&
    filteredEmployees.every((e) => selectedIds.includes(e.id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredEmployees.map((e) => e.id));
    }
  };

  const openSingleSettings = (emp: Employee) => {
    setError(null);
    setSingleSettingsDraft({
      shift_id: emp.shift_id || '',
      wfh_allowed: emp.wfh_allowed === 1 ? 1 : 0,
      gps_required: toOverrideChoice(emp.gps_required),
      photo_required: toOverrideChoice(emp.photo_required),
    });
    setSettingsModal({ mode: 'single', emp });
  };

  const openBulkSettings = () => {
    if (selectedIds.length === 0) return;
    setError(null);
    setConfirmingBulkSettings(false);
    setBulkSettingsDraft({
      applyActive: false,
      active: 1,
      applyShift: false,
      shift_id: shifts[0]?.id || '',
      applyWfh: false,
      wfh_allowed: 1,
      applyGps: false,
      gps_required: 'inherit',
      applyPhoto: false,
      photo_required: 'inherit',
    });
    setSettingsModal({ mode: 'bulk', ids: [...selectedIds] });
  };

  const handleSaveSingleSettings = async () => {
    if (!settingsModal || settingsModal.mode !== 'single') return;
    const emp = settingsModal.emp;
    setError(null);
    setSavingEmpSettings(true);
    try {
      const payload: Record<string, unknown> = {
        shift_id: singleSettingsDraft.shift_id || null,
        wfh_allowed: singleSettingsDraft.wfh_allowed,
      };
      if (tenantCaps.canPerEmployeeGps) {
        payload.gps_required = fromOverrideChoice(singleSettingsDraft.gps_required);
      }
      if (tenantCaps.canPerEmployeePhoto) {
        payload.photo_required = fromOverrideChoice(singleSettingsDraft.photo_required);
      }
      await apiRequest(`/api/admin/employees/${emp.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setSettingsModal(null);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save employee settings');
    } finally {
      setSavingEmpSettings(false);
    }
  };

  const handleApplyBulkSettings = async () => {
    if (!settingsModal || settingsModal.mode !== 'bulk') return;
    const payload: Record<string, unknown> = {
      employee_ids: settingsModal.ids,
    };
    if (bulkSettingsDraft.applyActive) payload.active = bulkSettingsDraft.active;
    if (bulkSettingsDraft.applyShift) payload.shift_id = bulkSettingsDraft.shift_id || null;
    if (bulkSettingsDraft.applyWfh) payload.wfh_allowed = bulkSettingsDraft.wfh_allowed;
    if (bulkSettingsDraft.applyGps && tenantCaps.canPerEmployeeGps) {
      payload.gps_required = fromOverrideChoice(bulkSettingsDraft.gps_required);
    }
    if (bulkSettingsDraft.applyPhoto && tenantCaps.canPerEmployeePhoto) {
      payload.photo_required = fromOverrideChoice(bulkSettingsDraft.photo_required);
    }
    setBulkWorking(true);
    setError(null);
    try {
      await apiRequest('/api/admin/employees/bulk-settings', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setConfirmingBulkSettings(false);
      setSettingsModal(null);
      setSelectedIds([]);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Bulk settings update failed');
    } finally {
      setBulkWorking(false);
    }
  };

  const handleBulkDelete = () => {
    if (selectedIds.length === 0) return;
    setError(null);
    setDeleteConfirmText('');
    setConfirmAction({ kind: 'delete', mode: 'bulk', ids: [...selectedIds] });
  };

  const openDevices = async (emp: Employee) => {
    setDeviceEmp(emp);
    const res = await apiRequest<{ devices: DeviceRecord[] }>(
      `/api/admin/employees/${emp.id}/devices`
    );
    setDevices(res.devices);
  };

  const handleUnbindDevice = async (empId: string, deviceRowId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/employees/${empId}/devices/${deviceRowId}`, {
        method: 'DELETE',
      });
      setDevices((prev) => prev.filter((d) => d.id !== deviceRowId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to unbind device');
    }
  };

  const filterOptions: Array<{
    key: EmployeeOnboardingFilter;
    label: string;
    count: number;
  }> = [
    { key: 'all', label: 'All', count: onboardingCounts.all },
    { key: 'waiting_login', label: 'Waiting Login', count: onboardingCounts.waiting_login },
    { key: 'pin_set', label: 'Logged In (PIN Set)', count: onboardingCounts.pin_set },
    {
      key: 'pending_approval',
      label: 'Pending Approval',
      count: onboardingCounts.pending_approval,
    },
    { key: 'needs_faces', label: 'Needs Faces / Re-reg', count: onboardingCounts.needs_faces },
    { key: 'wfh', label: 'WFH Allowed', count: onboardingCounts.wfh },
    ...(onboardingCounts.inactive > 0
      ? [{ key: 'inactive' as const, label: 'Inactive', count: onboardingCounts.inactive }]
      : []),
  ];

  const activeFilterLabel =
    filterOptions.find((f) => f.key === onboardingFilter)?.label ?? 'All';

  const buildRosterExportRows = () =>
    filteredEmployees.map((emp) => {
      const assignedNames = (emp.location_ids || [])
        .map((id) => locations.find((l) => l.id === id)?.name)
        .filter(Boolean);
      const faceParts = [`${emp.face_count || 0} approved`];
      if ((emp.pending_face_count || 0) > 0) {
        faceParts.push(`${emp.pending_face_count} pending`);
      }
      if (emp.rereg_requested === 1 || emp.rereg_flag === 1) {
        faceParts.push('Re-reg requested');
      }
      return {
        empCode: emp.emp_code,
        name: emp.name,
        phone: emp.phone,
        shift: emp.shift_name || 'No shift',
        sites: assignedNames.length > 0 ? assignedNames.join(', ') : 'None',
        wfh: emp.wfh_allowed === 1 ? 'Allowed' : 'No',
        loginStatus: emp.must_change_pin === 1 ? 'Waiting Login' : 'PIN Set',
        faceStatus: faceParts.join(' · '),
        avgQuality:
          typeof emp.avg_face_quality === 'number' && (emp.face_count || 0) > 0
            ? `${Math.round(emp.avg_face_quality)}/100`
            : '—',
        accountStatus: emp.active === 1 ? 'Active' : 'Inactive',
      };
    });

  const handleExportExcel = async () => {
    setExporting('excel');
    try {
      const XLSX = await import('xlsx');
      const rows = buildRosterExportRows();
      const generatedAt = formatDateTimeDDMMYYYY12Hr(new Date().toISOString(), timezone);
      const companyInfo = [
        tenantAddress || null,
        tenantGst ? `GSTIN: ${tenantGst}` : null,
      ]
        .filter(Boolean)
        .join(' | ');

      const sheetData: Array<Array<string | number>> = [
        [tenantName],
        ...(companyInfo ? [[companyInfo]] : []),
        [`Employee Roster (${activeFilterLabel})`, `Total: ${rows.length}`, `Generated: ${generatedAt}`],
        [],
        [
          'Emp Code',
          'Name',
          'Phone',
          'Shift',
          'Assigned Sites',
          'WFH',
          'Login Status',
          'Face Status',
          'Avg Quality',
          'Account Status',
        ],
        ...rows.map((r) => [
          r.empCode,
          r.name,
          r.phone,
          r.shift,
          r.sites,
          r.wfh,
          r.loginStatus,
          r.faceStatus,
          r.avgQuality,
          r.accountStatus,
        ]),
        [],
        [
          `Powered by TrustWork (${TRUSTWORK_BRAND.website})`,
          TRUSTWORK_BRAND.email,
          TRUSTWORK_BRAND.phone,
          TRUSTWORK_BRAND.confidential,
        ],
      ];

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet(sheetData);
      autoFitSheetColumns(ws);
      XLSX.utils.book_append_sheet(wb, ws, 'Employees');
      XLSX.writeFile(wb, `employees-${onboardingFilter}.xlsx`);
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    setExporting('pdf');
    try {
      const { jsPDF } = await import('jspdf');
      const autoTableModule = await import('jspdf-autotable');
      const autoTable = autoTableModule.default;

      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const [logoDataUrl, tenantLogo] = await Promise.all([
        loadTrustWorkLogoDataUrl(),
        loadTenantLogoForPdf(tenantLogoUrl ? resolveFileUrl(tenantLogoUrl) : null),
      ]);
      const rows = buildRosterExportRows();
      const generatedAt = formatDateTimeDDMMYYYY12Hr(new Date().toISOString(), timezone);

      const startY = addCompanyPdfHeader(doc, {
        companyName: tenantName,
        reportTitle: `Employee Onboarding & Roster (${activeFilterLabel})`,
        metaLine: `Total: ${rows.length} | Timezone: ${timezone} | Generated: ${generatedAt}`,
        address: tenantAddress,
        gstNumber: tenantGst,
        tenantLogo,
      });

      autoTable(doc, {
        startY,
        margin: { top: 36, bottom: 52 },
        head: [[
          'Code',
          'Employee Name',
          'Phone',
          'Shift',
          'Assigned Sites',
          'WFH',
          'Login Status',
          'Face Status',
          'Avg Q',
          'Account',
        ]],
        body: rows.map((r) => [
          r.empCode,
          r.name,
          r.phone,
          r.shift,
          r.sites,
          r.wfh,
          r.loginStatus,
          r.faceStatus,
          r.avgQuality,
          r.accountStatus,
        ]),
        styles: { fontSize: 8 },
        headStyles: { fillColor: [37, 99, 235] },
      });

      addTrustWorkPdfFooter(doc, logoDataUrl, tenantName);
      doc.save(`employees-${onboardingFilter}.pdf`);
    } finally {
      setExporting(null);
    }
  };

  const renderFaceBadges = (
    emp: Employee & { shift_name?: string | null; rereg_flag?: number; rereg_reason?: string | null },
    unit: 'faces' | 'photos'
  ) => {
    const eff = resolveEmployeePunchRequirements(activeSettings, emp);
    return (
      <>
        {!eff.photoRequired && (
          <span
            title="Photo & face verification disabled for this employee"
            className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600"
          >
            <CameraOff className="h-3 w-3" /> Photo Off
          </span>
        )}
        <button
          type="button"
          onClick={() => openFaceModal(emp)}
          className={`rounded-full px-2.5 py-0.5 font-semibold ${
            (emp.face_count || 0) >= 3 || !eff.photoRequired
              ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
              : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
          }`}
        >
          {emp.face_count || 0} {unit}
        </button>
        {(emp.pending_face_count || 0) > 0 && (
          <button
            type="button"
            onClick={() => openFaceModal(emp, true)}
            className="rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-800 hover:bg-amber-200"
            title="Review submitted self-registered photos"
          >
            Pending Approval ({emp.pending_face_count})
          </button>
        )}
        {typeof emp.avg_face_quality === 'number' && (emp.face_count || 0) > 0 && (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              getQualityBadge(emp.avg_face_quality).className
            }`}
            title="Average approved face photo quality score"
          >
            Q: {Math.round(emp.avg_face_quality)}
          </span>
        )}
        {(emp.rereg_flag === 1 || emp.rereg_requested === 1) && (
          <button
            type="button"
            onClick={() => openFaceModal(emp)}
            title={
              emp.rereg_requested === 1
                ? 'Re-registration requested by admin'
                : emp.rereg_reason || 'Face health alert — please re-register photos'
            }
            className={`rounded-full px-2.5 py-0.5 font-semibold ${
              emp.rereg_requested === 1
                ? 'bg-purple-100 text-purple-800 hover:bg-purple-200'
                : 'bg-red-100 text-red-700 hover:bg-red-200'
            }`}
          >
            {emp.rereg_requested === 1 ? 'Re-reg Requested' : 'Re-register'}
          </button>
        )}
      </>
    );
  };

  const renderStatusIcons = (emp: Employee) => {
    const eff = resolveEmployeePunchRequirements(activeSettings, emp);
    return (
      <div className="inline-flex flex-wrap items-center gap-1">
        {emp.active === 1 ? (
          <span
            title="Active"
            aria-label="Active"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-50 text-emerald-700"
          >
            <Check className="h-3.5 w-3.5" />
          </span>
        ) : (
          <span
            title="Inactive"
            aria-label="Inactive"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-slate-500"
          >
            <Ban className="h-3.5 w-3.5" />
          </span>
        )}
        {emp.active === 1 && (
          <span
            title={
              emp.must_change_pin === 1
                ? 'Waiting Login (temporary PIN not changed yet)'
                : 'Logged In (PIN Set)'
            }
            aria-label={emp.must_change_pin === 1 ? 'Waiting Login' : 'PIN Set'}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-full ${
              emp.must_change_pin === 1
                ? 'bg-amber-50 text-amber-700'
                : 'bg-sky-50 text-sky-700'
            }`}
          >
            {emp.must_change_pin === 1 ? (
              <Hourglass className="h-3.5 w-3.5" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" />
            )}
          </span>
        )}
        {emp.wfh_allowed === 1 && (
          <span
            title="WFH Allowed"
            aria-label="WFH Allowed"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-indigo-50 text-indigo-700"
          >
            <Home className="h-3.5 w-3.5" />
          </span>
        )}
        {!eff.gpsRequired && (
          <span
            title="GPS Verification Disabled"
            aria-label="GPS Verification Disabled"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-amber-50 text-amber-700"
          >
            <MapPinOff className="h-3.5 w-3.5" />
          </span>
        )}
        {!eff.photoRequired && (
          <span
            title="Photo & Face Verification Disabled"
            aria-label="Photo & Face Verification Disabled"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-purple-50 text-purple-700"
          >
            <CameraOff className="h-3.5 w-3.5" />
          </span>
        )}
      </div>
    );
  };

  const renderActionButtons = (emp: Employee) => (
    <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
      <button
        type="button"
        onClick={() => openEditModal(emp)}
        aria-label="Edit employee and assigned sites"
        title="Edit employee & assigned sites"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100"
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
      {onManualPunch && (
        <button
          type="button"
          onClick={() => onManualPunch(emp.id)}
          aria-label="Record manual punch"
          title="Manual Punch"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100"
        >
          <Clock className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={() => openSingleSettings(emp)}
        aria-label="Employee settings (WFH, GPS, Photo, Faces, Devices, PIN, Status)"
        title="Settings (WFH, GPS, Photo, Faces, Devices, PIN, Status)"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
      >
        <Settings className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => handlePermanentDelete(emp)}
        aria-label="Permanently delete employee"
        title="Delete permanently"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-red-50 text-red-700 hover:bg-red-100"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none sm:gap-2">
            {filteredEmployees.length > 0 && (
              <label className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 sm:px-3">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                />
                <span className="sm:hidden">All ({filteredEmployees.length})</span>
                <span className="hidden sm:inline">Select All ({filteredEmployees.length})</span>
              </label>
            )}
            {employees.length > 0 && (
              <CompactSearchInput
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder="Name, phone, ID..."
                ariaLabel="Search employees by name, phone, or ID"
                className="min-w-0 flex-1 sm:w-44 sm:flex-none"
              />
            )}
            <button
              type="button"
              disabled={exporting !== null || filteredEmployees.length === 0}
              onClick={handleExportExcel}
              aria-label={`Export ${activeFilterLabel} employees to Excel`}
              className="flex shrink-0 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 sm:hidden"
              title={`Export ${activeFilterLabel} employees to Excel`}
            >
              <FileSpreadsheet className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={exporting !== null || filteredEmployees.length === 0}
              onClick={handleExportPdf}
              aria-label={`Export ${activeFilterLabel} employees to PDF`}
              className="flex shrink-0 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 sm:hidden"
              title={`Export ${activeFilterLabel} employees to PDF`}
            >
              <FileText className="h-4 w-4" />
            </button>
          </div>
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs">
              <span className="font-semibold text-blue-900">
                {selectedIds.length} selected
              </span>
              <button
                type="button"
                disabled={bulkWorking}
                onClick={openBulkSettings}
                aria-label="Bulk settings for selected employees"
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Settings className="h-3.5 w-3.5" /> Settings
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="px-1.5 font-medium text-slate-600 hover:text-slate-900"
              >
                Clear
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              downloadEmployeeImportTemplate({
                tenantName,
                empCodeStart: activeEmpCodeStart,
                shifts,
                locations,
              })
            }
            className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            title="Download Excel template for bulk employee upload"
          >
            <Download className="h-4 w-4 text-blue-600" />
            Template
          </button>
          <button
            type="button"
            onClick={() => setShowBulkImport(true)}
            className="flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
            title="Bulk import employees from Excel or CSV"
          >
            <Upload className="h-4 w-4" />
            Import
          </button>
          <button
            type="button"
            disabled={exporting !== null || filteredEmployees.length === 0}
            onClick={handleExportExcel}
            aria-label={`Export ${activeFilterLabel} employees to Excel`}
            className="hidden items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 sm:flex"
            title={`Export ${activeFilterLabel} employees to Excel`}
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>{exporting === 'excel' ? 'Exporting...' : 'Excel'}</span>
          </button>
          <button
            type="button"
            disabled={exporting !== null || filteredEmployees.length === 0}
            onClick={handleExportPdf}
            aria-label={`Export ${activeFilterLabel} employees to PDF`}
            className="hidden items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 sm:flex"
            title={`Export ${activeFilterLabel} employees to PDF`}
          >
            <FileText className="h-4 w-4" />
            <span>{exporting === 'pdf' ? 'Exporting...' : 'PDF'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowAdd((v) => {
                const nextOpen = !v;
                if (nextOpen) {
                  setEmpCodeEdited(false);
                  setForm((prev) => ({ ...prev, emp_code: nextAutoEmpCode }));
                } else {
                  setShowStartCodeDesigner(false);
                }
                return nextOpen;
              });
            }}
            aria-label="Register Employee"
            title="Register Employee"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white hover:bg-blue-700"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {employees.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {filterOptions.map((opt) => {
            const active = onboardingFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setOnboardingFilter(opt.key);
                  setSelectedIds([]);
                }}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {opt.label} ({opt.count})
              </button>
            );
          })}
        </div>
      )}

      {showAdd && (
        <form onSubmit={handleCreate} className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">New Employee</h3>
            <button
              type="button"
              onClick={() => setShowStartCodeDesigner((v) => !v)}
              className="text-xs font-semibold text-blue-600 hover:underline"
            >
              {showStartCodeDesigner
                ? 'Hide 1st Code Designer'
                : `1st Code: ${activeEmpCodeStart} (Design)`}
            </button>
          </div>

          {showStartCodeDesigner && (
            <div className="space-y-2 rounded-xl border border-blue-100 bg-blue-50/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold text-slate-700">
                  Design First Employee Code (auto-increments from here)
                </label>
                {isValidEmpCodeStart(startCodeDraft) ? (
                  <span className="text-[11px] text-slate-600">
                    Sequence:{' '}
                    <strong className="font-mono text-slate-900">
                      {previewEmpCodeSequence(startCodeDraft, 3).join(' → ')}
                    </strong>
                  </span>
                ) : (
                  <span className="text-[11px] text-amber-700">
                    Must end with a number (e.g. EMP001, ACME-101, 1001)
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  maxLength={24}
                  value={startCodeDraft}
                  onChange={(e) => setStartCodeDraft(e.target.value)}
                  placeholder="EMP001"
                  className="w-48 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={savingStartCode || !isValidEmpCodeStart(startCodeDraft)}
                  onClick={handleSaveStartCode}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingStartCode ? 'Saving...' : 'Apply'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStartCodeDraft(activeEmpCodeStart);
                    setShowStartCodeDesigner(false);
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-600">
                  Emp Code {empCodeEdited ? '(Edited)' : '(Auto)'}
                </label>
                {empCodeEdited && (
                  <button
                    type="button"
                    onClick={() => {
                      setEmpCodeEdited(false);
                      setForm((prev) => ({ ...prev, emp_code: nextAutoEmpCode }));
                    }}
                    className="text-[11px] font-semibold text-blue-600 hover:underline"
                  >
                    Use {nextAutoEmpCode}
                  </button>
                )}
              </div>
              <input
                required
                placeholder={`Emp Code (e.g. ${nextAutoEmpCode})`}
                value={form.emp_code}
                onChange={(e) => {
                  setEmpCodeEdited(true);
                  setForm({ ...form, emp_code: e.target.value });
                }}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                Full Name
              </label>
              <input
                required
                placeholder="Full Name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-600">
                  Phone Number (10 digits)
                </label>
                <span className="font-mono text-[10px] text-slate-400">
                  {form.phone.length}/10
                </span>
              </div>
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                pattern="[6-9]\d{9}"
                required
                placeholder="10-digit mobile (6–9...)"
                value={form.phone}
                onChange={(e) => {
                  setError(null);
                  setForm({ ...form, phone: sanitizeTenDigitPhoneInput(e.target.value) });
                }}
                className={`w-full rounded-xl border px-3 py-2 font-mono text-sm ${
                  addPhoneIssue ? 'border-red-300 bg-red-50/40' : 'border-slate-200'
                }`}
              />
              {addPhoneIssue && (
                <p className="mt-1 text-[11px] font-medium text-red-600">{addPhoneIssue}</p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                Temp PIN (6 digits)
              </label>
              <PinInput
                required
                placeholder="Temp PIN (6 digits)"
                value={form.pin}
                onChange={(pin) => setForm({ ...form, pin })}
                inputClassName="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                ariaLabel="Temporary Employee PIN"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Shift</label>
              <select
                value={form.shift_id}
                onChange={(e) => setForm({ ...form, shift_id: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="">No Shift Restriction</option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.start_time}–{s.end_time})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-600">
                  Allowed Geofence Locations
                </label>
                {locations.filter((l) => l.active === 1).length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        location_ids: locations.filter((l) => l.active === 1).map((l) => l.id),
                      }))
                    }
                    className="text-[11px] font-semibold text-blue-600 hover:underline"
                  >
                    Select All
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {locations
                  .filter((l) => l.active === 1)
                  .map((loc) => (
                    <label
                      key={loc.id}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={form.location_ids.includes(loc.id)}
                        onChange={() => toggleLocation(loc.id)}
                      />
                      {loc.name}
                    </label>
                  ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                If none selected, all active locations are assigned automatically.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-700">
              Gender (optional — Menstrual Leave)
              <select
                value={form.gender}
                onChange={(e) =>
                  setForm({
                    ...form,
                    gender: e.target.value as '' | 'female' | 'male' | 'other',
                  })
                }
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="">Not specified</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
              </select>
            </label>

            <label className="block text-xs font-medium text-slate-700">
              Date of Birth (optional — Birthday greeting)
              <input
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={form.date_of_birth}
                onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={form.wfh_allowed === 1}
              onChange={(e) => setForm({ ...form, wfh_allowed: e.target.checked ? 1 : 0 })}
            />
            <Home className="h-3.5 w-3.5 text-indigo-600" />
            <span>
              Allow Work From Home (WFH) — allow punching outside office geofence
            </span>
          </label>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white"
            >
              Save Employee
            </button>
          </div>
        </form>
      )}

      {/* Mobile card list (all action buttons immediately visible without horizontal scrolling) */}
      <div className="space-y-3 md:hidden">
        {filteredEmployees.map((emp) => {
          const assignedNames = (emp.location_ids || [])
            .map((id) => locations.find((l) => l.id === id)?.name)
            .filter(Boolean);
          const isChecked = selectedIds.includes(emp.id);
          return (
            <div key={emp.id} className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <label className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleSelect(emp.id)}
                    className="mt-1"
                  />
                  <div className="flex items-center gap-2.5">
                    {emp.profile_photo_url ? (
                      <img
                        src={resolveFileUrl(emp.profile_photo_url)}
                        alt={emp.name}
                        onMouseEnter={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setHoveredPhoto({
                            url: resolveFileUrl(emp.profile_photo_url!),
                            name: emp.name,
                            x: rect.right + 10,
                            y: rect.top,
                          });
                        }}
                        onMouseLeave={() => setHoveredPhoto(null)}
                        className="h-8 w-8 shrink-0 cursor-zoom-in rounded-full border border-slate-200 object-cover"
                      />
                    ) : (
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[11px] font-bold text-slate-700">
                        {emp.name.trim().slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <p className="font-bold text-slate-900">
                        {emp.name}{' '}
                        <span className="font-mono text-xs font-normal text-slate-500">
                          ({emp.emp_code})
                        </span>
                      </p>
                      <p className="text-xs text-slate-500">
                        {emp.phone} &middot; {emp.shift_name || 'No shift'}
                      </p>
                    </div>
                  </div>
                </label>
                {renderStatusIcons(emp)}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {assignedNames.length > 0 ? (
                  <span className="rounded-full bg-blue-50 px-2.5 py-0.5 font-medium text-blue-700">
                    Sites: {assignedNames.join(', ')}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => openEditModal(emp)}
                    className="rounded-full bg-amber-50 px-2.5 py-0.5 font-semibold text-amber-700"
                  >
                    Sites: None assigned (Tap to Assign)
                  </button>
                )}
                {renderFaceBadges(emp, 'faces')}
              </div>

              <div className="flex justify-start pt-1 text-xs">
                {renderActionButtons(emp)}
              </div>
            </div>
          );
        })}
        {filteredEmployees.length === 0 && (
          <div className="rounded-2xl bg-white p-6 text-center text-xs text-slate-500">
            {employees.length === 0
              ? 'No employees registered yet.'
              : 'No employees match this filter.'}
          </div>
        )}
      </div>

      {/* Desktop table */}
      <div className="hidden overflow-hidden rounded-2xl bg-white shadow-sm md:block">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-slate-50 uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">
                  <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
                </th>
                <SortableEmployeeHeader
                  sortDir={employeeSort}
                  onToggle={toggleEmployeeSort}
                  className="px-4 py-3"
                />
                <th className="px-4 py-3">Phone</th>
                <th className="px-4 py-3">Shift</th>
                <th className="px-4 py-3">Assigned Sites</th>
                <th className="px-4 py-3">Face Photos</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredEmployees.map((emp) => {
                const assignedNames = (emp.location_ids || [])
                  .map((id) => locations.find((l) => l.id === id)?.name)
                  .filter(Boolean);
                const isChecked = selectedIds.includes(emp.id);
                return (
                <tr key={emp.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelect(emp.id)}
                    />
                  </td>
                  <td className="px-4 py-3 font-semibold text-slate-900">
                    <div className="flex items-center gap-2.5">
                      {emp.profile_photo_url ? (
                        <img
                          src={resolveFileUrl(emp.profile_photo_url)}
                          alt={emp.name}
                          onMouseEnter={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setHoveredPhoto({
                              url: resolveFileUrl(emp.profile_photo_url!),
                              name: emp.name,
                              x: rect.right + 10,
                              y: rect.top,
                            });
                          }}
                          onMouseLeave={() => setHoveredPhoto(null)}
                          className="h-8 w-8 shrink-0 cursor-zoom-in rounded-full border border-slate-200 object-cover"
                        />
                      ) : (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[11px] font-bold text-slate-700">
                          {emp.name.trim().slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div>
                        {emp.name}
                        <div className="font-mono text-[11px] font-normal text-slate-500">
                          {emp.emp_code}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">{emp.phone}</td>
                  <td className="px-4 py-3">{emp.shift_name || '—'}</td>
                  <td className="px-4 py-3">
                    {assignedNames.length > 0 ? (
                      <span className="rounded-full bg-blue-50 px-2 py-0.5 font-medium text-blue-700">
                        {assignedNames.join(', ')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openEditModal(emp)}
                        className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-700 hover:bg-amber-100"
                      >
                        None assigned (Assign)
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {renderFaceBadges(emp, 'photos')}
                    </div>
                  </td>
                  <td className="px-4 py-3">{renderStatusIcons(emp)}</td>
                  <td className="px-4 py-3 text-right">{renderActionButtons(emp)}</td>
                </tr>
                );
              })}
              {filteredEmployees.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    {employees.length === 0
                      ? 'No employees registered yet.'
                      : 'No employees match this filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleUpdate}
            className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                {editEmp.profile_photo_url && (
                  <img
                    src={resolveFileUrl(editEmp.profile_photo_url)}
                    alt={editEmp.name}
                    className="h-10 w-10 rounded-full border border-slate-200 object-cover"
                  />
                )}
                <h3 className="text-base font-bold text-slate-900">
                  Edit Employee &middot; {editEmp.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditEmp(null)}
                className="text-xs font-semibold text-slate-500"
              >
                Close
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Emp Code</label>
                <input
                  required
                  value={editForm.emp_code}
                  onChange={(e) => setEditForm({ ...editForm, emp_code: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Name</label>
                <input
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-600">Phone (10 digits)</label>
                  <span className="font-mono text-[10px] text-slate-400">
                    {editForm.phone.length}/10
                  </span>
                </div>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  pattern="[6-9]\d{9}"
                  required
                  placeholder="10-digit mobile (6–9...)"
                  value={editForm.phone}
                  onChange={(e) => {
                    setError(null);
                    setEditForm({ ...editForm, phone: sanitizeTenDigitPhoneInput(e.target.value) });
                  }}
                  className={`w-full rounded-xl border px-3 py-2 font-mono text-sm ${
                    editPhoneIssue ? 'border-red-300 bg-red-50/40' : 'border-slate-200'
                  }`}
                />
                {editPhoneIssue && (
                  <p className="mt-1 text-[11px] font-medium text-red-600">{editPhoneIssue}</p>
                )}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Shift</label>
              <select
                value={editForm.shift_id}
                onChange={(e) => setEditForm({ ...editForm, shift_id: e.target.value })}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="">No Shift Restriction</option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.start_time}–{s.end_time})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Allowed Geofence Locations
              </label>
              <div className="flex flex-wrap gap-2">
                {locations
                  .filter((l) => l.active === 1)
                  .map((loc) => (
                    <label
                      key={loc.id}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={editForm.location_ids.includes(loc.id)}
                        onChange={() => toggleEditLocation(loc.id)}
                      />
                      {loc.name} ({loc.radius_m}m)
                    </label>
                  ))}
                {locations.filter((l) => l.active === 1).length === 0 && (
                  <p className="text-xs text-amber-700">
                    No active locations yet. Add one in the Locations tab first.
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-700">
                Gender (optional — Menstrual Leave)
                <select
                  value={editForm.gender}
                  onChange={(e) =>
                    setEditForm({
                      ...editForm,
                      gender: e.target.value as '' | 'female' | 'male' | 'other',
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="">Not specified</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                </select>
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Date of Birth (DD-MM or DD-MM-YYYY)
                <input
                  type="text"
                  inputMode="numeric"
                  value={editForm.date_of_birth}
                  onChange={(e) => setEditForm({ ...editForm, date_of_birth: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Date of Joining (DD-MM-YYYY)
                <input
                  type="text"
                  inputMode="numeric"
                  value={editForm.date_of_joining}
                  onChange={(e) => setEditForm({ ...editForm, date_of_joining: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700">
                Email ID (optional)
                <input
                  type="email"
                  value={editForm.email}
                  onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>

              <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
                Emergency Contact (10-digit mobile, optional)
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={editForm.emergency_contact}
                  onChange={(e) =>
                    setEditForm({
                      ...editForm,
                      emergency_contact: sanitizeTenDigitPhoneInput(e.target.value),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </label>
            </div>

            <label className="flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={editForm.wfh_allowed === 1}
                onChange={(e) =>
                  setEditForm({ ...editForm, wfh_allowed: e.target.checked ? 1 : 0 })
                }
              />
              <Home className="h-3.5 w-3.5 text-indigo-600" />
              <span>
                Allow Work From Home (WFH) — allow punching outside office geofence
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditEmp(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {faceEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold">
                  Face Photos &middot; {faceEmp.name}
                </h3>
                <p className="text-xs text-slate-500">
                  View registered photos or capture 5 new photos (front, left, right, up, down).
                </p>
              </div>
              <button onClick={closeFaceModal} className="text-xs font-semibold text-slate-500">
                Close
              </button>
            </div>

            {(() => {
              const pendingFaces = existingFaces.filter((f) => f.status === 'pending');
              const approvedFaces = existingFaces.filter((f) => f.status !== 'pending');
              return (
                <div className="space-y-3">
                  {pendingFaces.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-bold text-amber-900">
                            Pending Self-Registration ({pendingFaces.length})
                          </span>
                          <p className="text-[11px] text-amber-800">
                            Review photo clarity and quality scores ({MIN_REGISTRATION_QUALITY_SCORE}–100 Good) before approving.
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={reviewingFaces}
                            onClick={handleApprovePendingFaces}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {reviewingFaces ? 'Working...' : 'Approve Photos'}
                          </button>
                          <button
                            type="button"
                            disabled={reviewingFaces}
                            onClick={handleRejectPendingFaces}
                            className="rounded-lg bg-red-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-5 gap-2">
                        {pendingFaces.map((f, idx) => {
                          const badge = getQualityBadge(f.quality_score);
                          return (
                            <div key={f.id} className="space-y-1">
                              <a
                                href={resolveFileUrl(f.photo_url)}
                                target="_blank"
                                rel="noreferrer"
                                title="Open full size"
                              >
                                <img
                                  src={resolveFileUrl(f.photo_url)}
                                  alt={`Pending ${idx + 1}`}
                                  className="h-16 w-full rounded-lg object-cover ring-2 ring-amber-400"
                                />
                              </a>
                              <div
                                className={`truncate rounded px-1 py-0.5 text-center text-[10px] font-semibold ${badge.className}`}
                              >
                                {badge.label}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        Approved Photos ({approvedFaces.length})
                      </span>
                      {approvedFaces.length > 0 && (
                        <div className="flex items-center gap-2.5">
                          {faceEmp.rereg_requested === 1 ? (
                            <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-800">
                              Re-reg Requested
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={reviewingFaces}
                              onClick={handleRequestRereg}
                              title="Ask employee to capture new photos; existing photos stay active until approved"
                              className="text-[11px] font-semibold text-purple-700 hover:underline disabled:opacity-50"
                            >
                              Request Re-reg
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handleDeleteExistingFaces}
                            className="text-[11px] font-semibold text-red-600 hover:underline"
                          >
                            Delete All
                          </button>
                        </div>
                      )}
                    </div>
                    {loadingExistingFaces ? (
                      <p className="text-xs text-slate-400">Loading registered photos...</p>
                    ) : approvedFaces.length > 0 ? (
                      <div className="grid grid-cols-5 gap-2">
                        {approvedFaces.map((f, idx) => {
                          const badge = getQualityBadge(f.quality_score);
                          return (
                            <div key={f.id} className="space-y-1">
                              <a
                                href={resolveFileUrl(f.photo_url)}
                                target="_blank"
                                rel="noreferrer"
                                title="Open full size"
                              >
                                <img
                                  src={resolveFileUrl(f.photo_url)}
                                  alt={`Registered ${idx + 1}`}
                                  className="h-16 w-full rounded-lg object-cover ring-1 ring-slate-200"
                                />
                              </a>
                              {f.quality_score !== null && f.quality_score !== undefined && (
                                <div
                                  className={`truncate rounded px-1 py-0.5 text-center text-[10px] font-semibold ${badge.className}`}
                                >
                                  {badge.label}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">No approved face photos yet.</p>
                    )}
                  </div>
                </div>
              );
            })()}

            {showFaceCamera ? (
              <>
                <div className="relative overflow-hidden rounded-xl bg-black">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className={`aspect-[4/3] w-full object-cover ${
                      cameraFacing === 'user' ? 'scale-x-[-1]' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={handleSwitchCamera}
                    className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-lg bg-black/70 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-black/85"
                    title="Switch between Back and Front camera"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {cameraFacing === 'environment' ? 'Back Cam' : 'Front Cam'}
                  </button>
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div
                      className={`h-44 w-36 rounded-full border-2 border-dashed ${
                        allFacesCaptured || liveQuality?.ok
                          ? 'border-emerald-400'
                          : 'border-amber-400/90'
                      }`}
                    />
                  </div>
                  {!allFacesCaptured && (
                    <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-center gap-2.5 rounded-lg bg-black/70 px-3 py-1.5 text-[11px] font-semibold text-white">
                      <FaceGuideAvatar
                        pose={REGISTRATION_POSE_STEPS[captured.length].pose}
                        size={34}
                      />
                      <span>{REGISTRATION_POSE_STEPS[captured.length].label}</span>
                    </div>
                  )}
                </div>

                {allFacesCaptured ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
                    All 5 photos captured! Review thumbnails below and save, or delete any photo to retake.
                  </div>
                ) : liveQuality ? (
                  <div
                    className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                      liveQuality.ok
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-amber-200 bg-amber-50 text-amber-800'
                    }`}
                  >
                    <span className="mr-2 font-bold">
                      Quality: {liveQuality.qualityScore}/100
                    </span>
                    {liveQuality.ok
                      ? `Good lighting & pose (min ${MIN_REGISTRATION_QUALITY_SCORE}) — ready to capture.`
                      : `Alert: ${liveQuality.issues.join(' ')}`}
                  </div>
                ) : null}

                {captureWarning && (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                    Capture rejected: {captureWarning}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-600">
                    Captured: {captured.length} / 5
                  </span>
                  <button
                    type="button"
                    disabled={capturing || allFacesCaptured || !liveQuality?.ok}
                    onClick={capturePhoto}
                    title={
                      !allFacesCaptured && !liveQuality?.ok
                        ? `Quality score must be at least ${MIN_REGISTRATION_QUALITY_SCORE}/100 to capture`
                        : undefined
                    }
                    className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Camera className="h-4 w-4" />
                    {allFacesCaptured
                      ? '5 / 5 Captured'
                      : capturing
                        ? 'Checking Face...'
                        : !liveQuality
                          ? 'Checking Camera...'
                          : !liveQuality.ok
                            ? 'Low Quality'
                            : 'Capture Photo'}
                  </button>
                </div>

                {captured.length > 0 && (
                  <div className="grid grid-cols-5 gap-2">
                    {captured.map((c, idx) => {
                      const badge = getQualityBadge(c.qualityScore);
                      return (
                        <div key={idx} className="relative space-y-1">
                          <img
                            src={c.previewUrl}
                            alt={`Capture ${idx + 1}`}
                            className="h-16 w-full rounded-lg object-cover"
                          />
                          <div
                            className={`truncate rounded px-1 py-0.5 text-center text-[10px] font-semibold ${badge.className}`}
                          >
                            {badge.label}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              URL.revokeObjectURL(c.previewUrl);
                              setCaptured((prev) => prev.filter((_, i) => i !== idx));
                            }}
                            className="absolute -right-1 -top-1 rounded-full bg-red-600 p-0.5 text-white"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                  Face photos and biometric data are kept <strong>strictly confidential</strong> and used
                  only for attendance verification. Clicking <strong>Save Registered Faces</strong>{' '}
                  confirms employee consent.
                </p>

                <button
                  type="button"
                  disabled={savingFaces || !allFacesCaptured}
                  onClick={saveFaces}
                  className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {savingFaces
                    ? 'Uploading...'
                    : !allFacesCaptured
                      ? `Capture ${5 - captured.length} More Photo${5 - captured.length === 1 ? '' : 's'} to Save`
                      : 'Save Registered Faces'}
                </button>
              </>
            ) : (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={handleEnableFaceCamera}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Camera className="h-3.5 w-3.5" /> Or Capture Manually with Camera
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {deviceEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg space-y-3 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Devices &middot; {deviceEmp.name}</h3>
              <button
                onClick={() => setDeviceEmp(null)}
                className="text-xs font-semibold text-slate-500"
              >
                Close
              </button>
            </div>
            <div className="rounded-xl bg-blue-50 p-3 text-xs text-blue-900">
              <strong>Note on Device IDs:</strong> Clearing browser data, uninstalling the PWA,
              or switching phones creates a new Device ID. On iPhone, the installed PWA and Safari
              have separate storage, and iOS may clear unused non-installed site storage after ~7
              days. Treat new-device badges as an audit hint only.
            </div>
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {devices.map((d) => (
                <div
                  key={d.id}
                  className="flex items-start justify-between gap-2 rounded-xl border border-slate-100 p-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-mono font-semibold text-slate-800">{d.device_id}</p>
                    <p className="text-slate-500">
                      First: {formatDisplayDateTime(d.first_seen_at, timezone)} &middot; Last:{' '}
                      {formatDisplayDateTime(d.last_seen_at, timezone)}
                    </p>
                    <p className="mt-1 truncate text-slate-500">
                      {d.platform || '—'} &middot; {d.screen || '—'} &middot; {d.ua || '—'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleUnbindDevice(deviceEmp.id, d.id)}
                    className="shrink-0 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
                  >
                    Unbind
                  </button>
                </div>
              ))}
              {devices.length === 0 && (
                <p className="py-4 text-center text-xs text-slate-500">
                  No punches recorded from any device yet.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {resetPinEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={submitResetPin}
            className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Reset PIN &middot; {resetPinEmp.name}
              </h3>
              <button
                type="button"
                onClick={() => setResetPinEmp(null)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                Close
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">
                Temporary 6-digit PIN
              </label>
              <PinInput
                required
                placeholder="123456"
                value={resetPinValue}
                onChange={setResetPinValue}
                leftIcon={<KeyRound className="h-4 w-4 text-slate-400" />}
                ariaLabel="Temporary 6-digit Employee PIN"
              />
              <p className="mt-1 text-xs text-slate-500">
                Employee will be asked to set a new 6-digit PIN on next login.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetPinEmp(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resettingPin || resetPinValue.length !== 6}
                className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {resettingPin ? 'Saving...' : 'Reset PIN'}
              </button>
            </div>
          </form>
        </div>
      )}
      {settingsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                  <Settings className="h-4 w-4 text-slate-700" />
                  {settingsModal.mode === 'single'
                    ? `Employee Settings · ${settingsModal.emp.name}`
                    : `Bulk Settings · ${settingsModal.ids.length} Selected`}
                </h3>
                <p className="text-xs text-slate-500">
                  {settingsModal.mode === 'single'
                    ? `${settingsModal.emp.emp_code} · ${settingsModal.emp.phone}`
                    : `Select one or more configuration changes to apply to ${settingsModal.ids.length} employee(s).`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setConfirmingBulkSettings(false);
                  setSettingsModal(null);
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                Close
              </button>
            </div>

            {settingsModal.mode === 'single' ? (
              (() => {
                const emp = settingsModal.emp;
                const initShiftId = emp.shift_id || '';
                const initWfh: 0 | 1 = emp.wfh_allowed === 1 ? 1 : 0;
                const initGps = toOverrideChoice(emp.gps_required);
                const initPhoto = toOverrideChoice(emp.photo_required);
                const isSingleDirty =
                  singleSettingsDraft.shift_id !== initShiftId ||
                  singleSettingsDraft.wfh_allowed !== initWfh ||
                  (tenantCaps.canPerEmployeeGps && singleSettingsDraft.gps_required !== initGps) ||
                  (tenantCaps.canPerEmployeePhoto && singleSettingsDraft.photo_required !== initPhoto);
                const effNow = resolveEmployeePunchRequirements(activeSettings, {
                  gps_required: fromOverrideChoice(singleSettingsDraft.gps_required),
                  photo_required: fromOverrideChoice(singleSettingsDraft.photo_required),
                });

                return (
                  <div className="space-y-4">
                    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
                        Attendance &amp; Verification Rules
                      </p>

                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
                        <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                          <Clock className="h-3.5 w-3.5 text-blue-600" />
                          Shift
                        </span>
                        <select
                          aria-label="Employee Shift"
                          value={singleSettingsDraft.shift_id}
                          onChange={(e) =>
                            setSingleSettingsDraft((prev) => ({
                              ...prev,
                              shift_id: e.target.value,
                            }))
                          }
                          className="max-w-[13rem] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                        >
                          <option value="">No Shift (Unassigned)</option>
                          {shifts.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.start_time} - {s.end_time})
                            </option>
                          ))}
                        </select>
                      </div>

                      <label className="flex items-start gap-2.5 rounded-xl border border-indigo-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-800">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={singleSettingsDraft.wfh_allowed === 1}
                          onChange={(e) =>
                            setSingleSettingsDraft((prev) => ({
                              ...prev,
                              wfh_allowed: e.target.checked ? 1 : 0,
                            }))
                          }
                        />
                        <span className="flex items-center gap-1.5">
                          <Home className="h-3.5 w-3.5 text-indigo-600" />
                          <span>
                            <strong>Work From Home (WFH)</strong> — allow punching outside office geofence
                          </span>
                        </span>
                      </label>

                      <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                            {effNow.gpsRequired ? (
                              <MapPin className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <MapPinOff className="h-3.5 w-3.5 text-amber-600" />
                            )}
                            GPS Verification
                          </span>
                          {tenantCaps.canPerEmployeeGps ? (
                            <select
                              aria-label="Employee GPS Verification"
                              value={singleSettingsDraft.gps_required}
                              onChange={(e) =>
                                setSingleSettingsDraft((prev) => ({
                                  ...prev,
                                  gps_required: e.target.value as OverrideChoice,
                                }))
                              }
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                            >
                              <option value="inherit">
                                Follow Tenant ({activeSettings.gps_required !== 0 ? 'On' : 'Off'})
                              </option>
                              <option value="1">Enable GPS</option>
                              <option value="0">Disable GPS</option>
                            </select>
                          ) : (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                              {effNow.gpsRequired ? 'Enabled' : 'Disabled'}
                            </span>
                          )}
                        </div>
                        {!tenantCaps.canPerEmployeeGps && (
                          <p className="mt-1 text-[11px] text-slate-500">
                            {!tenantCaps.canAdminControlGps
                              ? 'Controlled by platform Superadmin.'
                              : 'Set GPS Verification Mode to "Custom per Employee" in Shifts & Rules to customize per employee.'}
                          </p>
                        )}
                      </div>

                      <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                            {effNow.photoRequired ? (
                              <Camera className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <CameraOff className="h-3.5 w-3.5 text-purple-600" />
                            )}
                            Photo &amp; Face Verification
                          </span>
                          {tenantCaps.canPerEmployeePhoto ? (
                            <select
                              aria-label="Employee Photo Verification"
                              value={singleSettingsDraft.photo_required}
                              onChange={(e) =>
                                setSingleSettingsDraft((prev) => ({
                                  ...prev,
                                  photo_required: e.target.value as OverrideChoice,
                                }))
                              }
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
                            >
                              <option value="inherit">
                                Follow Tenant ({activeSettings.photo_required !== 0 ? 'On' : 'Off'})
                              </option>
                              <option value="1">Enable Photo</option>
                              <option value="0">Disable Photo</option>
                            </select>
                          ) : (
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                              {effNow.photoRequired ? 'Enabled' : 'Disabled'}
                            </span>
                          )}
                        </div>
                        {!tenantCaps.canPerEmployeePhoto && (
                          <p className="mt-1 text-[11px] text-slate-500">
                            {!tenantCaps.canAdminControlPhoto
                              ? 'Controlled by platform Superadmin.'
                              : 'Set Photo Verification Mode to "Custom per Employee" in Shifts & Rules to customize per employee.'}
                          </p>
                        )}
                      </div>

                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          disabled={!isSingleDirty || savingEmpSettings}
                          onClick={() => void handleSaveSingleSettings()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                        >
                          <Save className="h-3.5 w-3.5" />
                          {savingEmpSettings ? 'Saving...' : 'Save Settings'}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                        Employee Actions
                      </p>
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setSettingsModal(null);
                            openFaceModal(emp);
                          }}
                          className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Camera className="h-3.5 w-3.5 text-slate-600" />
                          Faces ({emp.face_count || 0})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSettingsModal(null);
                            void openDevices(emp);
                          }}
                          className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Smartphone className="h-3.5 w-3.5 text-slate-600" />
                          Devices
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSettingsModal(null);
                            handleResetPin(emp);
                          }}
                          className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <KeyRound className="h-3.5 w-3.5 text-slate-600" />
                          Reset PIN
                        </button>
                        {emp.active === 1 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSettingsModal(null);
                              handleDeactivate(emp);
                            }}
                            className="flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 font-semibold text-amber-800 hover:bg-amber-100"
                          >
                            <UserX className="h-3.5 w-3.5" />
                            Deactivate
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setSettingsModal(null);
                              void handleActivate(emp);
                            }}
                            className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 font-semibold text-emerald-700 hover:bg-emerald-100"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            Activate
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSettingsModal(null);
                            openEditModal(emp);
                          }}
                          className="flex items-center gap-2 rounded-xl bg-blue-50 px-3 py-2 font-semibold text-blue-700 hover:bg-blue-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit Profile &amp; Sites
                        </button>
                        {onManualPunch && (
                          <button
                            type="button"
                            onClick={() => {
                              setSettingsModal(null);
                              onManualPunch(emp.id);
                            }}
                            className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Clock className="h-3.5 w-3.5 text-slate-600" />
                            Manual Punch
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSettingsModal(null);
                          handlePermanentDelete(emp);
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete Permanently
                      </button>
                    </div>
                  </div>
                );
              })()
            ) : (
              (() => {
                const hasAnyBulkChange =
                  bulkSettingsDraft.applyActive ||
                  bulkSettingsDraft.applyShift ||
                  bulkSettingsDraft.applyWfh ||
                  (tenantCaps.canPerEmployeeGps && bulkSettingsDraft.applyGps) ||
                  (tenantCaps.canPerEmployeePhoto && bulkSettingsDraft.applyPhoto);

                const selectedShiftObj = shifts.find((s) => s.id === bulkSettingsDraft.shift_id);
                const summaryItems: string[] = [];
                if (bulkSettingsDraft.applyActive) {
                  summaryItems.push(
                    bulkSettingsDraft.active === 1 ? 'Activate accounts' : 'Deactivate accounts'
                  );
                }
                if (bulkSettingsDraft.applyShift) {
                  summaryItems.push(
                    selectedShiftObj
                      ? `Shift: ${selectedShiftObj.name} (${selectedShiftObj.start_time} - ${selectedShiftObj.end_time})`
                      : 'Shift: No Shift (Unassigned)'
                  );
                }
                if (bulkSettingsDraft.applyWfh) {
                  summaryItems.push(
                    bulkSettingsDraft.wfh_allowed === 1 ? 'Enable WFH' : 'Disable WFH'
                  );
                }
                if (tenantCaps.canPerEmployeeGps && bulkSettingsDraft.applyGps) {
                  summaryItems.push(
                    `GPS: ${
                      bulkSettingsDraft.gps_required === 'inherit'
                        ? 'Follow Tenant'
                        : bulkSettingsDraft.gps_required === '1'
                          ? 'Enable'
                          : 'Disable'
                    }`
                  );
                }
                if (tenantCaps.canPerEmployeePhoto && bulkSettingsDraft.applyPhoto) {
                  summaryItems.push(
                    `Photo: ${
                      bulkSettingsDraft.photo_required === 'inherit'
                        ? 'Follow Tenant'
                        : bulkSettingsDraft.photo_required === '1'
                          ? 'Enable'
                          : 'Disable'
                    }`
                  );
                }

                return (
                  <div className="space-y-4">
                    <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs">
                      <p className="font-bold uppercase tracking-wide text-slate-600">
                        Tick Settings to Update
                      </p>

                      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                        <label className="flex items-center gap-2 font-semibold text-slate-800">
                          <input
                            type="checkbox"
                            checked={bulkSettingsDraft.applyActive}
                            onChange={(e) => {
                              setConfirmingBulkSettings(false);
                              setBulkSettingsDraft((prev) => ({
                                ...prev,
                                applyActive: e.target.checked,
                              }));
                            }}
                          />
                          <span>Account Status</span>
                        </label>
                        <select
                          disabled={!bulkSettingsDraft.applyActive}
                          value={String(bulkSettingsDraft.active)}
                          onChange={(e) => {
                            setConfirmingBulkSettings(false);
                            setBulkSettingsDraft((prev) => ({
                              ...prev,
                              active: Number(e.target.value) === 1 ? 1 : 0,
                            }));
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-800 disabled:bg-slate-100 disabled:text-slate-400"
                        >
                          <option value="1">Activate</option>
                          <option value="0">Deactivate</option>
                        </select>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                        <label className="flex items-center gap-2 font-semibold text-slate-800">
                          <input
                            type="checkbox"
                            checked={bulkSettingsDraft.applyShift}
                            onChange={(e) => {
                              setConfirmingBulkSettings(false);
                              setBulkSettingsDraft((prev) => ({
                                ...prev,
                                applyShift: e.target.checked,
                              }));
                            }}
                          />
                          <span>Shift</span>
                        </label>
                        <select
                          disabled={!bulkSettingsDraft.applyShift}
                          value={bulkSettingsDraft.shift_id}
                          onChange={(e) => {
                            setConfirmingBulkSettings(false);
                            setBulkSettingsDraft((prev) => ({
                              ...prev,
                              shift_id: e.target.value,
                            }));
                          }}
                          className="max-w-[13rem] rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-800 disabled:bg-slate-100 disabled:text-slate-400"
                        >
                          <option value="">No Shift (Unassigned)</option>
                          {shifts.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.start_time} - {s.end_time})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                        <label className="flex items-center gap-2 font-semibold text-slate-800">
                          <input
                            type="checkbox"
                            checked={bulkSettingsDraft.applyWfh}
                            onChange={(e) => {
                              setConfirmingBulkSettings(false);
                              setBulkSettingsDraft((prev) => ({
                                ...prev,
                                applyWfh: e.target.checked,
                              }));
                            }}
                          />
                          <span>Work From Home (WFH)</span>
                        </label>
                        <select
                          disabled={!bulkSettingsDraft.applyWfh}
                          value={String(bulkSettingsDraft.wfh_allowed)}
                          onChange={(e) => {
                            setConfirmingBulkSettings(false);
                            setBulkSettingsDraft((prev) => ({
                              ...prev,
                              wfh_allowed: Number(e.target.value) === 1 ? 1 : 0,
                            }));
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-800 disabled:bg-slate-100 disabled:text-slate-400"
                        >
                          <option value="1">Enable WFH</option>
                          <option value="0">Disable WFH</option>
                        </select>
                      </div>

                      {tenantCaps.canPerEmployeeGps && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                          <label className="flex items-center gap-2 font-semibold text-slate-800">
                            <input
                              type="checkbox"
                              checked={bulkSettingsDraft.applyGps}
                              onChange={(e) => {
                                setConfirmingBulkSettings(false);
                                setBulkSettingsDraft((prev) => ({
                                  ...prev,
                                  applyGps: e.target.checked,
                                }));
                              }}
                            />
                            <span>GPS Verification</span>
                          </label>
                          <select
                            disabled={!bulkSettingsDraft.applyGps}
                            value={bulkSettingsDraft.gps_required}
                            onChange={(e) => {
                              setConfirmingBulkSettings(false);
                              setBulkSettingsDraft((prev) => ({
                                ...prev,
                                gps_required: e.target.value as OverrideChoice,
                              }));
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-800 disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            <option value="inherit">Follow Tenant</option>
                            <option value="1">Enable GPS</option>
                            <option value="0">Disable GPS</option>
                          </select>
                        </div>
                      )}

                      {tenantCaps.canPerEmployeePhoto && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                          <label className="flex items-center gap-2 font-semibold text-slate-800">
                            <input
                              type="checkbox"
                              checked={bulkSettingsDraft.applyPhoto}
                              onChange={(e) => {
                                setConfirmingBulkSettings(false);
                                setBulkSettingsDraft((prev) => ({
                                  ...prev,
                                  applyPhoto: e.target.checked,
                                }));
                              }}
                            />
                            <span>Photo &amp; Face</span>
                          </label>
                          <select
                            disabled={!bulkSettingsDraft.applyPhoto}
                            value={bulkSettingsDraft.photo_required}
                            onChange={(e) => {
                              setConfirmingBulkSettings(false);
                              setBulkSettingsDraft((prev) => ({
                                ...prev,
                                photo_required: e.target.value as OverrideChoice,
                              }));
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-semibold text-slate-800 disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            <option value="inherit">Follow Tenant</option>
                            <option value="1">Enable Photo</option>
                            <option value="0">Disable Photo</option>
                          </select>
                        </div>
                      )}

                      {(!tenantCaps.canPerEmployeeGps || !tenantCaps.canPerEmployeePhoto) && (
                        <p className="text-[11px] text-slate-500">
                          Per-employee GPS/Photo options appear here once unlocked by Superadmin
                          and enabled in Shifts &amp; Rules.
                        </p>
                      )}
                    </div>

                    {confirmingBulkSettings ? (
                      <div className="space-y-2.5 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
                        <p className="font-bold">
                          Apply to {settingsModal.ids.length} selected employee(s)?
                        </p>
                        <ul className="list-disc pl-4 text-[11px]">
                          {summaryItems.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            disabled={bulkWorking}
                            onClick={() => setConfirmingBulkSettings(false)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700"
                          >
                            Back
                          </button>
                          <button
                            type="button"
                            disabled={bulkWorking}
                            onClick={() => void handleApplyBulkSettings()}
                            className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            {bulkWorking ? 'Applying...' : 'Confirm & Apply'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={bulkWorking}
                          onClick={() => {
                            setSettingsModal(null);
                            handleBulkDelete();
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete {settingsModal.ids.length} Selected
                        </button>
                        <button
                          type="button"
                          disabled={!hasAnyBulkChange || bulkWorking}
                          onClick={() => setConfirmingBulkSettings(true)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                        >
                          <Save className="h-3.5 w-3.5" />
                          Save Changes
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()
            )}
          </div>
        </div>
      )}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={submitConfirmAction}
            className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3
                className={`text-base font-bold ${
                  confirmAction.kind === 'delete' ? 'text-red-700' : 'text-amber-800'
                }`}
              >
                {confirmAction.kind === 'delete' ? 'Permanently Delete ' : 'Deactivate '}
                {confirmAction.mode === 'single'
                  ? confirmAction.emp.name
                  : `${confirmAction.ids.length} Employee(s)`}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setConfirmAction(null);
                  setDeleteConfirmText('');
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-slate-600">
              {confirmAction.kind === 'deactivate'
                ? confirmAction.mode === 'single'
                  ? `Temporarily disable ${confirmAction.emp.name} (${confirmAction.emp.emp_code})? Their login and punching will be paused while stored face photos and attendance history stay intact, and you can Activate again anytime.`
                  : `Temporarily disable ${confirmAction.ids.length} selected employee(s)? Their login and punching will be paused while stored face photos and attendance history stay intact, and you can Activate again anytime.`
                : confirmAction.mode === 'single'
                  ? `This permanently deletes ${confirmAction.emp.name} (${confirmAction.emp.emp_code}) along with their profile, face photos, devices, and all punch history. This cannot be undone.`
                  : `This permanently deletes ${confirmAction.ids.length} selected employee(s) along with their profiles, face photos, devices, and all punch history. This cannot be undone.`}
            </p>
            {confirmAction.kind === 'delete' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Type <span className="font-mono font-bold text-red-600">DELETE</span> to confirm
                </label>
                <input
                  type="text"
                  autoFocus
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value.toUpperCase())}
                  placeholder="DELETE"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm uppercase outline-none focus:border-red-500 focus:ring-2 focus:ring-red-100"
                />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmAction(null);
                  setDeleteConfirmText('');
                }}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  deletingTarget ||
                  (confirmAction.kind === 'delete' && deleteConfirmText.trim().toUpperCase() !== 'DELETE')
                }
                className={`rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                  confirmAction.kind === 'delete'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                {deletingTarget
                  ? confirmAction.kind === 'delete'
                    ? 'Deleting...'
                    : 'Deactivating...'
                  : confirmAction.kind === 'delete'
                    ? 'Delete Permanently'
                    : 'Yes, Deactivate'}
              </button>
            </div>
          </form>
        </div>
      )}

      <BulkEmployeeImportModal
        open={showBulkImport}
        employees={employees}
        shifts={shifts}
        locations={locations}
        empCodeStart={activeEmpCodeStart}
        tenantName={tenantName}
        onClose={() => setShowBulkImport(false)}
        onImported={onReload}
      />

      {hoveredPhoto && (
        <div
          className="pointer-events-none fixed z-50 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-2xl"
          style={{
            left:
              typeof window !== 'undefined'
                ? Math.min(hoveredPhoto.x, window.innerWidth - 180)
                : hoveredPhoto.x,
            top:
              typeof window !== 'undefined'
                ? Math.max(12, Math.min(hoveredPhoto.y - 40, window.innerHeight - 200))
                : hoveredPhoto.y,
          }}
        >
          <img
            src={hoveredPhoto.url}
            alt={hoveredPhoto.name}
            className="h-36 w-36 rounded-xl object-cover"
          />
          <p className="mt-1 max-w-[144px] truncate text-center text-[11px] font-semibold text-slate-700">
            {hoveredPhoto.name}
          </p>
        </div>
      )}
    </div>
  );
}
