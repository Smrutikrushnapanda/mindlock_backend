import { MigrationInterface, QueryRunner } from 'typeorm';

export class Phase3HealthReporting1787000000004 implements MigrationInterface {
  name = 'Phase3HealthReporting1787000000004';

  async up(queryRunner: QueryRunner): Promise<void> {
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
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "last_degraded_notified_at"`);
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "last_health_reported_at"`);
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "last_health_reasons"`);
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "last_health_status"`);
    await queryRunner.query(`ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "notify_on_degraded"`);
  }
}
