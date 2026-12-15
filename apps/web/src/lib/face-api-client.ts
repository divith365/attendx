'use client';

import {
  computeFaceQualityScore,
  MIN_REGISTRATION_QUALITY_SCORE,
} from '@attendance/shared';

type FaceApiModule = typeof import('@vladmandic/face-api');

let faceApiPromise: Promise<FaceApiModule> | null = null;

export async function getFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = (async () => {
      const faceapi = await import('@vladmandic/face-api');
      const modelUrl = '/models/face-api';
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
        faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
        faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
      ]);
      if (typeof document !== 'undefined') {
        try {
          const warmupCanvas = document.createElement('canvas');
          warmupCanvas.width = 64;
          warmupCanvas.height = 64;
          await faceapi.detectAllFaces(
            warmupCanvas,
            new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 })
          );
        } catch {
          // Ignore shader pre-warm failures
        }
      }
      return faceapi;
    })().catch((err) => {
      faceApiPromise = null;
      throw err;
    });
  }
  return faceApiPromise;
}

export async function extractSingleFaceDescriptor(
  input: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement
): Promise<number[]> {
  const faceapi = await getFaceApi();
  const detections = await faceapi
    .detectAllFaces(
      input,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 })
    )
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    throw new Error('No face detected. Center your face in good lighting and try again.');
  }
  if (detections.length > 1) {
    throw new Error('Multiple faces detected. Ensure only one person is in frame.');
  }

  return Array.from(detections[0].descriptor);
}

export function computeMinFaceDistance(probe: number[], storedList: number[][]): number {
  if (storedList.length === 0) return Infinity;
  let min = Infinity;
  for (const ref of storedList) {
    if (ref.length !== probe.length) continue;
    let sumSq = 0;
    for (let i = 0; i < probe.length; i++) {
      const d = probe[i] - ref[i];
      sumSq += d * d;
    }
    const dist = Math.sqrt(sumSq);
    if (dist < min) min = dist;
  }
  return Math.round(min * 10000) / 10000;
}

export interface FrameQualityReport {
  ok: boolean;
  issues: string[];
  brightness: number;
  sharpness: number;
  faceWidthRatio: number;
  detectionScore: number;
  consistencyDistance: number | null;
  qualityScore: number;
}

function measureBoxLightAndSharpness(
  canvas: HTMLCanvasElement,
  box: { x: number; y: number; width: number; height: number }
): { brightness: number; sharpness: number } {
  const ctx = canvas.getContext('2d');
  if (!ctx) return { brightness: 128, sharpness: 10 };

  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const w = Math.min(canvas.width - x, Math.max(8, Math.floor(box.width)));
  const h = Math.min(canvas.height - y, Math.max(8, Math.floor(box.height)));

  const img = ctx.getImageData(x, y, w, h).data;
  let lumSum = 0;
  let count = 0;
  let gradSum = 0;
  let gradCount = 0;

  // Sample every 2nd pixel for fast luminance & edge gradient check
  const rowStride = w * 4;
  for (let py = 0; py < h - 1; py += 2) {
    for (let px = 0; px < w - 1; px += 2) {
      const idx = py * rowStride + px * 4;
      const lum = 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
      lumSum += lum;
      count++;

      const idxRight = idx + 4;
      const idxDown = idx + rowStride;
      const lumR =
        0.299 * img[idxRight] + 0.587 * img[idxRight + 1] + 0.114 * img[idxRight + 2];
      const lumD =
        0.299 * img[idxDown] + 0.587 * img[idxDown + 1] + 0.114 * img[idxDown + 2];
      gradSum += Math.abs(lum - lumR) + Math.abs(lum - lumD);
      gradCount++;
    }
  }

  return {
    brightness: count > 0 ? Math.round(lumSum / count) : 128,
    sharpness: gradCount > 0 ? Math.round((gradSum / gradCount) * 10) / 10 : 10,
  };
}

export interface PunchFaceTelemetry {
  descriptor: number[];
  detScore: number;
  faceSizePx: number;
  brightness: number;
  blurScore: number;
}

export async function extractPunchFaceTelemetry(
  canvas: HTMLCanvasElement
): Promise<PunchFaceTelemetry> {
  const faceapi = await getFaceApi();
  const detections = await faceapi
    .detectAllFaces(
      canvas,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 })
    )
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    throw new Error('No face detected. Center your face in good lighting and try again.');
  }
  if (detections.length > 1) {
    throw new Error('Multiple faces detected. Ensure only one person is in frame.');
  }

  const det = detections[0];
  const box = det.detection.box;
  const { brightness, sharpness } = measureBoxLightAndSharpness(canvas, box);
  const blurScore = Math.round((100 / Math.max(1, sharpness)) * 10) / 10;

  return {
    descriptor: Array.from(det.descriptor),
    detScore: Math.round(det.detection.score * 1000) / 1000,
    faceSizePx: Math.round(Math.min(box.width, box.height)),
    brightness,
    blurScore,
  };
}

