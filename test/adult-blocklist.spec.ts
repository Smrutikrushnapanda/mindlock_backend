import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { normalizeDomain, parseDomainList } from '../src/protection/domain-names';
import { bundledNsfwDomains, bundledNsfwSource, groupBlockedDomains, parseNsfwSnapshot } from '../src/protection/hagezi-list';
import { filterSyncIntervalHours, HageziSyncService } from '../src/protection/hagezi-sync.service';

test('normalizes and validates DNS hostnames before deduplicating', () => {
  assert.deepEqual([...parseDomainList('# comment\n Media.Example.\nmedia.example\nfalse label\n127.0.0.1')], ['media.example']);
  assert.equal(normalizeDomain('München.example.'), 'xn--mnchen-3ya.example');
  for (const invalid of ['bad-.example', '-bad.example', 'x..example', 'a'.repeat(64) + '.example', 'x.example..', 'x.example/path', '127.1']) {
    assert.equal(normalizeDomain(invalid), null);
  }
});

test('accepts a 12, 24, or 48 hour interval and retains the last valid source after failed updates', async (t) => {
  assert.equal(filterSyncIntervalHours(), 24);
  assert.equal(filterSyncIntervalHours('12'), 12);
  assert.equal(filterSyncIntervalHours('48'), 48);
  assert.equal(filterSyncIntervalHours('0'), 24);
  assert.equal(filterSyncIntervalHours('12.5'), 24);
  const writes: unknown[][] = [];
  const database = { query: async (_sql: string, parameters: unknown[]) => {
    writes.push(parameters);
    return [{ id: 'hagezi-nsfw' }];
  } } as unknown as DataSource;
  const service = new HageziSyncService(database, new ConfigService({ BLOCKLIST_SYNC_INTERVAL_HOURS: 12 }));
  const source = gunzipSync(bundledNsfwSource()).toString() + '\nphase-two-added.example\n';
  const fetcher = t.mock.method(globalThis, 'fetch', async () => new Response(source, { headers: { etag: 'test-revision' } }));
  const start = Date.parse('2026-11-27T16:00:00Z');
  const first = service.refreshIfDue(start);
  assert.strictEqual(service.refreshIfDue(start), first);
  await first;
  await service.refreshIfDue(start + 11 * 3_600_000);
  assert.equal(fetcher.mock.callCount(), 1);
  assert.equal(writes.length, 1);
  assert.ok(service.read().domains.has('phase-two-added.example'));
  fetcher.mock.mockImplementation(async (_url, options) => {
    assert.equal(new Headers(options.headers).get('If-None-Match'), 'test-revision');
    return new Response('# Last modified: 28 Nov 2026 15:49 UTC\nshort.example');
  });
  await service.refreshIfDue(start + 12 * 3_600_000);
  assert.equal(fetcher.mock.callCount(), 2);
  assert.equal(writes.length, 1);
  assert.ok(service.read().domains.has('phase-two-added.example'));
});

test('bundled source is available offline and keeps valid custom restrictions', () => {
  const nsfw = bundledNsfwDomains();
  assert.ok(nsfw.size > 70_000);
  assert.ok(nsfw.has('pornhub.com'));
  assert.ok(!nsfw.has('4chan.org'));
  assert.throws(() => parseNsfwSnapshot(Buffer.from('short.example')), /incomplete/);
  const rows = [
    { category: 'adult', domain: ' Custom.Example. ' },
    { category: 'adult', domain: 'custom.example' },
    { category: 'adult', domain: 'https://invalid.example' },
    { category: 'gambling', domain: 'stake.com' },
  ];
  const [group] = groupBlockedDomains(rows, nsfw, new Set(['adult']));
  assert.equal(group.domains.length, nsfw.size + 1);
  assert.ok(group.domains.includes('custom.example'));
  assert.ok(!group.domains.includes('stake.com'));
  assert.deepEqual(groupBlockedDomains(rows, nsfw, new Set(['gambling'])), [{ category: 'gambling', domains: ['stake.com'] }]);
});
