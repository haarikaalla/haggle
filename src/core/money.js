/** Money helpers. Haggle stores everything in paise (integer) to avoid FP drift. */

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);
export const toRupees = (paise) => Math.round(Number(paise)) / 100;

export const formatINR = (paise) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(toRupees(paise));

export const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
