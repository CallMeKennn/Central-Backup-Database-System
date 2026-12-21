UPDATE "schedule_policies"
SET
  "active_days" = CASE
    WHEN 'SAT' = ANY("active_days") THEN "active_days"
    ELSE "active_days" || ARRAY['SAT']::TEXT[]
  END,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "component_type" IN ('PLANNER', 'WORKER')
  AND "timezone" = 'Asia/Ho_Chi_Minh';
