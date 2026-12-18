import { defineRailway, github, postgres, project, service } from "railway/iac";

export default defineRailway(() => {
  const db = postgres("verification-postgres");

  const backend = service("backend", {
    source: github("Alishair5-crypto/Auto-WhatsApp-sender-", {
      branch: "fix/dashboard-five-ux-issues",
      rootDirectory: "backend",
    }),
    build: "npm ci && npm run build && npx playwright install --with-deps chromium && npm run test:e2e && npm test && npm audit",
    start: "npm start",
    healthcheck: "/health",
    env: {
      DATABASE_URL: db.env.DATABASE_URL,
      CI: "true",
      EVOLUTION_URL: "https://evolution.fixture.invalid",
      EVOLUTION_API_KEY: "fixture-only-placeholder",
    },
  });

  return project("Auto WhatsApp Sender", {
    resources: [backend, db],
  });
});
