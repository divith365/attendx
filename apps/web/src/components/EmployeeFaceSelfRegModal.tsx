'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { MIN_REGISTRATION_QUALITY_SCORE } from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { ensureDeviceId, getDeviceFingerprint } from '@/lib/device-id';
import { FaceGuideAvatar } from '@/components/FaceGuideAvatar';
import { getQualityBadge, REGISTRATION_POSE_STEPS } from '@/lib/face-quality-ui';
import {
  checkLiveRegistrationQuality,
  extractVerifiedRegistrationFace,
  getFaceApi,
  type FrameQualityReport,
} from '@/lib/face-api-client';
import {
  createLivenessTracker,
  evaluateLivenessFrame,
  getChallengeLabel,
  getFaceLandmarker,
  pickRandomChallenge,
  type LivenessChallengeType,
} from '@/lib/liveness-client';

interface CapturedSelfFace {
  blob: Blob;
  previewUrl: string;
  descriptor: number[];
  qualityScore: number;
}

const SELF_REG_LIVENESS_MS = 10_000;

export function EmployeeFaceSelfRegModal({
  open,
  isRereg = false,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  isRereg?: boolean;
  onClose: () => void;
  onSubmitted: () => Promise<void>;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cancelRef = useRef(false);

  const [phase, setPhase] = useState<'loading' | 'liveness' | 'capture'>('loading');
  const [challenge, setChallenge] = useState<LivenessChallengeType>('blink');
  const [livenessHint, setLivenessHint] = useState('Starting camera...');
  const [livenessTimedOut, setLivenessTimedOut] = useState(false);
  const [livenessPassed, setLivenessPassed] = useState(false);

  const [liveQuality, setLiveQuality] = useState<FrameQualityReport | null>(null);
  const [captured, setCaptured] = useState<CapturedSelfFace[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [livenessRunId, setLivenessRunId] = useState(0);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      cancelRef.current = true;
      stopCamera();
      return;
    }

    cancelRef.current = false;
    setPhase('loading');
    setLivenessPassed(false);
    setLivenessTimedOut(false);
    setLiveQuality(null);
    setCaptured([]);
    setError(null);

    let mounted = true;
    (async () => {
      try {
        const [stream] = await Promise.all([
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false,
          }),
          getFaceApi(),
          getFaceLandmarker(),
        ]);
        if (!mounted || cancelRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setPhase('liveness');
        setTimeout(() => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          }
        }, 80);
        setLivenessRunId((n) => n + 1);
      } catch (err) {
        if (!mounted) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Camera or face models failed to load. Allow camera access and retry.'
        );
      }
    })();

    return () => {
      mounted = false;
      cancelRef.current = true;
      stopCamera();
    };
  }, [open]);

  // Run MediaPipe liveness challenge whenever entering liveness phase
  useEffect(() => {
    if (!open || phase !== 'liveness' || livenessRunId === 0) return;

    let active = true;
    const ch = pickRandomChallenge();
    setChallenge(ch);
    setLivenessTimedOut(false);
    setLivenessHint(getChallengeLabel(ch));

    (async () => {
      try {
        const landmarker = await getFaceLandmarker();
        const video = videoRef.current;
        if (!video || !active) return;

        const readyDeadline = performance.now() + 2500;
        while ((video.readyState < 2 || video.videoWidth === 0) && performance.now() < readyDeadline) {
          if (!active) return;
          await new Promise((r) => setTimeout(r, 50));
        }

        const tracker = createLivenessTracker();
        const deadline = performance.now() + SELF_REG_LIVENESS_MS;
        while (performance.now() < deadline && active) {
          const t0 = performance.now();
          if (video.readyState >= 2) {
            const { passed, metrics } = evaluateLivenessFrame(
              landmarker,
              video,
              performance.now(),
              ch,
              tracker
            );
            if (!active) return;
            setLivenessHint(
              metrics.faceDetected ? getChallengeLabel(ch) : 'Center your face clearly in the oval'
            );
            if (passed) {
              setLivenessPassed(true);
              setPhase('capture');
              return;
            }
          }
          const elapsed = performance.now() - t0;
          await new Promise((r) => setTimeout(r, Math.max(16, 40 - elapsed)));
        }
        if (active) {
          setLivenessTimedOut(true);
          setLivenessHint('Liveness check timed out. Tap Retry Check and try again.');
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Liveness check failed');
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [open, phase, livenessRunId]);

  const allCaptured = captured.length >= 5;

  // Live quality monitor during photo capture step (stops once all 5 photos are captured; resumes if one is deleted)
  useEffect(() => {
    if (!open || phase !== 'capture' || allCaptured) {
      if (allCaptured) setLiveQuality(null);
      return;
    }
    let active = true;
    const timer = window.setInterval(async () => {
      if (!active || !videoRef.current || videoRef.current.readyState < 2) return;
      try {
        const q = await checkLiveRegistrationQuality(videoRef.current);
        if (active) setLiveQuality(q);
      } catch {
        // Ignore transient detection frame errors
      }
    }, 650);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, phase, allCaptured]);

  // Ensure video stream remains attached across phase transitions
  useEffect(() => {
    if (videoRef.current && streamRef.current && videoRef.current.srcObject !== streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [phase]);

  const handleClose = () => {
    captured.forEach((c) => URL.revokeObjectURL(c.previewUrl));
    stopCamera();
    onClose();
  };

  const capturePhoto = async () => {
    if (!videoRef.current || captured.length >= 5 || !liveQuality?.ok) return;
    setError(null);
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
      if (!ctx) throw new Error('Camera frame unavailable');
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
      setError(err instanceof Error ? err.message : 'Photo quality too low — please retake');
    } finally {
      setCapturing(false);
    }
  };

  const handleSubmit = async () => {
    if (!livenessPassed || captured.length < 5) return;
    setSubmitting(true);
    setError(null);
    try {
      const devId = await ensureDeviceId().catch(() => '');
      const fd = new FormData();
      fd.append('liveness', 'true');
      fd.append('consent', 'true');
      fd.append('descriptors', JSON.stringify(captured.map((c) => c.descriptor)));
      fd.append('quality_scores', JSON.stringify(captured.map((c) => c.qualityScore)));
      fd.append('device_meta', JSON.stringify(getDeviceFingerprint()));
      captured.forEach((c, idx) => fd.append('photos', c.blob, `self-reg-${idx + 1}.jpg`));
      await apiRequest('/api/me/faces', {
        method: 'POST',
        headers: devId ? { 'X-Device-Id': devId } : undefined,
        body: fd,
      });
      captured.forEach((c) => URL.revokeObjectURL(c.previewUrl));
      stopCamera();
      await onSubmitted();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to submit face photos');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="max-h-[92vh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              {isRereg ? 'Update Your Face Photos' : 'Self-Register Your Face'}
            </h3>
            <p className="text-xs text-slate-500">
              Step 1: Live face check &bull; Step 2: Capture 5 clear photos (score &ge;{' '}
              {MIN_REGISTRATION_QUALITY_SCORE}).
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-xs font-semibold text-slate-500 hover:text-slate-700"
          >
            Cancel
          </button>
        </div>

        <div className="relative overflow-hidden rounded-xl bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            className="aspect-[4/3] w-full scale-x-[-1] object-cover"
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div
              className={`h-44 w-36 rounded-full border-2 border-dashed ${
                phase === 'capture' && (allCaptured || liveQuality?.ok)
                  ? 'border-emerald-400'
                  : 'border-amber-400/90'
              }`}
            />
          </div>

          {phase === 'loading' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/60 px-4 text-center text-xs font-semibold text-white">
              <span className="animate-pulse text-sky-300">Liveness Verification:</span>
              <span>Starting camera &amp; face check...</span>
            </div>
          )}

          {phase === 'liveness' && (
            <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-center gap-2.5 rounded-lg bg-black/75 px-3 py-2 text-xs font-semibold text-white">
              <FaceGuideAvatar pose={challenge} size={36} />
              <span>{livenessHint}</span>
            </div>
          )}

          {phase === 'capture' && !allCaptured && (
            <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-center gap-2.5 rounded-lg bg-black/75 px-3 py-1.5 text-[11px] font-semibold text-white">
              <FaceGuideAvatar pose={REGISTRATION_POSE_STEPS[captured.length].pose} size={34} />
              <span>{REGISTRATION_POSE_STEPS[captured.length].label}</span>
            </div>
          )}
        </div>

        {phase === 'loading' && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
            <span className="flex items-center gap-1.5 font-semibold">
              <ShieldCheck className="h-4 w-4 shrink-0 animate-pulse text-blue-600" />
              <span className="animate-pulse">Liveness Verification:</span>
              <span>Preparing camera...</span>
            </span>
          </div>
        )}

        {phase === 'liveness' && (
          <div
            className={`rounded-xl border p-3 text-xs ${
              livenessTimedOut
                ? 'border-amber-300 bg-amber-50 text-amber-900'
                : 'border-blue-200 bg-blue-50 text-blue-900'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold">
                <ShieldCheck
                  className={`h-4 w-4 shrink-0 ${
                    livenessTimedOut ? 'text-amber-600' : 'animate-pulse text-blue-600'
                  }`}
                />
                <span>
                  <span className={livenessTimedOut ? '' : 'animate-pulse'}>
                    Liveness Verification:
                  </span>{' '}
                  {livenessTimedOut ? 'Timed out' : getChallengeLabel(challenge)}
                </span>
              </span>
              {livenessTimedOut && (
                <button
                  type="button"
                  onClick={() => setLivenessRunId((n) => n + 1)}
                  className="inline-flex shrink-0 animate-pulse items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm ring-2 ring-amber-300 hover:bg-amber-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Retry
                </button>
              )}
            </div>
          </div>
        )}

        {phase === 'capture' && (
          <>
            <div className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              {allCaptured
                ? 'All 5 photos captured! Review thumbnails below and submit, or delete any photo to retake.'
                : 'Liveness verified! Capture 5 clear photos.'}
            </div>

            {!allCaptured && liveQuality && (
              <div
                className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                  liveQuality.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                <span className="mr-2 font-bold">Quality: {liveQuality.qualityScore}/100</span>
                {liveQuality.ok
                  ? `Ready to capture (min ${MIN_REGISTRATION_QUALITY_SCORE}).`
                  : liveQuality.issues.join(' ')}
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">
                Captured: {captured.length} / 5 (5 required, score &ge;{' '}
                {MIN_REGISTRATION_QUALITY_SCORE})
              </span>
              <button
                type="button"
                disabled={capturing || allCaptured || !liveQuality?.ok}
                onClick={capturePhoto}
                title={
                  !allCaptured && !liveQuality?.ok
                    ? `Quality score must be at least ${MIN_REGISTRATION_QUALITY_SCORE}/100 to capture`
                    : undefined
                }
                className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Camera className="h-4 w-4" />
                {allCaptured
                  ? '5 / 5 Captured'
                  : capturing
                    ? 'Checking...'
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
                        alt={`Selfie ${idx + 1}`}
                        className="h-14 w-full rounded-lg object-cover"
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

            <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-snug text-slate-600">
              <strong>Secure &amp; confidential.</strong> Clicking{' '}
              <strong>Submit for Admin Approval</strong> confirms your consent for
              Admin/Superadmin to view your photos &amp; punch location.
            </p>

            <button
              type="button"
              disabled={submitting || !livenessPassed || !allCaptured}
              onClick={handleSubmit}
              className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {submitting
                ? 'Submitting...'
                : !allCaptured
                  ? `Capture ${5 - captured.length} More Photo${5 - captured.length === 1 ? '' : 's'} to Submit`
                  : 'Submit for Admin Approval'}
            </button>
          </>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
