# Mục tiêu (Objective)
- Hoàn thiện luồng tạo backup job thủ công khi người dùng thao tác trên System SRM Dashboard gọi `POST /api/backup-jobs`, đồng bộ từ backend/API sang Control Plane để ghi nhận job và đẩy vào luồng điều phối cho các Worker agent.
- Khắc phục tình trạng lỗi `502 Bad Gateway` do phía Control Plane chưa có endpoint/logic nhận yêu cầu tạo job trực tiếp và do cách đọc response stream ở client gọi Orchestrator/Control Plane.

## 1. Bối cảnh & Tech Stack (Context)
- **Ngôn ngữ / Framework:** TypeScript, Node.js, Express (Backend / Dashboard API), Fastify (Control Plane), React/Vite (System SRM Dashboard)
- **Database / Hạ tầng:** PostgreSQL (metadata & trạng thái job), RabbitMQ (vhost `system-srm`, Outbox/dispatcher cho Worker agent), Docker, Windows local (`nodemon`, `ts-node`)
- **File / Thư mục liên quan:**
  - `system-srm` (System SRM Dashboard & Backend API, route `/api/backup-jobs` và client gọi Orchestrator)
  - `control-plane` (Fastify server, `planner`, `scheduler`, `dispatcher/outbox`, repositories thao tác metadata/schedules/jobs)
  - Worker agent modules (tiêu thụ job từ queue/outbox để thực thi backup)

## 2. Quy tắc bắt buộc (Constraints & Rules)
- **NÊN làm (DO):**
  - Sử dụng `async/await` và xử lý lỗi bằng `try/catch` rõ ràng, log chi tiết lỗi gốc trước khi trả response.
  - Đọc HTTP response body một lần duy nhất (ví dụ đọc text trước rồi mới parse JSON) để tránh lỗi tiêu thụ stream hai lần.
  - Viết comment ngắn gọn ở các hàm phức tạp và tái sử dụng repository/service hiện có của Control Plane.
  - Giữ nguyên cấu trúc response API hiện tại cho các endpoint đang hoạt động.
- **KHÔNG được làm (DON'T):**
  - Không cài thêm thư viện ngoài nếu chưa được yêu cầu.
  - Không tự ý xóa dữ liệu hoặc chạy lệnh phá hủy trên database trong quá trình phát triển.
  - Không sửa đổi các file trong thư mục `config/` hoặc `legacy/` nếu không thật sự cần thiết.
  - Không hardcode mật khẩu, token, đường dẫn tuyệt đối (dùng biến môi trường `.env`).

## 3. Yêu cầu chi tiết (Step-by-Step Tasks)
1. **Bước 1:** Rà soát luồng hiện tại từ System SRM Dashboard -> Backend (`POST /api/backup-jobs`) -> Orchestrator client -> Control Plane để xác định payload, header xác thực và endpoint đang thiếu hoặc lệch tên.
2. **Bước 2:** Bổ sung endpoint và logic tạo backup job trên Control Plane (kiểm tra hợp lệ dữ liệu đầu vào & target/connection tồn tại, tạo bản ghi job trong PostgreSQL, đẩy job qua Outbox/RabbitMQ để Worker agent nhận xử lý).
3. **Bước 3:** Cập nhật phía gọi sang Control Plane ở Backend để xử lý response/lỗi chính xác và trả về JSON theo đúng định dạng mẫu cho Dashboard.

## 4. Ví dụ đầu vào / đầu ra (Input / Output Examples)
