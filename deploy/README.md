# Server setup (MAYTHA self-hosted)

Fresh Ubuntu 24.04 server, SSH key login only, clock in UTC (the cron times assume UTC).

1. Install Docker; open only 22, 80, 443 (`ufw`).
2. `/opt/maytha`: `compose.yaml`, `deploy.sh`, `backup.sh`, plus the secrets `.env` (POSTGRES_*) and `app.env` (never committed).
3. `/opt/caddy`: `Caddyfile.maytha` as `Caddyfile` and `caddy-compose.yaml` as `compose.yaml`; start it after the `maytha` network exists.
4. `crontab cron.txt`: nightly backup, daily job, store-day refresh.
5. Deploy: copy a `git archive` of main to `/opt/maytha/src.tgz` and run `sh deploy.sh src.tgz`.
6. DNS (Vercel DNS): A records for `www` and the apex point at the server.

Backups stay on the server for 14 days; copy them off the server too (a deleted server takes its backups with it).
