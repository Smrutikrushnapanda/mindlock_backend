import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Schedule } from '../entities/schedule.entity';
import { evaluateRuleAt, previewNextTransitions } from '../schedules/schedule-evaluator';
import { NotificationsService } from './notifications.service';

const ENDING_WINDOW_MS = 10 * 60_000;
const TICK_MS = 60_000;

interface ScheduleState {
  activated: boolean;
  endingNotified: boolean;
}

@Injectable()
export class ProtectionScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProtectionScheduleService.name);
  private readonly state = new Map<string, ScheduleState>();
  private timer: NodeJS.Timeout | null = null;
  private destroyed = false;

  constructor(
    @InjectRepository(Schedule) private readonly schedules: Repository<Schedule>,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.destroyed = false;
    this.timer = setInterval(() => {
      void this.check();
    }, TICK_MS);
    this.timer.unref?.();
    void this.check();
    this.logger.log('Protection schedule checker started (every 60s)');
  }

  onModuleDestroy() {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.logger.log('Protection schedule checker stopped');
  }

  private async check(): Promise<void> {
    if (this.destroyed) return;
    try {
      const schedules = await this.schedules.find({ where: { isActive: true } });
      if (this.destroyed) return;
      const now = new Date();

      for (const schedule of schedules) {
        const evalRes = evaluateRuleAt(schedule, now);
        const state = this.state.get(schedule.id) ?? { activated: false, endingNotified: false };

        if (evalRes.applicable && evalRes.blocks) {
          if (!state.activated) {
            await this.notifications.create(
              schedule.userId,
              'protection_activated',
              'Protection active',
              `Focus rule active: ${schedule.name}`,
            );
            state.activated = true;
            state.endingNotified = false;
          }
          const preview = previewNextTransitions(schedule, now);
          if (!state.endingNotified && preview.nextAllowedAt) {
            const leftMs = new Date(preview.nextAllowedAt).getTime() - now.getTime();
            if (leftMs > 0 && leftMs <= ENDING_WINDOW_MS) {
              await this.notifications.create(
                schedule.userId,
                'protection_ending',
                'Protection ending soon',
                `${schedule.name} ends in ${Math.max(1, Math.round(leftMs / 60_000))} min`,
              );
              state.endingNotified = true;
            }
          }
        } else {
          state.activated = false;
          state.endingNotified = false;
        }

        this.state.set(schedule.id, state);
      }
    } catch (err) {
      this.logger.error('Protection schedule check failed', err instanceof Error ? err.stack : String(err));
    }
  }
}
