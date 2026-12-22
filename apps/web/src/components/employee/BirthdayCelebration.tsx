'use client';

import { useEffect, useRef, useState } from 'react';
import { Cake, PartyPopper, Sparkles } from 'lucide-react';
import type { GreetingEffect } from '@attendance/shared';

interface GreetingCelebrationBannerProps {
  storageKey?: string;
  title: string;
  message?: string | null;
  effect?: GreetingEffect;
  variant?: 'birthday' | 'festival';
  previewTrigger?: number;
}

interface BirthdayCelebrationProps {
  userId: string;
  userName: string;
  localDateStr: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rotation: number;
  vr: number;
  alpha: number;
}

const CONFETTI_COLORS = [
  '#f43f5e',
  '#f59e0b',
  '#10b981',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#eab308',
];

const BALLOONS = [
  { left: '8%', delay: '0s', duration: '11s', color: '#f43f5e', size: 34 },
  { left: '22%', delay: '2.4s', duration: '13s', color: '#f59e0b', size: 28 },
  { left: '40%', delay: '1.1s', duration: '12s', color: '#3b82f6', size: 32 },
  { left: '58%', delay: '3.6s', duration: '14s', color: '#10b981', size: 30 },
  { left: '76%', delay: '0.7s', duration: '11.5s', color: '#ec4899', size: 34 },
  { left: '90%', delay: '2.9s', duration: '12.5s', color: '#8b5cf6', size: 28 },
];

export function GreetingCelebrationBanner({
  storageKey,
  title,
  message,
  effect = 'both',
  variant = 'festival',
  previewTrigger = 0,
}: GreetingCelebrationBannerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [burstKey, setBurstKey] = useState(0);
  const [showCanvas, setShowCanvas] = useState(false);

  const hasConfetti = effect === 'both' || effect === 'confetti';
  const hasBalloons = effect === 'both' || effect === 'balloons';

  useEffect(() => {
    if (!hasConfetti || !storageKey) return;
    try {
      if (!window.localStorage.getItem(storageKey)) {
        window.localStorage.setItem(storageKey, '1');
        setShowCanvas(true);
        setBurstKey((k) => k + 1);
      }
    } catch {
      setShowCanvas(true);
      setBurstKey((k) => k + 1);
    }
  }, [hasConfetti, storageKey]);

  useEffect(() => {
    if (previewTrigger > 0 && hasConfetti) {
      setShowCanvas(true);
      setBurstKey((k) => k + 1);
    }
  }, [previewTrigger, hasConfetti]);

  useEffect(() => {
    if (!showCanvas || burstKey === 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    const particles: Particle[] = [];
    const origins = [
      { x: width * 0.2, y: height * 0.85, baseAngle: -Math.PI / 3 },
      { x: width * 0.8, y: height * 0.85, baseAngle: (-2 * Math.PI) / 3 },
    ];
    for (const origin of origins) {
      for (let i = 0; i < 45; i++) {
        const angle = origin.baseAngle + (Math.random() - 0.5) * 0.9;
        const speed = 7 + Math.random() * 9;
        particles.push({
          x: origin.x,
          y: origin.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: 5 + Math.random() * 6,
          color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          rotation: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 0.25,
          alpha: 1,
        });
      }
    }

    let rafId = 0;
    let frame = 0;
    const maxFrames = 190;

    const tick = () => {
      frame++;
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.24;
        p.vx *= 0.99;
        p.rotation += p.vr;
        if (frame > maxFrames - 40) {
          p.alpha = Math.max(0, p.alpha - 0.025);
        }
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        ctx.restore();
      }
      if (frame < maxFrames) {
        rafId = requestAnimationFrame(tick);
      } else {
        setShowCanvas(false);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [showCanvas, burstKey]);

  const gradientClass =
    variant === 'birthday'
      ? 'from-rose-500 via-pink-500 to-amber-500'
      : 'from-indigo-600 via-purple-600 to-amber-500';
  const IconComp = variant === 'birthday' ? Cake : PartyPopper;

  return (
    <>
      {hasBalloons && (
        <>
          <style>{`
            @keyframes att-balloon-float {
              0% {
                transform: translateY(105vh) translateX(0px) rotate(-4deg);
                opacity: 0;
              }
              10% {
                opacity: 0.72;
              }
              50% {
                transform: translateY(45vh) translateX(14px) rotate(4deg);
                opacity: 0.72;
              }
              90% {
                opacity: 0.65;
              }
              100% {
                transform: translateY(-18vh) translateX(-10px) rotate(-3deg);
                opacity: 0;
              }
            }
          `}</style>
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-40 overflow-hidden"
          >
            {BALLOONS.map((b, idx) => (
              <div
                key={idx}
                style={{
                  left: b.left,
                  bottom: '-60px',
                  animation: `att-balloon-float ${b.duration} linear ${b.delay} infinite`,
                }}
                className="absolute flex flex-col items-center"
              >
                <div
                  style={{
                    width: `${b.size}px`,
                    height: `${Math.round(b.size * 1.2)}px`,
                    backgroundColor: b.color,
                  }}
                  className="rounded-full shadow-md"
                />
                <div className="h-6 w-px bg-slate-400/50" />
              </div>
            ))}
          </div>
        </>
      )}

      {showCanvas && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-50 h-full w-full"
        />
      )}

      <div
        className={`relative overflow-hidden rounded-2xl bg-gradient-to-r ${gradientClass} p-4 text-white shadow-md`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/20 backdrop-blur-sm">
              <IconComp className="h-6 w-6 text-white" />
            </div>
            <div>
              <p className="text-base font-extrabold leading-snug">{title}</p>
              {message && <p className="text-xs text-white/90">{message}</p>}
            </div>
          </div>
          {hasConfetti && (
            <button
              type="button"
              onClick={() => {
                setShowCanvas(true);
                setBurstKey((k) => k + 1);
              }}
              title="Celebrate again"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/20 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-white/30"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Pop
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export function BirthdayCelebration({
  userId,
  userName,
  localDateStr,
}: BirthdayCelebrationProps) {
  const firstName = userName.trim().split(/\s+/)[0] || userName;
  return (
    <GreetingCelebrationBanner
      storageKey={`att_bday_pop_${userId}_${localDateStr}`}
      title={`Happy Birthday, ${firstName}! 🎉`}
      message="Wishing you a wonderful day and a great year ahead!"
      effect="both"
      variant="birthday"
    />
  );
}
