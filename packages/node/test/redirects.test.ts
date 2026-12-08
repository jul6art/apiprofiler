import { describe, expect, it } from 'vitest';
import { Redirects } from '../src/redirects.ts';

describe('Redirects', () => {
  it('links a client to the redirect that sent it, once, for a few seconds', () => {
    let now = 0;
    const redirects = new Redirects(() => now);
    redirects.note('ada', 'token-a', '/login', 'localhost:3000', '/home?welcome=1');
    expect(redirects.take('bob', '/home?welcome=1')).toBeUndefined();
    expect(redirects.take('ada', '/home?welcome=1')).toBe('token-a');
    expect(redirects.take('ada', '/home?welcome=1')).toBeUndefined();

    redirects.note('ada', 'token-b', '/a', 'localhost:3000', 'http://localhost:3000/b');
    now = 10_001;
    expect(redirects.take('ada', '/b')).toBeUndefined();
  });

  it('resolves relative locations, and leaves other hosts out', () => {
    const redirects = new Redirects();
    redirects.note('ada', 'token-a', '/orders/7/edit', 'localhost', '../8');
    expect(redirects.take('ada', '/orders/8')).toBe('token-a');
    redirects.note('ada', 'token-b', '/login', 'localhost', 'https://accounts.example.com/');
    expect(redirects.take('ada', '/')).toBeUndefined();
  });
});
