import { defineRailway, github, postgres, project, service } from "railway/iac";

export default defineRailway(() => {
  const db = postgres("verification-postgres");

  const backend = service("backend", {
    source: github("Alishair5-crypto/Auto-WhatsApp-sender-", {
      branch: "fix/dashboard-five-ux-issues",
      rootDirectory: "backend",
    }),
    // Build the image while PostgreSQL is being provisioned. Run DB-backed tests
    // only at container start, after Railway has brought up the isolated database.
    build: "npm ci && npm run build && npx playwright install --with-deps chromium",
    start: "node --input-type=module -e 'import pg from \"pg\"; const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:3000}); let ready=false; for(let i=0;i<30;i++){try{await pool.query(\"select 1\");ready=true;break}catch(e){await new Promise(r=>setTimeout(r,2000))}} await pool.end(); if(!ready){console.error(\"Verification PostgreSQL did not become ready within 60 seconds\");process.exit(1)}' && npm run test:e2e && npm test && npm audit && npm start",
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
