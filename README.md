# V POWER

V POWER runs as one Node.js web service with PostgreSQL-backed accounts and transactions. Do not serve the HTML files from a static-only host: payment and account actions require this server.

## Required production configuration

Set these variables in the hosting provider's secret/environment settings, not in source control:

- `DATABASE_URL`: PostgreSQL connection string.
- `DATABASE_SSL`: use `require` with the external PostgreSQL URL; use `disable` only for the provider's private internal database URL.
- `SESSION_SECRET`: a randomly generated secret with at least 32 characters.
- `NODE_ENV=production`: enables secure session cookies; the public site must use HTTPS.
- MTN: `MTN_SUBSCRIPTION_KEY`, `MTN_API_USER`, `MTN_API_KEY`, and `MTN_ENV`.
- Airtel: `AIRTEL_CLIENT_ID`, `AIRTEL_CLIENT_SECRET`, and `AIRTEL_ENV`.
- SMS alerts: `AT_USERNAME`, `AT_API_KEY`, and optionally `AT_SENDER_ID`.
- `PORT`: use the port assigned by the hosting provider.

See `.env.example` for the variable names. Never commit `.env` or share API secrets in chat.

## Start and deploy

Install dependencies with `npm install`, then run `npm start`. At startup, the server applies the idempotent schema in `schema.sql`. You can also run `npm run db:migrate` as a deployment step. The hosting platform must support a long-running Node.js process and provide a PostgreSQL database.

`render.yaml` defines a Render web service. Connect this repository in Render, provide the existing PostgreSQL URL and provider secrets in Render's environment settings, and deploy. Connect the domain to the deployed service and enable HTTPS. Keep the web service and PostgreSQL database in the same Render region; use the database's internal URL where available.

## Financial workflow and limitations

- Signup/login is handled by the server; passwords are hashed with bcrypt and sessions are stored in PostgreSQL.
- Deposits are recorded in PostgreSQL and remain pending until the configured provider reports success.
- Withdrawal requests are persisted and send an SMS alert to `+256705506423` when Africa's Talking is configured. Withdrawals are manual-review requests; this app does not automatically pay them.
- Available balances include completed deposits minus completed withdrawals and pending withdrawal requests. Pending requests are reserved to prevent repeat withdrawals.
- No investment plans, yields, profit promises, email verification, or identity/KYC verification are enabled. Do not describe accounts as identity-verified or offer investments until the appropriate provider, operational, and legal requirements are implemented.
- Existing accounts and transaction history kept only in the old browser `localStorage` are not migrated. Users must create new server-backed accounts.

Use provider sandbox credentials and complete payment/status checks before enabling live provider credentials in production.
