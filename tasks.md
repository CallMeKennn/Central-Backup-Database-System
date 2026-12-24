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

## Task 4
Hãy đọc codebase hiện tại của `system-srm` (frontend router, Navbar/Sidebar, các trang/component, và các route backend liên quan đến scheduler/weekly) và thực hiện 3 đầu việc sau:

### 1. Bỏ/ẩn `Scheduler` cũ và đưa `Lịch tuần` ra ngoài Navbar
- **Trên Navbar / Router:**
  - Gỡ bỏ hoặc ẩn mục **Scheduler** (trang lập lịch bằng cron expression cũ) để tránh xung đột với mô hình **Chính sách = Lịch tuần (1-1)**.
  - Tách phần **Lịch tuần** (trước đây nằm trong `Configuration.tsx`) ra thành **một trang / mục riêng trên Navbar** (route riêng, ví dụ `/weekly-schedule`), đặt đúng vị trí phù hợp để người dùng mở vào là xem được ngay toàn bộ kế hoạch và lịch sử đã chạy.
  - Trong trang **Cấu hình (`Configuration`)**, chỉ giữ lại 3 tab cấu hình: **Lưu trữ (`Storage`)**, **Worker (`Workers`)**, **Chính sách (`Policies`)**.
- **Chức năng trang `Lịch tuần` ngoài Navbar:**
  - Cho phép chọn/lọc theo **Chính sách** và **Môi trường (`UAT` / `PROD` / `Tất cả`)** để xem toàn bộ lịch đã chạy và sắp chạy.
  - Giữ nguyên 3 khối dữ liệu như đã thống nhất:
    1. **Thông tin lịch tuần** (bỏ Incremental T2 hay không, khung giờ lập kế hoạch, giờ gửi báo cáo ngày thường & Thứ 7, giờ nhắc, giờ kết thúc, có backup Full Chủ nhật / cả ngày không).
    2. **Bảng Ước lượng thời gian** (tất cả job trong tuần của các DB thuộc chính sách đang chọn; ngày tương lai để trống các trường chưa có dữ liệu, job đã chạy xong hiển thị dữ liệu thực tế).
    3. **Bảng Batch backup** (plan theo từng ngày trong tuần, lý do nếu `SKIPPED`, các nút thao tác: `Gửi lại báo cáo`, `Gửi lại tổng kết`, `Skip/Enable`).

### 2. Dọn luồng Backend / Dispatcher
- Chuyển toàn bộ luồng lập lịch và kích hoạt job sang dùng duy nhất **Chính sách (`schedule_policies` / `backup_batches`)** làm *Single Source of Truth*, không chạy song song bộ trigger cron của `Scheduler` cũ nữa.
- **Lưu ý an toàn:** KHÔNG xóa bảng `backup_plans` ở database nếu `backup_jobs.plan_id` hoặc migration cũ vẫn đang tham chiếu; chỉ ngừng gọi/dispatch từ luồng cron cũ ở backend.

### 3. Việt hóa toàn bộ các trang còn lại (trừ `Configuration`)
- Rà soát tất cả các trang và component khác trong frontend (Navbar/Sidebar, Dashboard/Tổng quan, Databases, Backups/Jobs, Verification/Restore, Logs/Audit, Modal, Toast/Alert, trạng thái badge, empty state, tooltip...).
- Chuyển toàn bộ **title, subtitle, label, header bảng, placeholder, button, thông báo lỗi/thành công và trạng thái** sang **tiếng Việt** tự nhiên, đồng nhất thuật ngữ với trang `Configuration` đã Việt hóa trước đó (không cần sửa lại phần Việt hóa của `Configuration` trừ khi tách tab `Lịch tuần` ra ngoài).
- Đảm bảo các nút bấm vẫn giữ style rõ ràng (`cursor-pointer`, `padding`, `border`, `background-color` phù hợp ngữ nghĩa hành động).

Trước khi sửa code, hãy liệt kê danh sách các file frontend/backend sẽ bị thay đổi để tôi rà soát nhanh.

