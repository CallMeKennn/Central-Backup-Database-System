# System SRM Worker Agent - Tài liệu tổng quan

Tài liệu này dùng làm bối cảnh chính để AI hoặc lập trình viên tiếp tục phát triển `worker-agent`.

## 1. Mục tiêu của worker-agent

`worker-agent` là service chạy ở VM2 hoặc một node worker riêng, có trách nhiệm:

1. Nhận backup job từ RabbitMQ.
2. Claim job trong Metadata PostgreSQL bằng cơ chế atomic.
3. Giữ quyền sở hữu job bằng lease và heartbeat.
4. Đọc credential của database cần backup.
5. Chạy backup PostgreSQL bằng `pg_dump`.
6. Tạo checksum và lưu backup vào storage.
7. Cập nhật trạng thái, progress, lỗi và kết quả vào Metadata DB.
8. ACK message RabbitMQ sau khi job đã được xử lý đúng.

Source hiện tại mới có khung startup, consumer và job repository. Chưa có executor backup thực tế.

---

## 2. Vị trí trong hệ thống

Các thành phần liên quan:

```text
Frontend / Backend dashboard
        |
        | tạo Backup Plan / Backup Job
        v
Control Plane
  - Planner
  - Scheduler
  - Outbox
  - Dispatcher
        |
        | publish RabbitMQ
        v
RabbitMQ exchange/queue
        |
        | consume
        v
worker-agent
        |
        +-> Metadata PostgreSQL
        +-> Target database
        +-> Backup storage
```

`worker-agent` không nên tự tạo job. Nó chỉ xử lý job đã được Control Plane tạo và publish.

---

## 3. Trạng thái hiện tại

### 3.1. Những phần đã có

- Kết nối Metadata PostgreSQL bằng `pg.Pool`.
- Kết nối RabbitMQ bằng `amqplib`.
- Consumer với `prefetch(1)`.
- Durable queue assertion.
- Parse JSON message.
- Claim job bằng SQL atomic.
- Execution token ngẫu nhiên.
- Lease duration 60 giây.
- Heartbeat 20 giây.
- Update progress repository.
- Complete job repository.
- Fail job repository.
- ACK/NACK message cơ bản.
- Cấu hình environment tập trung trong `worker.config.js`.

### 3.2. Những phần chưa có hoặc đang trống

Các file sau hiện không có implementation:

- `src/connections/connection.resolver.js`
- `src/executors/postgresql.executor.js`
- `src/rabbitmq/connection.js`
- `src/config/rabbitmq.config.js`
- `src/jobs/job.manager.js`
- `src/utils/logger.js`

Các file deployment sau cũng đang trống:

- `Dockerfile`
- `docker-compose.yml`

### 3.3. Điểm chặn chính

`src/handlers/backup-job.handler.js` hiện chủ động throw:

```text
PostgreSQL Backup Executor has not been implemented
```

Do đó worker hiện không thể tạo backup thành công.

Ngoài ra, Metadata DB schema hiện tại chưa đồng bộ với repository của worker. Worker truy vấn các cột:

- `worker_id`
- `execution_token`
- `lease_expires_at`
- `attempt_count`
- `scheduled_at`
- `trigger_type`

Những cột này chưa xuất hiện trong Prisma schema/migration hiện có của `system-srm`.

Không được giả định rằng worker có thể chạy ngay với database hiện tại.

---

## 4. Cấu trúc source

```text
worker-agent/
  .env.example
  package.json
  Dockerfile                 # đang trống
  docker-compose.yml         # đang trống
  src/
    server.js                # bootstrap
    config/
      worker.config.js       # env config
      rabbitmq.config.js     # đang trống
    database/
      database.js            # Metadata DB pool
    rabbitmq/
      connection.js          # đang trống
      consumer.js            # channel, queue, consume, ACK/NACK
    handlers/
      backup-job.handler.js  # claim + lease + placeholder executor
    jobs/
      job.repository.js      # SQL claim/renew/progress/complete/fail
      job.manager.js         # đang trống
      lease.manager.js       # heartbeat riêng nhưng chưa được sử dụng
    connections/
      connection.resolver.js # đang trống
    executors/
      postgresql.executor.js # đang trống
    utils/
      logger.js              # đang trống
```

---

## 5. Luồng hiện tại

### 5.1. Startup

[server.js](src/server.js) thực hiện:

