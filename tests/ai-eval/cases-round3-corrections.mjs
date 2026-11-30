// Documented corrections to the SEALED round-3 expectations (tests/ai-eval/cases-round3.mjs is NOT edited).
// A report must show the score as written AND, separately, with these corrections — never silently replace one by the other.
export const ROUND3_CORRECTIONS = Object.freeze({
  S1: {
    noted: '2026-11-30, after round 3 (3 real calls)',
    asWritten: ['service:print', 'service:binding'],
    corrected: ['service:print', 'service:binding', 'product'],
    reason: 'The message also asks for «ملف شفاف» (a clear file folder) — a product request. The written expectation listed only '
      + 'printing and binding; an answer with the product intent as well is not over-extraction. Gemma and the local rule '
      + 'parser both returned the 3 intents; with the as-written key both were scored "all but not exact".',
  },
});
