import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { normalizeDomain, parseDomainList } from './domain-names';

export const HAGEZI_DIRECTORY = join(__dirname, '../../vendor/hagezi');
export const HAGEZI_SOURCE_PATH = 'wildcard/nsfw-onlydomains.txt';
export const HAGEZI_UPSTREAM_URL = `https://raw.githubusercontent.com/hagezi/dns-blocklists/main/${HAGEZI_SOURCE_PATH}`;
export const HAGEZI_BUNDLED_COMMIT = 'cbc24d4fd89dde8fc49a27222f8edc3732e898dc';
export const HAGEZI_MIN_DOMAINS = 10_000;
export const HAGEZI_MAX_BYTES = 10 * 1024 * 1024;
export const HAGEZI_BUNDLED_MODIFIED_MS = Date.parse('2026-11-27T15:49:00Z');

let bundledDomains: ReadonlySet<string> | undefined;
let exclusions: ReadonlySet<string> | undefined;

export function parseNsfwSnapshot(source: Buffer): Set<string> {
  const domains = parseDomainList(source.toString('utf8'));
  if (domains.size < HAGEZI_MIN_DOMAINS) throw new Error('NSFW blocklist is incomplete');
  exclusions ??= parseDomainList(readFileSync(join(HAGEZI_DIRECTORY, 'mindlock-exclusions.txt'), 'utf8'));
  for (const domain of exclusions) domains.delete(domain);
  return domains;
}

export function bundledNsfwSource(): Buffer {
  return readFileSync(join(HAGEZI_DIRECTORY, 'nsfw-onlydomains.txt.gz'));
}

export function bundledNsfwDomains(): ReadonlySet<string> {
  if (!bundledDomains) {
    const source = gunzipSync(bundledNsfwSource(), {
      maxOutputLength: HAGEZI_MAX_BYTES,
    });
    bundledDomains = parseNsfwSnapshot(source);
  }
  return bundledDomains;
}

export function groupBlockedDomains(
  rows: ReadonlyArray<{ category: string; domain: string }>,
  nsfw: ReadonlySet<string>,
  categories: ReadonlySet<string> = new Set(),
) {
  const groups = new Map<string, Set<string>>();
  for (const { category, domain: raw } of rows) {
    const key = category.trim().toLowerCase();
    if (!key || (categories.size && !categories.has(key))) continue;
    const domain = normalizeDomain(raw);
    if (domain) {
      const group = groups.get(key) ?? new Set<string>();
      group.add(domain);
      groups.set(key, group);
    }
  }
  const nsfwCategory = !categories.size || categories.has('adult') ? 'adult' : categories.has('explicit') ? 'explicit' : null;
  if (nsfwCategory) {
    const group = groups.get(nsfwCategory) ?? new Set<string>();
    for (const domain of nsfw) group.add(domain);
    groups.set(nsfwCategory, group);
  }
  return Array.from(groups, ([category, domains]) => ({ category, domains: Array.from(domains).sort() }));
}
