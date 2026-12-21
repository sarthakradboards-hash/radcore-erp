// RAD-32 (M1-14, ADR-003, ADR-004): email goes through the Mailer. SES in staging and production; in development, CI
// and tests, a mailer that sends nothing and logs only that a message was kept back, to a masked address. A message
// carries a one-time link, so its text never reaches a log.
import { describe, expect, it, vi } from 'vitest';
import { testSettings } from '@radcore/test-helpers';
import { loadConfig } from './config.ts';
import { createSesMailer, createUnsentMailer, mailerFor, maskEmail } from './mail.ts';

const MAIL = { to: 'asha.rao@example.in', subject: 'Set your password', text: 'Open https://erp.example.in/invite#token=abc123' };

describe('the mailer', () => {
  it('sends one SES message from MAIL_FROM to the one address, as plain text', async () => {
    const send = vi.fn<(command: { input: unknown }) => Promise<object>>(async () => ({}));
    await createSesMailer({ region: 'ap-south-1', from: 'erp@example.in', client: { send } }).send(MAIL);
    expect(send.mock.calls.map(([c]) => c.input)).toEqual([{
      FromEmailAddress: 'erp@example.in',
      Destination: { ToAddresses: ['asha.rao@example.in'] },
      Content: { Simple: { Subject: { Data: 'Set your password', Charset: 'UTF-8' },
        Body: { Text: { Data: MAIL.text, Charset: 'UTF-8' } } } },
    }]);
  });

  it('attaches a PDF by its name', async () => {
    const send = vi.fn<(command: { input: unknown }) => Promise<object>>(async () => ({}));
    const content = new Uint8Array([37, 80, 68, 70]);
    await createSesMailer({ region: 'ap-south-1', from: 'erp@example.in', client: { send } }).send({ ...MAIL, pdf: { name: 'QT-1.pdf', content } });
    expect(send.mock.calls[0]?.[0].input).toMatchObject({ Content: { Simple: { Attachments: [{ FileName: 'QT-1.pdf',
      ContentType: 'application/pdf', RawContent: content }] } } });
  });

  it('in development and CI, sends nothing and logs only a masked address, never the text or its link', async () => {
    const log = { info: vi.fn<(m: string) => void>(), error: vi.fn() };
    await createUnsentMailer(log).send(MAIL);
    expect(log.info.mock.calls).toEqual([['email not sent (development): "Set your password" to a…o@example.in']]);
    expect(JSON.stringify(log.info.mock.calls)).not.toMatch(/token|abc123|asha/);
  });

  // MAIL_FROM is set only where mail is really sent (staging and production, ADR-004 §5).
  it('sends nothing in development, where MAIL_FROM is unset', async () => {
    const log = { info: vi.fn<(m: string) => void>(), error: vi.fn() };
    await mailerFor(loadConfig(testSettings(), 'worker'), log).send(MAIL);
    expect(log.info).toHaveBeenCalledWith(expect.stringMatching(/^email not sent/));
  });

  it('masks an address to its first and last letters before the @', () => {
    expect([maskEmail('asha.rao@example.in'), maskEmail('ab@x.in'), maskEmail('a@x.in')])
      .toEqual(['a…o@example.in', 'a…b@x.in', '…@x.in']);
  });
});
