import { defineConfig } from "@playwright/test";
import { execSync } from "node:child_process";

const E2E_DB = process.env.E2E_DATABASE_URL ?? "postgresql://mercanta:mercanta@localhost:5432/mercanta_e2e";

// Playwright starts webServers before globalSetup, so the database is prepared while the config loads (once; workers inherit the flag).
if (!process.env.E2E_PREPARED) {
  const admin = E2E_DB.replace(/\/[^/]+$/, "/postgres");
  execSync(`psql "${admin}" -c "DROP DATABASE IF EXISTS mercanta_e2e WITH (FORCE)" -c "CREATE DATABASE mercanta_e2e"`, { stdio: "pipe" });
  const env = { ...process.env, DATABASE_URL: E2E_DB };
  execSync("pnpm --filter @mercanta/api exec prisma migrate deploy", { stdio: "pipe", env, cwd: "../.." });
  execSync("pnpm --filter @mercanta/api exec tsx src/seed.ts", { stdio: "pipe", env, cwd: "../.." });
  execSync("pnpm --filter @mercanta/pos exec vite build", { stdio: "pipe", cwd: "../.." });
  process.env.E2E_PREPARED = "1";
}

export default defineConfig({
  testDir: "./tests",
  timeout: 90_000,
  workers: 1,
  reporter: [["list"]],
  use: { launchOptions: { executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium", args: ["--no-sandbox"] } },
  webServer: [
    {
      command: "pnpm --filter @mercanta/api exec tsx src/main.ts",
      url: "http://localhost:3100/api/v1/admin/tills",
      // 401 means the server is up (no admin key on the probe).
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { DATABASE_URL: E2E_DB, API_PORT: "3100" },
      cwd: "../..",
    },
    {
      command: "pnpm --filter @mercanta/backoffice exec next start -p 3101",
      url: "http://localhost:3101/",
      reuseExistingServer: false,
      timeout: 60_000,
      env: { API_URL: "http://localhost:3100/api/v1" },
      cwd: "../..",
    },
  ],
});
