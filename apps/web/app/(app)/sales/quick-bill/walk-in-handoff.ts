// What the walk-in form hands the quick bill for a number that is not a customer yet (RAD-123): in memory, never in the address, so
// a phone number doesn't reach browser history, server logs or a shared link. Read by the next quick bill that opens and emptied
// once it has mounted; a reload loses it and the quick bill opens blank.
let held: { phone: string; name: string } | null = null;

export const handOver = (phone: string, name: string): void => { held = { phone, name }; };
export const peekHandOver = (): { phone: string; name: string } | null => held;
export const clearHandOver = (): void => { held = null; };
