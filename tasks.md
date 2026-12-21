## Task 1: 

Hãy đọc codebase hiện tại của `system-srm` (backend, Prisma/DB, planner/scheduler, worker-agent, telegram notifier, frontend dashboard) và triển khai luồng lập kế hoạch, báo cáo Telegram và thực thi backup theo tuần (`Asia/Ho_Chi_Minh`) sau:

### 1. Lịch & chế độ backup (cấu hình được trên Dashboard)
- **Thứ 2**:
  - 08:30–15:00: Plan chạy (ghi nhận trạng thái SKIP cho đêm T2 do Chủ nhật đã FULL; vẫn cho override thủ công trên Dashboard).
  - 16:00: Gửi file báo cáo Telegram (ghi rõ SKIP / không backup).
  - 23:00: Gửi tin nhắn Telegram nhắc còn 1 tiếng tới giờ backup (hoặc xác nhận SKIP).
  - 00:00–07:00: Bỏ qua backup Incremental theo mặc định.
- **Thứ 3, 4, 5, 6**:
  - 08:30–15:00: Plan liệt kê DB backup `INCREMENTAL`.
  - 16:00: Gửi file báo cáo Telegram.
  - 23:00: Gửi tin nhắn Telegram nhắc còn 1 tiếng tới giờ backup.
  - 00:00–07:00: Thực hiện backup `INCREMENTAL` theo danh sách đã gửi.
- **Thứ 7**:
  - 08:30–10:00: Plan chạy **chỉ để lập danh sách backup `FULL` cho ngày Chủ nhật** (1 file plan duy nhất cho `SUN`, không tạo/gửi plan backup `FULL` cho đêm Thứ 7).
  - 11:00: Gửi file báo cáo Telegram cho kế hoạch `FULL` của Chủ nhật.
  - *(Nếu có ca backup của đêm Thứ 7 thì giữ 23:00 nhắc và 00:00–07:00 chạy theo rule cấu hình riêng; không trộn lẫn batch `SUN` vào batch `SAT`.)*
- **Chủ nhật**:
  - Dùng file/batch plan `FULL` đã lập từ Thứ 7 (vẫn cho phép re-plan/override thủ công trên Dashboard).
  - 23:00: Gửi tin nhắn Telegram nhắc (nếu bật theo policy).
  - **00:00–23:59**: Thực hiện backup `FULL` theo danh sách và kế hoạch đã gửi.
- **Sau khi kết thúc backup mỗi ngày**: Gửi danh sách kết quả backup của ngày đó vào Telegram (`SUCCESS`, `FAILED`, `SKIPPED`, thời lượng thực tế, trạng thái verify, storage target/bucket).

### 2. Nội dung file báo cáo (16:00 ngày thường & 11:00 Thứ 7)
- Danh sách DB sẽ backup (kèm `environment`, `backup_type`, `target_date`, `storage_target`).
- Thời gian backup dự kiến và verify dự kiến của từng DB (tính từ lịch sử gần nhất theo `backup_type`, có fallback/override trên Dashboard).
- Tổng thời gian backup/verify dự kiến (tổng công + ước tính wall-clock theo số worker).

### 3. Ràng buộc & tích hợp Dashboard
- Tách batch theo `run_date` + `backup_type` để batch `FULL` của Chủ nhật không chạy nhầm vào ngày khác.
- Mở rộng `window_end` của Chủ nhật lên `23:59` (không ép cứng `07:00` như ngày thường).
- Mọi config (lịch ngày, bật/tắt SKIP Thứ 2, override `backup_type`, ước lượng thời gian, gửi lại báo cáo) phải sửa được trên Dashboard `system-srm` và ghi `config_audit_logs`.
- Giữ nguyên các chốt an toàn hiện có: tối đa 1 job `RUNNING` / 1 `database_id`, snapshot `storage_target_id` + `bucket` + `object_key` cho Verify/Restore, chặn đổi config khi có job `RUNNING` / ngoài khung cho phép, và idempotent khi gửi Telegram.

Hãy khảo sát các file liên quan và tóm tắt kế hoạch sửa đổi theo từng file trước khi viết code.

