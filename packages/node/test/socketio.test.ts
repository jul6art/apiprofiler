import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LogsCollector, Profile, RealtimeCollector } from '@apiprofiler/core';
import { FileStorage } from '@apiprofiler/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REGISTER = fileURLToPath(new URL('../dist/register.js', import.meta.url));
const APP = fileURLToPath(new URL('./fixtures/socketio.mjs', import.meta.url));

describe('Socket.IO, under the preload', () => {
  let directory: string;
  let profiles: Profile[];
  let stdout = '';

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'apiprofiler-socketio-'));
    const storage = new FileStorage({ directory });
    const child = spawn(process.execPath, ['--import', REGISTER, APP], {
      env: { ...process.env, APIPROFILER_DIR: directory, NODE_ENV: 'development' },
    });
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    if (code !== 0) throw new Error(`The fixture failed (${code}):\n${stderr}`);
    profiles = [];
    for (const header of await storage.list()) {
      const profile = await storage.read(header.token);
      if (profile !== undefined) profiles.push(profile);
    }
  }, 30_000);

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('opens a profile for each event received, with what its handler did', () => {
    expect(stdout).toContain('{"ack":"received","reply":"echo hello"}');
    const chat = profiles.find((profile) => profile.summary.name === 'socket.io chat');
    if (chat === undefined) throw new Error('No profile for the chat event');
    expect(chat.type).toBe('job');
    const { events } = chat.collectors['realtime'] as RealtimeCollector;
    expect(events.map((event) => [event.direction, event.event, event.namespace])).toEqual([
      ['out', 'reply', '/'],
      ['in', 'chat', '/'],
    ]);
    expect(events[0]?.rooms).toEqual(['lobby']);
    const logs = (chat.collectors['logs'] as LogsCollector).entries;
    expect(logs.map((entry) => entry.message)).toContain('chat: hello');
    expect(chat.summary.counts.realtime).toBe(2);
    // Socket.IO is not a broker: its messages are in the realtime panel only.
    expect(chat.collectors['messages']).toBeUndefined();
  });
});
