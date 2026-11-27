import { MigrationInterface, QueryRunner } from 'typeorm';

export class Phase2TrustedPersonAndOtpSecurity1787000000003 implements MigrationInterface {
  name = 'Phase2TrustedPersonAndOtpSecurity1787000000003';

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
      `UPDATE "trusted_persons" SET "status" = CASE WHEN "verified" = true THEN 'verified' ELSE 'pending' END`,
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

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "audit_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "device_id" varchar,
        "action" varchar NOT NULL,
        "outcome" varchar NOT NULL,
        "context" jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_audit_events" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_events_user_created" ON "audit_events" ("user_id", "created_at")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_audit_events_user_created"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_events"`);

    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "policy_version"`);
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "activated_at"`);
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "protection_active"`);

    await queryRunner.query(`ALTER TABLE "otps" DROP COLUMN IF EXISTS "last_sent_at"`);
    await queryRunner.query(`ALTER TABLE "otps" DROP COLUMN IF EXISTS "device_id"`);
    await queryRunner.query(`ALTER TABLE "otps" DROP COLUMN IF EXISTS "status"`);
    await queryRunner.query(`ALTER TABLE "otps" DROP COLUMN IF EXISTS "purpose"`);

    await queryRunner.query(`ALTER TABLE "invite_otps" DROP COLUMN IF EXISTS "last_error"`);
    await queryRunner.query(`ALTER TABLE "invite_otps" DROP COLUMN IF EXISTS "last_sent_at"`);
    await queryRunner.query(`ALTER TABLE "invite_otps" DROP COLUMN IF EXISTS "device_id"`);
    await queryRunner.query(`ALTER TABLE "invite_otps" DROP COLUMN IF EXISTS "status"`);

    await queryRunner.query(`ALTER TABLE "trusted_persons" DROP COLUMN IF EXISTS "last_sent_at"`);
    await queryRunner.query(`ALTER TABLE "trusted_persons" DROP COLUMN IF EXISTS "last_delivery_error"`);
    await queryRunner.query(`ALTER TABLE "trusted_persons" DROP COLUMN IF EXISTS "last_delivery_status"`);
    await queryRunner.query(`ALTER TABLE "trusted_persons" DROP COLUMN IF EXISTS "verification_failure_reason"`);
    await queryRunner.query(`ALTER TABLE "trusted_persons" DROP COLUMN IF EXISTS "status"`);

    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "privacy_consent_version"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "privacy_consent_accepted_at"`);
  }
}
