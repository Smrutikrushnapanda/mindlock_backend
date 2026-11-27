import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';

@Entity('protection_settings')
export class ProtectionSettings {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', unique: true })
  userId: string;

  @OneToOne(() => User, (u) => u.protectionSettings)
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'porn_blocking', default: true })
  pornBlocking: boolean;

  @Column({ name: 'app_blocking', default: true })
  appBlocking: boolean;

  @Column({ name: 'protection_level', default: 'high' })
  protectionLevel: string;

  @Column({
    name: 'blocked_categories',
    type: 'text',
    array: true,
    default: () => `ARRAY['adult','dating','gambling','drugs','explicit']`,
  })
  blockedCategories: string[];

  @Column({ name: 'vpn_connected', default: false })
  vpnConnected: boolean;

  @Column({ name: 'protection_active', default: false })
  protectionActive: boolean;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt: Date | null;

  @Column({ name: 'policy_version', type: 'integer', default: 1 })
  policyVersion: number;

  @Column({ name: 'notify_on_degraded', default: false })
  notifyOnDegraded: boolean;

  @Column({ name: 'last_health_status', type: 'varchar', nullable: true })
  lastHealthStatus: string | null;

  @Column({ name: 'last_health_reasons', type: 'text', array: true, default: () => `ARRAY[]::text[]` })
  lastHealthReasons: string[];

  @Column({ name: 'last_health_reported_at', type: 'timestamptz', nullable: true })
  lastHealthReportedAt: Date | null;

  @Column({ name: 'last_degraded_notified_at', type: 'timestamptz', nullable: true })
  lastDegradedNotifiedAt: Date | null;

  @Column({ name: 'safe_search_enabled', default: false })
  safeSearchEnabled: boolean;

  @CreateDateColumn({ name: 'last_sync', type: 'timestamptz' })
  lastSync: Date;
}
