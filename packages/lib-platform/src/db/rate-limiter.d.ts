// The library's own query step, which names each statement; the limiter store sends them unnamed (client.ts, RAD-175).
import 'rate-limiter-flexible';

declare module 'rate-limiter-flexible' {
  interface RateLimiterPostgres {
    _query(q: { name?: string; text: string; values?: unknown[] }): Promise<unknown>;
  }
}