## Task 5
Hãy đọc codebase hiện tại của `system-srm` (frontend phần Tạo/Sửa Chính sách, trang/tab Lịch tuần, API client, và backend routes/services liên quan đến `schedule_policies` / `backup_batches` / `backup_duration_estimates`) và cập nhật toàn diện theo các yêu cầu sau:

### 1. Sửa bug & đồng bộ state ở phần Tạo/Sửa Chính sách
- **Lỗi `Cannot read properties of null (reading 'reset')`:** Không gọi `e.currentTarget.reset()` sau `await`. Dùng controlled form state (hoặc `formRef.current?.reset()` kèm optional chaining) và reset state sạch sẽ sau khi tạo thành công.
- **Tạo xong không hiện ngay trên bảng (phải F5):** Sau `POST /config/schedule-policies` thành công, backend phải trả về record đầy đủ (kèm `databaseLinks` / relation) và frontend phải gọi lại `load()` + cập nhật đúng danh sách/filter hiện tại để record mới xuất hiện ngay.
- **Lọc bỏ DB đã có chính sách:** Ở phần chọn **Database áp dụng** khi tạo chính sách mới, ẩn hoặc disable (kèm ghi chú đã thuộc chính sách nào) các DB đã được gán vào chính sách khác cùng môi trường; khi **Sửa** chính sách thì vẫn cho phép giữ/bỏ chọn các DB thuộc chính sách hiện tại.

### 2. Logic & UI phụ thuộc giữa các field trong form Chính sách
- **Label cho phần chọn ngày trong tuần:** Thêm label/tiêu đề rõ ràng cho nhóm checkbox ngày backup (ví dụ: `Ngày backup trong tuần (Incremental)`).
- **Nhắc trước backup:** Chỉ hiển thị input chọn giờ nhắc (`reminderTime`) khi bật checkbox **Bật nhắc trước backup** (`reminderEnabled === true`).
- **Chủ nhật Full cả ngày:** Mặc định khi chọn **Backup Full Chủ nhật** (`sundayFullBackup === true`) thì tự động áp dụng khung cả ngày (`00:00–23:59`) — **bỏ** checkbox riêng `Cho phép backup cả ngày Chủ nhật`.
- **Ràng buộc Chủ nhật ↔ Thứ 2:** Khi tích chọn **Backup Full Chủ nhật**, tự động `disabled` (và bỏ chọn/bật cờ skip tương ứng) **Thứ 2** vì Chủ nhật đã backup Full; khi bỏ chọn Chủ nhật thì mở lại để cấu hình.
- **Bỏ hẳn "Bỏ Incremental Thứ 2":** Xóa checkbox/field `Bỏ Incremental Thứ 2` ở cả form Tạo/Sửa chính sách lẫn khối **Thông tin lịch tuần** trên tab **Lịch tuần** (vì tương quan Chủ nhật ↔ Thứ 2 đã xử lý trực tiếp).
- **Khung lập kế hoạch & gửi plan Thứ 7:** Chỉ hiển thị 2 input **Thời gian lập kế hoạch Thứ 7** và **Thời gian gửi plan Thứ 7** khi tích chọn **Backup full Chủ nhật** (`sundayFullBackup === true`).

