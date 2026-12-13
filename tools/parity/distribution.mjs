// The local saving throw consumes one uniform percentile draw for this target.
// Enumerating all 100 bins gives an exact reference probability for this build.
import { savingThrow } from '../../server/rpg/magic/formulas.js';

export const rateId = 'magic.fire.full-resistance-rate';
export function resistanceRate() {
  let resisted = 0;
  for (let i = 0; i < 100; i++) {
    let calls = 0;
    const percent = savingThrow({
      element: 'fire', target: { willpower: 50 },
      rng: () => { calls++; return (i + 0.5) / 100; },
    });
    if (calls !== 1) throw new Error('Review the single-draw assumption for ' + rateId);
    if (percent === 0) resisted++;
  }
  return {
    id: rateId, domain: 'magic',
    setup: 'Willpower 50, no innate tolerances, immunity, modifiers or equipment. Use an identical single fire effect with fixed positive damage of at least 100 before resistance.',
    action: 'Count independent successful deliveries causing zero damage. Exclude misses, blocked shots and absorption. Record successes and trials, varying the random state across draws.',
    actual: { fullResistance: resisted / 100 },
  };
}

// A small sample is inconclusive even when its point estimate matches exactly.
// Use the 95% Wilson score interval for the external binomial observations.
export function compareRate(local, sample) {
  const { successes: n, trials: total } = sample ?? {};
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(total) || total < 1 || n < 0 || n > total) {
    throw new Error('Expected integer successes and trials with 0 <= successes <= trials and trials > 0');
  }
  const z = 1.959963984540054;
  const margin = 0.05;
  const p = n / total;
  const scale = 1 + z * z / total;
  const center = (p + z * z / (2 * total)) / scale;
  const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / scale;
  const low = Math.max(0, center - half), high = Math.min(1, center + half);
  const match = low >= local - margin && high <= local + margin ? true :
    high < local - margin || low > local + margin ? false : null;
  return { low, high, margin, match };
}
