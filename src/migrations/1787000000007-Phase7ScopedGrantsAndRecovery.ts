import { MigrationInterface, QueryRunner } from 'typeorm';

export class Phase7ScopedGrantsAndRecovery1787000000007 implements MigrationInterface {
  name = 'Phase7ScopedGrantsAndRecovery1787000000007';

  public async up(queryRunner: QueryRunner): Promise<void> {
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

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "access_grants" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "unlock_request_id" uuid NOT NULL REFERENCES "unlock_requests"("id") ON DELETE CASCADE,
        "device_id" varchar,
        "action" varchar NOT NULL,
        "target" varchar,
        "starts_at" timestamptz NOT NULL,
        "ends_at" timestamptz,
        "signed_token" text NOT NULL,
        "consumed" boolean NOT NULL DEFAULT false,
        "revoked_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_access_grants_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_access_grants_user_id" ON "access_grants" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_access_grants_unlock_request_id" ON "access_grants" ("unlock_request_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "recovery_requests" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "status" varchar NOT NULL DEFAULT 'pending',
        "initiated_at" timestamptz NOT NULL DEFAULT now(),
        "available_at" timestamptz NOT NULL,
        "completed_at" timestamptz,
        "cancelled_at" timestamptz,
        CONSTRAINT "PK_recovery_requests_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_recovery_requests_user_id" ON "recovery_requests" ("user_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_recovery_requests_user_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "recovery_requests"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_access_grants_unlock_request_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_access_grants_user_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "access_grants"`);
    await queryRunner.query(`ALTER TABLE "unlock_requests" DROP COLUMN IF EXISTS "proposed_change"`);
    await queryRunner.query(`ALTER TABLE "unlock_requests" DROP COLUMN IF EXISTS "device_id"`);
    await queryRunner.query(`ALTER TABLE "unlock_requests" DROP COLUMN IF EXISTS "target"`);
    await queryRunner.query(`ALTER TABLE "unlock_requests" DROP COLUMN IF EXISTS "action"`);
  }
}
