# Railway to Oracle Cloud migration runbook

This runbook is manual and backup-first. It does not deploy, change DNS, pause campaigns, or mutate Railway. Do not merge PR #57 until Oracle verification has passed and the owner approves cutover.

## 1. Prepare Oracle VM

1. Create one Oracle Cloud VM using shape `VM.Standard.A1.Flex`, configured for 2 OCPUs and 12 GB RAM (the current Always Free Ampere allowance), and assign a stable public IP. Select the tenancy's home region; Always Free compute must be created in that home region. Record the exact region identifier from OCI Tenancy Details before provisioning. Do not assume the nearest geographic region is the home region.
1a. Check the Railway PostgreSQL major version with SHOW server_version. Set POSTGRES_IMAGE to the same major version or a supported newer major before initializing the Oracle data volume; never attempt a major-version downgrade during pg_restore.
2. Allow inbound TCP 22, 80 and 443 in the Oracle network security list and VM firewall. Never expose PostgreSQL 5432 or Redis 6379 publicly.
3. Install Docker Engine, Docker Compose plugin, Git, PostgreSQL client utilities (pg_dump and pg_restore), and Railway CLI on the operator workstation.
4. Point DNS A records for APP_DOMAIN and EVOLUTION_DOMAIN to the Oracle IP. Lower TTL before cutover. Caddy obtains HTTPS certificates after ports 80/443 are reachable.
5. Clone the repository and check out chore/oracle-migration. Copy .env.example to .env and populate it on the VM only. Never commit or paste populated secrets into chat or tickets.
6. Generate fresh POSTGRES_PASSWORD and REDIS_PASSWORD values using URL-safe random characters because they are embedded in connection URIs. Preserve the existing ADMIN_KEY, SETTINGS_ENCRYPTION_KEY, and Evolution API key from the current system. SETTINGS_ENCRYPTION_KEY must remain the same 32-byte/64-hex key or previously encrypted Evolution credentials cannot be decrypted. Set EVOLUTION_API_KEY to the same key currently configured on the Evolution service.
7. Set DATABASE_URL to the internal PostgreSQL URL for POSTGRES_DB and EVOLUTION_DATABASE_URL to the internal PostgreSQL URL for EVOLUTION_DB_NAME. Both use host postgres, port 5432 and the configured PostgreSQL user/password. Set EVOLUTION_URL to http://evolution:8080, PGSSLMODE to disable, PORT to 3000, TZ to Asia/Karachi, PUBLIC_BASE_URL to https://APP_DOMAIN, and ALLOWED_ORIGINS to the exact allowed browser origins.
8. Validate configuration without starting containers: docker compose --env-file .env -f docker-compose.prod.yml config --quiet.

## 2. Inventory and export Railway data

Do this only after an approved maintenance window is scheduled. Railway remains the source of truth until final cutover.

1. Identify the exact Railway backend service, PostgreSQL service, Evolution API service, and volume mounted at /evolution/instances. Do not guess the volume ID.
2. Authenticate with Railway CLI and select the existing project/environment. List the volumes and inspect the Evolution volume:
   
       railway volume list
       railway volume files --volume <EVOLUTION_VOLUME_ID> list /

3. Take a pre-migration PostgreSQL custom-format backup from the Railway database. Use its public connection URL from the Railway dashboard; do not print it or put it in shell history:
   
       read -rsp "Railway backend DATABASE_URL: " RAILWAY_DATABASE_URL; echo
       export RAILWAY_DATABASE_URL
       pg_dump --format=custom --no-owner --no-acl --verbose "$RAILWAY_DATABASE_URL" --file=railway-backend-precutover.dump
       pg_restore --list railway-backend-precutover.dump >/dev/null
       unset RAILWAY_DATABASE_URL

4. If Evolution currently has its own PostgreSQL database, take a second dump. If it uses the same database as the backend, do not dump/restore it twice. Record which source database maps to EVOLUTION_DB_NAME:
   
       read -rsp "Railway Evolution DATABASE_URL (if separate): " RAILWAY_EVOLUTION_DATABASE_URL; echo
       export RAILWAY_EVOLUTION_DATABASE_URL
       pg_dump --format=custom --no-owner --no-acl --verbose "$RAILWAY_EVOLUTION_DATABASE_URL" --file=railway-evolution-precutover.dump
       pg_restore --list railway-evolution-precutover.dump >/dev/null
       unset RAILWAY_EVOLUTION_DATABASE_URL

5. Download the Evolution sessions volume contents. Railway's volume file transfer operates from the volume mount root; inspect the files before export:
   
       railway volume files --volume <EVOLUTION_VOLUME_ID> download / ./evolution-instances
       find ./evolution-instances -maxdepth 3 -type f | head -50
       tar -czf evolution-instances.tgz -C ./evolution-instances .
       sha256sum railway-backend-precutover.dump evolution-instances.tgz

6. Transfer the dump(s), session archive and checksums to the Oracle VM using SSH/SCP. Restrict file permissions and remove temporary copies only after acceptance. Keep the original Railway database and volume intact for rollback.

## 3. Restore on Oracle

1. Copy the backup files to the repository directory on Oracle and verify checksums.
2. Start only PostgreSQL and Redis. Keep backend and Evolution stopped until the database and sessions are restored:
   
       docker compose --env-file .env -f docker-compose.prod.yml up -d postgres redis
       docker compose --env-file .env -f docker-compose.prod.yml ps

