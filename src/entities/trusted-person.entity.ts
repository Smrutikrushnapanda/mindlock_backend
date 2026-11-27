import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';

@Entity('trusted_persons')
export class TrustedPerson {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', unique: true })
  userId: string;

  @OneToOne(() => User, (u) => u.trustedPerson)
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column()
  name: string;

  @Column()
  email: string;

  @Column()
  relationship: string;

  @Column({ default: false })
  verified: boolean;

  @Column({ type: 'varchar', default: 'pending' })
  status: 'pending' | 'verified' | 'failed';

  @Column({ name: 'verification_failure_reason', type: 'varchar', nullable: true })
  verificationFailureReason: string | null;

  @Column({ name: 'last_delivery_status', type: 'varchar', nullable: true })
  lastDeliveryStatus: 'delivered' | 'failed' | null;

  @Column({ name: 'last_delivery_error', type: 'varchar', nullable: true })
  lastDeliveryError: string | null;

  @Column({ name: 'last_sent_at', type: 'timestamptz', nullable: true })
  lastSentAt: Date | null;

  @CreateDateColumn({ name: 'invited_at', type: 'timestamptz' })
  invitedAt: Date;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt: Date | null;
}
