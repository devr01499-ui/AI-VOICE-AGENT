/**
 * Response shape checks (tester audit 2026-12-02). A page checks that an API answer has the fields it
 * reads before rendering it, so a partial or unexpected answer shows an error box instead of crashing
 * the whole page.
 */
export const UNEXPECTED_ANSWER = 'The server sent an answer this page cannot read. Refresh, and tell the team if it happens again.';

export const isRecord = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True when `v` is an object and every named field is an array. */
export const hasArrays = (v: unknown, ...keys: string[]): v is Record<string, any> => isRecord(v) && keys.every((k) => Array.isArray(v[k]));

/** True when `v` is an object and every named field is a finite number. */
export const hasNumbers = (v: unknown, ...keys: string[]): v is Record<string, any> => isRecord(v) && keys.every((k) => typeof v[k] === 'number' && Number.isFinite(v[k]));