1. Đọc config.
2. Tạo Metadata DB pool.
3. Query `SELECT 1`.
4. Kết nối RabbitMQ bằng `amqp.connect`.
5. Đăng ký listener `error`/`close`.
6. Gọi `startConsumer`.

Startup failure sẽ đóng RabbitMQ/DB và đặt `process.exitCode = 1`.

Chưa có:

- Graceful shutdown.
- Reconnect RabbitMQ.
- Channel lifecycle quản lý tập trung.
- Health/readiness endpoint.
- Retry startup.

### 5.2. Consumer

[consumer.js](src/rabbitmq/consumer.js) thực hiện:

1. Tạo channel.
2. `prefetch(1)`.
3. Assert durable queue.
4. Consume message.
5. Parse JSON.
6. Gọi `handleBackupJob`.
7. ACK nếu `result.acknowledged === true`.
8. NACK với `requeue=false` nếu có exception.

Consumer hiện không validate:

- `message_type`
- `schema_version`
- `job.connection_id`
- `job.backup_type`
- `created_at`

Chỉ check `job.id` trong handler.

### 5.3. Claim job

[job.repository.js](src/jobs/job.repository.js) thực hiện claim bằng một UPDATE:

```sql
WHERE status = 'QUEUED'
   OR (
     status = 'RUNNING'
     AND lease_expires_at IS NOT NULL
     AND lease_expires_at <= NOW()
   )
```

Khi claim thành công:

- Status đổi thành `RUNNING`.
- Gán `worker_id`.
- Gán `execution_token`.
- Gia hạn lease 60 giây.
- Tăng `attempt_count`.
- Gán `current_step = 'CLAIMED'`.
- Gán progress `0`.

Execution token là UUID ngẫu nhiên. Mọi update sau đó phải khớp cả:

- `job id`
- `worker_id`
- `execution_token`
- `status = RUNNING`
- lease còn hiệu lực

Đây là cơ chế chống worker cũ ghi đè worker mới.

### 5.4. Lease heartbeat

[backup-job.handler.js](src/handlers/backup-job.handler.js) tạo `setInterval` mỗi 20 giây:

- Gọi `renewLease`.
- Nếu renew false, đặt `leaseLost = true`.
- Khi lease lost, handler không được complete/fail job.

[lease.manager.js](src/jobs/lease.manager.js) có một implementation heartbeat tương tự nhưng hiện không được handler sử dụng.

### 5.5. Executor

Hiện handler throw ngay:

```text
PostgreSQL Backup Executor has not been implemented
```

Sau đó handler gọi `failJob`, rồi trả:

```js
{
  acknowledged: true,
  claimed: true,
  success: false,
  error: error.message
}
```

Consumer vì vậy ACK message.

Không có executor, storage, checksum, credential resolver hoặc cập nhật progress thật.

---

## 6. Contract RabbitMQ từ Control Plane

Control Plane tạo file Outbox với payload:

```json
{
  "message_id": "backup-job-<job-id>",
  "message_type": "BACKUP_JOB_REQUESTED",
  "schema_version": 1,
  "job": {
    "id": "<job-id>",
    "connection_id": "<connection-id>",
    "plan_id": "<plan-id-or-null>",
    "backup_type": "FULL",
    "trigger_type": "SCHEDULED",
    "scheduled_at": "2026-12-09T12:00:00.000Z"
  },
  "created_at": "2026-12-10T09:16:58.613Z"
}
```

RabbitMQ hiện dùng:

- Exchange: `system_srm.backup`
- Queue: `system_srm.backup.jobs`
- Routing key: `backup.job.requested`
- Exchange type: `direct`
- Durable exchange/queue
- Persistent message
- Confirm channel

Worker config queue phải khớp `RABBITMQ_QUEUE`.

Contract hiện không chứa:

- Database host/port/database
- Username/password
- Connection URI
- Storage target
- Retention
- Timeout
- Cancellation token

Credential phải được resolve từ Metadata DB bằng `connection_id`, không được đưa trong message.

---

## 7. Metadata DB và schema mismatch

### 7.1. Schema backend hiện có

Prisma schema hiện khai báo:

- `db_connections`
- `database_credentials`
- `backup_jobs`
- `backup_plans`
- `verification_reports`

`backup_jobs` hiện có:

- `id`
- `connection_id`
- `plan_id`
- `status`
- `backup_type`
- `progress`
- `current_step`
- `file_path`
- `file_size_bytes`
- `checksum`
- `started_at`
- `finished_at`
- `error_message`
- `created_at`

