import { MigrationInterface, QueryRunner } from 'typeorm';

export class AdultFilterSnapshot1787000000008 implements MigrationInterface {
  name = 'AdultFilterSnapshot1787000000008';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS adult_filter_snapshots (
        id text PRIMARY KEY,
        source_gzip bytea NOT NULL,
        sha256 text NOT NULL,
        modified_at timestamptz NOT NULL,
        checked_at timestamptz NOT NULL,
        etag text
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS adult_filter_snapshots');
  }
}
