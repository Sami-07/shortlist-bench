export const PROVIDER_VARIABLE = {
  supabase: "DATABASE_URL",
  voyage: "VOYAGE_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
} as const;

export type Provider = keyof typeof PROVIDER_VARIABLE;

export type ProviderEnv = { ok: true; value: string } | { ok: false; problem: string };

// Problems name the variable but never include its value, so they are safe to print.
export function readProviderEnv(provider: Provider, env: Record<string, string | undefined>): ProviderEnv {
  const name = PROVIDER_VARIABLE[provider];
  const value = env[name]?.trim();
  if (!value) return { ok: false, problem: `${name} is not set` };
  return provider === "supabase" ? readDatabaseUrl("DATABASE_URL", env) : { ok: true, value };
}

export type DatabaseUrlVariable = "DATABASE_URL" | "PIPELINE_DATABASE_URL" | "SITE_DATABASE_URL" | "LIVE_DATABASE_URL";

export function readDatabaseUrl(name: DatabaseUrlVariable, env: Record<string, string | undefined>): ProviderEnv {
  const value = env[name]?.trim();
  if (!value) return { ok: false, problem: `${name} is not set` };
  const isPostgresUrl = URL.canParse(value) && ["postgres:", "postgresql:"].includes(new URL(value).protocol);
  if (!isPostgresUrl) return { ok: false, problem: `${name} is not a postgresql:// connection string` };
  return { ok: true, value };
}