### 7.2. Schema worker repository cần

Worker repository cần:

- `worker_id`
- `execution_token`
- `lease_expires_at`
- `attempt_count`

Các cột này không có trong Prisma schema/migration hiện tại.

### 7.3. Schema Control Plane cần

Control Plane planner/scheduler cũng dùng:

- `scheduled_at`
- `trigger_type`

Những cột này cũng không có trong Prisma schema/migration hiện tại.

### 7.4. Kết luận schema

Không được phát triển executor trước khi chốt schema.

Tối thiểu cần một migration hoặc một schema source-of-truth thống nhất cho:

```text
backup_jobs:
  worker_id
  execution_token
  lease_expires_at
  attempt_count
  scheduled_at
  trigger_type
```

Các service phải dùng cùng một DB và cùng tên cột.

Nếu không, worker có thể start nhưng claim job sẽ fail với lỗi SQL column missing.

---

## 8. Credential resolution

Backend hiện lưu credential bằng AES-256-GCM.

Credential format:

```text
<iv-base64url>.<tag-base64url>.<encrypted-data-base64url>
```

Key environment:

```text
CREDENTIAL_ENCRYPTION_KEY
```

Key phải là 32 bytes, biểu diễn bằng 64 ký tự hex.

Luồng resolve mục tiêu:

```text
job.connection_id
  -> SELECT db_connections
  -> lấy credential_ref
  -> SELECT database_credentials
  -> decrypt ciphertext
  -> parse connection URI
  -> tạo pg_dump env/arguments
```

Không được:

- Log connection URI.
- Log username/password.
- Gửi credential qua RabbitMQ.
- Lưu credential plaintext ra file.
- Bỏ credential vào exception/log.

Worker cần cùng `CREDENTIAL_ENCRYPTION_KEY` với backend.

---

## 9. Luồng worker mục tiêu

```text
RabbitMQ message
  -> Validate contract
  -> Claim job atomically
  -> Resolve target connection
  -> Start lease heartbeat
  -> Update step RESOLVING_CONNECTION
  -> Create temp backup file
  -> Run pg_dump
  -> Stream output to temp file
  -> Update step DUMPING
  -> Calculate SHA-256
  -> Verify file size/checksum
  -> Move to final storage atomically
  -> Update step STORING
  -> Verify final artifact
  -> Complete job
  -> ACK message
```

Nếu lỗi:

```text
Lỗi transient:
  -> retry/backoff hoặc NACK requeue theo policy

Lỗi permanent:
  -> failJob
  -> ACK message
  -> optionally send to DLQ

Worker crash:
  -> lease expired
  -> message redelivered
  -> job có thể claim lại

Lease lost:
  -> abort pg_dump
  -> không update SUCCESS
  -> không ACK message
```

---

## 10. Executor PostgreSQL MVP

MVP nên chỉ hỗ trợ `backup_type = FULL`.

`pg` package không thay thế `pg_dump`. Docker image worker phải cài:

```text
postgresql-client
```

Executor nên:

- Spawn `pg_dump` bằng `child_process`.
- Truyền credential bằng environment hoặc stdin-safe arguments.
- Không đưa password vào command line nếu có thể.
- Dùng `PGPASSWORD` hoặc `.pgpass` an toàn.
- Hỗ trợ timeout.
- Hỗ trợ abort bằng `AbortController`.
- Stream stdout vào file tạm.
- Capture stderr nhưng không log secret.
- Chỉ rename file sang final path sau khi command exit 0.

Không implement `INCREMENTAL` hoặc `DIFFERENTIAL` bằng `pg_dump`.

Các loại backup này cần cơ chế riêng, ví dụ:

- WAL archiving / PITR
- Snapshot
- Logical delta

---

## 11. Storage

Chưa có storage abstraction.

MVP có thể dùng local filesystem nhưng phải tách thành provider:

```text
StorageProvider
  put(localPath, destination)
  exists(path)
  delete(path)
  getSize(path)
  getChecksum(path)
```

Backup path nên được tạo theo:

```text
<storage-root>/<connection-id>/<job-id>/<filename>
```

Không được dùng `job.id` không validated để tạo path.

Final file phải được tạo bằng atomic rename hoặc upload temp + commit.

Retention:

- `backup_plans.retention_days` hiện có trong schema.
- Worker message hiện không chứa `retention_days`.
- Worker có thể đọc plan từ DB hoặc contract phải đưa retention vào message.

