-- Đổi mã hồ sơ vay dạng SME-<số> sang SME-<ngày tạo giờ Việt Nam>-<số trong ngày, từ 8001>.
-- Chỉ đổi loan_applications.application_code và mã nhắc trong internal_notifications.message.
-- Backup và khôi phục thử trước khi áp. Chạy lại không đổi thêm gì.
BEGIN;
SET LOCAL lock_timeout = '15s';
LOCK TABLE loan_applications, internal_notifications IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE loan_code_mapping ON COMMIT DROP AS
WITH short AS (
  SELECT id, application_code AS old_code, created_at,
         to_char(created_at + interval '7 hours', 'YYYYMMDD') AS day
  FROM loan_applications
  WHERE application_code ~ '^SME-[0-9]+$'
),
used AS (
  SELECT split_part(application_code, '-', 2) AS day, max(split_part(application_code, '-', 3)::int) AS last
  FROM loan_applications
  WHERE application_code ~ '^SME-[0-9]{8}-[0-9]+$'
  GROUP BY 1
)
SELECT s.id, s.old_code,
       'SME-' || s.day || '-' || (
         greatest(coalesce(u.last, 0), 8000)
         + row_number() OVER (PARTITION BY s.day ORDER BY s.created_at, substring(s.old_code FROM 5)::bigint)
       ) AS new_code
FROM short s LEFT JOIN used u USING (day);

UPDATE loan_applications l SET application_code = m.new_code
FROM loan_code_mapping m WHERE l.id = m.id;

DO $rename$
DECLARE
  item record;
BEGIN
  FOR item IN SELECT old_code, new_code FROM loan_code_mapping LOOP
    UPDATE internal_notifications
    SET message = regexp_replace(message, item.old_code || '(?![0-9-])', item.new_code, 'g')
    WHERE message ~ (item.old_code || '(?![0-9-])');
  END LOOP;
END
$rename$;

SELECT old_code || ' -> ' || new_code FROM loan_code_mapping ORDER BY substring(old_code FROM 5)::bigint;
COMMIT;
