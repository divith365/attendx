'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cake,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  History,
  Home,
  Hourglass,
  LogOut,
  MapPin,
  MapPinOff,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';
import {
  checkGeofence,
  formatDisplayDateTime,
  formatDisplayTime,
  formatDobDisplay,
  formatLeaveDays,
  formatTenantAppName,
  getLocalParts,
  pairAttendanceSessions,
  resolveEmployeePunchRequirements,
  type ApprovedLeaveAttendanceEntry,
  type Location,
  type Punch,
  type PunchType,
  type Shift,
  type TenantSettings,
} from '@attendance/shared';
import { ApiError, apiRequest, resolveFileUrl } from '@/lib/api';
import { PunchLocationBadge } from '@/components/PunchLocationBadge';
import { TrustWorkLogoButton } from '@/components/TrustWorkBrandBar';
import { ensureDeviceId, getDeviceFingerprint } from '@/lib/device-id';
import { syncTenantPwaHead } from '@/lib/pwa-branding';
import {
  captureCompressedSelfie,
  computeMinFaceDistance,
  extractPunchFaceTelemetry,
  getFaceApi,
  type PunchFaceTelemetry,
} from '@/lib/face-api-client';
import {
  createLivenessTracker,
  evaluateLivenessFrame,
  getChallengeLabel,
  getFaceLandmarker,
  pickRandomChallenge,
  type LivenessChallengeType,
} from '@/lib/liveness-client';
import { EmployeeFaceSelfRegModal } from '@/components/EmployeeFaceSelfRegModal';
import { BirthdayCelebration, GreetingCelebrationBanner } from '@/components/employee/BirthdayCelebration';
import { EmployeeLeaveTab } from '@/components/employee/EmployeeLeaveTab';
import { FaceGuideAvatar } from '@/components/FaceGuideAvatar';
import { InstallAppBanner } from '@/components/InstallAppBanner';
import { useAuthSession } from '@/components/useAuthSession';

interface StatusPayload {
  employee: {
    id: string;
    emp_code: string;
    name: string;
    phone: string;
    shift_id: string | null;
    face_count: number;
    pending_face_count?: number;
    rereg_requested?: number;
    wfh_allowed?: number;
    gps_required?: number | null;
    photo_required?: number | null;
  };
  effective_requirements?: {
    gps_required: boolean;
    photo_required: boolean;
    wifi_fallback_available?: boolean;
    wifi_matched_location?: { id: string; name: string } | null;
  };
  open_punch: Punch | null;
  daily_completed?: boolean;
  leave_enabled?: boolean;
  mandatory_holiday_today?: string | null;
  on_leave_today?: string | null;
  on_leave_today_half_day?: boolean;
  on_leave_today_session?: string | null;
  is_weekly_off_today?: boolean;
  today_punches: Array<Punch & { location_name?: string | null }>;
  shift: Shift | null;
  locations: Location[];
  settings: TenantSettings;
}

type FlowStep =
  | 'idle'
  | 'gps'
  | 'models'
  | 'capturing'
  | 'liveness'
  | 'matching'
  | 'submitting'
  | 'result';

const LIVENESS_MAX_ATTEMPTS = 2;
const LIVENESS_ATTEMPT_MS = 6_000;
const FRONTAL_SETTLE_MAX_MS = 1_200;
const FAST_PUNCH_WARMUP_MS = 450;
const FAST_PUNCH_TIMEOUT_MS = 4_000;

function getTelemetryQualityIssue(
  telemetry: PunchFaceTelemetry,
  settings: TenantSettings
): string | null {
  if (telemetry.detScore < settings.min_face_det_score) {
    return 'Face not clearly visible. Face the camera directly and retry.';
  }
  if (telemetry.faceSizePx < settings.min_face_size_px) {
    return 'Move closer to the camera so your face fills more of the frame, then retry.';
  }
  if (telemetry.brightness < settings.min_brightness) {
    return 'Lighting is too dark. Move to a brighter area and retry.';
  }
  if (telemetry.blurScore > settings.max_blur) {
    return 'Photo is too blurry. Hold the phone steady and retry.';
  }
  return null;
}

