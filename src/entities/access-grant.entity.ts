import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';
import { UnlockRequest } from './unlock-request.entity';

export type UnlockAction =
  | 'temp_app_access'
  | 'temp_adult_filter'
  | 'allow_domain_exception'
  | 'disable_adult_filter'
  | 'stop_vpn'
  | 'disable_app_blocking'
  | 'remove_protection'
  | 'weaken_rule'
  | 'delete_rule'
  | 'weaken_settings';

@Entity('access_grants')
export class AccessGrant {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Index('IDX_access_grants_unlock_request_id')
  @Column({ name: 'unlock_request_id', type: 'uuid' })
  unlockRequestId: string;

  @ManyToOne(() => UnlockRequest, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'unlock_request_id',
    foreignKeyConstraintName: 'access_grants_unlock_request_id_fkey',
  })
  unlockRequest: UnlockRequest;

  @Column({ name: 'device_id', type: 'varchar', nullable: true })
  deviceId: string | null;

  @Column()
  action: UnlockAction;

  @Column({ type: 'varchar', nullable: true })
  target: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt: Date;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column({ name: 'signed_token', type: 'text' })
  signedToken: string;

  @Column({ default: false })
  consumed: boolean;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
