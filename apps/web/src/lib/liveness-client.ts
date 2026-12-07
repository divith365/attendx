'use client';

import type { FaceLandmarker } from '@mediapipe/tasks-vision';

export type LivenessChallengeType = 'blink' | 'turn_left' | 'turn_right';

export interface LivenessMetrics {
  ear: number;
  yawRatio: number;
  faceDetected: boolean;
  isFrontal: boolean;
}

let landmarkerInstance: FaceLandmarker | null = null;
let landmarkerPromise: Promise<FaceLandmarker> | null = null;

export async function getFaceLandmarker(): Promise<FaceLandmarker> {
  if (landmarkerInstance) return landmarkerInstance;
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const vision = await import('@mediapipe/tasks-vision');
      const filesetResolver = await vision.FilesetResolver.forVisionTasks(
        '/models/mediapipe/wasm'
      );
      landmarkerInstance = await vision.FaceLandmarker.createFromOptions(filesetResolver, {
        baseOptions: {
          modelAssetPath: '/models/mediapipe/face_landmarker.task',
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numFaces: 1,
      }).catch(async () => {
        // Fallback to CPU delegate if WebGL GPU delegate unavailable
        return vision.FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath: '/models/mediapipe/face_landmarker.task',
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
        });
      });
      return landmarkerInstance;
    })();
  }
  return landmarkerPromise;
}

function dist2d(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function eyeAspectRatio(
  landmarks: Array<{ x: number; y: number }>,
  idx: [number, number, number, number, number, number]
): number {
  const [p1, p2, p3, p4, p5, p6] = idx.map((i) => landmarks[i]);
  const v1 = dist2d(p2, p6);
  const v2 = dist2d(p3, p5);
  const h = dist2d(p1, p4);
  return h > 0 ? (v1 + v2) / (2 * h) : 0.3;
}

export function pickRandomChallenge(): LivenessChallengeType {
  const options: LivenessChallengeType[] = ['blink', 'turn_left', 'turn_right'];
  return options[Math.floor(Math.random() * options.length)];
}

export function getChallengeLabel(challenge: LivenessChallengeType): string {
  switch (challenge) {
    case 'blink':
      return 'Blink both eyes naturally';
    case 'turn_left':
      return 'Slowly turn your head slightly left';
    case 'turn_right':
      return 'Slowly turn your head slightly right';
  }
}

export interface LivenessTrackerState {
  sawBlinkDip: boolean;
  baselineEar: number | null;
  baselineYaw: number | null;
}

export function createLivenessTracker(): LivenessTrackerState {
  return { sawBlinkDip: false, baselineEar: null, baselineYaw: null };
}

export function evaluateLivenessFrame(
  landmarker: FaceLandmarker,
  video: HTMLVideoElement,
  timestampMs: number,
  challenge: LivenessChallengeType,
  tracker: LivenessTrackerState
): { passed: boolean; metrics: LivenessMetrics } {
  const result = landmarker.detectForVideo(video, timestampMs);
  const landmarks = result.faceLandmarks?.[0];

  if (!landmarks || landmarks.length < 460) {
    return {
      passed: false,
      metrics: { ear: 0, yawRatio: 0.5, faceDetected: false, isFrontal: false },
    };
  }

  const leftEar = eyeAspectRatio(landmarks, [33, 160, 158, 133, 153, 144]);
  const rightEar = eyeAspectRatio(landmarks, [362, 385, 387, 263, 373, 380]);
  const ear = (leftEar + rightEar) / 2;

  // Nose tip (1) relative to outer cheek/temple landmarks (234 & 454)
  const nose = landmarks[1];
  const leftEdge = landmarks[234];
  const rightEdge = landmarks[454];
  const span = Math.abs(rightEdge.x - leftEdge.x);
  const yawRatio = span > 0.01 ? (nose.x - Math.min(leftEdge.x, rightEdge.x)) / span : 0.5;
  const isFrontal = yawRatio >= 0.41 && yawRatio <= 0.59;

  if (tracker.baselineYaw === null && yawRatio > 0.34 && yawRatio < 0.66) {
    tracker.baselineYaw = yawRatio;
  }
  if (!tracker.sawBlinkDip && ear > 0.18) {
    tracker.baselineEar =
      tracker.baselineEar === null ? ear : Math.max(tracker.baselineEar, ear);
  }

  let passed = false;
  if (challenge === 'blink') {
    const refEar = tracker.baselineEar ?? ear;
    const dipThreshold = Math.min(0.24, Math.max(0.16, refEar * 0.78));
    const reopenThreshold = Math.min(0.26, Math.max(0.19, refEar * 0.88));
    if (ear < dipThreshold) {
      tracker.sawBlinkDip = true;
    } else if (tracker.sawBlinkDip && ear >= reopenThreshold) {
      passed = true;
    }
  } else if (challenge === 'turn_left') {
    const baseYaw = tracker.baselineYaw ?? 0.5;
    if (yawRatio > Math.min(0.62, baseYaw + 0.08)) {
      passed = true;
    }
  } else if (challenge === 'turn_right') {
    const baseYaw = tracker.baselineYaw ?? 0.5;
    if (yawRatio < Math.max(0.38, baseYaw - 0.08)) {
      passed = true;
    }
  }

  return {
    passed,
    metrics: { ear, yawRatio, faceDetected: true, isFrontal },
  };
}