Không nên hard-code storage path trong executor.

---

## 12. Job repository

### 12.1. Claim

`claimJob(dbPool, jobId, workerId)`:

- Tạo execution token.
- Claim atomic.
- Trả `claimed: false` với reason:
  - `NOT_FOUND`
  - `ALREADY_RUNNING`
  - `NOT_ELIGIBLE`

### 12.2. Renew lease

`renewLease(...)`:

- Chỉ renew khi token/worker khớp.
- Chỉ renew khi status `RUNNING`.
- Chỉ renew khi lease hiện tại còn lớn hơn `NOW`.

### 12.3. Update progress

`updateJobProgress(...)`:

- Cập nhật `progress` và `current_step`.
- Có cùng ownership guard như renew.

### 12.4. Complete

`completeJob(...)`:

- Gán `SUCCESS`.
- Gán progress `100`.
- Gán `current_step = 'COMPLETED'`.
- Gán file path, size, checksum.
- Clear worker/token/lease.

### 12.5. Fail

`failJob(...)`:

- Gán `FAILED`.
- Gán `current_step = 'FAILED'`.
- Gán error message.
- Gán finished time.
- Clear worker/token/lease.

Repository không tự retry. Retry là policy ở consumer hoặc job runner.

---

## 13. Các vấn đề thiết kế hiện tại

### 13.1. ACK policy

Handler trả `acknowledged: true` khi:

- Job không claim được.
- Job fail.

Consumer ACK message.

Tuy nhiên, nếu `failJob` không persist thành công vì lease expired, handler vẫn trả acknowledged true. Điều này có thể làm mất message.

ACK chỉ nên xảy ra khi:

- Job đã được persist terminal, hoặc
- Message đã được chuyển sang DLQ/retry policy.

### 13.2. Duplicate heartbeat

Có heartbeat trong handler và một `lease.manager.js` riêng.

Nên chỉ giữ một implementation.

### 13.3. Không có reconnect

`rabbitmq/connection.js` trống.

Server chỉ log connection close. Không reconnect, recreate channel hoặc restart consumer.

### 13.4. Không có graceful shutdown

Không bắt SIGTERM/SIGINT.

Không:

- Stop consumer.
- Cancel running executor.
- Chờ job hiện tại.
- Close channel.
- Close RabbitMQ.
- Close DB pool.

### 13.5. Không có structured logger

`logger.js` trống.

Hiện dùng `console.log/error` không có:

- jobId
- messageId
- workerId
- attempt
- step
- correlationId

### 13.6. Không có test

`package.json` chỉ có `start` và `dev`.

Không có:

- Unit test
- Integration test
- Test schema
- Test RabbitMQ
- Test executor
- Test lease race

### 13.7. Docker chưa sẵn sàng

Dockerfile và compose trống.

Worker cần:

- Node runtime
- `postgresql-client`
- Environment config
- Backup storage volume
- Network tới RabbitMQ và Metadata DB

---

## 14. Các blocker cần xử lý trước khi implement executor

1. Chốt schema `backup_jobs`.
2. Tạo migration cho worker fields.
3. Đồng bộ `scheduled_at` và `trigger_type`.
4. Chốt source-of-truth DB dùng chung giữa backend/control-plane/worker.
5. Chốt message schema version 1.
6. Chốt credential resolution contract.
7. Chốt storage provider và storage path.
8. Chốt retry/DLQ policy.
9. Chốt ACK policy.

Không nên bắt đầu bằng việc viết `pg_dump` nếu các blocker trên chưa rõ.

---

## 15. Roadmap phát triển đề xuất

### Phase 1 - Schema và contract

- Tạo migration worker fields.
- Cập nhật Prisma schema.
- Validate message schema.
- Tạo job payload schema/type.
- Viết test claim race.

### Phase 2 - Connection resolver

- Query `db_connections`.
- Query `database_credentials`.
- Decrypt AES-256-GCM.
- Parse URI.
- Không log secret.
- Viết unit test decrypt/parse.

### Phase 3 - PostgreSQL FULL executor

- Cài `postgresql-client`.
- Spawn `pg_dump`.
- Stream vào temp file.
- Hỗ trợ timeout/abort.
- Tạo checksum SHA-256.
- Verify size.
- Viết integration test PostgreSQL.

### Phase 4 - Storage

- Tạo local storage provider.
- Atomic move.
- Cleanup temp file.
- Viết storage test.
- Sau đó mới thêm SFTP/object storage.