### 3. Bảng "Ước lượng thời gian" ở trang/tab Lịch tuần & Rule hiển thị theo thời gian (`Asia/Ho_Chi_Minh`)
- **Thêm cột:** Bổ sung cột **Thời gian ước lượng backup** (bên cạnh các cột hiện có như `Database`, `Môi trường`, `Loại`, `Backup`, `Ngày Backup`, `Verify`, `Nguồn`, `Thao tác`).
- **Danh sách đầy đủ job trong tuần:** Liệt kê toàn bộ backup job của tuần hiện tại theo chính sách đang chọn (VD: chính sách 1 DB chạy cả tuần trừ Thứ 2 → đủ 6 record: `Thứ 3`, `Thứ 4`, `Thứ 5`, `Thứ 6`, `Thứ 7`, `Chủ nhật`).
- **Rule hiển thị bắt buộc cho ô Thời gian ước lượng (và các trường chưa có dữ liệu):**
  - **Ngày đã qua** (VD: Thứ 3, Thứ 4 nếu hôm nay là Thứ 5 sau 16:00): hiển thị đầy đủ dữ liệu thực tế/kết quả các cột.
  - **Ngày hôm nay, đang TRONG khung lập kế hoạch** (`now < planEndTime`, VD plan `08:30–12:00` và hiện tại `09:00`): **KHÔNG** hiển thị giá trị ước tính (để trống giá trị số) và chỉ render trạng thái **`Đang tính toán`** có hiệu ứng nhấp nháy (`animate-pulse`).
  - **Ngày hôm nay, SAU khi kết thúc lập kế hoạch** (`now >= planEndTime`, VD sau `12:00` hoặc sau `16:00`): mới được phép hiển thị **giá trị ước tính backup** (các trường chưa chạy xong để trống/`-`).
  - **Ngày tương lai trong tuần** (VD: Thứ 6, Thứ 7, Chủ nhật): giữ record trong bảng nhưng **để trống** các trường chưa có dữ liệu.

### 4. Badge màu cho Trạng thái & Môi trường ở tab "Lịch tuần"
- Ở **tất cả các bảng** trong tab **Lịch tuần** (Ước lượng thời gian, Batch backup, danh sách liên quan), cột **Môi trường** và cột **Trạng thái** phải render dạng badge có `background-color`, `border` và `padding` riêng theo từng giá trị:
  - **Môi trường:** `PROD` (đỏ/cam nhạt + border đỏ/cam), `UAT` (xanh dương/indigo nhạt + border tương ứng).
  - **Trạng thái:** phân biệt rõ màu theo ngữ nghĩa (`READY` / `PENDING` / `RUNNING` / `COMPLETED` / `SUCCESS` / `FAILED` / `SKIPPED`).

### 5. Kiểm tra & giữ an toàn
- Giữ tiếng Việt đồng nhất, nút bấm có `cursor-pointer`, `padding`, `border`, `background-color` đúng ngữ nghĩa, và ghi `config_audit_logs` khi cập nhật.
- Liệt kê nhanh các file sửa trước/sau khi áp dụng và nêu rõ cách kiểm thử cho cả 3 mốc thời gian (trước/trong/sau `planEndTime`).

## Task 6
Hãy đọc codebase hiện tại của `system-srm` (frontend `Configuration.tsx`, API client, và các route backend `/config/schedule-policies`, `/config/workers`, `/config/storage-targets`) và sửa triệt để 2 nhóm lỗi sau:

### 1. Sửa lỗi 400 `Invalid request` (`saturdayReportTime`: Expected string, received null)
- **Backend (Zod schema của route tạo/sửa `schedule-policies`):**
  - Cập nhật `saturdayReportTime` (và các field thời gian khác như `reportTime`, `reminderTime`, `weekdayExecutionEnd`, `planStartTime`, `planEndTime`) dùng `z.preprocess` để chuẩn hóa `null`, `undefined` hoặc `""` về giá trị mặc định hợp lệ (ví dụ: `"11:00"` cho `saturdayReportTime`, `"16:00"` cho `reportTime`, `"23:00"` cho `reminderTime`, `"07:00"` cho `weekdayExecutionEnd`) trước khi validate regex `HH:mm`.
  - Hoặc nếu nghiệp vụ cho phép lưu `null` khi tắt `sundayFullBackup`, thì đổi schema sang `.nullable().optional()` và kiểm tra lại Prisma schema + logic planner có xử lý an toàn giá trị `null` không.
- **Frontend (trước khi `POST`/`PUT` policy):**
  - Normalize toàn bộ các field thời gian trong payload builder: nếu field bị ẩn hoặc rỗng thì gán giá trị mặc định hợp lệ, không bao giờ gửi `null` lên field backend đang yêu cầu `string`.

