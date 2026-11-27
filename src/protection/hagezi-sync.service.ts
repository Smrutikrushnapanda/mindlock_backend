import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzipSync } from 'node:zlib';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  bundledNsfwDomains,
  bundledNsfwSource,
  HAGEZI_BUNDLED_MODIFIED_MS,
  HAGEZI_MAX_BYTES,
  HAGEZI_UPSTREAM_URL,
  parseNsfwSnapshot,
} from './hagezi-list';

const gzipSource = promisify(gzip);
const ID = 'hagezi-nsfw';
const HOUR_MS = 3_600_000;
const RETRY_MS = 10 * 60_000;
const POLL_MS = 60_000;

interface Snapshot {
  domains: ReadonlySet<string>;
  gzip: Buffer;
  sha256: string;
  modifiedAt: number;
  checkedAt: number;
  etag: string | null;
}

interface StoredSnapshot {
  source_gzip: Buffer;
  sha256: string;
  modified_at: Date;
  checked_at: Date;
  etag: string | null;
}

export function filterSyncIntervalHours(value?: string | number): number {
  const hours = Number(value);
  return Number.isInteger(hours) && hours >= 1 && hours <= 168 ? hours : 24;
}

function sha256(source: Buffer): string {
  return createHash('sha256').update(source).digest('hex');
}

export async function readBoundedSource(response: Response): Promise<Buffer> {
  if (!response.body) throw new Error('Missing NSFW blocklist body');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.length;
      if (bytes > HAGEZI_MAX_BYTES) {
        await reader.cancel();
        throw new Error('NSFW blocklist exceeds size limit');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
}

@Injectable()
export class HageziSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HageziSyncService.name);
  private snapshot?: Snapshot;
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<void>;
  private retryAt = 0;
  readonly intervalHours: number;

  constructor(
    private readonly database: DataSource,
    config: ConfigService,
  ) {
    this.intervalHours = filterSyncIntervalHours(config.get<string>('BLOCKLIST_SYNC_INTERVAL_HOURS'));
  }

  async onModuleInit() {
    await this.restore().catch(() => this.logger.warn('Using bundled NSFW snapshot while PostgreSQL cache is unavailable'));
    if (process.env.NODE_ENV === 'test') return;
    void this.refreshIfDue();
    this.timer = setInterval(() => void this.refreshIfDue(), POLL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  read() {
    // An incoming request wakes a sleeping Render Free instance.
    if (process.env.NODE_ENV !== 'test') void this.refreshIfDue();
    return {
      domains: this.snapshot?.domains ?? bundledNsfwDomains(),
      modifiedAt: new Date(this.snapshot?.modifiedAt ?? HAGEZI_BUNDLED_MODIFIED_MS).toISOString(),
      revision: this.snapshot?.sha256 ?? 'bundled',
      updateDue: !this.snapshot || Date.now() - this.snapshot.checkedAt >= this.intervalHours * HOUR_MS,
    };
  }

  source(): Buffer {
    if (process.env.NODE_ENV !== 'test') void this.refreshIfDue();
    return this.snapshot?.gzip ?? bundledNsfwSource();
  }

  refreshIfDue(now = Date.now()): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (now < this.retryAt || (this.snapshot && now - this.snapshot.checkedAt < this.intervalHours * HOUR_MS)) {
      return Promise.resolve();
    }
    this.inFlight = this.download(now).catch(() => {
      this.retryAt = now + RETRY_MS;
      this.logger.warn('NSFW update failed; retaining last valid source snapshot');
    }).finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async restore() {
    const [row] = await this.database.query<StoredSnapshot[]>(
      'SELECT source_gzip, sha256, modified_at, checked_at, etag FROM adult_filter_snapshots WHERE id = $1',
      [ID],
    );
    if (!row) return;
    const modifiedAt = row.modified_at.getTime();
    if (modifiedAt < HAGEZI_BUNDLED_MODIFIED_MS) return;
    const raw = gunzipSync(row.source_gzip, { maxOutputLength: HAGEZI_MAX_BYTES });
    if (sha256(raw) !== row.sha256) throw new Error('Stored NSFW checksum mismatch');
    this.snapshot = {
      domains: parseNsfwSnapshot(raw), gzip: row.source_gzip, sha256: row.sha256,
      modifiedAt, checkedAt: row.checked_at.getTime(), etag: row.etag,
    };
  }

  private async download(now: number) {
    const previous = this.snapshot;
    const response = await fetch(HAGEZI_UPSTREAM_URL, {
      headers: previous?.etag ? { 'If-None-Match': previous.etag } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
    });
    if (response.status === 304 && previous) {
      const rows = await this.database.query<Array<{ id: string }>>(
        `UPDATE adult_filter_snapshots SET checked_at = GREATEST(checked_at, $1)
         WHERE id = $2 AND sha256 = $3 RETURNING id`,
        [new Date(now), ID, previous.sha256],
      );
      if (rows.length) this.snapshot = { ...previous, checkedAt: now };
      else await this.restore();
      return;
    }
    if (!response.ok) throw new Error('NSFW source unavailable');
    const raw = await readBoundedSource(response);
    const header = raw.subarray(0, 4096).toString('utf8');
    const modifiedAt = Date.parse(/^# Last modified:\s*(.+)$/m.exec(header)?.[1] ?? '');
    if (!Number.isFinite(modifiedAt) || modifiedAt < (previous?.modifiedAt ?? HAGEZI_BUNDLED_MODIFIED_MS)) {
      throw new Error('NSFW source revision is missing or older than the cached revision');
    }
    const domains = parseNsfwSnapshot(raw);
    if (previous && domains.size < previous.domains.size * 0.8) {
      throw new Error('NSFW source changed unexpectedly in size');
    }
    const snapshot: Snapshot = {
      domains, gzip: await gzipSource(raw), sha256: sha256(raw),
      modifiedAt, checkedAt: now, etag: response.headers.get('etag'),
    };
    const rows = await this.database.query<Array<{ id: string }>>(
      `INSERT INTO adult_filter_snapshots (id, source_gzip, sha256, modified_at, checked_at, etag)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET source_gzip = EXCLUDED.source_gzip, sha256 = EXCLUDED.sha256,
         modified_at = EXCLUDED.modified_at, checked_at = EXCLUDED.checked_at, etag = EXCLUDED.etag
       WHERE adult_filter_snapshots.modified_at <= EXCLUDED.modified_at
         AND adult_filter_snapshots.checked_at <= EXCLUDED.checked_at
       RETURNING id`,
      [ID, snapshot.gzip, snapshot.sha256, new Date(modifiedAt), new Date(now), snapshot.etag],
    );
    if (rows.length) this.snapshot = snapshot;
    else await this.restore();
  }
}
