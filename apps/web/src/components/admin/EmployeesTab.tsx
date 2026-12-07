'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Clock,
  FileSpreadsheet,
  FileText,
  Home,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  UserCheck,
  UserX,
} from 'lucide-react';
import {
  formatDateTimeDDMMYYYY12Hr,
  formatDisplayDateTime,
  MIN_REGISTRATION_QUALITY_SCORE,
  type DeviceRecord,
  type Employee,
  type Location,
  type Shift,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { FaceGuideAvatar } from '@/components/FaceGuideAvatar';
import { PinInput } from '@/components/PinInput';
import { TRUSTWORK_BRAND } from '@/components/TrustWorkBrandBar';
import { getQualityBadge, REGISTRATION_POSE_STEPS } from '@/lib/face-quality-ui';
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

export function EmployeesTab({
  employees,
  shifts,
  locations,
  timezone,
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
  timezone: string;
  tenantName?: string;
  tenantAddress?: string | null;
  tenantGst?: string | null;
  tenantLogoUrl?: string | null;
  onReload: () => Promise<void>;
  onManualPunch?: (employeeId: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [onboardingFilter, setOnboardingFilter] = useState<EmployeeOnboardingFilter>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkWorking, setBulkWorking] = useState(false);
  const [togglingWfhId, setTogglingWfhId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'excel' | 'pdf' | null>(null);
  const [form, setForm] = useState({
    emp_code: '',
    name: '',
    phone: '',
    pin: '123456',
    shift_id: shifts[0]?.id || '',
    location_ids: [] as string[],
    wfh_allowed: 0 as 0 | 1,
  });

  // Edit employee modal
  const [editEmp, setEditEmp] = useState<Employee | null>(null);
  const [editForm, setEditForm] = useState({
    emp_code: '',
    name: '',
    phone: '',
    shift_id: '',
    location_ids: [] as string[],
    wfh_allowed: 0 as 0 | 1,
    active: 1,
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Face capture modal
  const [faceEmp, setFaceEmp] = useState<Employee | null>(null);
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/employees', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          shift_id: form.shift_id || null,
        }),
      });
      setShowAdd(false);
      setForm({
        emp_code: '',
        name: '',
        phone: '',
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
      phone: emp.phone,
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
    setSavingEdit(true);
    try {
      await apiRequest(`/api/admin/employees/${editEmp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          emp_code: editForm.emp_code,
          name: editForm.name,
          phone: editForm.phone,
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

  const openFaceModal = async (emp: Employee) => {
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

    apiRequest<{ faces: ExistingFaceItem[] }>(
      `/api/admin/employees/${emp.id}`
    )
      .then((res) => setExistingFaces(res.faces || []))
      .catch(() => setExistingFaces([]))
      .finally(() => setLoadingExistingFaces(false));

    try {
      await startRegistrationCamera(initialFacing);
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

  useEffect(() => {
    if (!faceEmp) return;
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
  }, [faceEmp]);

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
    setExistingFaces([]);
    setLiveQuality(null);
    setCaptureWarning(null);
    setCaptured([]);
  };

  const capturePhoto = async () => {
    if (!videoRef.current || captured.length >= 5) return;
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
    if (captured.length < 3 || captured.length > 5) {
      setError('Capture 3 to 5 valid face photos before saving.');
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

  const filteredEmployees = employees.filter((e) =>
    matchesOnboardingFilter(e, onboardingFilter)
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

  const handleBulkStatus = async (active: 0 | 1) => {
    if (selectedIds.length === 0) return;
    if (active === 0) {
      setError(null);
      setDeleteConfirmText('');
      setConfirmAction({ kind: 'deactivate', mode: 'bulk', ids: [...selectedIds] });
      return;
    }
    setBulkWorking(true);
    setError(null);
    try {
      await apiRequest('/api/admin/employees/bulk-status', {
        method: 'POST',
        body: JSON.stringify({ employee_ids: selectedIds, active }),
      });
      setSelectedIds([]);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Bulk status update failed');
    } finally {
      setBulkWorking(false);
    }
  };

  const handleBulkWfh = async (wfhAllowed: 0 | 1) => {
    if (selectedIds.length === 0) return;
    setBulkWorking(true);
    setError(null);
    try {
      await apiRequest('/api/admin/employees/bulk-wfh', {
        method: 'POST',
        body: JSON.stringify({ employee_ids: selectedIds, wfh_allowed: wfhAllowed }),
      });
      setSelectedIds([]);
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Bulk WFH update failed');
    } finally {
      setBulkWorking(false);
    }
  };

  const handleToggleWfh = async (emp: Employee) => {
    setError(null);
    setTogglingWfhId(emp.id);
    try {
      const next = emp.wfh_allowed === 1 ? 0 : 1;
      await apiRequest(`/api/admin/employees/${emp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ wfh_allowed: next }),
      });
      await onReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update WFH setting');
    } finally {
      setTogglingWfhId(null);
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
  ) => (
    <>
      <button
        type="button"
        onClick={() => openFaceModal(emp)}
        className={`rounded-full px-2.5 py-0.5 font-semibold ${
          (emp.face_count || 0) >= 3
            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
            : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
        }`}
      >
        {emp.face_count || 0} {unit}
      </button>
      {(emp.pending_face_count || 0) > 0 && (
        <button
          type="button"
          onClick={() => openFaceModal(emp)}
          className="rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-800 hover:bg-amber-200"
          title="Employee submitted self-registered photos awaiting your approval"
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

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {filteredEmployees.length > 0 && (
            <label className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
              />
              Select All ({filteredEmployees.length})
            </label>
          )}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs">
              <span className="font-semibold text-blue-900">
                {selectedIds.length} selected
              </span>
              <button
                type="button"
                disabled={bulkWorking}
                onClick={() => handleBulkStatus(1)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <UserCheck className="h-3.5 w-3.5" /> Activate Selected
              </button>
              <button
                type="button"
                disabled={bulkWorking}
                onClick={() => handleBulkStatus(0)}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                <UserX className="h-3.5 w-3.5" /> Deactivate Selected
              </button>
              <button
                type="button"
                disabled={bulkWorking}
                onClick={() => handleBulkWfh(1)}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Home className="h-3.5 w-3.5" /> Enable WFH
              </button>
              <button
                type="button"
                disabled={bulkWorking}
                onClick={() => handleBulkWfh(0)}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
              >
                <Home className="h-3.5 w-3.5" /> Disable WFH
              </button>
              <button
                type="button"
                disabled={bulkWorking}
                onClick={handleBulkDelete}
                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete Selected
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
            disabled={exporting !== null || filteredEmployees.length === 0}
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
            title={`Export ${activeFilterLabel} employees to Excel`}
          >
            <FileSpreadsheet className="h-4 w-4" />
            {exporting === 'excel' ? 'Exporting...' : 'Excel'}
          </button>
          <button
            type="button"
            disabled={exporting !== null || filteredEmployees.length === 0}
            onClick={handleExportPdf}
            className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            title={`Export ${activeFilterLabel} employees to PDF`}
          >
            <FileText className="h-4 w-4" />
            {exporting === 'pdf' ? 'Exporting...' : 'PDF'}
          </button>
          <button
            onClick={() => setShowAdd((v) => !v)}
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Plus className="h-4 w-4" /> Register Employee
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
          <h3 className="text-sm font-bold text-slate-900">New Employee</h3>
          <div className="grid gap-3 sm:grid-cols-4">
            <input
              required
              placeholder="Emp Code (e.g. EMP01)"
              value={form.emp_code}
              onChange={(e) => setForm({ ...form, emp_code: e.target.value })}
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Full Name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Phone Number"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
            <PinInput
              required
              placeholder="Temp PIN (6 digits)"
              value={form.pin}
              onChange={(pin) => setForm({ ...form, pin })}
              inputClassName="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              ariaLabel="Temporary Employee PIN"
            />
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

          <label className="flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={form.wfh_allowed === 1}
              onChange={(e) => setForm({ ...form, wfh_allowed: e.target.checked ? 1 : 0 })}
            />
            <Home className="h-3.5 w-3.5 text-indigo-600" />
            <span>
              Allow Work From Home (WFH) — skip office geofence checks and capture remote GPS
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
                </label>
                <div className="flex flex-col items-end gap-1">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      emp.active === 1
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {emp.active === 1 ? 'Active' : 'Inactive'}
                  </span>
                  {emp.active === 1 && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        emp.must_change_pin === 1
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-sky-50 text-sky-700'
                      }`}
                    >
                      {emp.must_change_pin === 1 ? 'Waiting Login' : 'PIN Set'}
                    </span>
                  )}
                  {emp.wfh_allowed === 1 && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                      <Home className="h-2.5 w-2.5" /> WFH
                    </span>
                  )}
                </div>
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

              <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                <button
                  onClick={() => openEditModal(emp)}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 font-semibold text-blue-700"
                  title="Edit employee and assigned sites"
                >
                  <Pencil className="h-3.5 w-3.5" /> Edit
                </button>
                <button
                  type="button"
                  disabled={togglingWfhId === emp.id}
                  onClick={() => handleToggleWfh(emp)}
                  aria-label={emp.wfh_allowed === 1 ? 'Disable WFH' : 'Enable WFH'}
                  title={
                    emp.wfh_allowed === 1
                      ? 'WFH Enabled — Tap to disable'
                      : 'WFH Disabled — Tap to enable'
                  }
                  className={`inline-flex items-center justify-center rounded-lg p-2 disabled:opacity-50 ${
                    emp.wfh_allowed === 1
                      ? 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200'
                      : 'border border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-indigo-600'
                  }`}
                >
                  <Home className="h-4 w-4" />
                </button>
                {onManualPunch && (
                  <button
                    onClick={() => onManualPunch(emp.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-700"
                    title="Record manual punch"
                  >
                    <Clock className="h-3.5 w-3.5" /> Punch
                  </button>
                )}
                <button
                  onClick={() => openFaceModal(emp)}
                  aria-label="Register face photos"
                  title="Faces"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50"
                >
                  <Camera className="h-4 w-4" />
                </button>
                <button
                  onClick={() => openDevices(emp)}
                  aria-label="View devices"
                  title="Devices"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50"
                >
                  <Smartphone className="h-4 w-4" />
                </button>
                <button
                  onClick={() => handleResetPin(emp)}
                  aria-label="Reset PIN"
                  title="Reset PIN"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50"
                >
                  <KeyRound className="h-4 w-4" />
                </button>
                {emp.active === 1 ? (
                  <button
                    onClick={() => handleDeactivate(emp)}
                    aria-label="Deactivate employee"
                    title="Deactivate"
                    className="inline-flex items-center justify-center rounded-lg bg-amber-50 p-2 text-amber-800 hover:bg-amber-100"
                  >
                    <UserX className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    onClick={() => handleActivate(emp)}
                    aria-label="Activate employee"
                    title="Activate"
                    className="inline-flex items-center justify-center rounded-lg bg-emerald-50 p-2 text-emerald-700 hover:bg-emerald-100"
                  >
                    <UserCheck className="h-4 w-4" />
                  </button>
                )}
                <button
                  onClick={() => handlePermanentDelete(emp)}
                  aria-label="Delete employee permanently"
                  title="Delete permanently"
                  className="inline-flex items-center justify-center rounded-lg bg-red-50 p-2 text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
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
                <th className="px-4 py-3">Employee</th>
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
                    {emp.name}
                    <div className="font-mono text-[11px] font-normal text-slate-500">
                      {emp.emp_code}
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
                  <td className="px-4 py-3">
                    {emp.active === 1 ? (
                      <div className="flex flex-col items-start gap-1">
                        <span className="font-semibold text-emerald-700">Active</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            emp.must_change_pin === 1
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-sky-50 text-sky-700'
                          }`}
                        >
                          {emp.must_change_pin === 1 ? 'Waiting Login' : 'PIN Set'}
                        </span>
                        {emp.wfh_allowed === 1 && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                            <Home className="h-2.5 w-2.5" /> WFH
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-slate-400">Inactive</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      <button
                        onClick={() => openEditModal(emp)}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 font-semibold text-blue-700 hover:bg-blue-100"
                      >
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        disabled={togglingWfhId === emp.id}
                        onClick={() => handleToggleWfh(emp)}
                        aria-label={emp.wfh_allowed === 1 ? 'Disable WFH' : 'Enable WFH'}
                        title={
                          emp.wfh_allowed === 1
                            ? 'WFH Enabled — Click to disable'
                            : 'WFH Disabled — Click to enable'
                        }
                        className={`inline-flex items-center justify-center rounded-lg px-2 py-1 disabled:opacity-50 ${
                          emp.wfh_allowed === 1
                            ? 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200'
                            : 'border border-slate-200 text-slate-400 hover:bg-slate-100 hover:text-indigo-600'
                        }`}
                      >
                        <Home className="h-3.5 w-3.5" />
                      </button>
                      {onManualPunch && (
                        <button
                          onClick={() => onManualPunch(emp.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <Clock className="h-3.5 w-3.5" /> Manual Punch
                        </button>
                      )}
                      <button
                        onClick={() => openFaceModal(emp)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Camera className="h-3.5 w-3.5" /> Faces
                      </button>
                      <button
                        onClick={() => openDevices(emp)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Smartphone className="h-3.5 w-3.5" /> Devices
                      </button>
                      <button
                        onClick={() => handleResetPin(emp)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <KeyRound className="h-3.5 w-3.5" /> Reset PIN
                      </button>
                      {emp.active === 1 ? (
                        <button
                          onClick={() => handleDeactivate(emp)}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 font-medium text-amber-800 hover:bg-amber-100"
                        >
                          <UserX className="h-3.5 w-3.5" /> Deactivate
                        </button>
                      ) : (
                        <button
                          onClick={() => handleActivate(emp)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 font-semibold text-emerald-700 hover:bg-emerald-100"
                        >
                          <UserCheck className="h-3.5 w-3.5" /> Activate
                        </button>
                      )}
                      <button
                        onClick={() => handlePermanentDelete(emp)}
                        className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-2 py-1 font-semibold text-red-700 hover:bg-red-100"
                        title="Permanently delete employee and all history"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    </div>
                  </td>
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
            className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Edit Employee &middot; {editEmp.name}
              </h3>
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
                <label className="mb-1 block text-xs font-semibold text-slate-600">Phone</label>
                <input
                  required
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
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
                Allow Work From Home (WFH) — skip office geofence checks and capture remote GPS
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
                  View registered photos or capture 3 to 5 new photos (front, left, right).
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
                            Review photo clarity and quality scores (80–100 Good) before approving.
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
                    liveQuality?.ok ? 'border-emerald-400' : 'border-amber-400/90'
                  }`}
                />
              </div>
              {captured.length < 5 && (
                <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-center gap-2.5 rounded-lg bg-black/70 px-3 py-1.5 text-[11px] font-semibold text-white">
                  <FaceGuideAvatar
                    pose={REGISTRATION_POSE_STEPS[captured.length].pose}
                    size={34}
                  />
                  <span>{REGISTRATION_POSE_STEPS[captured.length].label}</span>
                </div>
              )}
            </div>

            {liveQuality && (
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
            )}

            {captureWarning && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                Capture rejected: {captureWarning}
              </div>
            )}

            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">
                Captured: {captured.length} / 5 (minimum 3, score &ge; {MIN_REGISTRATION_QUALITY_SCORE})
              </span>
              <button
                type="button"
                disabled={capturing || captured.length >= 5}
                onClick={capturePhoto}
                className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                <Camera className="h-4 w-4" />
                {capturing ? 'Checking Face...' : 'Capture Photo'}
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
              disabled={savingFaces || captured.length < 3}
              onClick={saveFaces}
              className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {savingFaces ? 'Uploading...' : 'Save Registered Faces'}
            </button>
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
                <div key={d.id} className="rounded-xl border border-slate-100 p-3 text-xs">
                  <p className="font-mono font-semibold text-slate-800">{d.device_id}</p>
                  <p className="text-slate-500">
                    First: {formatDisplayDateTime(d.first_seen_at, timezone)} &middot; Last:{' '}
                    {formatDisplayDateTime(d.last_seen_at, timezone)}
                  </p>
                  <p className="mt-1 truncate text-slate-500">
                    {d.platform || '—'} &middot; {d.screen || '—'} &middot; {d.ua || '—'}
                  </p>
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
                  ? `Temporarily disable ${confirmAction.emp.name} (${confirmAction.emp.emp_code}) and clear their stored face photos? Attendance history stays intact and you can Activate again anytime.`
                  : `Temporarily disable ${confirmAction.ids.length} selected employee(s) and clear their stored face photos? Attendance history stays intact and you can Activate again anytime.`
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
    </div>
  );
}
