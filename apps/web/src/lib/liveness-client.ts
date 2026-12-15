'use client';

import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { getFaceApi } from '@/lib/face-api-client';

export type LivenessChallengeType = 'blink' | 'turn_left' | 'turn_right';

export interface LivenessMetrics {
  ear: number;
  yawRatio: number;
  faceDetected: boolean;
  isFrontal: boolean;
}

type FaceApiModule = Awaited<ReturnType<typeof getFaceApi>>;

export type LivenessDetector =
  | { engine: 'mediapipe'; landmarker: FaceLandmarker }
  | { engine: 'faceapi'; faceapi: FaceApiModule };

let detectorInstance: LivenessDetector | null = null;
let detectorPromise: Promise<LivenessDetector> | null = null;
let faceApiFrameCanvas: HTMLCanvasElement | null = null;

function isWasmOrAbortError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /WebAssembly|CompileError|RuntimeError|Aborted\(/i.test(msg);
}

async function initMediaPipeLandmarker(): Promise<FaceLandmarker> {
  const vision = await import('@mediapipe/tasks-vision');
  const filesetResolver = await vision.FilesetResolver.forVisionTasks(
    '/models/mediapipe/wasm'
  );
  try {
    return await vision.FaceLandmarker.createFromOptions(filesetResolver, {
      baseOptions: {
        modelAssetPath: '/models/mediapipe/face_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
  } catch (gpuErr) {
    // Skip CPU retry if the WASM binary itself failed to compile/validate
    if (isWasmOrAbortError(gpuErr)) {
      throw gpuErr;
    }
    return await vision.FaceLandmarker.createFromOptions(filesetResolver, {
      baseOptions: {
        modelAssetPath: '/models/mediapipe/face_landmarker.task',
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
  }
}

export async function getFaceLandmarker(): Promise<LivenessDetector> {
  if (detectorInstance) return detectorInstance;
  if (!detectorPromise) {
    detectorPromise = (async (): Promise<LivenessDetector> => {
      try {
        const landmarker = await initMediaPipeLandmarker();
        detectorInstance = { engine: 'mediapipe', landmarker };
        return detectorInstance;
      } catch (mpErr) {
        console.warn(
          'MediaPipe liveness unavailable, falling back to face-api landmarks:',
          mpErr
        );
        const faceapi = await getFaceApi();
        detectorInstance = { engine: 'faceapi', faceapi };
        return detectorInstance;
      }
    })().catch((err) => {
      detectorPromise = null;
      throw err;
    });
  }
  return detectorPromise;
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

function evaluateTracker(
  ear: number,
  yawRatio: number,
  challenge: LivenessChallengeType,
  tracker: LivenessTrackerState,
  engine: 'mediapipe' | 'faceapi'
): { passed: boolean; metrics: LivenessMetrics } {
  const isFrontal = yawRatio >= 0.41 && yawRatio <= 0.59;

  if (tracker.baselineYaw === null && yawRatio > 0.34 && yawRatio < 0.66) {
    tracker.baselineYaw = yawRatio;
  }
  if (!tracker.sawBlinkDip && ear > 0.14) {
    tracker.baselineEar =
      tracker.baselineEar === null ? ear : Math.max(tracker.baselineEar, ear);
  }

  let passed = false;
  if (challenge === 'blink') {
    const refEar = tracker.baselineEar ?? ear;
    const dipScale = engine === 'faceapi' ? 0.83 : 0.78;
    const reopenScale = engine === 'faceapi' ? 0.9 : 0.88;
    const maxDip = engine === 'faceapi' ? 0.25 : 0.24;
    const maxReopen = engine === 'faceapi' ? 0.27 : 0.26;
    const dipThreshold = Math.min(maxDip, Math.max(0.12, refEar * dipScale));
    const reopenThreshold = Math.min(maxReopen, Math.max(0.15, refEar * reopenScale));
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

function getFaceApiCanvas(video: HTMLVideoElement): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const scale = vw > 320 ? 320 / vw : 1;
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));
  if (!faceApiFrameCanvas) {
    faceApiFrameCanvas = document.createElement('canvas');
  }
  if (faceApiFrameCanvas.width !== w) faceApiFrameCanvas.width = w;
  if (faceApiFrameCanvas.height !== h) faceApiFrameCanvas.height = h;
  const ctx = faceApiFrameCanvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  return faceApiFrameCanvas;
}

async function evaluateWithFaceApi(
  faceapi: FaceApiModule,
  video: HTMLVideoElement,
  challenge: LivenessChallengeType,
  tracker: LivenessTrackerState
): Promise<{ passed: boolean; metrics: LivenessMetrics }> {
  const noFace = {
    passed: false,
    metrics: { ear: 0, yawRatio: 0.5, faceDetected: false, isFrontal: false },
  };
  const canvas = getFaceApiCanvas(video);
  if (!canvas) return noFace;

  const det = await faceapi
    .detectSingleFace(
      canvas,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 160, scoreThreshold: 0.45 })
    )
    .withFaceLandmarks();

  const positions = det?.landmarks.positions;
  if (!positions || positions.length < 48) {
    return noFace;
  }

  const leftEar = eyeAspectRatio(positions, [36, 37, 38, 39, 40, 41]);
  const rightEar = eyeAspectRatio(positions, [42, 43, 44, 45, 46, 47]);
  const ear = (leftEar + rightEar) / 2;

  const nose = positions[30];
  const leftEdge = positions[0];
  const rightEdge = positions[16];
  const span = Math.abs(rightEdge.x - leftEdge.x);
  const yawRatio =
    span > 5 ? (nose.x - Math.min(leftEdge.x, rightEdge.x)) / span : 0.5;

  return evaluateTracker(ear, yawRatio, challenge, tracker, 'faceapi');
}

export async function evaluateLivenessFrame(
  detector: LivenessDetector,
  video: HTMLVideoElement,
  timestampMs: number,
  challenge: LivenessChallengeType,
  tracker: LivenessTrackerState
): Promise<{ passed: boolean; metrics: LivenessMetrics }> {
  const active = detectorInstance ?? detector;
  if (active.engine === 'mediapipe') {
    try {
      const result = active.landmarker.detectForVideo(video, timestampMs);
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
      const yawRatio =
        span > 0.01 ? (nose.x - Math.min(leftEdge.x, rightEdge.x)) / span : 0.5;

      return evaluateTracker(ear, yawRatio, challenge, tracker, 'mediapipe');
    } catch (err) {
      // Switch to face-api fallback if MediaPipe fails at runtime
      console.warn('MediaPipe frame detection failed, switching to face-api:', err);
      const faceapi = await getFaceApi();
      const fallback: LivenessDetector = { engine: 'faceapi', faceapi };
      detectorInstance = fallback;
      detectorPromise = Promise.resolve(fallback);
      return evaluateWithFaceApi(faceapi, video, challenge, tracker);
    }
  }

  return evaluateWithFaceApi(active.faceapi, video, challenge, tracker);
}
