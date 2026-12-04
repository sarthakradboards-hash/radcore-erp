// Structured logs (RC-077): pino JSON lines to stdout (ADR-004). Every message is scrubbed and every field goes
// through safeFields (RC-007). Log ids, never domain values: `{ customer: 'Asha Rao' }` can't be caught (RAD-26).
import { pino, type DestinationStream, type Level } from 'pino';
import { safeFields } from './fields.ts';
import { scrubText } from './scrub.ts';

/** Fields to add to a line. A key naming personal data or a secret is redacted, at any depth. */
export type Fields = Record<string, unknown>;

/** The logger the API, the worker and the platform pieces take. It fits RAD-28's Logger: info(m) and error(m, err). */
export interface Log {
  debug(message: string, fields?: Fields): void;
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, err?: unknown, fields?: Fields): void;
  /** A logger whose every line also carries these fields, such as `{ requestId }` for one request. */
  child(fields: Fields): Log;
}

export type LogOptions = {
  level: Level | 'silent';
  /** "api" or "worker". */
  service: string;
  /** For tests; stdout otherwise. */
  destination?: DestinationStream;
};

function wrap(p: pino.Logger): Log {
  return {
    debug: (m, f) => p.debug(f ?? {}, scrubText(m)),
    info: (m, f) => p.info(f ?? {}, scrubText(m)),
    warn: (m, f) => p.warn(f ?? {}, scrubText(m)),
    error: (m, err, f) => p.error(err === undefined ? (f ?? {}) : { ...f, err }, scrubText(m)),
    // A child's bindings skip formatters.log, so they are walked here.
    child: (f) => wrap(p.child(safeFields(f))),
  };
}

export function createLog(o: LogOptions): Log {
  const options: pino.LoggerOptions = {
    level: o.level,
    base: { service: o.service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { log: safeFields },
  };
  return wrap(o.destination ? pino(options, o.destination) : pino(options));
}
