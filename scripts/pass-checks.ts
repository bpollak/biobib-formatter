import { SLICE_KEYS } from '../lib/pipeline/slices';
import type { ProfileCheck } from './regression-profiles';

export function passChecks(
  status: { state: string; slices?: Record<string, string>; aiModel?: string },
  expectedMode?: 'extraction' | 'snapshot',
): ProfileCheck[] {
  const incomplete = SLICE_KEYS.filter(key => status.slices?.[key] !== 'done');
  const checks: ProfileCheck[] = [{
    name: 'Job complete with every expected task marked done',
    pass: status.state === 'complete' && !incomplete.length,
    detail: [status.state, ...incomplete.map(key => `${key}: ${status.slices?.[key] ?? 'missing'}`)].join(', '),
  }];
  if (expectedMode) {
    const snapshot = status.aiModel === 'Structured BioBib reprocessing';
    checks.push({
      name: expectedMode === 'snapshot' ? 'Reused the embedded BioBib' : 'Ran a fresh extraction',
      pass: Boolean(status.aiModel?.trim()) && snapshot === (expectedMode === 'snapshot'),
      detail: status.aiModel || 'missing processing mode',
    });
  }
  return checks;
}
