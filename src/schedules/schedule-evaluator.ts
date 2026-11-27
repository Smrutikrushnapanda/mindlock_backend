export type ScheduleMode = 'recurring' | 'duration' | 'until_date';
export type ScheduleRuleType = 'block' | 'allow';

export interface EvaluableSchedule {
  id: string;
  name: string;
  mode: ScheduleMode;
  ruleType: ScheduleRuleType;
  targetPackages: string[];
  days: string[];
  startTime: string | null;
  endTime: string | null;
  startsAt: Date | string | null;
  endsAt: Date | string | null;
  durationMinutes?: number | null;
  timezone: string;
  blockPorn: boolean;
  blockApps: boolean;
  isActive: boolean;
}

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const PREVIOUS_DAY: Record<string, string> = {
  Sun: 'Sat',
  Mon: 'Sun',
  Tue: 'Mon',
  Wed: 'Tue',
  Thu: 'Wed',
  Fri: 'Thu',
  Sat: 'Fri',
};

export function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function parseHHMM(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function getZonedParts(date: Date, timeZone: string): {
  weekday: string;
  minutesSinceMidnight: number;
} {
  const tz = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  let weekday = 'Mon';
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'weekday') weekday = p.value.slice(0, 3);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
  }
  return { weekday, minutesSinceMidnight: hour * 60 + minute };
}

function toMs(val: Date | string | null | undefined): number | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  const ms = d.getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function isInRecurringWindow(
  schedule: Pick<EvaluableSchedule, 'days' | 'startTime' | 'endTime' | 'timezone'>,
  at: Date,
): boolean {
  const startMin = parseHHMM(schedule.startTime);
  const endMin = parseHHMM(schedule.endTime);
  if (startMin === null || endMin === null || startMin === endMin) return false;
  if (!schedule.days || schedule.days.length === 0) return false;

  const { weekday, minutesSinceMidnight } = getZonedParts(at, schedule.timezone || 'UTC');
  if (startMin < endMin) {
    return (
      schedule.days.includes(weekday) &&
      minutesSinceMidnight >= startMin &&
      minutesSinceMidnight < endMin
    );
  }

  // Midnight-crossing window [startMin, 1440) on start day OR [0, endMin) on next day
  if (minutesSinceMidnight >= startMin && schedule.days.includes(weekday)) {
    return true;
  }
  const prevDay = PREVIOUS_DAY[weekday];
  return minutesSinceMidnight < endMin && !!prevDay && schedule.days.includes(prevDay);
}

export function evaluateRuleAt(
  rule: EvaluableSchedule,
  at: Date,
): { applicable: boolean; blocks: boolean; expired: boolean; endsAtMs: number | null } {
  if (!rule.isActive) {
    return { applicable: false, blocks: false, expired: false, endsAtMs: null };
  }

  const nowMs = at.getTime();

  if (rule.mode === 'duration' || rule.mode === 'until_date') {
    const startMs = toMs(rule.startsAt) ?? 0;
    const endMs = toMs(rule.endsAt);
    if (endMs === null) {
      return { applicable: false, blocks: false, expired: true, endsAtMs: null };
    }
    if (nowMs >= endMs) {
      return { applicable: false, blocks: false, expired: true, endsAtMs: endMs };
    }
    if (nowMs < startMs) {
      return { applicable: false, blocks: false, expired: false, endsAtMs: endMs };
    }
    return { applicable: true, blocks: rule.ruleType !== 'allow', expired: false, endsAtMs: endMs };
  }

  // Recurring mode
  const inWindow = isInRecurringWindow(rule, at);
  const blocks = rule.ruleType === 'allow' ? !inWindow : inWindow;
  return { applicable: true, blocks, expired: false, endsAtMs: null };
}

export function evaluatePolicyForPackage(input: {
  packageName: string;
  appBlockingEnabled: boolean;
  blockedPackages: string[];
  schedules: EvaluableSchedule[];
  at?: Date;
}): { blocked: boolean; ruleName: string | null; endsAtMs: number | null } {
  const at = input.at ?? new Date();
  if (!input.appBlockingEnabled) {
    return { blocked: false, ruleName: null, endsAtMs: null };
  }

  const pkg = input.packageName;
  const hasGlobalBlockedPkg = input.blockedPackages.includes(pkg);

  const matchingRules = input.schedules.filter((s) => {
    if (!s.blockApps) return false;
    if (s.targetPackages && s.targetPackages.length > 0) {
      return s.targetPackages.includes(pkg);
    }
    return hasGlobalBlockedPkg;
  });

  if (matchingRules.length === 0) {
    // No schedule targets this package: fallback to global blocked list only if no schedules exist at all
    if (input.schedules.length === 0 && hasGlobalBlockedPkg) {
      return { blocked: true, ruleName: 'Focus Protection', endsAtMs: null };
    }
    return { blocked: false, ruleName: null, endsAtMs: null };
  }

  let blockingRule: EvaluableSchedule | null = null;
  let blockingEndsAtMs: number | null = null;

  for (const rule of matchingRules) {
    const evalRes = evaluateRuleAt(rule, at);
    if (evalRes.applicable && evalRes.blocks) {
      if (!blockingRule) {
        blockingRule = rule;
        blockingEndsAtMs = evalRes.endsAtMs;
      } else if (evalRes.endsAtMs !== null && (blockingEndsAtMs === null || evalRes.endsAtMs > blockingEndsAtMs)) {
        blockingEndsAtMs = evalRes.endsAtMs;
      }
    }
  }

  if (blockingRule) {
    return { blocked: true, ruleName: blockingRule.name, endsAtMs: blockingEndsAtMs };
  }
  return { blocked: false, ruleName: null, endsAtMs: null };
}