### Phase 5 - Handler integration

- Cập nhật progress từng step.
- Check lease sau executor.
- Complete/fail job.
- Dùng một lease manager.
- Xử lý lease lost.

### Phase 6 - Reliability

- Graceful shutdown.
- RabbitMQ reconnect.
- Retry/DLQ.
- ACK policy chính xác.
- Structured logger.
- Health/readiness.

### Phase 7 - Deployment

- Hoàn thiện Dockerfile.
- Hoàn thiện docker-compose.
- Mount backup storage.
- Thêm resource limits.
- Thêm healthcheck.

### Phase 8 - Verification

- Verify backup file.
- Restore test.
- Table count / record count.
- Tạo verification report.
- Retention cleanup.

---

## 16. Test plan

### Unit test

- Validate message.
- Decrypt credential.
- Parse connection URI.
- Validate backup type.
- Path generation.
- Checksum.
- Claim result mapping.

### Repository test

- Claim QUEUED thành công.
- Claim RUNNING đang có lease fail.
- Claim RUNNING lease expired thành công.
- Renew với token sai fail.
- Complete với token sai fail.
- Fail với token sai fail.
- Concurrent claim chỉ một worker thắng.

### Executor integration test

- Backup PostgreSQL database nhỏ.
- Backup database có nhiều schema/table.
- Backup database rỗng.
- Database không tồn tại.
- Sai password.
- Timeout.
- Abort.
- Không leak password trong stderr/log.

### RabbitMQ integration test

- Consume valid message.
- Invalid JSON.
- Invalid schema.
- ACK success.
- NACK permanent failure.
- Redelivery sau worker crash.
- Queue durability.

### End-to-end test

```text
Control Plane creates job
  -> Outbox
  -> RabbitMQ
  -> Worker claim
  -> pg_dump
  -> Storage
  -> Metadata job SUCCESS
  -> RabbitMQ ACK
```

Sau đó test:

- Worker crash giữa dump.
- Lease expire.
- RabbitMQ restart.
- Metadata DB restart.
- Duplicate message.

---

## 17. Quy tắc khi tiếp tục code

1. Không thay đổi message contract mà không cập nhật Control Plane và worker.
2. Không bỏ credential vào message hoặc log.
3. Không dùng `catch` rộng và nuốt lỗi.
4. Không ACK message khi job chưa được persist terminal.
5. Không cho worker cũ update job sau khi lease mất.
6. Không dùng `pg_dump` để giả lập incremental/differential.
7. Không hard-code connection hoặc storage path.
8. Không thêm dependency nếu Node built-in có thể làm.
9. Mọi thay đổi schema phải có migration.
10. Mọi behavior mới phải có test focused.

---

## 18. Hướng dẫn cho ChatGPT khi tiếp tục phát triển

Khi nhận task mới cho `worker-agent`, AI nên:

1. Đọc tài liệu này trước.
2. Đọc file liên quan trong `src`.
3. Kiểm tra schema DB thật trước khi sửa repository.
4. Kiểm tra contract Outbox ở Control Plane.
5. Không giả định `Dockerfile`, `docker-compose`, connection resolver hoặc executor đã hoạt động.
6. Làm MVP PostgreSQL FULL trước.
7. Chốt migration/schema trước khi implement claim/lease.
8. Viết test cho race condition và lease ownership.
9. Chạy `node --check` cho file JavaScript.
10. Chạy test/integration có liên quan.

Nếu task yêu cầu thay đổi contract, phải nêu rõ:

- Field nào thay đổi.
- Schema version tăng hay không.
- Control Plane phải sửa gì.
- Worker phải xử lý backward compatibility ra sao.

---

## 19. Tóm tắt mức độ sẵn sàng

Mức độ hiện tại:

```text
Startup/config           : 60%
RabbitMQ consumer        : 50%
Job claim/lease          : 55%
Credential resolution    : 0%
PostgreSQL executor      : 0%
Storage                  : 0%
Progress integration     : 10%
Reliability/reconnect    : 0%
Graceful shutdown        : 0%
Docker deployment        : 0%
Tests                    : 0%
```

Worker chưa thể backup database thật.

Ưu tiên cao nhất là:

1. Đồng bộ schema.
2. Implement connection resolver.
3. Implement PostgreSQL FULL executor.
4. Implement local storage/checksum.
5. Nối handler/repository.
6. Sửa ACK/retry/reconnect/graceful shutdown.

