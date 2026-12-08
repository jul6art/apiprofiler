import { describe, expect, it } from 'vitest';
import type { NotifierCollector } from '../src/index.ts';
import { recognizeNotification } from '../src/index.ts';
import { createTestRecorder } from './helpers.ts';

describe('recognizeNotification', () => {
  it('tells the provider and the channel from the URL', () => {
    expect(
      recognizeNotification('POST', 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json'),
    ).toEqual({ provider: 'twilio', channel: 'sms' });
    expect(recognizeNotification('POST', 'https://hooks.slack.com/services/T0/B0/x')).toEqual({
      provider: 'slack',
      channel: 'chat',
    });
    expect(
      recognizeNotification('POST', 'https://api.telegram.org/bot123:abc/sendMessage'),
    ).toEqual({ provider: 'telegram', channel: 'chat' });
    expect(
      recognizeNotification('POST', 'https://fcm.googleapis.com/v1/projects/shop/messages:send'),
    ).toEqual({ provider: 'firebase', channel: 'push' });
    expect(recognizeNotification('POST', 'https://api.resend.com/emails')).toEqual({
      provider: 'resend',
      channel: 'email',
    });
  });

  it('leaves the other calls, and reads, alone', () => {
    expect(
      recognizeNotification('GET', 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json'),
    ).toBeUndefined();
    expect(
      recognizeNotification('POST', 'https://api.twilio.com/2010-04-01/Accounts'),
    ).toBeUndefined();
    expect(recognizeNotification('POST', 'https://api.example.com/emails')).toBeUndefined();
    expect(recognizeNotification('POST', 'not a url')).toBeUndefined();
  });
});

describe('the notifier panel', () => {
  it('lists the notifications among the outgoing calls, and counts them', async () => {
    const { recorder, storage } = createTestRecorder();
    const profile = recorder.open({ type: 'request' });
    profile.addHttpCall({
      method: 'POST',
      url: 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json',
      status: 201,
      startTime: 0,
      durationMs: 80,
      spanId: 'a1',
    });
    profile.addHttpCall({
      method: 'GET',
      url: 'https://api.example.com/rates',
      startTime: 0,
      durationMs: 5,
    });
    profile.addHttpCall({
      method: 'POST',
      url: 'https://hooks.slack.com/services/T0/B0/x',
      status: 404,
      startTime: 0,
      durationMs: 30,
    });
    profile.end();
    await recorder.flush();
    const stored = await storage.read(profile.token);
    const notifier = stored?.collectors['notifier'] as NotifierCollector;
    expect(notifier.notifications).toMatchObject([
      { provider: 'twilio', channel: 'sms', status: 201, durationMs: 80, spanId: 'a1' },
      { provider: 'slack', channel: 'chat', status: 404 },
    ]);
    expect(stored?.summary.counts.notifications).toBe(2);
  });
});
