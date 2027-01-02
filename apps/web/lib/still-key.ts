// Which words go with `approvedStill`, on the Estimate tab and the customer's link: before or after the bill, and something or nothing.
export function stillKey(total: string, status: string) {
  const some = /[1-9]/.test(total);
  if (status === 'handed_back' || status === 'returned') return some ? 'billed' : 'billedFree';
  return some ? 'approvedStill' : 'declinedFree';
}