## Task 2 
Hãy đọc `Configuration.tsx` (và các API/route liên quan ở backend như `/config/storage-targets`, `/config/workers`, `/config/schedule-policies`, `/config/weekly-policies`, `/config/backup-estimates`, `/config/backup-batches`) và cập nhật toàn diện theo các yêu cầu sau:

### 1. Liên kết chặt chẽ giữa 2 tab `Policies` và `Weekly`
- Thêm bộ lọc/chọn môi trường chung (`selectedEnv`: `UAT` | `PROD`) để 2 tab luôn đối chiếu cùng ngữ cảnh.
- Trong tab **Policies**:
  - Hiển thị thẻ tóm tắt **Chính sách tuần hiệu lực** của môi trường đang chọn (lấy từ `weeklyPolicies`: `mondaySkipIncremental`, `planStartTime-planEndTime`, `reportTime`, `saturdayReportTime`, `reminderTime`, `weekdayExecutionEnd`, `sundayExecutionEnd`).
  - Đối chiếu từng dòng `schedule_policies` với chính sách tuần tương ứng để gắn trạng thái **Khớp lịch tuần** hoặc **Lệch lịch tuần** (cảnh báo khi `activeDays` hoặc khung giờ lệch).
  - Thêm nút **Đồng bộ từ lịch tuần** (`POST /config/weekly-policies/:env/sync-schedule-policies` hoặc upsert tương ứng ở backend nếu chưa có) để đồng bộ rule về đúng chuẩn.
- Trong tab **Weekly**:
  - Lọc bảng `Backup batches` theo môi trường đang chọn (có thể chọn `ALL` / `UAT` / `PROD`), hiển thị rõ lý do nếu `SKIPPED` (ví dụ do `mondaySkipIncremental` hoặc ghi đè thủ công).
  - Sửa lỗi `Toggle Monday` hiện tại: sau khi `PUT /config/weekly-policies/:env` thành công phải gọi `await load()` để cập nhật UI ngay.
  - Sửa logic clear thông báo: mỗi lần submit/action phải reset `error` và `message` trước khi gọi API để không hiển thị chồng thông báo cũ.

### 2. Chỉnh sửa thủ công mọi cấu hình trên Dashboard
- Trong tab **Weekly**, phần **Weekly backup policies** phải cho phép chỉnh sửa thủ công đầy đủ (không chỉ `Toggle Monday`):
  - `mondaySkipIncremental` (bật/tắt bỏ Incremental Thứ 2)
  - `planStartTime`, `planEndTime`
  - `reportTime`, `saturdayReportTime`
  - `reminderEnabled`, `reminderTime`
  - `weekdayExecutionEnd`, `sundayExecutionEnd`
  - `timezone` (nếu có)
- Mở popup/modal chỉnh sửa cho **Weekly backup policies** và **Duration overrides** (`backupDurationMs`, `verifyDurationMs`) để lưu qua API tương ứng và ghi `config_audit_logs`.

### 3. Popup Chỉnh sửa (Edit Modal) cho `Storage`, `Workers`, `Policies`
- Thêm nút **Sửa** ở mỗi dòng của bảng trong 3 tab: **Storage**, **Workers**, **Policies**.
- Khi bấm **Sửa**, mở popup/modal chỉnh sửa đúng record đó, submit gọi API cập nhật (`PATCH` hoặc `PUT` theo route backend hiện có), sau đó `await load()` và cập nhật thông báo.
- Giữ nguyên các ràng buộc an toàn phía backend (khóa/cảnh báo khi có job `RUNNING`, không làm lộ secret plaintext).

### 4. Form & Validation (`required`, Checkbox `activeDays`)
- **Checkbox `activeDays`**: Đổi input text `activeDays` (cả ở form tạo mới lẫn popup sửa của `Policies`) thành nhóm checkbox cho các ngày: `MON`, `TUE`, `WED`, `THU`, `FRI`, `SAT`, `SUN` (hiển thị nhãn tiếng Việt dễ đọc, lưu mảng mã ngày).
- **Validate `required`**: Đánh dấu `required` và kiểm tra hợp lệ cho các trường bắt buộc phục vụ kết nối/vận hành:
  - Storage: `code`, `name`, `endpoint`, `port`, `bucket`, `accessKey`, `secretKey`, `environment` (khi tạo mới; khi sửa thì cho phép giữ nguyên secret nếu để trống).
  - Worker: `workerId`, `name`, `environment`, `storageTargetId`, `queueName`, `routingKey`, `prefetch`.
  - Policies: `componentType`, `componentRef`, `environment`, `activeDays` (ít nhất 1 ngày), `startTime`, `endTime`.

