# system-srm — Centralized Database Backup Dashboard

Starter monorepo for the dashboard/API tier. Source code stays on the developer's local machine. Build Docker images locally, transfer images to VM1, and run containers there.

## Architecture
- `frontend`: React + Vite + TypeScript dashboard
- `backend`: Node.js + Express + TypeScript REST API, Prisma ORM
- `deploy`: Docker Compose for VM1 (frontend, backend, NGINX)
- `nginx`: reverse proxy config
- PostgreSQL metadata and backup orchestration are expected on VM2; VM1 does not execute backups.

## Local development
Prerequisites: Node.js 20.19+ or 22.12+, npm, Docker.

```bash
cd backend
cp .env.example .env
npm install
npx prisma generate
npm run dev
```

In another terminal:
```bash
cd frontend
npm install
npm run dev
```

Frontend defaults to `http://localhost:5173`; backend `http://localhost:8080`.

## Build and transfer images to VM1
Run from project root:
```bash
docker build -t system-srm-api:dev ./backend
docker build -t system-srm-frontend:dev ./frontend

docker save system-srm-api:dev | gzip | ssh <user>@<VM1_IP> 'gunzip | docker load'
docker save system-srm-frontend:dev | gzip | ssh <user>@<VM1_IP> 'gunzip | docker load'
```
Copy deployment files (not source) to VM1:
```bash
scp deploy/docker-compose.yml <user>@<VM1_IP>:~/system-srm/
scp nginx/default.conf <user>@<VM1_IP>:~/system-srm/nginx.conf
```
On VM1 create `.env` from `deploy/.env.example`, then:
```bash
docker compose --env-file .env -f docker-compose.yml up -d
```

## Important implementation notes
- This is a runnable UI/API foundation. Backup execution, real connection tests, schedule workers, verification/restore tests and VM2 orchestrator authentication need to be integrated with the actual VM2 service contract.
- Never put database passwords or connection strings in frontend code, image layers, Git, or API responses. Store secrets in a protected secret store or encrypted backend configuration.
- Set a strong `JWT_SECRET` and restrict API/network access before using beyond a lab.
