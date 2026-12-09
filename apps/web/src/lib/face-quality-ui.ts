import { MIN_REGISTRATION_QUALITY_SCORE } from '@attendance/shared';
import type { FaceGuidePose } from '@/components/FaceGuideAvatar';

export const REGISTRATION_POSE_STEPS: Array<{ pose: FaceGuidePose; label: string }> = [
  { pose: 'straight', label: 'Photo 1/5: Look straight at the camera' },
  { pose: 'turn_left', label: 'Photo 2/5: Turn slightly left (~10°)' },
  { pose: 'turn_right', label: 'Photo 3/5: Turn slightly right (~10°)' },
  { pose: 'straight', label: 'Photo 4/5: Look straight (natural expression)' },
  { pose: 'turn_left', label: 'Photo 5/5: Slight angle or alternate lighting' },
];

export function getQualityBadge(score: number | null | undefined): {
  label: string;
  className: string;
} {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return { label: 'N/A', className: 'bg-slate-100 text-slate-600' };
  }
  const rounded = Math.round(score);
  if (rounded >= MIN_REGISTRATION_QUALITY_SCORE) {
    return { label: `${rounded}/100 Good`, className: 'bg-emerald-100 text-emerald-800' };
  }
  if (rounded >= 60) {
    return { label: `${rounded}/100 Fair`, className: 'bg-amber-100 text-amber-800' };
  }
  return { label: `${rounded}/100 Low`, className: 'bg-red-100 text-red-700' };
}
