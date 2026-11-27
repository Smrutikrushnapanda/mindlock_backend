import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeDomain(input: string): string | null {
  const value = input.trim().toLowerCase().replace(/\.$/, '');
  if (!value || /[\s/:@%?#\\]/u.test(value)) return null;
  const ascii = domainToASCII(value);
  if (!ascii || ascii.length > 253 || isIP(ascii)) return null;
  const labels = ascii.split('.');
  return labels.length > 1 && /[a-z]/.test(labels[labels.length - 1]) && labels.every((label) => LABEL.test(label))
    ? ascii
    : null;
}

export function parseDomainList(text: string): Set<string> {
  const domains = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('#') || value.startsWith('!')) continue;
    const domain = normalizeDomain(value);
    if (domain) domains.add(domain);
  }
  return domains;
}

export function normalizeDomainInput(input: string): string | null {
  const value = input.trim();
  if (!/^https?:\/\//i.test(value)) return normalizeDomain(value);
  try {
    const url = new URL(value);
    return url.username || url.password ? null : normalizeDomain(url.hostname);
  } catch {
    return null;
  }
}

export function domainSuffixes(domain: string): string[] {
  const labels = domain.split('.');
  return labels.slice(0, -1).map((_, index) => labels.slice(index).join('.'));
}
