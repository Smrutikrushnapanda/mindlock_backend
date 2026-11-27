import { MigrationInterface, QueryRunner } from 'typeorm';

export class Phase5ScheduleModesAndPolicy1787000000005 implements MigrationInterface {
  name = 'Phase5ScheduleModesAndPolicy1787000000005';

  async up(queryRunner: QueryRunner): Promise<void> {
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
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "updated_at"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "timezone"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "duration_minutes"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "ends_at"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "starts_at"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "target_packages"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "rule_type"`);
    await queryRunner.query(`ALTER TABLE "schedules" DROP COLUMN IF EXISTS "mode"`);
  }
}
