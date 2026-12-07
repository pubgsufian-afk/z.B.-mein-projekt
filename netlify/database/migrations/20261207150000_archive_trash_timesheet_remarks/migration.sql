CREATE TABLE IF NOT EXISTS admin_archive_trash (
 source text NOT NULL CHECK (source IN ('timesheet','mailbox','personnel','message')),
 document_id uuid NOT NULL,
 removed_by text NOT NULL,
 removed_at timestamptz NOT NULL DEFAULT now(),
 restored_by text,
 restored_at timestamptz,
 PRIMARY KEY(source,document_id)
);
CREATE TABLE IF NOT EXISTS timesheet_admin_remarks (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 employee_user_id text NOT NULL,
 month_key text NOT NULL CHECK(month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 remark text NOT NULL CHECK(char_length(remark)<=240),
 author_user_id text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS timesheet_admin_remarks_lookup ON timesheet_admin_remarks(employee_user_id,month_key,id DESC);