### 2. Sửa lỗi `Cannot read properties of null (reading 'reset')` và lỗi không tự cập nhật bảng (phải F5) cho cả **Chính sách**, **Worker**, và **Kho lưu trữ**
- **Rà soát toàn bộ các submit handler (`createPolicy`, `updatePolicy`, `createWorker`, `updateWorker`, `createStorage`, `updateStorage`):**
  - **Tuyệt đối không gọi `e.currentTarget.reset()` sau `await`** (vì trong React, `e.currentTarget` có thể bị `null` sau khi qua `await` hoặc khi modal/form đã unmount/re-render).
  - Thay bằng 1 trong 2 cách an toàn:
    - Chuyển sang `useRef<HTMLFormElement>(null)` cho từng form và gọi `formRef.current?.reset()` (có optional chaining), **hoặc**
    - Dùng controlled state rồi reset state về giá trị mặc định sau khi API trả về thành công.
- **Đảm bảo tạo/sửa xong phải hiện ngay trên bảng mà không cần F5:**
  - Reset `error` và `message` cũ trước mỗi lần gọi API.
  - Sau khi `POST`/`PUT`/`DELETE` thành công:
    - Đóng popup/modal (nếu đang sửa).
    - Gọi `await load()` (hoặc refetch đúng API danh sách tương ứng) và đảm bảo backend trả về đầy đủ object kèm relation (ví dụ `databaseLinks` cho policy) để UI render ngay dữ liệu mới.
    - Kiểm tra nếu frontend đang dùng filter (ví dụ theo môi trường `selectedEnv`) thì đảm bảo record mới tạo vẫn khớp bộ lọc hoặc tự động cập nhật state danh sách ngay lập tức, không nuốt lỗi trong `catch` của `load()`.

Hãy liệt kê các file frontend/backend bạn sẽ sửa trước khi áp dụng, sau đó tiến hành cập nhật code và kiểm tra lại luồng Tạo → Hiện ngay trên bảng → Sửa → Xóa cho cả 3 mục: Chính sách, Worker, Kho lưu trữ.

## Task 7
Bạn đang làm việc trong dự án backup database gồm control plane, dashboard và work agent (Node.js, ES modules). Hỗ trợ PostgreSQL, MySQL, MongoDB. Luồng mỗi job: dump → SHA-256 → verify (restore thử) → upload lên MinIO ở server khác.

Mục tiêu:
A. Giảm tổng thời gian của luồng.
B. Planner ước lượng thời gian backup từng DB, lưu vào database, hiển thị trên dashboard.
C. Chỉ bản backup verify đạt mới được upload lên MinIO.

BƯỚC 0 - Khảo sát, chưa sửa code
Đọc các file *.executor.js, *.dispatcher.js, backup-executor.interface.js. Tìm code upload MinIO, planner/scheduler, API giữa control plane và agent, schema database và dashboard. Trình bày luồng hiện tại kèm kế hoạch sửa. Chờ tôi duyệt rồi mới code. Nếu thiếu thông tin thì hỏi, không tự đoán.

BƯỚC 1 - Đo thời gian
Ghi lại thời gian từng pha (dump, checksum, verify, upload), dung lượng dữ liệu nguồn và dung lượng file backup của mỗi job. Cần có số liệu trước khi tối ưu.

BƯỚC 2 - Quy tắc verify và upload (bắt buộc)
- Chạy nối tiếp. Chỉ upload khi verify trả về overallStatus = PASSED.
- Backup sai (lệch kích thước hoặc checksum, restore lỗi do dữ liệu, lệch số bảng/collection): đánh dấu FAILED, không upload.
- Không verify được do hạ tầng (server verify mất kết nối, hết đĩa, timeout): đánh dấu VERIFY_ERROR, giữ file local và thử lại, không upload.
- Upload lỗi: giữ file local, chỉ thử lại bước upload.
- Chỉ xóa file local của bản đạt sau khi đã kiểm tra object trên MinIO.

