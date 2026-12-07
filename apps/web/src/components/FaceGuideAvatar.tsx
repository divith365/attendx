'use client';

export type FaceGuidePose = 'straight' | 'blink' | 'turn_left' | 'turn_right';

/**
 * Compact animated SVG face avatar showing the target pose (blink, slight left/right turn, or straight).
 */
export function FaceGuideAvatar({
  pose,
  size = 44,
  className = '',
}: {
  pose: FaceGuidePose;
  size?: number;
  className?: string;
}) {
  const featuresAnimClass =
    pose === 'turn_left'
      ? 'animate-face-turn-left'
      : pose === 'turn_right'
        ? 'animate-face-turn-right'
        : '';

  const eyeAnimClass = pose === 'blink' ? 'animate-face-blink' : '';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {/* Subtle circular backdrop */}
      <circle cx="24" cy="24" r="22" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.5" strokeOpacity="0.65" />

      {/* Directional turn chevrons */}
      {pose === 'turn_left' && (
        <path
          d="M9.5 21L6 24L9.5 27"
          stroke="#38bdf8"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="animate-face-arrow-left"
        />
      )}
      {pose === 'turn_right' && (
        <path
          d="M38.5 21L42 24L38.5 27"
          stroke="#38bdf8"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="animate-face-arrow-right"
        />
      )}

      {/* Head silhouette */}
      <ellipse
        cx="24"
        cy="24.5"
        rx="11"
        ry="13.5"
        fill="#1e293b"
        stroke="#94a3b8"
        strokeWidth="1.4"
      />

      {/* Inner facial features shift together for left/right turn */}
      <g className={featuresAnimClass}>
        {/* Brows */}
        <path
          d="M17.5 19.2Q19.5 18 21.5 19"
          stroke="#cbd5e1"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path
          d="M26.5 19Q28.5 18 30.5 19.2"
          stroke="#cbd5e1"
          strokeWidth="1.2"
          strokeLinecap="round"
        />

        {/* Eyes */}
        <ellipse
          cx="19.5"
          cy="22"
          rx="1.8"
          ry="1.7"
          fill="#f8fafc"
          className={eyeAnimClass}
        />
        <ellipse
          cx="28.5"
          cy="22"
          rx="1.8"
          ry="1.7"
          fill="#f8fafc"
          className={eyeAnimClass}
        />

        {/* Nose */}
        <path
          d="M24 22.5V27L22.6 27.7"
          stroke="#94a3b8"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Mouth */}
        <path
          d="M20.8 31.2Q24 33 27.2 31.2"
          stroke="#cbd5e1"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