export function previewNextTransitions(
  rule: EvaluableSchedule,
  from: Date = new Date(),
): {
  currentlyBlocking: boolean;
  nextBlockedAt: string | null;
  nextAllowedAt: string | null;
} {
  const current = evaluateRuleAt(rule, from);
  const currentlyBlocking = current.applicable && current.blocks;

  if (rule.mode === 'duration' || rule.mode === 'until_date') {
    const endMs = toMs(rule.endsAt);
    const startMs = toMs(rule.startsAt) ?? from.getTime();
    if (!endMs || from.getTime() >= endMs) {
      return { currentlyBlocking: false, nextBlockedAt: null, nextAllowedAt: null };
    }
    return {
      currentlyBlocking,
      nextBlockedAt: from.getTime() < startMs ? new Date(startMs).toISOString() : null,
      nextAllowedAt: new Date(endMs).toISOString(),
    };
  }

  // Scan next 7 days in 5-minute steps (refined to 1-min around transitions) for next block/allow change
  let nextBlockedAt: string | null = null;
  let nextAllowedAt: string | null = null;
  const startMs = Math.floor(from.getTime() / 60_000) * 60_000;
  let prev = currentlyBlocking;

  for (let min = 1; min <= 7 * 24 * 60; min += 1) {
    const probe = new Date(startMs + min * 60_000);
    const state = evaluateRuleAt(rule, probe);
    const nowBlocking = state.applicable && state.blocks;
    if (!prev && nowBlocking && !nextBlockedAt) {
      nextBlockedAt = probe.toISOString();
    } else if (prev && !nowBlocking && !nextAllowedAt) {
      nextAllowedAt = probe.toISOString();
    }
    if (nextBlockedAt && nextAllowedAt) break;
    prev = nowBlocking;
  }

  return { currentlyBlocking, nextBlockedAt, nextAllowedAt };
}

function windowDurationMinutes(startTime: string | null, endTime: string | null): number {
  const s = parseHHMM(startTime);
  const e = parseHHMM(endTime);
  if (s === null || e === null || s === e) return 0;
  return e > s ? e - s : 1440 - s + e;
}

/**
 * Compares before/after state of a schedule edit while protectionActive is true.
 * Returns true ONLY if the change strictly maintains or strengthens restrictions;
 * any weakening, shortening, deletion, pause, or uncertain/mixed edit returns false (requires OTP).
 */
export function isScheduleEditStrictlyNonWeakening(
  before: EvaluableSchedule,
  after: EvaluableSchedule,
  now: Date = new Date(),
): boolean {
  // Natural expiration already passed -> editing expired rule isn't weakening active protection
  const beforeEval = evaluateRuleAt(before, now);
  if (beforeEval.expired) return true;

  // Disabling or pausing an active rule weakens protection
  if (before.isActive && !after.isActive) return false;
  if (before.blockApps && !after.blockApps) return false;
  if (before.blockPorn && !after.blockPorn) return false;

  // Mode or ruleType changes are uncertain/mixed -> require OTP
  if (before.mode !== after.mode) return false;
  if (before.ruleType !== after.ruleType) return false;

  // Removing target packages or shrinking from global ([]) to subset weakens protection
  const beforeTargets = before.targetPackages ?? [];
  const afterTargets = after.targetPackages ?? [];
  if (beforeTargets.length === 0 && afterTargets.length > 0) return false;
  if (beforeTargets.length > 0 && afterTargets.length > 0) {
    for (const pkg of beforeTargets) {
      if (!afterTargets.includes(pkg)) return false;
    }
  }

  if (before.mode === 'duration' || before.mode === 'until_date') {
    const beforeEnd = toMs(before.endsAt) ?? 0;
    const afterEnd = toMs(after.endsAt) ?? 0;
    const beforeStart = toMs(before.startsAt) ?? 0;
    const afterStart = toMs(after.startsAt) ?? 0;
    if (before.ruleType === 'allow') {
      if (afterEnd > beforeEnd) return false;
      if (afterStart < beforeStart) return false;
      return true;
    }
    if (afterEnd < beforeEnd) return false;
    if (afterStart > beforeStart && afterStart > now.getTime()) return false;
    return true;
  }

  // Recurring rule checks (1-minute resolution across a full week)
  if (before.timezone !== after.timezone) return false;
  const sampleBase = Date.UTC(2026, 0, 5, 0, 0, 0);
  if (before.ruleType === 'allow') {
    const beforeDays = before.days ?? [];
    const afterDays = after.days ?? [];
    if (afterDays.some((d) => !beforeDays.includes(d))) return false;
    const beforeStart = parseHHMM(before.startTime);
    const beforeEnd = parseHHMM(before.endTime);
    const afterStart = parseHHMM(after.startTime);
    const afterEnd = parseHHMM(after.endTime);
    if (beforeStart === null || beforeEnd === null || afterStart === null || afterEnd === null) {
      return false;
    }
    for (let m = 0; m < 7 * 1440; m += 1) {
      const t = new Date(sampleBase + m * 60_000);
      if (!isInRecurringWindow(before, t) && isInRecurringWindow(after, t)) return false;
    }
    return true;
  }

  for (let m = 0; m < 7 * 1440; m += 1) {
    const t = new Date(sampleBase + m * 60_000);
    if (isInRecurringWindow(before, t) && !isInRecurringWindow(after, t)) return false;
  }
  return windowDurationMinutes(after.startTime, after.endTime) >= windowDurationMinutes(before.startTime, before.endTime);
}
