import { MigrationInterface, QueryRunner } from 'typeorm';

const INVALID_OR_BENIGN_DOMAINS = [
  'gala bingo',
  'facebook.com/dating',
  'reddit.com/r/nsfw',
  'imgur.com',
  'patreon.com',
  'wattpad.com',
  'ao3.org',
  'tumblr.com',
  '4chan.org',
  'adultswim.com',
  '9anime.id',
  'kimcartoon.to',
  'mangago.me',
];

const CLEAN_DOMAIN_SEED: { category: string; domain: string }[] = [
  // Adult
  { category: 'adult', domain: 'pornhub.com' },
  { category: 'adult', domain: 'xvideos.com' },
  { category: 'adult', domain: 'xnxx.com' },
  { category: 'adult', domain: 'xhamster.com' },
  { category: 'adult', domain: 'redtube.com' },
  { category: 'adult', domain: 'youporn.com' },
  { category: 'adult', domain: 'tube8.com' },
  { category: 'adult', domain: 'spankbang.com' },
  { category: 'adult', domain: 'eporner.com' },
  { category: 'adult', domain: 'txxx.com' },
  { category: 'adult', domain: 'hclips.com' },
  { category: 'adult', domain: 'brazzers.com' },
  { category: 'adult', domain: 'bangbros.com' },
  { category: 'adult', domain: 'realitykings.com' },
  { category: 'adult', domain: 'naughtyamerica.com' },
  { category: 'adult', domain: 'chaturbate.com' },
  { category: 'adult', domain: 'bongacams.com' },
  { category: 'adult', domain: 'stripchat.com' },
  { category: 'adult', domain: 'cam4.com' },
  { category: 'adult', domain: 'camsoda.com' },
  { category: 'adult', domain: 'livejasmin.com' },
  { category: 'adult', domain: 'myfreecams.com' },
  { category: 'adult', domain: 'onlyfans.com' },
  { category: 'adult', domain: 'fansly.com' },
  { category: 'adult', domain: 'manyvids.com' },
  // Explicit
  { category: 'explicit', domain: 'rule34.xxx' },
  { category: 'explicit', domain: 'rule34.paheal.net' },
  { category: 'explicit', domain: 'gelbooru.com' },
  { category: 'explicit', domain: 'danbooru.donmai.us' },
  { category: 'explicit', domain: 'e621.net' },
  { category: 'explicit', domain: 'nhentai.net' },
  { category: 'explicit', domain: 'hanime.tv' },
  { category: 'explicit', domain: 'hentaihaven.xxx' },
  { category: 'explicit', domain: 'literotica.com' },
  { category: 'explicit', domain: 'motherless.com' },
  { category: 'explicit', domain: 'fapello.com' },
  { category: 'explicit', domain: 'coomer.su' },
  { category: 'explicit', domain: 'kemono.su' },
  // Dating
  { category: 'dating', domain: 'tinder.com' },
  { category: 'dating', domain: 'bumble.com' },
  { category: 'dating', domain: 'hinge.co' },
  { category: 'dating', domain: 'okcupid.com' },
  { category: 'dating', domain: 'match.com' },
  { category: 'dating', domain: 'badoo.com' },
  { category: 'dating', domain: 'grindr.com' },
  { category: 'dating', domain: 'ashleymadison.com' },
  { category: 'dating', domain: 'seeking.com' },
  { category: 'dating', domain: 'adultfriendfinder.com' },
  // Gambling
  { category: 'gambling', domain: 'bet365.com' },
  { category: 'gambling', domain: 'draftkings.com' },
  { category: 'gambling', domain: 'fanduel.com' },
  { category: 'gambling', domain: 'betmgm.com' },
  { category: 'gambling', domain: 'caesars.com' },
  { category: 'gambling', domain: 'bovada.lv' },
  { category: 'gambling', domain: 'pokerstars.com' },
  { category: 'gambling', domain: '888casino.com' },
  { category: 'gambling', domain: 'betway.com' },
  { category: 'gambling', domain: 'stake.com' },
  { category: 'gambling', domain: 'roobet.com' },
  { category: 'gambling', domain: '1xbet.com' },
  { category: 'gambling', domain: 'betfair.com' },
  { category: 'gambling', domain: 'ladbrokes.com' },
  { category: 'gambling', domain: 'williamhill.com' },
  { category: 'gambling', domain: 'unibet.com' },
  // Drugs
  { category: 'drugs', domain: 'leafly.com' },
  { category: 'drugs', domain: 'weedmaps.com' },
  { category: 'drugs', domain: 'erowid.org' },
  { category: 'drugs', domain: 'shroomery.org' },
  { category: 'drugs', domain: 'grasscity.com' },
  { category: 'drugs', domain: 'everyonedoesit.com' },
  { category: 'drugs', domain: 'seedsman.com' },
  { category: 'drugs', domain: 'ilgm.com' },
  { category: 'drugs', domain: 'zamnesia.com' },
  { category: 'drugs', domain: 'norml.org' },
];

export class Phase6FilterSeedAndReports1787000000006 implements MigrationInterface {
  name = 'Phase6FilterSeedAndReports1787000000006';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "protection_settings" ADD COLUMN IF NOT EXISTS "safe_search_enabled" boolean NOT NULL DEFAULT false`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "false_positive_reports" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "domain" character varying NOT NULL,
        "reason" character varying,
        "status" character varying NOT NULL DEFAULT 'pending',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_false_positive_reports_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_false_positive_reports_user_id" ON "false_positive_reports" ("user_id")`,
    );

    await queryRunner.query(
      `DELETE FROM "blocked_domains" WHERE "domain" !~ '^[a-z0-9-]+(\\.[a-z0-9-]+)+$'`,
    );
    await queryRunner.query(
      `DELETE FROM "blocked_domains" WHERE LOWER("domain") = ANY($1::text[])`,
      [INVALID_OR_BENIGN_DOMAINS],
    );

    for (const row of CLEAN_DOMAIN_SEED) {
      await queryRunner.query(
        `INSERT INTO "blocked_domains" ("category", "domain", "is_active") VALUES ($1, $2, true) ON CONFLICT ("category", "domain") DO UPDATE SET "is_active" = true`,
        [row.category, row.domain],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_false_positive_reports_user_id"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "false_positive_reports"`);
    await queryRunner.query(
      `ALTER TABLE "protection_settings" DROP COLUMN IF EXISTS "safe_search_enabled"`,
    );
  }
}
