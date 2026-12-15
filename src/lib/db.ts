import { Kysely, PostgresDialect, sql, type Generated } from "kysely";
import { Migrator, type Migration } from "kysely/migration";
import { Pool } from "pg";

export interface Database {
  spend: {
    id: Generated<number>;
    provider: string;
    job: string;
    model: string;
    reserved_usd: number;
    cost_usd: number | null;
    created_at: Generated<Date>;
    settled_at: Date | null;
  };
}

// Encrypts without verifying the server certificate, the same as libpq's sslmode=require that
// Supabase recommends. A connection string that sets sslmode itself overrides this.
export function connectDatabase(databaseUrl: string): Kysely<Database> {
  const pool = new Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false } });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

const migrations: Record<string, Migration> = {
  "0001_spend": {
    async up(db) {
      // Each row is one paid call. Until the call returns, cost_usd is null and the row counts
      // at reserved_usd, the most the call can cost.
      await sql`
        create table spend (
          id integer generated always as identity primary key,
          provider text not null,
          job text not null,
          model text not null,
          reserved_usd double precision not null,
          cost_usd double precision,
          created_at timestamptz not null default now(),
          settled_at timestamptz
        )`.execute(db);
      // A transaction-scoped advisory lock serialises reservations from every process, so two
      // jobs can never both pass the budget check with the same headroom. Doing it in one
      // function keeps the lock to a single round trip.
      await sql`
        create function reserve_spend(
          p_provider text,
          p_job text,
          p_model text,
          p_max_cost_usd double precision,
          p_provider_cap_usd double precision,
          p_job_budget_usd double precision
        ) returns table (reservation_id integer, provider_spent_usd double precision, job_spent_usd double precision)
        language plpgsql as $$
        declare
          v_provider_spent double precision;
          v_job_spent double precision;
          v_id integer;
        begin
          perform pg_advisory_xact_lock(hashtext('reserve_spend'));
          select coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)), 0) into v_provider_spent
            from spend s where s.provider = p_provider;
          select coalesce(sum(coalesce(s.cost_usd, s.reserved_usd)), 0) into v_job_spent
            from spend s where s.job = p_job;
          if (p_provider_cap_usd is null or v_provider_spent + p_max_cost_usd <= p_provider_cap_usd)
             and v_job_spent + p_max_cost_usd <= p_job_budget_usd then
            insert into spend (provider, job, model, reserved_usd)
              values (p_provider, p_job, p_model, p_max_cost_usd)
              returning spend.id into v_id;
          end if;
          return query select v_id, v_provider_spent, v_job_spent;
        end
        $$`.execute(db);
    },
  },
};

export async function migrateToLatest(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
  const { error } = await migrator.migrateToLatest();
  if (error) throw new Error("Database migration failed", { cause: error });
}
