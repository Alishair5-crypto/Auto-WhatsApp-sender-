# Auto WhatsApp Sender API

Node 20+ / Express API intended for Railway. This service owns all privileged Supabase and Evolution API credentials; never expose them in NEXT_PUBLIC_* variables.

## Required Railway variables

- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY` (server-side Supabase secret key; legacy service_role key also works)
- `ADMIN_KEY` (long random secret, not the example UI password)
- `EVOLUTION_URL` (base URL of your Evolution API service)
- `EVOLUTION_API_KEY`
- `ALLOWED_ORIGINS` (comma-separated trusted frontend origins)
- optional `DAILY_LIMIT=500`, `PORT` supplied by Railway

## Setup

1. Apply `sql/001_licenses.sql` to a dedicated Supabase project.
2. Configure the variables above in Railway.
3. Deploy this folder as the service root directory, with start command `npm start`.
4. Configure the frontend backend URL to this service's public HTTPS URL.
5. Add licenses only after the service health check succeeds.

## Routes

- `GET /health`
- `POST /api/login`
- `POST /api/can-send`
- `POST /api/sent`
- `POST /api/admin/licenses`, `POST /api/admin/renew`, `GET /api/admin/licenses`
- `POST /api/evolution/:action` where action is `instance-create`, `instance-connect`, `instance-status`, `send-text`, or `send-media`

License keys are stored as SHA-256 hashes. Device binding is browser/device-ID based, not hardware attestation. The successful-send counter must be recorded only after Evolution confirms a send. The UI must call this backend proxy and must not call Evolution directly.

## Compliance

Send only to contacts who have explicitly opted in. Honor STOP/opt-out requests before each send. WhatsApp platform policies and provider restrictions apply; a numeric daily cap or delay is not a guarantee against enforcement.
