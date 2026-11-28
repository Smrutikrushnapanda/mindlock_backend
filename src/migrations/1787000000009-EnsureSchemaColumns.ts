import { MigrationInterface, QueryRunner } from 'typeorm';

export class EnsureSchemaColumns1787000000009 implements MigrationInterface {
  name = 'EnsureSchemaColumns1787000000009';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "privacy_consent_accepted_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "privacy_consent_version" varchar`,
    );

    await queryRunner.query(
      `ALTER TABLE "trusted_persons" ADD COLUMN IF NOT EXISTS "status" varchar NOT NULL DEFAULT 'pending'`,
    );
    await queryRunner.query(
      `UPDATE "trusted_persons" SET "status" = CASE WHEN "verified" = true THEN 'verified' ELSE 'pending' END WHERE "status" = 'pending' AND "verified" = true`,
    );
    await queryRunner.query(
      `ALTER TABLE "trusted_persons" ADD COLUMN IF NOT EXISTS "verification_failure_reason" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "trusted_persons" ADD COLUMN IF NOT EXISTS "last_delivery_status" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "trusted_persons" ADD COLUMN IF NOT EXISTS "last_delivery_error" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "trusted_persons" ADD COLUMN IF NOT EXISTS "last_sent_at" timestamptz`,
    );

    await queryRunner.query(
      `ALTER TABLE "invite_otps" ADD COLUMN IF NOT EXISTS "purpose" varchar NOT NULL DEFAULT 'invite'`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_otps" ADD COLUMN IF NOT EXISTS "status" varchar NOT NULL DEFAULT 'pending'`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_otps" ADD COLUMN IF NOT EXISTS "device_id" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_otps" ADD COLUMN IF NOT EXISTS "last_sent_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_otps" ADD COLUMN IF NOT EXISTS "last_error" varchar`,
    );

    await queryRunner.query(
      `ALTER TABLE "otps" ADD COLUMN IF NOT EXISTS "purpose" varchar NOT NULL DEFAULT 'unlock'`,
    );
    await queryRunner.query(
      `ALTER TABLE "otps" ADD COLUMN IF NOT EXISTS "status" varchar NOT NULL DEFAULT 'pending'`,
    );
    await queryRunner.query(
      `ALTER TABLE "otps" ADD COLUMN IF NOT EXISTS "device_id" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "otps" ADD COLUMN IF NOT EXISTS "last_sent_at" timestamptz`,
    );

    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "protection_active" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "activated_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "policy_version" integer NOT NULL DEFAULT 1`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "notify_on_degraded" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "last_health_status" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "last_health_reasons" text[] NOT NULL DEFAULT ARRAY[]::text[]`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "last_health_reported_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "last_degraded_notified_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "safe_search_enabled" boolean NOT NULL DEFAULT false`,
    );

    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "mode" varchar NOT NULL DEFAULT 'recurring'`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "rule_type" varchar NOT NULL DEFAULT 'block'`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "target_packages" text[] NOT NULL DEFAULT ARRAY[]::text[]`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "starts_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "ends_at" timestamptz`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "duration_minutes" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "timezone" varchar NOT NULL DEFAULT 'UTC'`,
    );
    await queryRunner.query(
      `ALTER TABLE "schedules" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz NOT NULL DEFAULT now()`,
    );
    await queryRunner.query(`ALTER TABLE "schedules" ALTER COLUMN "start_time" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "schedules" ALTER COLUMN "end_time" DROP NOT NULL`);

    await queryRunner.query(
      `ALTER TABLE "unlock_requests" ADD COLUMN IF NOT EXISTS "action" varchar NOT NULL DEFAULT 'temp_app_access'`,
    );
    await queryRunner.query(
      `ALTER TABLE "unlock_requests" ADD COLUMN IF NOT EXISTS "target" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "unlock_requests" ADD COLUMN IF NOT EXISTS "device_id" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "unlock_requests" ADD COLUMN IF NOT EXISTS "proposed_change" jsonb`,
    );
  }

  async down(): Promise<void> {
    // Idempotent schema-repair migration; columns belong to prior migrations.
  }
}