BƯỚC 3 - Tối ưu
- SHA-256: với MySQL và MongoDB, tính hash trong lúc ghi file (MongoDB dùng --archive ra stdout). PostgreSQL vẫn giữ --file để pg_restore song song hiệu quả.
- PostgreSQL: dùng --compress=zstd:3 nếu pg_dump và pg_restore từ bản 16 (kiểm tra build có hỗ trợ zstd), ngược lại --compress=1. Thêm --jobs cho pg_restore, cấu hình được.
- MySQL: trong verification-mysql, bỏ file trung gian verification.sql, lọc dump và pipe thẳng vào mysql. Xử lý theo Buffer, chỉ sửa các dòng CREATE DATABASE, DROP DATABASE, USE; mọi dòng khác giữ nguyên từng byte (code hiện tại làm hỏng ký tự UTF-8 nằm ở ranh giới chunk). Vẫn phải chặn USE tới database lạ: khi lỗi, dừng tiến trình mysql ngay, không để lệnh nào chạy vào DB nguồn.
- MongoDB: cho cấu hình --numParallelCollections và --numInsertionWorkersPerCollection.
- MinIO: multipart upload, cho cấu hình partSize và số part đồng thời. Kiểm tra kích thước object sau upload, lưu SHA-256 vào metadata.
- Verify: cho phép cấu hình connection của server verify riêng. Số bảng kỳ vọng vẫn lấy từ DB nguồn, restore và xóa DB tạm trên server verify.
- Giới hạn số job chạy đồng thời để không nghẽn CPU, đĩa, mạng.
- Chưa chuyển sang mydumper hay pg_dump định dạng directory; chỉ đề xuất nếu số đo cho thấy cần.

BƯỚC 4 - Ước lượng thời gian
- Agent thu thập dung lượng dữ liệu không tính index: PostgreSQL dùng pg_table_size của các bảng, MySQL dùng information_schema.tables.data_length, MongoDB dùng dbStats.dataSize. Gửi về control plane.
- Planner tính riêng từng pha theo trung vị tốc độ của các job thành công gần nhất của DB đó. Dump và restore tính theo dung lượng nguồn; checksum và upload tính theo dung lượng file backup (suy từ tỷ lệ nén trong lịch sử).
- Tổng = dump + checksum + verify + upload. Nếu checksum đã tính lúc dump thì không cộng riêng.
- Chưa đủ 3 job: dùng lịch sử cùng engine trên cùng agent, rồi mới tới giá trị mặc định cấu hình được, độ tin cậy LOW.
- Đổi cấu hình nén hoặc số luồng thì không dùng lẫn lịch sử cũ.
- Lưu vào database: ước lượng từng pha, tổng, khoảng min-max, độ tin cậy, thời gian thực tế. Viết migration theo ORM đang dùng.
- Dashboard: hiển thị thời gian dự kiến của từng DB, trạng thái, pha đang chạy, thời gian đã trôi qua, so sánh dự kiến với thực tế. Quá dự kiến thì báo "lâu hơn dự kiến".
- Lỗi khi ước lượng không được làm hỏng job backup.

Yêu cầu chung
- Giữ tương thích với bản backup cũ.
- Không đưa mật khẩu vào log hoặc tham số dòng lệnh.
- Giữ cơ chế xóa file tạm và DB tạm khi lỗi.
- Viết test cho estimator, bộ lọc MySQL (có dữ liệu tiếng Việt, emoji, ranh giới chunk), và kiểm tra rằng bản FAILED hoặc VERIFY_ERROR không bao giờ được upload.
- Làm từng bước, sau mỗi bước báo cáo thay đổi và số đo trước/sau.

## Task 8
Cập nhật 2 phần sau:
1. Form Chính sách: thêm range thời gian backup (backupStartTime -> backupEndTime). Nếu khoảng này giao với 07:30-17:30 (xử lý cả trường hợp qua đêm), hiển thị cảnh báo đỏ kèm icon warning và yêu cầu xác nhận trước khi submit.
2. Telegram notifier (weekly-notification.worker.js / telegram.notifier.js): đổi format DAILY BACKUP SUMMARY sang tiếng Việt dùng HTML (parse_mode: "HTML"), định dạng ngày theo Asia/Ho_Chi_Minh (VD: CN, 20/12/2026), tách từng DB thành cây dòng (Backup, Verify, Thời lượng, Lưu trữ) và thay N/A / "-" bằng "—".

