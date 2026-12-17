// Next.js requires the matching maxDuration literal in the slice route.
// The regression suite checks both values together.
export const SLICE_DURATION_SECONDS = 800;
export const SLICE_TIMEOUT_MS = SLICE_DURATION_SECONDS * 1000 + 20_000;
export const FINALIZE_TIMEOUT_MS = 90_000;
export const FINAL_RESULT_PROPAGATION_MS = 90_000;

// Let the status endpoint resolve worker, assembly and storage timeouts first.
export const POLL_TIMEOUT_MS =
  SLICE_TIMEOUT_MS + FINALIZE_TIMEOUT_MS + FINAL_RESULT_PROPAGATION_MS + 20_000;
