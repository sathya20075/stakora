// Withdrawal rules shown to members; the server enforces them (withdrawals.go).
const MATURITY_MONTHS = 12;

// Months until the full principal is free, for a plan (new rules) or a stake
// (older stakes, withdrawal_terms 1, mature at the end of their plan).
export const maturityMonths = (x) => (x.withdrawal_terms === 1 ? x.tenure_months : Math.min(MATURITY_MONTHS, x.tenure_months));

// A stake past maturity whose plan still has months to run.
export const STILL_EARNING = 'Matured, still earning';
export const stillEarning = (s) => s.status === 'active' && s.redeemable && s.months_elapsed < s.tenure_months;