## Task 9
Hãy đọc codebase hiện tại của `system-srm` (frontend trang/tab Lịch tuần, trang Job backup, API client, và backend routes/services/workers liên quan đến `schedule_policies`, `backup_batches`, `backup_jobs`, `backup_duration_estimates`, `telegram.notifier.js`, `weekly-notification.worker.js`) và sửa toàn diện các vấn đề sau:

### 1. Logic `SKIP` cho các ngày trước ngày tạo chính sách
- Khi tạo chính sách mới vào giữa tuần (ví dụ: Thứ 5, `24/12/2026`), các job/batch của những ngày **trước ngày tạo** trong tuần đó (Thứ 2, Thứ 3, Thứ 4) phải được đánh dấu `SKIPPED` (lý do rõ ràng, VD: `Trước thời điểm tạo chính sách`) và **không** được dispatch/chạy lại.
- Ở bảng **Ước lượng thời gian**, các bản ghi thuộc ngày trước ngày tạo hiển thị trạng thái `SKIPPED` (badge tiếng Việt tương ứng).

### 2. Việt hóa & styling badge cho cột "Nguồn" (cả 2 bảng)
- Ở cả **Ước lượng thời gian** và **Batch backup trong tuần**, đổi giá trị cột **Nguồn** sang tiếng Việt:
  - `FULL` / `Full` → `Toàn phần` (hoặc `Full`)
  - `INCREMENTAL` / `Incremental` → `Gia tăng` (hoặc `Incremental`)
- Áp dụng badge CSS rõ ràng cho từng loại: `background-color`, `padding`, `border`, `border-radius`, màu chữ tương phản (đồng bộ với badge `Môi trường` và `Trạng thái`).

### 3. Sửa bảng "Batch backup trong tuần"
- **Dải ngày hiển thị:** Chuyển từ `CN tuần trước → T7 tuần này` sang **`T2 tuần này → CN tuần này`** (theo múi giờ `Asia/Ho_Chi_Minh`).
- **Đổi tên & chức năng nút ở cột Thao tác:**
  - `Gửi lại báo cáo` → **`Gửi lại Plan backup`**: gửi kế hoạch backup của ngày được chọn vào Telegram.
  - `Gửi lại tổng kết` → **`Gửi lại báo cáo`**: gửi kết quả backup của ngày được chọn vào Telegram, bao gồm **nội dung dạng bảng** VÀ **file `.PDF` đính kèm**.
- **Trạng thái enable/disable nút theo mốc thời gian (ví dụ hôm nay là Thứ 5, chưa tới giờ backup của Thứ 5):**
  - **Ngày quá khứ (T2, T3, T4):** `Gửi lại Plan backup` = **enable**, `Gửi lại báo cáo` = **enable**, `Skip` = **disable** (vì đã chạy/qua ca).
  - **Ngày hiện tại (chưa tới giờ backup) & ngày tương lai (T6, T7, CN):** `Gửi lại Plan backup` = **disable**, `Gửi lại báo cáo` = **disable**, `Skip` = **enable**.
  - *(Nếu batch/ngày đã bị `SKIPPED`, xử lý nút `Skip` an toàn để không skip trùng).*
- **Đồng bộ `Skip` sang bảng "Ước lượng thời gian":** Khi bấm `Skip` trên một ngày ở **Batch backup trong tuần**, cập nhật trạng thái toàn bộ backup job của ngày đó trong bảng **Ước lượng thời gian** thành `SKIPPED` ngay (cả backend lẫn refetch/sync state UI).