3. Restore the backend dump into the empty POSTGRES_DB created by Compose:
   
       docker compose --env-file .env -f docker-compose.prod.yml exec -T postgres sh -lc 'pg_restore --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --no-owner --no-acl --exit-on-error' < railway-backend-precutover.dump

4. If Evolution has a separate source database, restore it into EVOLUTION_DB_NAME:
   
       docker compose --env-file .env -f docker-compose.prod.yml exec -T postgres sh -lc 'pg_restore --username="$POSTGRES_USER" --dbname="$EVOLUTION_DB_NAME" --no-owner --no-acl --exit-on-error' < railway-evolution-precutover.dump

5. Create the named Evolution volume and extract the session archive:
   
       docker compose --env-file .env -f docker-compose.prod.yml create evolution
       docker run --rm -v auto-whatsapp-evolution-instances:/target -v "$PWD/evolution-instances.tgz:/backup.tgz:ro" alpine:3.20 sh -c 'tar -xzf /backup.tgz -C /target'

6. Start the full stack and inspect health/logs:
   
       docker compose --env-file .env -f docker-compose.prod.yml up -d --build
       docker compose --env-file .env -f docker-compose.prod.yml ps
       docker compose --env-file .env -f docker-compose.prod.yml logs --tail=100 postgres redis evolution backend caddy

7. Run repository verification on Oracle:
   
       ./scripts/verify.sh

   Save complete terminal output and the printed log directory. Do not merge PR #57 unless all five gates pass.
8. In the Oracle Admin Settings page, update the saved Evolution API URL to http://evolution:8080 and save it with the existing Evolution API key. The migrated app_settings row otherwise retains the old Railway URL; the server prefers that saved encrypted URL over EVOLUTION_URL. Do not change the API key during this step.
9. Verify database health and Evolution reachability:
   
       curl --fail --show-error https://APP_DOMAIN/health
       curl --fail --show-error https://EVOLUTION_DOMAIN/
       docker compose --env-file .env -f docker-compose.prod.yml exec postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"

   Then verify admin login, instance list/status, and existing WhatsApp sessions through the application. Do not send campaigns or test messages to real contacts without separate owner approval.

## 4. Final cutover

1. Schedule a maintenance window. Pause campaigns and outbound sending on Railway and wait for in-flight jobs to finish.
2. Stop writes to the old backend and Evolution services. Keep the Railway database and volume available and unchanged.
3. Take a final backend dump (and a final Evolution database dump if separate) using the commands in section 2. Restore into clean Oracle target databases. Do not restore over populated targets without recreating the databases or using a separately reviewed clean-restore procedure.
4. Re-copy the Evolution sessions volume if sessions changed after the initial export. Verify checksums and extract into the Oracle named volume.
5. Confirm Oracle healthchecks are healthy, HTTPS certificates are valid, the app can read its database, Evolution shows expected instances connected, and the owner approves the acceptance checklist.
6. Update the application DNS records to the Oracle IP and wait for TTL propagation. Keep Railway stopped for writes but do not delete its services, database or volume during the rollback window.
7. Resume campaigns only after owner approval and a final no-duplicate/no-unintended-send check.

## 5. Rollback

1. Pause campaigns and outbound sends on Oracle immediately. Never run both backends as active writers.
2. If Oracle has accepted writes since cutover, take an Oracle database dump and preserve it before switching back. Reconcile Oracle-only records into Railway deliberately; never overwrite or discard either side's writes.
3. Restore DNS A records to the original Railway backend and Evolution hostnames. Wait for DNS TTL propagation and check the Railway health endpoint.
4. Verify Railway PostgreSQL connectivity, Evolution instance/session status and admin login. Re-enable campaigns only after confirming Railway is the single active writer and owner approval is given.
5. Keep Oracle volumes and dumps intact until reconciliation and rollback acceptance are complete.

## 6. Environment variable inventory (names only)

Runtime .env names used by this Compose deployment:

- APP_DOMAIN
- EVOLUTION_DOMAIN
- ACME_EMAIL
- POSTGRES_IMAGE
- POSTGRES_DB
- POSTGRES_USER
- POSTGRES_PASSWORD
- EVOLUTION_DB_NAME
- DATABASE_URL
- EVOLUTION_DATABASE_URL
- REDIS_PASSWORD
- EVOLUTION_API_KEY
- EVOLUTION_URL
- ADMIN_KEY
- SETTINGS_ENCRYPTION_KEY
- PORT
- PGSSLMODE
- DAILY_LIMIT
- ALLOWED_ORIGINS
- PUBLIC_BASE_URL
- TZ

RAILWAY_DATABASE_URL and RAILWAY_EVOLUTION_DATABASE_URL are temporary Railway source credentials entered interactively for dump commands; they are not Oracle runtime variables.

## References

- Railway volume file transfer: https://docs.railway.com/cli/volume
- Railway SSH and file transfer: https://docs.railway.com/cli/ssh
- Evolution API Docker persistence: https://github.com/evolution-foundation/docs-evolution/blob/main/v2/en/install/docker.mdx
- Evolution API PostgreSQL/Redis example: https://github.com/evolution-foundation/evolution-api/blob/main/Docker/swarm/evolution_api_v2.yaml
