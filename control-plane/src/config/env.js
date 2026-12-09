import "dotenv/config";

function requiredEnv(name) {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: requiredEnv("DATABASE_URL"),
  orchestratorApiToken: requiredEnv("ORCHESTRATOR_API_TOKEN"),
};