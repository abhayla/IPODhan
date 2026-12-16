import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { trustedClientIp, clientIpOrLastHop, clientIpOrNull } from '@/lib/security/client-ip';

const h = (o: Record<string, string>) => new Headers(o);

describe('client IP behind our proxies', () => {
  it('prefers CF-Connecting-IP, then X-Real-IP, over any X-Forwarded-For', () => {
    expect(clientIpOrLastHop(h({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '6.6.6.6, 10.0.0.1' }))).toBe('198.51.100.7');
    expect(clientIpOrLastHop(h({ 'cf-connecting-ip': '198.51.100.7', 'x-real-ip': '10.0.0.1' }))).toBe('198.51.100.7');
    expect(clientIpOrLastHop(h({ 'x-real-ip': '10.0.0.1', 'x-forwarded-for': '6.6.6.6' }))).toBe('10.0.0.1');
  });

  it('never takes the first X-Forwarded-For entry: with no trusted header it takes the last hop', () => {
    expect(clientIpOrLastHop(h({ 'x-forwarded-for': '6.6.6.6, 9.9.9.9' }))).toBe('9.9.9.9');
    expect(clientIpOrLastHop(h({ 'x-forwarded-for': '9.9.9.9' }))).toBe('9.9.9.9');
  });

  it('answers unknown when no header carries an address', () => {
    expect(clientIpOrLastHop(h({}))).toBe('unknown');
    expect(clientIpOrNull(h({}))).toBeNull();
    expect(clientIpOrNull(h({ 'x-forwarded-for': '9.9.9.9' }))).toBe('9.9.9.9');
  });

  it('keeps the admin login rule: trustedClientIp ignores X-Forwarded-For entirely', () => {
    expect(trustedClientIp(h({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }))).toBe('unknown');
  });
});

describe('no other file reads X-Forwarded-For for identity', () => {
  const root = join(__dirname, '..', '..', '..', '..');
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  };
  it('only lib/security/client-ip.ts names the x-forwarded-for header outside comments', () => {
    const files = [...walk(join(root, 'app')), ...walk(join(root, 'lib')), join(root, 'middleware.ts')];
    const offenders = files
      .filter((f) =>
        readFileSync(f, 'utf8')
          .split('\n')
          .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
          .some((l) => /x-forwarded-for/i.test(l))
      )
      .map((f) => relative(root, f).split(sep).join('/'))
      .filter((f) => f !== 'lib/security/client-ip.ts');
    expect(offenders).toEqual([]);
  });
});
