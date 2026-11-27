import {
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { UnlockRequest } from './unlock-request.entity';

@Entity('otps')
export class Otp {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'unlock_request_id', unique: true })
  unlockRequestId: string;

  @OneToOne(() => UnlockRequest, (u) => u.otp)
  @JoinColumn({ name: 'unlock_request_id' })
  unlockRequest: UnlockRequest;

  @Column()
  code: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ default: 0 })
  attempts: number;

  @Column({ default: false })
  verified: boolean;

  @Column({ type: 'varchar', default: 'unlock' })
  purpose: string;

  @Column({ type: 'varchar', default: 'pending' })
  status: string;

  @Column({ name: 'device_id', type: 'varchar', nullable: true })
  deviceId: string | null;

  @Column({ name: 'last_sent_at', type: 'timestamptz', nullable: true })
  lastSentAt: Date | null;
}
