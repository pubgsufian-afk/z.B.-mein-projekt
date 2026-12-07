-- Preserve all signed PDF rows and archive metadata; identical revisions may be
-- submitted again only once the earlier document is in the archive trash.
-- Signing and trash/restore serialize by employee/month and check active rows.
ALTER TABLE timesheet_signatures DROP CONSTRAINT IF EXISTS timesheet_signatures_employee_user_id_month_key_revision_key;
CREATE INDEX IF NOT EXISTS timesheet_signatures_employee_month_idx ON timesheet_signatures(employee_user_id,month_key);