### 4. Thống nhất thời gian dự kiến backup giữa 2 tag
- Rà soát lý do **Thời gian dự kiến backup** ở trang **Job backup** khác với **Ước lượng thời gian** ở **Lịch tuần** cho cùng 1 job (lệch timezone, lệch nguồn đọc `backup_duration_estimates` vs `backup_jobs`, lệch `backupType` hoặc lệch khoảng thời gian lấy lịch sử).
- Dùng chung **1 hàm/service tính toán duy nhất** (Single Source of Truth) cho cả 2 màn hình, có log/metadata rõ nguồn estimate (`history` / `policy` / `default`).

### 5. Cột "Thời lượng verify" ở bảng "Ước lượng thời gian"
- **Mặc định bỏ cột `Thời lượng verify`** khỏi bảng `Ước lượng thời gian` để giảm nhiễu thông tin; nếu backend/UI vẫn giữ dữ liệu verify cho báo cáo/chi tiết thì nêu ngắn gọn lý do giữ lại (ví dụ: phục vụ đối chiếu SLA khôi phục hoặc kiểm tra integrity), còn trên bảng chính ưu tiên gọn.

### 6. Bổ sung "Thời gian bắt đầu backup" vào Thông tin lịch tuần
- Hiển thị rõ **Thời gian bắt đầu backup** (và khung giờ backup `backupStartTime – backupEndTime` nếu có) trong khối **Thông tin lịch tuần** ở trang `Lịch tuần`, lấy trực tiếp từ `schedule_policies`.

### 7. Kích hoạt đầy đủ các action gửi Telegram theo vòng đời job
- Kiểm tra và nối đủ các hook/worker gửi thông báo Telegram (kèm guard kiểm tra `chat_id` hợp lệ trước khi gọi API):
  1. Đến thời gian **gửi Plan backup**.
  2. Thời điểm **nhắc trước backup** (`reminderTime` khi bật).
  3. Khi **từng database backup thành công hoặc thất bại**.
  4. Khi **kết thúc backup** (tổng hợp/báo cáo ngày + xuất PDF khi gửi lại báo cáo).

### 8. Output yêu cầu
- Liệt kê các file backend/frontend thay đổi, giải thích ngắn gọn nguyên nhân lệch estimate giữa 2 tag, và nêu cách test nhanh cho từng luồng (đặc biệt luồng `Skip` đồng bộ 2 bảng và gửi Telegram có PDF).

## Task 10
Đọc toàn bộ codebase `system-srm` (frontend trang/tab Lịch tuần, Job backup, API client, và backend `schedule_policies`, `backup_batches`, `backup_jobs`, `backup_duration_estimates`, planner/scheduler, `telegram.notifier.js`, `weekly-notification.worker.js`, PDF exporter) và sửa triệt để các yêu cầu sau theo múi giờ `Asia/Ho_Chi_Minh`:

1. Chống auto-run / backfill sai khi tạo chính sách:
   - Khi tạo chính sách mới vào giữa tuần (VD: Thứ 5, 24/12/2026), TUYỆT ĐỐI KHÔNG tự chạy job quá khứ và KHÔNG gửi báo cáo ngay lúc save.
   - Mọi ngày trước ngày tạo trong tuần đó (21/12, 22/12, 23/12) phải ở trạng thái `SKIPPED` (không tạo/không chạy job).
   - Khi vừa tạo chính sách cho ngày hiện tại, tạo 2 job trong bảng `Job backup` ở trạng thái `PENDING` thuộc khung lập kế hoạch (`08:30–14:45`), KHÔNG để mặc định `QUEUED` mù nếu chưa qua planner.

2. Vòng đời & Telegram hooks theo mốc thời gian:
   - `reportTime` (VD 14:50): gửi Telegram thông báo kế hoạch backup job tiếp theo.
   - `reminderTime` (VD 14:55): gửi Telegram nhắc sắp đến giờ backup.
   - `backupStartTime` (VD 15:00): bắt đầu chạy các job cần chạy của ngày đó.
   - Sau từng DB (thành công hoặc thất bại): gửi Telegram báo trạng thái từng DB.
   - Sau `backupEndTime` (VD 15:10): gửi Telegram kết quả ngày kèm file `.PDF` đính kèm.
   - Mọi nơi gửi Telegram đều phải guard `chat_id` hợp lệ (tránh lỗi 400 `chat_id is empty`).