### 5. Việt hóa toàn bộ UI
- Chuyển toàn bộ title, subtitle, tab label, placeholder, header bảng, nút bấm, trạng thái, thông báo lỗi/thành công và tên popup sang **tiếng Việt**.

### 6. Style nút bấm rõ ràng theo chức năng
- Mọi `<button>` có thể bấm được phải có `cursor-pointer`, `padding` rõ ràng, `border` và `background-color` riêng biệt theo ngữ nghĩa:
  - Hành động chính / Tạo mới / Lưu: nền xanh đậm (`bg-blue-600 text-white border-blue-700`).
  - Chỉnh sửa / Đồng bộ / Gửi lại: nền xanh nhạt hoặc tím/indigo nhạt có border tương ứng.
  - Bật / Tắt / Skip / Enable: nền vàng/amber hoặc slate nhạt có border rõ.
  - Xóa: nền đỏ nhạt (`bg-red-50 text-red-700 border-red-200 hover:bg-red-100`).

Trước khi sửa code, hãy liệt kê ngắn gọn các endpoint backend hiện có để đảm bảo payload frontend khớp 100%.

## Task 3

Hãy đọc codebase hiện tại của `system-srm` (frontend `Configuration.tsx`, API client, backend routes/services, Prisma schema) và refactor toàn bộ luồng **Chính sách ↔ Lịch tuần** theo đúng nghiệp vụ sau:

### 1. Mô hình cốt lõi: Chính sách = Lịch tuần (1-1)
- Không tách rời 2 khái niệm độc lập `schedule_policies` và `weekly_policies` như hiện tại.
- Mỗi khi tạo **1 Chính sách**, hệ thống tạo ra **1 Lịch tuần tương ứng** gắn với 1 môi trường (`UAT` hoặc `PROD`) và **1 danh sách DB được chọn** (`databaseIds`).
- Một môi trường có thể có **nhiều Chính sách** khác nhau, mỗi chính sách quản lý một nhóm DB riêng (ví dụ: Chính sách 1 chọn `DB-1`; Chính sách 2 chọn `DB-2`, `DB-3`).

### 2. Yêu cầu tab **Chính sách** (khai báo cấu hình)
- Có bộ chọn/lọc môi trường (`UAT` / `PROD`).
- Form tạo mới và Popup **Sửa** chính sách gồm đầy đủ các trường sau (gắn `required` cho các trường bắt buộc):
  - **Tên chính sách** (`required`).
  - **Môi trường** (`UAT` / `PROD`, `required`).
  - **Danh sách Database áp dụng** (multi-select / checkbox các DB thuộc đúng môi trường đã chọn, bắt buộc chọn ít nhất 1 DB).
  - **Ngày backup Incremental** (dùng **checkbox** cho `Thứ 2` → `Thứ 7`, không dùng text input).
  - **Bỏ Incremental Thứ 2** (checkbox `mondaySkipIncremental`).
  - **Khung giờ lập kế hoạch** (`planStartTime` – `planEndTime`, `required`, ví dụ `08:30` – `15:02`).
  - **Giờ gửi báo cáo ngày thường** (`reportTime`, `required`, mặc định `16:00`).
  - **Giờ gửi báo cáo Thứ 7** (`saturdayReportTime`, `required`, mặc định `11:00`).
  - **Giờ nhắc trước backup** (`reminderTime`, mặc định `23:00`, có checkbox bật/tắt `reminderEnabled`).
  - **Giờ kết thúc backup ngày thường** (`weekdayExecutionEnd`, `required`, mặc định `07:00`).
  - **Backup Full Chủ nhật** (checkbox `sundayFullBackup`).
  - **Cho phép backup cả ngày Chủ nhật** (checkbox `sundayFullDayWindow`, `00:00–23:59`).
