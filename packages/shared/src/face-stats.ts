export interface LabelledMatchSample {
  score: number;
  label: 'genuine' | 'impostor';
}

export interface ThresholdRecommendation {
  status: 'ok' | 'not_enough_data' | 'consider_server_matching';
  labelledCount: number;
  recommendedThreshold: number | null;
  wrongRejectsRemaining: number;
  wrongRejectRate: number;
  message: string;
}

export function euclideanDistance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length && i < b.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.round(Math.sqrt(sum) * 10000) / 10000;
}

export function scoreBucketLabel(distance: number): string {
  if (!Number.isFinite(distance) || distance < 0) return '0.00-0.05';
  if (distance >= 1.0) return '1.00+';
  const low = Math.floor(distance * 20) / 20;
  const high = low + 0.05;
  return `${low.toFixed(2)}-${high.toFixed(2)}`;
}

/**
 * Recommends the lowest threshold keeping impostor false accepts at zero on labelled data,
 * requiring at least 200 labelled samples before recommending a threshold change.
 */
export function recommendMatchThreshold(samples: LabelledMatchSample[]): ThresholdRecommendation {
  const valid = samples.filter((s) => Number.isFinite(s.score) && s.score >= 0);
  if (valid.length < 200) {
    return {
      status: 'not_enough_data',
      labelledCount: valid.length,
      recommendedThreshold: null,
      wrongRejectsRemaining: 0,
      wrongRejectRate: 0,
      message: `Not enough labelled data (${valid.length}/200 labelled punches needed).`,
    };
  }

  const genuine = valid.filter((s) => s.label === 'genuine').map((s) => s.score);
  const impostors = valid.filter((s) => s.label === 'impostor').map((s) => s.score);

  if (genuine.length === 0) {
    return {
      status: 'not_enough_data',
      labelledCount: valid.length,
      recommendedThreshold: null,
      wrongRejectsRemaining: 0,
      wrongRejectRate: 0,
      message: 'Not enough genuine labelled punches yet.',
    };
  }

  const minImpostor = impostors.length > 0 ? Math.min(...impostors) : 0.7;
  // Choose lowest threshold <= minImpostor (step 0.01) with zero impostor false accepts
  const strictCap = Math.max(0.2, Math.floor((minImpostor - 0.01) * 100) / 100);
  const maxGenuineBelowCap = genuine.filter((g) => g <= strictCap);
  const bestThreshold =
    maxGenuineBelowCap.length > 0
      ? Math.max(0.25, Math.min(0.85, Math.round(Math.max(...maxGenuineBelowCap) * 100) / 100))
      : strictCap;

  const wrongRejectsRemaining = genuine.filter((g) => g > bestThreshold).length;
  const wrongRejectRate = Math.round((wrongRejectsRemaining / genuine.length) * 1000) / 10;

  if (bestThreshold < 0.3 || wrongRejectRate > 25) {
    return {
      status: 'consider_server_matching',
      labelledCount: valid.length,
      recommendedThreshold: bestThreshold,
      wrongRejectsRemaining,
      wrongRejectRate,
      message: `Heavy overlap between genuine and impostor scores (${wrongRejectRate}% wrong rejects at ${bestThreshold}). Consider server-side matching (e.g. AWS Rekognition).`,
    };
  }

  return {
    status: 'ok',
    labelledCount: valid.length,
    recommendedThreshold: bestThreshold,
    wrongRejectsRemaining,
    wrongRejectRate,
    message: `Recommended threshold: ${bestThreshold.toFixed(2)} (0 impostor false accepts, ${wrongRejectsRemaining} wrong rejects / ${wrongRejectRate}%).`,
  };
}
