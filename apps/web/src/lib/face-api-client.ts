'use client';

type FaceApiModule = typeof import('@vladmandic/face-api');

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoaded = false;

export async function getFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = import('@vladmandic/face-api');
  }
  const faceapi = await faceApiPromise;
  if (!modelsLoaded) {
    const modelUrl = '/models/face-api';
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
      faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
      faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
    ]);
    modelsLoaded = true;
  }
  return faceapi;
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
