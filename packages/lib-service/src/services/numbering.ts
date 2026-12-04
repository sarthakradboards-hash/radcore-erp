// The Service No (ADR-011 §3, Sarthak 5 Dec "S1043"): S and the number, at least 3 digits, never reset by financial
// year; an admin moves it forward to carry on from ServiceFlow's last number.
import { defineSeries } from '@radcore/lib-platform';

export const JOB_SERIES = defineSeries('service.job', 'S', { label: 'Service jobs', digits: 3, yearly: false, settable: true });