3. Chính sách `sameDayExecution` + Validation 2 chế độ + Cảnh báo 07:30–17:30:
   - Thêm selectbox/checkbox `sameDayExecution` (true = cùng ngày D, false = sang ngày D+1) và range giờ backup (`backupStartTime` – `backupEndTime`).
   - Chế độ `true`: bắt buộc `planStart < planEnd <= reportTime <= reminderTime <= backupStart` (sai thứ tự báo lỗi ngay).
   - Chế độ `false`: `backupStart` mặc định ở `D+1`; nếu `reminderTime >= planStart` (VD 08:30 và 23:00) thì `reminderTime` ở `D`; nếu `reminderTime < planStart` (VD 08:30 và 00:00) thì `reminderTime` ở `D+1` cùng `backupStart`. Vẫn giữ thứ tự thực tế và chặn `reminderTime` (ở `D+1`) vượt/trùng `backupStart`.
   - Nếu `backupStartTime – backupEndTime` (hỗ trợ qua đêm) giao với `07:30–17:30`, hiện cảnh báo đỏ kèm icon warning và yêu cầu xác nhận trước khi lưu.

4. Bảng "Batch backup trong tuần" (đủ 7 ngày T2 → CN, VD 21/12 → 27/12):
   - Mỗi record hiển thị: `Ngày lập plan` (`planDate`), `Ngày chạy backup thực tế` (`backupDate`), nhãn `(D)` hoặc `(D+1)`.
   - Cột `Nguồn`: tiếng Việt (`Toàn phần` / `Gia tăng`) + CSS badge (`background-color`, `padding`, `border`, `border-radius`).
   - Quy tắc `SKIP`: nếu bật `Full Chủ nhật` thì `Thứ 2` bắt buộc `SKIP` (không tạo plan/chạy sang T3); các ngày trước ngày tạo policy cũng `SKIP`; record đã `SKIP` disable nút `Skip` chống skip trùng.
   - Bấm `Skip` ở Batch phải đồng bộ toàn bộ job của ngày đó trong bảng `Ước lượng thời gian` sang `SKIPPED`.
   - Đổi tên nút: `Gửi lại báo cáo` -> `Gửi lại Plan backup` (gửi kế hoạch); `Gửi lại tổng kết` -> `Gửi lại báo cáo` (gửi nội dung dạng bảng + file `.PDF`).
   - Enable/disable nút theo mốc thời gian: ngày quá khứ bật 2 nút gửi lại & tắt `Skip`; ngày hiện tại (chưa tới giờ backup) và ngày tương lai tắt 2 nút gửi lại & bật `Skip`.
   - Phân biệt 2 chế độ trên danh sách tuần: `sameDayExecution = true` hiển thị `T2 -> CN` (T2 `SKIP` nếu Full CN); `sameDayExecution = false` phản ánh độ trễ `D -> D+1` (T2 `SKIP` -> plan đầu từ T3 chạy sáng T4, nối tới plan CN Full chạy sáng T2 tuần sau), kèm 2 cột ngày rõ ràng.

5. Bảng "Ước lượng thời gian", Tag Job backup & Thông tin lịch tuần:
   - Bỏ cột `Thời lượng verify` khỏi bảng `Ước lượng thời gian` (mặc định).
   - Thống nhất 1 hàm/service tính duration duy nhất để thời gian dự kiến giữa Tag Job backup và bảng `Ước lượng thời gian` khớp nhau.
   - Thêm `Thời gian bắt đầu backup` (và khung giờ backup) vào khối `Thông tin lịch tuần`.

6. Output: liệt kê file sửa, giải thích ngắn gọn nguyên nhân 3 lỗi hiện tại (22/23/24 và 6 record), và hướng dẫn test nhanh (bao gồm cách giả lập/trigger mốc `14:50/14:55/15:00/15:10` khi `now` đã qua `16:35`).