CREATE TABLE IF NOT EXISTS timesheet_signatures (
 id uuid PRIMARY KEY,
 employee_user_id text NOT NULL,
 employee_name text NOT NULL,
 month_key text NOT NULL CHECK (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 revision text NOT NULL CHECK (length(revision)=64),
 total_minutes integer NOT NULL CHECK (total_minutes >= 0),
 employee_signed_at timestamptz NOT NULL,
 employee_pdf_base64 text NOT NULL,
 employee_pdf_sha256 text NOT NULL CHECK (length(employee_pdf_sha256)=64),
 admin_user_id text,
 admin_name text,
 admin_signed_at timestamptz,
 final_pdf_base64 text,
 final_pdf_sha256 text,
 UNIQUE(employee_user_id, month_key, revision),
 CHECK ((admin_user_id IS NULL AND admin_name IS NULL AND admin_signed_at IS NULL AND final_pdf_base64 IS NULL AND final_pdf_sha256 IS NULL) OR
 (admin_user_id IS NOT NULL AND admin_name IS NOT NULL AND admin_signed_at IS NOT NULL AND final_pdf_base64 IS NOT NULL AND length(final_pdf_sha256)=64))
);
CREATE INDEX IF NOT EXISTS timesheet_signatures_month_idx ON timesheet_signatures(month_key, employee_signed_at DESC);
