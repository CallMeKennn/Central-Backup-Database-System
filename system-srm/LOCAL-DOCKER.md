# Run system-srm locally with Docker Compose

1. Copy `.env.example` to `.env` and adjust credentials/ports if needed.
2. From the project root run:

   ```bash
   docker compose up -d --build
   ```

3. Open <http://localhost:8088>.
4. API health check: <http://localhost:8088/api/health>.
5. Follow logs: `docker compose logs -f backend`.
6. Stop: `docker compose down`.
7. Stop and delete local database data: `docker compose down -v` (destructive).

The backend waits for PostgreSQL to become healthy, then runs
`prisma migrate deploy` against the local database before starting the API.
PostgreSQL data is persisted in the `system_srm_postgres_data` named volume.

Set `CREDENTIAL_ENCRYPTION_KEY` to a randomly generated 32-byte key encoded as
64 hexadecimal characters before registering databases. Keep the same key
across backend restarts and deployments; changing it makes stored credentials
unreadable.

Generate a key with:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

For an existing database created by the previous Prisma `db push` setup, take a
database backup first. The first migration copies the old Prisma tables into the
shared snake_case tables, but Prisma requires an explicit baseline for a
non-empty database without migration history. Run the migration SQL once, then
mark that migration as applied before starting the backend:

```bash
cd backend
npx prisma db execute --file prisma/migrations/20261208145000_unified_metadata/migration.sql --url "$DATABASE_URL"
npx prisma migrate resolve --applied 20261208145000_unified_metadata
```

Do not run `migrate deploy` against that legacy database before baselining; it
will stop with Prisma error P3005. Any data in the former Control Plane
`srm_metadata` database is not included in this migration and must be reconciled
separately before changing both services to the shared `system_srm` database.

For Docker Compose, run the following from the `system-srm` directory so the
backend container can resolve the database service name `db`:

```powershell
docker compose up -d db
docker compose build --no-cache backend
docker compose run --rm --no-deps backend npx prisma db execute --file prisma/migrations/20261208145000_unified_metadata/migration.sql --schema prisma/schema.prisma
docker compose run --rm --no-deps backend npx prisma migrate resolve --applied 20261208145000_unified_metadata
docker compose up -d backend
```

The backend image explicitly copies `prisma/migrations`; rebuild it after
updating the source. If the database is empty, skip the `db execute` and
`migrate resolve` steps and start the stack normally.
