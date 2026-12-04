// RAD-134: an undeclared business code answers 500 (failureOf), which no service test sees, so outside production it's
// also logged and warned as UndeclaredError, which tools/vitest-setup.ts turns into a failed run (RC-155).
import { AppError } from '@radcore/lib-platform';
import { isPlatform } from './failures.ts';

export type UndeclaredMode = 'answer' | 'warn';
type Deps = { undeclared?: UndeclaredMode | undefined; log: { error(m: string): void } };

export function warnUndeclared({ undeclared, log }: Deps, err: unknown, declared: readonly string[], where: string): void {
  if (undeclared !== 'warn' || !(err instanceof AppError) || err.code === 'server_error' || isPlatform(err.code)
    || declared.includes(err.code)) return;
  const message = `undeclared_error: ${where} raised ${err.code}, which its contract doesn't declare`;
  log.error(message);
  process.emitWarning(message, 'UndeclaredError');
}
