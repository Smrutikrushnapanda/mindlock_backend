import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';

export type ScheduleMode = 'recurring' | 'duration' | 'until_date';
export type ScheduleRuleType = 'block' | 'allow';

@Entity('schedules')
export class Schedule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, (u) => u.schedules)
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column()
  name: string;

  @Column({ type: 'varchar', default: 'recurring' })
  mode: ScheduleMode;

  @Column({ name: 'rule_type', type: 'varchar', default: 'block' })
  ruleType: ScheduleRuleType;

  @Column({ name: 'target_packages', type: 'text', array: true, default: () => `ARRAY[]::text[]` })
  targetPackages: string[];

  @Column({ type: 'text', array: true, default: () => `ARRAY[]::text[]` })
  days: string[];

  @Column({ name: 'start_time', type: 'varchar', nullable: true })
  startTime: string | null;

  @Column({ name: 'end_time', type: 'varchar', nullable: true })
  endTime: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt: Date | null;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column({ name: 'duration_minutes', type: 'integer', nullable: true })
  durationMinutes: number | null;

  @Column({ type: 'varchar', default: 'UTC' })
  timezone: string;

  @Column({ name: 'block_porn', default: true })
  blockPorn: boolean;

  @Column({ name: 'block_apps', default: true })
  blockApps: boolean;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
