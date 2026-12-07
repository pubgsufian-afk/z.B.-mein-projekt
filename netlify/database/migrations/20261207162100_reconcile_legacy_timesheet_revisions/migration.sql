-- Legacy revisions: retain the newest non-trashed signature as active.
-- Preserve every PDF and remark; older active revisions become recoverable
-- archive entries, explicitly attributed to the migration, not an admin.
WITH ranked AS (
 SELECT s.id, row_number() OVER (PARTITION BY s.employee_user_id,s.month_key
 ORDER BY s.employee_signed_at DESC,s.id DESC) AS position
 FROM timesheet_signatures s
 WHERE NOT EXISTS (SELECT 1 FROM admin_archive_trash t WHERE t.source='timesheet'
 AND t.document_id=s.id AND t.restored_at IS NULL)
)
INSERT INTO admin_archive_trash(source,document_id,removed_by)
SELECT 'timesheet',id,'system:legacy-timesheet-revisions' FROM ranked WHERE position>1
ON CONFLICT(source,document_id) DO UPDATE SET removed_by=EXCLUDED.removed_by,
 removed_at=now(),restored_by=NULL,restored_at=NULL
WHERE admin_archive_trash.restored_at IS NOT NULL;