export default function EmployeePage() {
  const { user, loading, switchingRole, logout, refresh, switchRole } = useAuthSession('employee');
  const [tab, setTab] = useState<'punch' | 'leave' | 'history'>('punch');
  const [statusData, setStatusData] = useState<StatusPayload | null>(null);
  const [descriptors, setDescriptors] = useState<number[][]>([]);
  const [history, setHistory] = useState<Array<Punch & { location_name?: string | null }>>([]);
  const [leaveHistory, setLeaveHistory] = useState<ApprovedLeaveAttendanceEntry[]>([]);
  const [deviceId, setDeviceId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [selfRegOpen, setSelfRegOpen] = useState(false);
  const [dobModalOpen, setDobModalOpen] = useState(false);
  const [dobInput, setDobInput] = useState('');
  const [savingDob, setSavingDob] = useState(false);
  const [dobError, setDobError] = useState<string | null>(null);

  const openDobModal = () => {
    setDobError(null);
    setDobInput(user?.date_of_birth || '');
    setDobModalOpen(true);
  };

  const handleSaveDob = async (e: React.FormEvent) => {
    e.preventDefault();
    setDobError(null);
    setSavingDob(true);
    try {
      await apiRequest('/api/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({ date_of_birth: dobInput.trim() || null }),
      });
      await refresh();
      setDobModalOpen(false);
    } catch (err) {
      setDobError(err instanceof ApiError ? err.message : 'Failed to update date of birth');
    } finally {
      setSavingDob(false);
    }
  };

  // Punch flow state
  const [step, setStep] = useState<FlowStep>('idle');
  const [punchType, setPunchType] = useState<PunchType>('in');
  const [challenge, setChallenge] = useState<LivenessChallengeType>('blink');
  const [attempt, setAttempt] = useState(1);
  const [secondsLeft, setSecondsLeft] = useState(6);
  const [liveHint, setLiveHint] = useState<string>('');
  const [resultPunch, setResultPunch] = useState<Punch | null>(null);
  const [submittingPunch, setSubmittingPunch] = useState<PunchType | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cancelFlowRef = useRef(false);
  const cachedGpsRef = useRef<{ pos: GeolocationPosition; at: number } | null>(null);
  const gpsInFlightRef = useRef(false);
  const isWfhRef = useRef(false);
  const lastStatusCheckRef = useRef(0);
  const [gpsPreview, setGpsPreview] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
  } | null>(null);
  const [gpsRefreshing, setGpsRefreshing] = useState(false);
  const [statusRefreshing, setStatusRefreshing] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [permState, setPermState] = useState<{ geo: string; cam: string }>({
    geo: 'unknown',
    cam: 'unknown',
  });

  isWfhRef.current = statusData?.employee.wfh_allowed === 1;

  const stopCamera = useCallback(() => {
    cancelFlowRef.current = true;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const loadData = useCallback(async (refreshFaces = true) => {
    try {
      const [st, hist] = await Promise.all([
        apiRequest<StatusPayload>('/api/me/status'),
        apiRequest<{
          punches: Array<Punch & { location_name?: string | null }>;
          leave_entries?: ApprovedLeaveAttendanceEntry[];
        }>('/api/me/history'),
      ]);
      const photoReq =
        st.effective_requirements?.photo_required ??
        resolveEmployeePunchRequirements(st.settings, st.employee).photoRequired;
      const fc =
        refreshFaces && photoReq
          ? await apiRequest<{ faces: Array<{ descriptor: number[] }> }>('/api/me/faces')
          : null;
      lastStatusCheckRef.current = Date.now();
      setStatusData(st);
      setHistory(hist.punches);
      setLeaveHistory(hist.leave_entries ?? []);
      if (fc) {
        setDescriptors(fc.faces.map((f) => f.descriptor));
      } else if (!photoReq) {
        setDescriptors([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load attendance data');
    }
  }, []);

  useEffect(() => {
    ensureDeviceId().then(setDeviceId).catch(() => {});
  }, []);

  useEffect(() => {
    if (user) {
      syncTenantPwaHead({
        slug: user.tenant_slug,
        appName: formatTenantAppName(user.tenant_name, user.tenant_short_name),
        orgName: user.tenant_name,
        iconUrl: user.tenant_logo_url ? resolveFileUrl(user.tenant_logo_url) : null,
      });
      loadData();
    }
    return () => stopCamera();
  }, [user, loadData, stopCamera]);

  const pendingFaceCount = statusData?.employee.pending_face_count ?? 0;
  const approvedFaceCount = statusData?.employee.face_count ?? 0;
  const awaitingApproval = Boolean(statusData && pendingFaceCount > 0);

  useEffect(() => {
    if (!user || !awaitingApproval) return;
    let active = true;
    let checks = 0;
    const maxChecks = 20;

    const checkApprovalStatus = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      if (Date.now() - lastStatusCheckRef.current < 10_000) return;
      checks += 1;
      try {
        const st = await apiRequest<StatusPayload>('/api/me/status');
        if (!active) return;
        lastStatusCheckRef.current = Date.now();
        const nextApproved = st.employee.face_count ?? 0;
        const nextPending = st.employee.pending_face_count ?? 0;
        if (nextApproved !== approvedFaceCount || nextPending !== pendingFaceCount) {
          setStatusData(st);
          if (nextApproved > 0) {
            const fc = await apiRequest<{ faces: Array<{ descriptor: number[] }> }>('/api/me/faces');
            if (active) {
              setDescriptors(fc.faces.map((f) => f.descriptor));
            }
          }
        }
      } catch {
        // Ignore transient network errors while polling approval
      }
    };

    const timer = window.setInterval(() => {
      if (checks >= maxChecks) return;
      void checkApprovalStatus();
    }, 15_000);

    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        checks = 0;
        void checkApprovalStatus();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [user, awaitingApproval, approvedFaceCount, pendingFaceCount]);

  const recordGpsFix = useCallback((pos: GeolocationPosition) => {
    cachedGpsRef.current = { pos, at: Date.now() };
    setGpsError(null);
    setGpsPreview({
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: Math.round(pos.coords.accuracy),
    });
  }, []);

  const requestGps = (opts: PositionOptions): Promise<GeolocationPosition> =>
    new Promise((resolve, reject) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        reject(new Error('GPS geolocation is not supported on this browser.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        resolve,
        (err) => {
          const error = new Error(
            err.message || 'Location permission denied or unavailable.'
          ) as Error & { geoCode?: number };
          error.geoCode = err.code;
          reject(error);
        },
        opts
      );
    });

  const fetchGpsPreview = useCallback(
    async (opts?: { maximumAge?: number; userInitiated?: boolean }) => {
      if (gpsInFlightRef.current) return;
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        setGpsError('GPS geolocation is not supported on this browser.');
        return;
      }
      gpsInFlightRef.current = true;
      setGpsRefreshing(true);
      setGpsError(null);
      if (opts?.userInitiated) {
        setError(null);
      }
      const requestedMaxAge = opts?.maximumAge ?? 5000;
      try {
        let pos: GeolocationPosition;
        try {
          pos = await requestGps({
            enableHighAccuracy: true,
            timeout: opts?.userInitiated ? 12000 : 8000,
            maximumAge: requestedMaxAge,
          });
        } catch (err) {
          const code = (err as { geoCode?: number })?.geoCode;
          // Fallback to coarse network/Wi-Fi location indoors for WFH devices
          if (isWfhRef.current && code !== 1) {
            pos = await requestGps({
              enableHighAccuracy: false,
              timeout: 4500,
              maximumAge: 60000,
            });
          } else if (code === 3 && requestedMaxAge < 15000) {
            // If fresh high-accuracy lock timed out indoors, allow a recent 15s OS fix
            pos = await requestGps({
              enableHighAccuracy: true,
              timeout: 6000,
              maximumAge: 15000,
            });
          } else {
            throw err;
          }
        }
        recordGpsFix(pos);
        setPermState((prev) => ({ ...prev, geo: 'granted' }));
      } catch (err) {
        const code = (err as { geoCode?: number })?.geoCode;
        const msg =
          code === 1
            ? 'Location permission denied. Enable location access to punch.'
            : code === 3
              ? 'GPS signal timed out. Move near a window or outdoors and tap refresh.'
              : err instanceof Error
                ? err.message
                : 'Unable to fetch GPS location.';
        if (code === 1) {
          setPermState((prev) => ({ ...prev, geo: 'denied' }));
        }
        setGpsError(msg);
        if (opts?.userInitiated) {
          setError(msg);
        }
      } finally {
        gpsInFlightRef.current = false;
        setGpsRefreshing(false);
      }
    },
    [recordGpsFix]
  );

  // Pre-warm face models & single-shot GPS warmup (no continuous watchPosition battery drain)
  useEffect(() => {
    if (!statusData) return;
    const reqs =
      statusData.effective_requirements
        ? {
            gpsRequired: statusData.effective_requirements.gps_required,
            photoRequired: statusData.effective_requirements.photo_required,
          }
        : resolveEmployeePunchRequirements(statusData.settings, statusData.employee);

    if (reqs.photoRequired) {
      getFaceApi().catch(() => {});
      if (statusData.settings.liveness_required !== 0) {
        getFaceLandmarker().catch(() => {});
      }
    }

    let active = true;
    let geoPermStatus: PermissionStatus | null = null;

    const triggerWarmupIfNeeded = () => {
      if (!reqs.gpsRequired || !active || document.visibilityState !== 'visible') return;
      const cached = cachedGpsRef.current;
      if (cached && Date.now() - cached.at < 15_000) return;
      void fetchGpsPreview({ maximumAge: 10000, userInitiated: false });
    };

    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      Promise.allSettled([
        reqs.gpsRequired
          ? navigator.permissions.query({ name: 'geolocation' as PermissionName })
          : Promise.resolve(null),
        reqs.photoRequired
          ? navigator.permissions.query({ name: 'camera' as PermissionName })
          : Promise.resolve(null),
      ]).then(([geoRes, camRes]) => {
        if (!active) return;
        const geoState =
          geoRes.status === 'fulfilled' && geoRes.value ? geoRes.value.state : 'unknown';
        const camState =
          camRes.status === 'fulfilled' && camRes.value ? camRes.value.state : 'unknown';
        setPermState({ geo: geoState, cam: camState });

        if (geoRes.status === 'fulfilled' && geoRes.value) {
          geoPermStatus = geoRes.value;
          geoPermStatus.onchange = () => {
            if (!geoPermStatus) return;
            setPermState((prev) => ({ ...prev, geo: geoPermStatus!.state }));
            if (geoPermStatus.state === 'granted') triggerWarmupIfNeeded();
          };
        }
        if (reqs.gpsRequired && geoState !== 'denied') {
          triggerWarmupIfNeeded();
        }
      });
    } else if (reqs.gpsRequired) {
      triggerWarmupIfNeeded();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerWarmupIfNeeded();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (geoPermStatus) {
        geoPermStatus.onchange = null;
      }
    };
  }, [statusData, fetchGpsPreview]);

  // Reuse recent (<25s) accurate GPS fix from pre-warm or preview to avoid 8-18s cold lock wait
  const getVeryFreshWarmGps = (minAccuracyM: number): GeolocationPosition | null => {
    const cached = cachedGpsRef.current;
    if (cached && Date.now() - cached.at < 25_000 && cached.pos.coords.accuracy <= minAccuracyM) {
      return cached.pos;
    }
    return null;
  };

  const getLiveAccurateGps = async (minAccuracyM: number): Promise<GeolocationPosition> => {
    const ready = getVeryFreshWarmGps(minAccuracyM);
    if (ready) return ready;

    const pos = await requestGps({
      enableHighAccuracy: true,
      timeout: 4500,
      maximumAge: 10000,
    });
    if (pos.coords.accuracy <= minAccuracyM) {
      recordGpsFix(pos);
      return pos;
    }

    // One quick maximumAge=0 retry if initial OS fix wasn't tight enough
    const fresh = await requestGps({
      enableHighAccuracy: true,
      timeout: 5500,
      maximumAge: 0,
    });
    recordGpsFix(fresh);
    return fresh;
  };

  const refreshGpsPreview = () => fetchGpsPreview({ maximumAge: 5000, userInitiated: true });

  const refreshAll = async () => {
    if (statusRefreshing) return;
    setStatusRefreshing(true);
    try {
      const gpsReq =
        statusData?.effective_requirements?.gps_required ??
        (statusData
          ? resolveEmployeePunchRequirements(statusData.settings, statusData.employee).gpsRequired
          : true);
      await Promise.all([
        loadData(),
        gpsReq ? fetchGpsPreview({ maximumAge: 5000, userInitiated: true }) : Promise.resolve(),
      ]);
    } finally {
      setStatusRefreshing(false);
    }
  };

  const validateCoords = async (minAccuracyM: number, isWfh: boolean) => {
    let pos: GeolocationPosition;
    if (isWfh) {
      const cached = cachedGpsRef.current;
      if (cached && Date.now() - cached.at < 30_000) {
        pos = cached.pos;
      } else {
        try {
          pos = await requestGps({
            enableHighAccuracy: true,
            timeout: 4000,
            maximumAge: 15000,
          });
        } catch {
          // Fallback to coarse network/Wi-Fi location indoors for WFH devices
          pos = await requestGps({
            enableHighAccuracy: false,
            timeout: 4000,
            maximumAge: 60000,
          });
        }
        recordGpsFix(pos);
      }
    } else {
      pos = await getLiveAccurateGps(minAccuracyM);
    }
    setPermState((prev) => ({ ...prev, geo: 'granted' }));
    const coords = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: Math.round(pos.coords.accuracy),
    };
    if (!isWfh && coords.accuracy > minAccuracyM) {
      throw new Error(
        `GPS accuracy is ${coords.accuracy}m (required <= ${minAccuracyM}m). Move outdoors or near a window and retry.`
      );
    }
    return coords;
  };

  const startPunchFlow = async (type: PunchType) => {
    if (!statusData) return;
    cancelFlowRef.current = false;
    setError(null);
    setResultPunch(null);
    setPunchType(type);

    const reqs =
      statusData.effective_requirements
        ? {
            gpsRequired: statusData.effective_requirements.gps_required,
            photoRequired: statusData.effective_requirements.photo_required,
          }
        : resolveEmployeePunchRequirements(statusData.settings, statusData.employee);

    const isWfh = statusData.employee.wfh_allowed === 1;
    const wifiFallbackAvailable = Boolean(
      statusData.effective_requirements?.wifi_fallback_available
    );
    const wifiMatchedLoc = statusData.effective_requirements?.wifi_matched_location ?? null;
    let coords: { lat: number; lng: number; accuracy: number } | null = null;
    let parallelGpsPromise: Promise<{ lat: number; lng: number; accuracy: number }> | null = null;

    if (reqs.gpsRequired) {
      // Run GPS in parallel whenever geo is already granted/warmed; only prompt sequentially when geo is still 'prompt'/'unknown'
      const canParallelGps = permState.geo === 'granted' || gpsPreview !== null;
      if (canParallelGps && reqs.photoRequired) {
        // Run live GPS in parallel while opening camera & verifying face (0ms wait)
        parallelGpsPromise = validateCoords(statusData.settings.min_gps_accuracy_m, isWfh);
        parallelGpsPromise.catch(() => {});
        setStep('models');
      } else if (wifiMatchedLoc && !gpsPreview) {
        // Already confirmed on Office Wi-Fi without GPS lock — proceed immediately; backend verifies CF-Connecting-IP
        coords = null;
        if (reqs.photoRequired) {
          setStep('models');
        }
      } else {
        // Sequential when geo permission prompt may appear or when photo is disabled
        setStep('gps');
        try {
          coords = await validateCoords(statusData.settings.min_gps_accuracy_m, isWfh);
        } catch (err) {
          if (!wifiFallbackAvailable) {
            setStep('idle');
            setError(err instanceof Error ? err.message : 'Unable to capture GPS location');
            return;
          }
          coords = null;
        }
        if (reqs.photoRequired) {
          setStep('models');
        }
      }
    }

    let selfieBlob: Blob | null = null;
    let score = 9.99;
    let telemetry: PunchFaceTelemetry | null = null;
    let livenessPassed = true;
    let livenessMs = 0;

    if (reqs.photoRequired) {
      if (!reqs.gpsRequired) {
        setStep('models');
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        setPermState((prev) => ({ ...prev, cam: 'granted' }));
        streamRef.current = stream;
      } catch {
        setStep('idle');
        setError('Camera permission denied. Allow camera access to punch.');
        return;
      }

      const fastPunch = statusData.settings.liveness_required === 0;
      setStep(fastPunch ? 'capturing' : 'liveness');
      setLiveHint(fastPunch ? 'Warming up camera...' : '');
      // Wait for video element to mount & play
      await new Promise((r) => setTimeout(r, 150));
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        setStep('idle');
        return;
      }
      video.srcObject = stream;
      await video.play();

      // Ensure the camera stream has produced a real frame before running detection
      const frameReadyDeadline = performance.now() + 2_000;
      while (
        (video.readyState < 2 || video.videoWidth === 0) &&
        performance.now() < frameReadyDeadline &&
        !cancelFlowRef.current
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }

      if (cancelFlowRef.current) {
        setStep('idle');
        return;
      }

      const livenessStartMs = Date.now();
      livenessPassed = fastPunch;
      let passedTurnChallenge = false;

      if (!fastPunch) {
        try {
          const landmarker = await getFaceLandmarker();
          let prevChallenge: LivenessChallengeType | null = null;

          for (
            let att = 1;
            att <= LIVENESS_MAX_ATTEMPTS && !livenessPassed && !cancelFlowRef.current;
            att++
          ) {
            let ch = pickRandomChallenge();
            if (prevChallenge && ch === prevChallenge) {
              const alt = (['blink', 'turn_left', 'turn_right'] as const).filter(
                (c) => c !== prevChallenge
              );
              ch = alt[Math.floor(Math.random() * alt.length)];
            }
            prevChallenge = ch;

            setAttempt(att);
            setChallenge(ch);
            setSecondsLeft(Math.ceil(LIVENESS_ATTEMPT_MS / 1000));
            setLiveHint(getChallengeLabel(ch));

            const tracker = createLivenessTracker();
            const deadline = performance.now() + LIVENESS_ATTEMPT_MS;

            while (performance.now() < deadline && !cancelFlowRef.current) {
              const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
              setSecondsLeft(remaining);

              const frameStart = performance.now();
              if (video.readyState >= 2) {
                const { passed, metrics } = await evaluateLivenessFrame(
                  landmarker,
                  video,
                  performance.now(),
                  ch,
                  tracker
                );
                setLiveHint(
                  metrics.faceDetected
                    ? getChallengeLabel(ch)
                    : 'Position your face clearly in the oval'
                );
                if (passed) {
                  livenessPassed = true;
                  passedTurnChallenge = ch === 'turn_left' || ch === 'turn_right';
                  break;
                }
              }
              const elapsed = performance.now() - frameStart;
              await new Promise((r) => setTimeout(r, Math.max(16, 40 - elapsed)));
            }
          }

          // Wait briefly for a frontal face after a head-turn challenge before snapping the selfie
          if (livenessPassed && passedTurnChallenge && !cancelFlowRef.current) {
            setLiveHint('Great! Look straight at the camera...');
            const settleDeadline = performance.now() + FRONTAL_SETTLE_MAX_MS;
            const settleTracker = createLivenessTracker();
            while (performance.now() < settleDeadline && !cancelFlowRef.current) {
              const frameStart = performance.now();
              if (video.readyState >= 2) {
                const { metrics } = await evaluateLivenessFrame(
                  landmarker,
                  video,
                  performance.now(),
                  'blink',
                  settleTracker
                );
                if (metrics.faceDetected && metrics.isFrontal) break;
              }
              const elapsed = performance.now() - frameStart;
              await new Promise((r) => setTimeout(r, Math.max(16, 40 - elapsed)));
            }
          }
        } catch {
          stopCamera();
          setStep('idle');
          setError('Liveness models failed to load. Check network or retry.');
          return;
        }

        if (cancelFlowRef.current) {
          setStep('idle');
          return;
        }

        if (!livenessPassed) {
          stopCamera();
          setStep('idle');
          setError(
            'Liveness check timed out. Keep your face centered in good lighting and try again.'
          );
          return;
        }
      } else {
        // Allow camera auto-exposure and focus to settle before auto-capturing
        await new Promise((r) => setTimeout(r, FAST_PUNCH_WARMUP_MS));
        if (cancelFlowRef.current) {
          setStep('idle');
          return;
        }
        setLiveHint('Look into the oval...');
      }

      livenessMs = fastPunch ? 0 : Math.max(0, Date.now() - livenessStartMs);
      if (!fastPunch) {
        setStep('matching');
      }

      try {
        let faceApiReady = false;
        try {
          await getFaceApi();
          faceApiReady = true;
        } catch {
          faceApiReady = false;
        }

        if (!faceApiReady) {
          stopCamera();
          setStep('idle');
          setError('Face verification models failed to load. Check network and retry.');
          return;
        }

        const retryWindowMs = fastPunch ? FAST_PUNCH_TIMEOUT_MS : 900;
        const captureDeadline = performance.now() + retryWindowMs;
        let capturedBlob: Blob | null = null;
        let capturedTelemetry: PunchFaceTelemetry | null = null;
        let capturedScore: number | null = null;
        let fallbackBlob: Blob | null = null;
        let fallbackTelemetry: PunchFaceTelemetry | null = null;
        let fallbackScore = Infinity;
        let mismatchDeadline: number | null = null;
        let lastIssue: string | null = null;

        do {
          try {
            const { blob, canvas } = await captureCompressedSelfie(video, 640, 0.7);
            const t = await extractPunchFaceTelemetry(canvas);
            const issue = getTelemetryQualityIssue(t, statusData.settings);
            if (!issue) {
              if (descriptors.length === 0) {
                capturedBlob = blob;
                capturedTelemetry = t;
                capturedScore = 9.99;
                break;
              }
              const dist = computeMinFaceDistance(t.descriptor, descriptors);
              if (dist <= statusData.settings.match_threshold) {
                capturedBlob = blob;
                capturedTelemetry = t;
                capturedScore = dist;
                break;
              }
              if (dist < fallbackScore) {
                fallbackBlob = blob;
                fallbackTelemetry = t;
                fallbackScore = dist;
              }
              if (mismatchDeadline === null) {
                mismatchDeadline = Math.min(captureDeadline, performance.now() + 900);
              }
              lastIssue = 'Face did not match. Look straight at the camera.';
              if (fastPunch) setLiveHint('Face not matched yet — look straight at camera');
            } else {
              lastIssue = issue;
              if (fastPunch) setLiveHint(issue);
            }
          } catch (err) {
            lastIssue =
              err instanceof Error ? err.message : 'Face not clearly visible. Retry.';
            if (fastPunch) setLiveHint(lastIssue);
          }
          const effectiveDeadline =
            mismatchDeadline !== null ? Math.min(captureDeadline, mismatchDeadline) : captureDeadline;
          if (performance.now() >= effectiveDeadline || cancelFlowRef.current) break;
          await new Promise((r) => setTimeout(r, 180));
        } while (
          performance.now() <
            (mismatchDeadline !== null ? Math.min(captureDeadline, mismatchDeadline) : captureDeadline) &&
          !cancelFlowRef.current
        );

        if (cancelFlowRef.current) {
          setStep('idle');
          return;
        }

        const finalBlob = capturedBlob ?? fallbackBlob;
        const finalTelemetry = capturedTelemetry ?? fallbackTelemetry;
        const finalScore =
          capturedScore ?? (Number.isFinite(fallbackScore) ? fallbackScore : null);

        if (!finalBlob || !finalTelemetry || finalScore === null) {
          stopCamera();
          setStep('idle');
          setError(
            lastIssue ||
              'Could not capture a clear face photo. Center your face in good light and retry.'
          );
          return;
        }

        selfieBlob = finalBlob;
        telemetry = finalTelemetry;
        score = finalScore;

        if (fastPunch) {
          setStep('matching');
        }
      } catch (err) {
        stopCamera();
        setStep('idle');
        setError(err instanceof Error ? err.message : 'Failed to capture selfie');
        return;
      }

      stopCamera();
    }

    // Release the camera view immediately after face match while saving in the background
    setStep('idle');
    setSubmittingPunch(type);

    if (reqs.gpsRequired) {
      if (!coords && parallelGpsPromise) {
        try {
          coords = await parallelGpsPromise;
        } catch (err) {
          if (!wifiFallbackAvailable) {
            setSubmittingPunch(null);
            setError(err instanceof Error ? err.message : 'Unable to capture GPS location');
            return;
          }
        }
      }
      if (!coords && !wifiFallbackAvailable) {
        setSubmittingPunch(null);
        setError('Unable to capture GPS location');
        return;
      }
    }

    try {
      const devId = deviceId || (await ensureDeviceId());
      const form = new FormData();
      form.append('type', type);
      if (reqs.gpsRequired && coords) {
        form.append('lat', String(coords.lat));
        form.append('lng', String(coords.lng));
        form.append('accuracy', String(coords.accuracy));
      }
      if (reqs.photoRequired && selfieBlob) {
        form.append('score', String(score));
        form.append('liveness', String(livenessPassed));
        form.append('liveness_ms', String(livenessMs));
        if (telemetry) {
          form.append('descriptor', JSON.stringify(telemetry.descriptor));
          form.append('face_det_score', String(telemetry.detScore));
          form.append('face_size_px', String(telemetry.faceSizePx));
          form.append('brightness', String(telemetry.brightness));
          form.append('blur_score', String(telemetry.blurScore));
        }
        form.append('selfie', selfieBlob, 'selfie.jpg');
      }
      form.append('device_meta', JSON.stringify(getDeviceFingerprint()));

      const res = await apiRequest<{ punch: Punch }>('/api/punch', {
        method: 'POST',
        headers: devId ? { 'X-Device-Id': devId } : undefined,
        body: form,
      });

      const saved = res.punch;
      setSubmittingPunch(null);
      setResultPunch(saved);
      setStep('result');

      setStatusData((prev) => {
        if (!prev) return prev;
        const isAcceptedOrPending = saved.status !== 'rejected';
        return {
          ...prev,
          open_punch: isAcceptedOrPending
            ? saved.type === 'in'
              ? saved
              : null
            : prev.open_punch,
          daily_completed:
            isAcceptedOrPending &&
            saved.type === 'out' &&
            prev.settings.one_punch_per_day !== 0
              ? true
              : prev.daily_completed,
          today_punches: [saved, ...prev.today_punches],
        };
      });
      setHistory((prev) => [saved, ...prev]);
      void loadData(false);
    } catch (err) {
      setSubmittingPunch(null);
      setStep('idle');
      setError(err instanceof ApiError ? err.message : 'Failed to submit punch');
    }
  };

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Loading workspace...
      </div>
    );
  }

  const tz = user.timezone || 'Asia/Kolkata';
  const openPunch = statusData?.open_punch;
  const effectiveReqs = statusData
    ? statusData.effective_requirements
      ? {
          gpsRequired: statusData.effective_requirements.gps_required,
          photoRequired: statusData.effective_requirements.photo_required,
        }
      : resolveEmployeePunchRequirements(statusData.settings, statusData.employee)
    : { gpsRequired: true, photoRequired: true };
  const fenceStatus =
    effectiveReqs.gpsRequired && statusData && statusData.locations.length > 0 && gpsPreview
      ? checkGeofence(gpsPreview.lat, gpsPreview.lng, statusData.locations)
      : null;
  const wifiFallbackAvailable = Boolean(
    effectiveReqs.gpsRequired && statusData?.effective_requirements?.wifi_fallback_available
  );
  const wifiMatchedLoc = effectiveReqs.gpsRequired
    ? (statusData?.effective_requirements?.wifi_matched_location ?? null)
    : null;
  const gpsInFenceWithGoodAccuracy = Boolean(
    fenceStatus?.inside &&
      gpsPreview !== null &&
      statusData &&
      gpsPreview.accuracy <= statusData.settings.min_gps_accuracy_m
  );

  return (
    <div className="mx-auto flex min-h-screen max-w-lg flex-col bg-slate-50 pb-20">
      <header className="sticky top-0 z-20 flex items-center justify-between bg-slate-900 px-4 py-3 text-white shadow">
        <div className="flex items-center gap-2.5">
          {user.tenant_logo_url && (
            <img
              src={resolveFileUrl(user.tenant_logo_url)}
              alt={user.tenant_name || 'Organization logo'}
              className="h-8 w-8 rounded-lg bg-white object-contain p-0.5"
            />
          )}
          <div>
            <p className="text-xs font-medium text-blue-300">{user.tenant_name}</p>
            <h1 className="text-base font-bold">{user.name}</h1>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {user.can_switch_role && (
            <button
              type="button"
              disabled={switchingRole}
              onClick={() => void switchRole()}
              title="Switch to Admin Console"
              className="flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{switchingRole ? '...' : 'Admin'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={openDobModal}
            aria-label="Date of Birth"
            title={
              user.date_of_birth
                ? `Date of Birth: ${formatDobDisplay(user.date_of_birth)} (tap to edit)`
                : 'Add Date of Birth'
            }
            className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-pink-300 hover:bg-slate-700"
          >
            <Cake className="h-3.5 w-3.5" />
          </button>
          <TrustWorkLogoButton align="right" />
          <button
            type="button"
            onClick={logout}
            aria-label="Logout"
            title="Logout"
            className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-700 sm:px-3"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Logout</span>
          </button>
        </div>
      </header>

      <main className="flex-1 space-y-4 p-4">
        {user.is_birthday_today && (
          <BirthdayCelebration
            userId={user.sub}
            userName={user.name}
            localDateStr={getLocalParts(new Date().toISOString(), tz).dateStr}
          />
        )}

        {user.active_greetings?.map((g) => (
          <GreetingCelebrationBanner
            key={g.id}
            storageKey={`att_greet_pop_${g.id}_${user.sub}_${getLocalParts(new Date().toISOString(), tz).dateStr}`}
            title={g.title}
            message={g.message}
            effect={g.effect}
            variant="festival"
          />
        ))}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {tab === 'punch' && (
          <>
            {statusData && (
              <div className="rounded-2xl bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-400">
                      Current Status
                    </p>
                    <p className="mt-0.5 text-lg font-bold text-slate-900">
                      {openPunch
                        ? 'Punched In'
                        : statusData.daily_completed
                          ? 'Completed for Today'
                          : statusData.on_leave_today
                            ? statusData.on_leave_today_half_day
                              ? 'On Half-Day Leave'
                              : 'On Approved Leave'
                            : 'Not Punched In'}
                    </p>
                    {openPunch && (
                      <p className="text-xs text-slate-500">
                        Since {formatDisplayTime(openPunch.effective_time, tz)}
                      </p>
                    )}
                    {!openPunch && statusData.daily_completed && (
                      <p className="text-xs font-medium text-emerald-700">
                        Attendance completed for today.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshAll()}
                    disabled={statusRefreshing || gpsRefreshing}
                    className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 disabled:opacity-60"
                    title="Refresh status & location"
                  >
                    <RefreshCw
                      className={`h-4 w-4 ${statusRefreshing || gpsRefreshing ? 'animate-spin' : ''}`}
                    />
                  </button>
                </div>

                {statusData.shift && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
                    <Clock className="h-4 w-4 text-blue-600" />
                    <span>
                      Shift: <strong>{statusData.shift.name}</strong> ({statusData.shift.start_time} –{' '}
                      {statusData.shift.end_time})
                    </span>
                  </div>
                )}

                {!effectiveReqs.gpsRequired ? (
                  <div className="mt-2 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
                    <MapPinOff className="h-4 w-4 shrink-0 text-slate-500" />
                    <span>
                      {statusData.employee.wfh_allowed === 1
                        ? 'WFH Allowed · GPS verification disabled'
                        : 'GPS verification disabled'}
                    </span>
                  </div>
                ) : wifiMatchedLoc && !gpsInFenceWithGoodAccuracy ? (
                  <div className="mt-2 flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-800">
                    <Wifi className="h-4 w-4 shrink-0 text-teal-600" />
                    <span className="truncate">
                      Connected to Office Wi-Fi ({wifiMatchedLoc.name}) — Ready to punch
                    </span>
                  </div>
                ) : statusData.employee.wfh_allowed === 1 && !fenceStatus?.inside ? (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-800">
                    <div className="flex min-w-0 items-center gap-2">
                      <Home className="h-4 w-4 shrink-0 text-indigo-600" />
                      <span className="truncate">
                        WFH Allowed &middot;{' '}
                        {gpsPreview
                          ? `Remote GPS ready (${gpsPreview.lat.toFixed(4)}, ${gpsPreview.lng.toFixed(4)})`
                          : gpsRefreshing
                            ? 'Accessing location…'
                            : gpsError
                              ? 'Location not found — tap to retry'
                              : 'Tap retry to access location'}
                      </span>
                    </div>
                    {!gpsPreview && (
                      <button
                        type="button"
                        onClick={() => void refreshGpsPreview()}
                        disabled={gpsRefreshing}
                        title="Retry GPS coordinates"
                        className="shrink-0 rounded-lg border border-indigo-300 bg-white/80 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-white disabled:opacity-50"
                      >
                        {gpsRefreshing ? 'Checking…' : 'Retry'}
                      </button>
                    )}
                  </div>
                ) : statusData.locations.length === 0 ? (
                  <>
                    <div className="mt-2 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                      <MapPin className="h-4 w-4 shrink-0 text-amber-600" />
                      <span>No work site assigned yet. Contact your admin.</span>
                    </div>
                    {!gpsPreview && (
                      <button
                        type="button"
                        onClick={() => void refreshGpsPreview()}
                        disabled={gpsRefreshing}
                        className="mt-2 flex w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                      >
                        <span className="flex items-center gap-2">
                          <MapPin className="h-4 w-4 shrink-0 text-slate-500" />
                          {gpsRefreshing
                            ? 'Accessing location…'
                            : gpsError
                              ? 'Location not found — tap to retry'
                              : 'Access location'}
                        </span>
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-slate-500 ${gpsRefreshing ? 'animate-spin' : ''}`}
                        />
                      </button>
                    )}
                  </>
                ) : fenceStatus?.location ? (
                  (() => {
                    const distM = Math.round(fenceStatus.distance_m ?? 0);
                    const radiusM = fenceStatus.location.radius_m;
                    const overM = Math.max(1, distM - radiusM);
                    const poorAccuracy =
                      gpsPreview !== null &&
                      gpsPreview.accuracy > statusData.settings.min_gps_accuracy_m;
                    return (
                      <div
                        className={`mt-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium ${
                          fenceStatus.inside
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-amber-200 bg-amber-50 text-amber-900'
                        }`}
                      >
                        <MapPin
                          className={`h-4 w-4 shrink-0 ${
                            fenceStatus.inside ? 'text-emerald-600' : 'text-amber-600'
                          }`}
                        />
                        <span className="truncate">
                          {fenceStatus.inside
                            ? `In fence (${fenceStatus.location.name}) · ${distM}m / ${radiusM}m`
                            : `Outside fence (${fenceStatus.location.name}) · ~${overM}m past ${radiusM}m`}
                          {poorAccuracy ? ` (GPS ±${gpsPreview!.accuracy}m)` : ''}
                        </span>
                      </div>
                    );
                  })()
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void refreshGpsPreview()}
                      disabled={gpsRefreshing}
                      className={`mt-2 flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium disabled:opacity-60 ${
                        gpsError && !gpsRefreshing
                          ? 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <MapPin
                          className={`h-4 w-4 shrink-0 ${
                            gpsError && !gpsRefreshing ? 'text-amber-600' : 'text-slate-500'
                          }`}
                        />
                        {gpsRefreshing
                          ? 'Checking distance to work site…'
                          : permState.geo === 'denied'
                            ? 'Location blocked — allow in settings & tap to retry'
                            : gpsError
                              ? 'Location not found — tap to retry'
                              : 'Check distance to work site'}
                      </span>
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          gpsError && !gpsRefreshing ? 'text-amber-600' : 'text-slate-500'
                        } ${gpsRefreshing ? 'animate-spin' : ''}`}
                      />
                    </button>
                    {wifiFallbackAvailable && gpsError && !gpsRefreshing && (
                      <p className="mt-1.5 flex items-center gap-1.5 px-1 text-[11px] font-medium text-teal-700">
                        <Wifi className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Indoors? Connect to Office Wi-Fi &amp; tap Punch or Refresh to verify.
                        </span>
                      </p>
                    )}
                  </>
                )}

                {((effectiveReqs.gpsRequired &&
                  (permState.geo === 'prompt' || permState.geo === 'denied')) ||
                  (effectiveReqs.photoRequired &&
                    (permState.cam === 'prompt' || permState.cam === 'denied'))) && (
                  <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px]">
                    {(effectiveReqs.gpsRequired && permState.geo === 'denied') ||
                    (effectiveReqs.photoRequired && permState.cam === 'denied') ? (
                      <span className="font-semibold text-red-600">
                        Enable{' '}
                        {[
                          effectiveReqs.gpsRequired && permState.geo === 'denied' ? 'Location' : '',
                          effectiveReqs.photoRequired && permState.cam === 'denied' ? 'Camera' : '',
                        ]
                          .filter(Boolean)
                          .join('/')}{' '}
                        in browser site settings
                      </span>
                    ) : (
                      <span className="text-blue-600">
                        Choose &ldquo;Allow while visiting site&rdquo; when prompted for{' '}
                        {[
                          effectiveReqs.gpsRequired ? 'location' : '',
                          effectiveReqs.photoRequired ? 'camera' : '',
                        ]
                          .filter(Boolean)
                          .join('/')}
                      </span>
                    )}
                  </div>
                )}

                {statusData.is_weekly_off_today && (
                  <div className="mt-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-800">
                    Today is a configured Weekly Off. Punches still allowed.
                  </div>
                )}

                {statusData.mandatory_holiday_today && (
                  <div className="mt-2 rounded-xl border border-purple-200 bg-purple-50 px-3 py-2 text-xs font-medium text-purple-900">
                    Mandatory Holiday Today: <strong>{statusData.mandatory_holiday_today}</strong>.
                  </div>
                )}

                {statusData.on_leave_today && (
                  <div className="mt-2 rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-800">
                    You have an approved{' '}
                    <strong>{statusData.on_leave_today.toUpperCase()}</strong> leave today.
                  </div>
                )}
              </div>
            )}

            {step === 'idle' || step === 'result' ? (
              <div className="space-y-4">
                <InstallAppBanner
                  appName={
                    user
                      ? formatTenantAppName(user.tenant_name, user.tenant_short_name)
                      : null
                  }
                  iconUrl={
                    user?.tenant_logo_url ? resolveFileUrl(user.tenant_logo_url) : null
                  }
                />
                {submittingPunch && (
                  <div className="flex items-center gap-3 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-900">
                    <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-blue-600" />
                    <span>Saving Punch {submittingPunch.toUpperCase()}…</span>
                  </div>
                )}
                {resultPunch && (
                  <div
                    className={`rounded-2xl border p-4 ${
                      resultPunch.status === 'accepted'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : resultPunch.status === 'pending'
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : 'border-red-200 bg-red-50 text-red-900'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      {resultPunch.status === 'accepted' ? (
                        <CheckCircle2 className="mt-0.5 h-6 w-6 text-emerald-600" />
                      ) : resultPunch.status === 'pending' ? (
                        <ShieldAlert className="mt-0.5 h-6 w-6 text-amber-600" />
                      ) : (
                        <XCircle className="mt-0.5 h-6 w-6 text-red-600" />
                      )}
                      <div>
                        <p className="font-bold capitalize">
                          Punch {resultPunch.type.toUpperCase()} — {resultPunch.status}
                        </p>
                        <p className="text-xs">
                          Time: {formatDisplayDateTime(resultPunch.effective_time, tz)}
                        </p>
                        <div className="mt-1 text-xs">
                          <PunchLocationBadge punch={resultPunch} />
                        </div>
                        {resultPunch.reason && (
                          <p className="mt-1 text-xs font-medium">
                            Reason: {resultPunch.reason}
                          </p>
                        )}
                        {resultPunch.flags && (
                          <p className="mt-1 text-xs font-medium">
                            Flags: {resultPunch.flags}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {statusData && effectiveReqs.photoRequired && (() => {
                  const approvedCount = statusData.employee.face_count ?? 0;
                  const pendingCount = statusData.employee.pending_face_count ?? 0;
                  const allowSelfReg = statusData.settings.allow_self_face_reg === 1;
                  const reregReq = statusData.employee.rereg_requested === 1;

                  if (approvedCount === 0) {
                    if (pendingCount > 0) {
                      return (
                        <div className="flex items-center gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
                          <Hourglass className="h-4 w-4 shrink-0 text-amber-600" />
                          <span>Waiting for Approval &middot; Checking automatically...</span>
                        </div>
                      );
                    }
                    if (allowSelfReg) {
                      return (
                        <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-xs text-blue-900 space-y-2.5">
                          <p className="font-bold">Face Registration Required</p>
                          <p>
                            Complete a quick liveness check and capture 5 clear photos to activate
                            attendance punching.
                          </p>
                          <p className="rounded-xl border border-blue-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] leading-snug text-slate-700">
                            <strong className="text-slate-900">Secure &amp; confidential.</strong>{' '}
                            By clicking <strong>Register Your Face</strong>, you consent to
                            Admin/Superadmin viewing your photos &amp; punch location.
                          </p>
                          <button
                            type="button"
                            onClick={() => setSelfRegOpen(true)}
                            className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
                          >
                            Register Your Face
                          </button>
                        </div>
                      );
                    }
                    return (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                        <p className="font-bold">Face Not Registered</p>
                        <p className="mt-0.5">
                          Ask your Admin to register your face photos before punching attendance.
                        </p>
                      </div>
                    );
                  }

                  if (reregReq) {
                    if (pendingCount > 0) {
                      return (
                        <div className="flex items-center gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
                          <Hourglass className="h-4 w-4 shrink-0 text-amber-600" />
                          <span>Waiting for Approval</span>
                        </div>
                      );
                    }
                    return (
                      <div className="rounded-2xl border border-purple-200 bg-purple-50 p-4 text-xs text-purple-900 space-y-2">
                        <p className="font-bold">Face Photo Update Requested by Admin</p>
                        <p>
                          Your daily Punch In / Punch Out continues to work normally while your new
                          photos are submitted and approved.
                        </p>
                        {allowSelfReg && (
                          <>
                            <p className="rounded-xl border border-purple-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] leading-snug text-slate-700">
                              <strong className="text-slate-900">Secure &amp; confidential.</strong>{' '}
                              By clicking <strong>Update Face Photos</strong>, you consent to
                              Admin/Superadmin viewing your photos &amp; punch location.
                            </p>
                            <button
                              type="button"
                              onClick={() => setSelfRegOpen(true)}
                              className="rounded-xl bg-purple-600 px-3 py-1.5 font-semibold text-white hover:bg-purple-700"
                            >
                              Update Face Photos
                            </button>
                          </>
                        )}
                      </div>
                    );
                  }

                  return null;
                })()}

                <div className="grid grid-cols-2 gap-3">
                  {(() => {
                    const hasFace = effectiveReqs.photoRequired
                      ? (statusData?.employee.face_count ?? 0) > 0
                      : true;
                    const wifiMatched = Boolean(wifiMatchedLoc);
                    const gpsReady = effectiveReqs.gpsRequired
                      ? Boolean(gpsPreview) ||
                        wifiMatched ||
                        (wifiFallbackAvailable && Boolean(gpsError))
                      : true;
                    const locationMissing = Boolean(
                      statusData &&
                        hasFace &&
                        effectiveReqs.gpsRequired &&
                        !gpsPreview &&
                        !wifiMatched &&
                        !(wifiFallbackAvailable && Boolean(gpsError))
                    );
                    const locationHint = gpsRefreshing ? 'Checking location…' : 'Location required';
                    const canPunchInNow = Boolean(
                      statusData && hasFace && !openPunch && !statusData.daily_completed
                    );
                    const canPunchOutNow = Boolean(statusData && hasFace && openPunch);
                    const isSaving = submittingPunch !== null;
                    const PunchIcon = effectiveReqs.photoRequired ? Camera : CheckCircle2;

                    return (
                      <>
                        <button
                          disabled={!canPunchInNow || !gpsReady || isSaving}
                          onClick={() => startPunchFlow('in')}
                          className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-emerald-600 py-6 text-white shadow-md transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                        >
                          <PunchIcon className="h-7 w-7" />
                          <span className="text-base font-bold">Punch In</span>
                          {canPunchInNow && locationMissing && (
                            <span className="text-[11px] font-medium opacity-90">
                              {locationHint}
                            </span>
                          )}
                        </button>

                        <button
                          disabled={!canPunchOutNow || !gpsReady || isSaving}
                          onClick={() => startPunchFlow('out')}
                          className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-blue-600 py-6 text-white shadow-md transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                        >
                          <PunchIcon className="h-7 w-7" />
                          <span className="text-base font-bold">Punch Out</span>
                          {canPunchOutNow && locationMissing && (
                            <span className="text-[11px] font-medium opacity-90">
                              {locationHint}
                            </span>
                          )}
                        </button>
                      </>
                    );
                  })()}
                </div>

                {statusData && statusData.today_punches.length > 0 && (() => {
                  const { sessions, exceptions } = pairAttendanceSessions(
                    statusData.today_punches,
                    tz,
                    'desc'
                  );
                  return (
                    <div className="rounded-2xl bg-white p-4 shadow-sm">
                      <h2 className="mb-2 text-xs font-semibold uppercase text-slate-500">
                        Today&apos;s Attendance
                      </h2>
                      <div className="space-y-2">
                        {sessions.map((s) => (
                          <div
                            key={s.sessionId}
                            className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-semibold text-slate-900">
                                IN {s.inTimeLabel}
                              </span>
                              <span className="mx-1.5 text-slate-400">&rarr;</span>
                              <span className="font-semibold text-slate-900">
                                {s.outPunch ? `OUT ${s.outTimeLabel}` : 'Working'}
                              </span>
                              {s.flags.length > 0 && (
                                <span className="ml-1.5 text-[11px] text-amber-700">
                                  ({s.flags.join(', ')})
                                </span>
                              )}
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2.5 py-0.5 font-semibold ${
                                s.outPunch
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-blue-100 text-blue-700'
                              }`}
                            >
                              {s.outPunch ? s.durationLabel : 'In Now'}
                            </span>
                          </div>
                        ))}
                        {exceptions.map((p) => (
                          <div
                            key={p.id}
                            className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs"
                          >
                            <div className="truncate">
                              <span className="font-bold uppercase">{p.type}</span> &middot;{' '}
                              <span>{formatDisplayTime(p.effective_time, tz)}</span>
                              {p.reason && (
                                <span className="text-slate-500"> &middot; {p.reason}</span>
                              )}
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 font-semibold capitalize ${
                                p.status === 'pending'
                                  ? 'bg-amber-100 text-amber-700'
                                  : 'bg-red-100 text-red-700'
                              }`}
                            >
                              {p.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="rounded-2xl bg-slate-900 p-4 text-white shadow-lg">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-sm font-bold uppercase tracking-wide text-blue-300">
                    Punch {punchType}
                  </span>
                  <button
                    onClick={() => {
                      stopCamera();
                      setStep('idle');
                    }}
                    className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                </div>

                {step === 'gps' && (
                  <p className="py-12 text-center text-sm text-slate-300">
                    Acquiring high-accuracy GPS coordinates...
                  </p>
                )}

                {step === 'models' && (
                  <p className="py-12 text-center text-sm text-slate-300">
                    Starting camera &amp; loading face verification models...
                  </p>
                )}

                {(step === 'capturing' ||
                  step === 'liveness' ||
                  step === 'matching' ||
                  step === 'submitting') && (
                  <div className="space-y-3">
                    <div className="relative mx-auto w-full max-w-[300px] overflow-hidden rounded-2xl bg-black">
                      <video
                        ref={videoRef}
                        playsInline
                        muted
                        className="h-60 w-full scale-x-[-1] object-cover"
                      />
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <div className="h-44 w-36 rounded-full border-2 border-dashed border-sky-400/80" />
                      </div>
                    </div>

                    {step === 'capturing' && (
                      <div className="flex items-center justify-center gap-3 rounded-xl bg-slate-800 p-3">
                        <FaceGuideAvatar pose="straight" size={44} />
                        <div className="text-left">
                          <p className="text-xs font-semibold text-sky-400">Fast Punch</p>
                          <p className="mt-0.5 text-sm font-semibold">
                            {liveHint || 'Look straight into the oval...'}
                          </p>
                        </div>
                      </div>
                    )}

                    {step === 'liveness' && (
                      <div className="flex items-center justify-center gap-3 rounded-xl bg-slate-800 p-3">
                        <FaceGuideAvatar
                          pose={
                            liveHint.toLowerCase().includes('straight') ? 'straight' : challenge
                          }
                          size={48}
                        />
                        <div className="text-left">
                          <p className="text-xs font-semibold text-sky-400">
                            Attempt {attempt} / {LIVENESS_MAX_ATTEMPTS} &middot; {secondsLeft}s
                          </p>
                          <p className="mt-0.5 text-base font-bold">
                            {liveHint || getChallengeLabel(challenge)}
                          </p>
                        </div>
                      </div>
                    )}

                    {step === 'matching' && (
                      <p className="text-center text-sm text-sky-300">
                        {statusData?.settings.liveness_required === 0
                          ? 'Face captured! Matching face descriptor...'
                          : 'Liveness verified! Matching face descriptor...'}
                      </p>
                    )}

                    {step === 'submitting' && (
                      <p className="text-center text-sm text-emerald-300">
                        Uploading selfie &amp; verifying with server...
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {tab === 'history' && (() => {
          const { sessions, exceptions } = pairAttendanceSessions(history, tz, 'desc');
          return (
            <div className="space-y-2">
              {leaveHistory.map((le) => (
                <div
                  key={`emp-leave-${le.leave_request_id}-${le.date_ymd}`}
                  className="flex items-center justify-between gap-2 rounded-2xl border border-teal-200 bg-teal-50/60 p-3.5 shadow-sm"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-teal-950">
                      <span className="text-xs font-medium text-teal-700">{le.date}</span>
                      <span>&middot;</span>
                      <span>On Leave ({le.leave_short})</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-teal-800">
                      {le.is_half_day
                        ? `Half Day (${le.half_day_session === 'second_half' ? 'Second Half' : 'First Half'})`
                        : le.leave_full}
                      {le.apply_comment ? ` · ${le.apply_comment}` : ''}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-teal-100 px-2.5 py-0.5 text-xs font-semibold text-teal-800">
                    {formatLeaveDays(le.days_value)}{' '}
                    {le.days_value === 1 || le.days_value === 0.5 ? 'day' : 'days'}
                  </span>
                </div>
              ))}
              {sessions.map((s) => (
                <div
                  key={s.sessionId}
                  className="flex items-center justify-between gap-2 rounded-2xl bg-white p-3.5 shadow-sm"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                      <span className="text-xs font-medium text-slate-500">{s.dateStr}</span>
                      <span>&middot;</span>
                      <span>{s.inTimeLabel}</span>
                      <span className="text-slate-400">&rarr;</span>
                      <span>{s.outPunch ? s.outTimeLabel : 'Open'}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <PunchLocationBadge punch={s.inPunch} prefix="In: " compact />
                      {s.outPunch && (
                        <>
                          <span>&middot;</span>
                          <PunchLocationBadge punch={s.outPunch} prefix="Out: " compact />
                        </>
                      )}
                    </div>
                    {(s.flags.length > 0 || s.isManual) && (
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {s.flags.join(', ')}
                        {s.isManual ? (s.flags.length > 0 ? ' · Manual' : 'Manual') : ''}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        s.outPunch
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-blue-50 text-blue-700'
                      }`}
                    >
                      {s.outPunch ? s.durationLabel : 'Working'}
                    </span>
                    <div className="flex items-center gap-2">
                      {s.inPunch?.selfie_url && (
                        <a
                          href={resolveFileUrl(s.inPunch.selfie_url)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-blue-600 underline"
                        >
                          In Selfie
                        </a>
                      )}
                      {s.outPunch?.selfie_url && (
                        <a
                          href={resolveFileUrl(s.outPunch.selfie_url)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] text-blue-600 underline"
                        >
                          Out Selfie
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {exceptions.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 rounded-2xl bg-white p-3.5 shadow-sm"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-bold uppercase">
                        {p.type}
                      </span>
                      <span className="text-sm font-semibold text-slate-900">
                        {formatDisplayDateTime(p.effective_time, tz)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      {p.reason || 'Exception'}
                      {p.flags ? ` · ${p.flags}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${
                        p.status === 'pending'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {p.status}
                    </span>
                    {p.selfie_url && (
                      <a
                        href={resolveFileUrl(p.selfie_url)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-blue-600 underline"
                      >
                        Selfie
                      </a>
                    )}
                  </div>
                </div>
              ))}
              {history.length === 0 && leaveHistory.length === 0 && (
                <div className="rounded-2xl bg-white p-8 text-center text-sm text-slate-500">
                  No attendance punches recorded yet.
                </div>
              )}
            </div>
          );
        })()}

        {tab === 'leave' &&
          (statusData?.leave_enabled || statusData?.settings.sa_leave_control === 1) && (
            <EmployeeLeaveTab
              timezone={tz}
              tenantName={user.tenant_name || 'Organization'}
              tenantAddress={user.tenant_address}
              tenantGst={user.tenant_gst}
              tenantLogoUrl={user.tenant_logo_url}
            />
          )}
      </main>

      <nav className="fixed bottom-0 left-0 right-0 z-20 mx-auto flex max-w-lg border-t border-slate-200 bg-white">
        <button
          onClick={() => setTab('punch')}
          className={`flex flex-1 flex-col items-center py-2.5 text-xs font-semibold ${
            tab === 'punch' ? 'text-blue-600' : 'text-slate-500'
          }`}
        >
          <Camera className="mb-0.5 h-5 w-5" />
          Punch
        </button>
        {(statusData?.leave_enabled || statusData?.settings.sa_leave_control === 1) && (
          <button
            onClick={() => setTab('leave')}
            className={`flex flex-1 flex-col items-center py-2.5 text-xs font-semibold ${
              tab === 'leave' ? 'text-blue-600' : 'text-slate-500'
            }`}
          >
            <CalendarDays className="mb-0.5 h-5 w-5" />
            Leave
          </button>
        )}
        <button
          onClick={() => setTab('history')}
          className={`flex flex-1 flex-col items-center py-2.5 text-xs font-semibold ${
            tab === 'history' ? 'text-blue-600' : 'text-slate-500'
          }`}
        >
          <History className="mb-0.5 h-5 w-5" />
          History
        </button>
      </nav>

      <EmployeeFaceSelfRegModal
        open={selfRegOpen}
        isRereg={(statusData?.employee.face_count ?? 0) > 0}
        onClose={() => setSelfRegOpen(false)}
        onSubmitted={loadData}
      />

      {dobModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveDob}
            className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cake className="h-5 w-5 text-pink-500" />
                <h2 className="text-base font-bold text-slate-900">Date of Birth</h2>
              </div>
              <button
                type="button"
                onClick={() => setDobModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Add your birthday to receive a greeting when you open the portal on your special day.
            </p>
            {dobError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {dobError}
              </div>
            )}
            <label className="block text-xs font-medium text-slate-700">
              Date of Birth {dobInput ? `(${formatDobDisplay(dobInput)})` : ''}
              <input
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={dobInput}
                onChange={(e) => setDobInput(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </label>
            <div className="flex items-center justify-end gap-2">
              {dobInput && (
                <button
                  type="button"
                  disabled={savingDob}
                  onClick={() => setDobInput('')}
                  className="mr-auto text-xs font-medium text-slate-500 hover:text-red-600"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setDobModalOpen(false)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingDob}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingDob ? 'Saving...' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
