ALTER TABLE timesheet_admin_remarks DROP CONSTRAINT IF EXISTS timesheet_admin_remarks_month_key_check;
ALTER TABLE timesheet_admin_remarks ADD CONSTRAINT timesheet_admin_remarks_month_key_check CHECK (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