function evaluateDetectionQuality(
  canvas: HTMLCanvasElement,
  box: { x: number; y: number; width: number; height: number },
  positions: Array<{ x: number; y: number }>,
  detectionScore: number,
  existingDescriptors?: number[][],
  newDescriptor?: number[]
): FrameQualityReport {
  const issues: string[] = [];
  const { brightness, sharpness } = measureBoxLightAndSharpness(canvas, box);
  const faceWidthRatio = canvas.width > 0 ? box.width / canvas.width : 0;

  if (brightness < 55) {
    issues.push('Too dark — improve front lighting.');
  } else if (brightness > 230) {
    issues.push('Too bright / overexposed — reduce glare.');
  }

  if (faceWidthRatio < 0.18) {
    issues.push('Face too far — move closer to the camera.');
  }

  const centerX = (box.x + box.width / 2) / Math.max(1, canvas.width);
  const centerY = (box.y + box.height / 2) / Math.max(1, canvas.height);
  if (centerX < 0.2 || centerX > 0.8 || centerY < 0.15 || centerY > 0.85) {
    issues.push('Center the face in the frame.');
  }

  if (detectionScore < 0.65) {
    issues.push('Face not clear enough — hold still in better light.');
  }

  if (sharpness < 4.5) {
    issues.push('Image looks blurry — hold steady.');
  }

  let rollDeg: number | undefined;
  let yawRatio: number | undefined;
  if (positions.length >= 46) {
    const leftJaw = positions[0];
    const rightJaw = positions[16];
    const nose = positions[30];
    const leftEye = positions[36];
    const rightEye = positions[45];

    rollDeg = Math.abs(
      (Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * 180) / Math.PI
    );
    if (rollDeg > 18) {
      issues.push('Keep head level (avoid tilting).');
    }

    const jawSpan = Math.abs(rightJaw.x - leftJaw.x);
    if (jawSpan > 10) {
      yawRatio = (nose.x - Math.min(leftJaw.x, rightJaw.x)) / jawSpan;
      if (yawRatio < 0.24 || yawRatio > 0.76) {
        issues.push('Turned too far sideways — face more toward the camera.');
      }
    }
  }

  let consistencyDistance: number | null = null;
  if (existingDescriptors && existingDescriptors.length > 0 && newDescriptor) {
    consistencyDistance = computeMinFaceDistance(newDescriptor, existingDescriptors);
    if (consistencyDistance > 0.58) {
      issues.push(
        `Photo differs too much from earlier captures (score ${consistencyDistance}). Ensure same person and proper lighting.`
      );
    }
  }

  const qualityScore = computeFaceQualityScore({
    brightness,
    sharpness,
    faceWidthRatio,
    detectionScore,
    rollDeg,
    yawRatio,
    consistencyDistance,
  });

  if (issues.length === 0 && qualityScore < MIN_REGISTRATION_QUALITY_SCORE) {
    issues.push(
      `Photo quality score ${qualityScore}/100 is below ${MIN_REGISTRATION_QUALITY_SCORE}. Improve lighting, hold steady, and move slightly closer.`
    );
  }

  return {
    ok: issues.length === 0,
    issues,
    brightness,
    sharpness,
    faceWidthRatio: Math.round(faceWidthRatio * 100) / 100,
    detectionScore: Math.round(detectionScore * 100) / 100,
    consistencyDistance,
    qualityScore,
  };
}

export async function checkLiveRegistrationQuality(
  video: HTMLVideoElement
): Promise<FrameQualityReport> {
  const faceapi = await getFaceApi();
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const scale = vw > 640 ? 640 / vw : 1;
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      ok: false,
      issues: ['Camera frame unavailable'],
      brightness: 0,
      sharpness: 0,
      faceWidthRatio: 0,
      detectionScore: 0,
      consistencyDistance: null,
      qualityScore: 0,
    };
  }
  ctx.drawImage(video, 0, 0, w, h);

  const detections = await faceapi
    .detectAllFaces(
      canvas,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 })
    )
    .withFaceLandmarks();

  if (detections.length === 0) {
    return {
      ok: false,
      issues: ['No face detected — face the camera in good light.'],
      brightness: 0,
      sharpness: 0,
      faceWidthRatio: 0,
      detectionScore: 0,
      consistencyDistance: null,
      qualityScore: 0,
    };
  }
  if (detections.length > 1) {
    return {
      ok: false,
      issues: ['Multiple faces detected — only 1 person should be in frame.'],
      brightness: 0,
      sharpness: 0,
      faceWidthRatio: 0,
      detectionScore: 0,
      consistencyDistance: null,
      qualityScore: 0,
    };
  }

  const det = detections[0];
  return evaluateDetectionQuality(
    canvas,
    det.detection.box,
    det.landmarks.positions,
    det.detection.score
  );
}

export async function extractVerifiedRegistrationFace(
  canvas: HTMLCanvasElement,
  existingDescriptors: number[][]
): Promise<{ descriptor: number[]; quality: FrameQualityReport }> {
  const faceapi = await getFaceApi();
  const detections = await faceapi
    .detectAllFaces(
      canvas,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 })
    )
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    throw new Error('No face detected. Ensure proper front lighting and face the camera.');
  }
  if (detections.length > 1) {
    throw new Error('Multiple faces detected. Only one person should be in frame.');
  }

  const det = detections[0];
  const descriptor = Array.from(det.descriptor);
  const quality = evaluateDetectionQuality(
    canvas,
    det.detection.box,
    det.landmarks.positions,
    det.detection.score,
    existingDescriptors,
    descriptor
  );

  if (!quality.ok) {
    throw new Error(quality.issues.join(' '));
  }
  if (quality.qualityScore < MIN_REGISTRATION_QUALITY_SCORE) {
    throw new Error(
      `Photo quality score ${quality.qualityScore}/100 is below ${MIN_REGISTRATION_QUALITY_SCORE}. Improve lighting, hold steady, and move slightly closer.`
    );
  }

  return { descriptor, quality };
}

/**
 * Captures a compressed JPEG (~640px wide, quality 0.7) from a video element.
 */
export async function captureCompressedSelfie(
  video: HTMLVideoElement,
  maxWidth = 640,
  quality = 0.7
): Promise<{ blob: Blob; canvas: HTMLCanvasElement }> {
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const scale = vw > maxWidth ? maxWidth / vw : 1;
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.drawImage(video, 0, 0, w, h);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode selfie JPEG'))),
      'image/jpeg',
      quality
    );
  });

  return { blob, canvas };
}