- Bảng danh sách chính sách có nút **Sửa** (mở Popup chỉnh sửa) và nút **Xóa**.
- *(Cũng bổ sung nút **Sửa** mở Popup cho từng record ở 2 tab **Storage** và **Workers**; gắn `required` cho các field bắt buộc phục vụ kết nối; khi sửa Storage nếu để trống secret thì giữ nguyên secret cũ.)*

### 3. Yêu cầu tab **Lịch tuần** (xem & vận hành theo từng Chính sách)
- Có dropdown/bộ chọn **Chọn lịch tuần / Chính sách** (hiển thị kèm môi trường).
- Khi chọn 1 chính sách/lịch tuần, hiển thị đúng **3 khối dữ liệu** của chính sách đó:
  1. **Thông tin lịch tuần**:
     - Hiển thị rõ: có backup Thứ 2 hay không, thời gian lập kế hoạch, thời gian gửi plan (ngày thường & Thứ 7), thời gian thông báo trước khi backup, thời gian backup / kết thúc, có backup Full Chủ nhật hay không & có cho phép cả ngày không.
     - Có nút **Sửa chính sách** mở thẳng Popup chỉnh sửa.
  2. **Bảng Ước lượng thời gian**:
     - Liệt kê **tất cả các backup job trong tuần hiện tại** của các DB thuộc chính sách đó.
       *(Ví dụ: Chính sách 1 có `DB-1` với 3 ngày Incremental + CN Full = 4 dòng; Chính sách 2 có `DB-2`, `DB-3` chỉ chạy T3-T5-T7, không CN = 6 dòng.)*
     - Các cột: `Database`, `Môi trường (UAT/PROD)`, `Loại (Full/Incremental)`, `Backup`, `Ngày Backup`, `Verify`, `Nguồn`, `Thao tác`.
     - Các job ở **tương lai** chưa chạy thì **để trống** các trường kết quả chưa có; các job **đã xong** thì hiển thị dữ liệu thực tế.
  3. **Bảng Batch backup**:
     - Liệt kê **Plan theo từng ngày của tuần hiện tại** thuộc chính sách đó (1 ngày có thể gom nhiều DB).
     - Các cột: `Ngày chạy`, `Môi trường`, `Loại`, `Trạng thái`, `Lí do`, `Thao tác` (`Gửi lại báo cáo`, `Gửi lại tổng kết`, kèm nút bật/tắt `Skip` nếu cần).
     - Các ngày ở **tương lai** chưa chạy thì **để trống** các trường kết quả chưa có; các ngày **đã xong** thì hiển thị dữ liệu thực tế.

### 4. Backend & Database
- Thiết kế/cập nhật Prisma schema và API để liên kết chặt 1-1 giữa **Chính sách** và **Lịch tuần**, đồng thời gắn danh sách `database_ids` vào chính sách.
- Khi tạo/sửa/xóa chính sách trên Dashboard: tự động đồng bộ lại danh sách job dự kiến trong tuần (cho bảng **Ước lượng thời gian**) và batch theo ngày trong tuần hiện tại (cho bảng **Batch backup**), có ghi `config_audit_logs`.
- Giữ nguyên các chốt an toàn hiện có: tối đa 1 job `RUNNING` / 1 `database_id`, snapshot `storage_target_id` + `bucket` + `object_key`, khóa/cảnh báo khi sửa config lúc có job `RUNNING`.

### 5. Yêu cầu UI/UX bắt buộc
- Chuyển **toàn bộ** title, subtitle, label, placeholder, header bảng, nút bấm, trạng thái, thông báo lỗi/thành công và Popup sang **tiếng Việt**.
- Mọi `<button>` có thể bấm được phải có `cursor-pointer`, `padding`, `border` và `background-color` riêng biệt đúng theo chức năng (Tạo/Lưu, Sửa/Gửi lại/Đồng bộ, Bật/Tắt/Skip, Xóa).
- Reset `error` và `message` cũ trước mỗi lần gọi API; gọi lại `load()` sau khi cập nhật thành công để UI luôn đồng bộ.

Hãy khảo sát schema Prisma, các route `/config/*` ở backend và `Configuration.tsx` trước, sau đó tóm tắt kế hoạch sửa đổi (schema + API + UI) rồi mới tiến hành code.