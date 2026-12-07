ALTER TABLE timesheet_signatures ADD CONSTRAINT timesheet_personal_signature_only
CHECK (admin_user_id IS NULL AND admin_name IS NULL AND admin_signed_at IS NULL AND final_pdf_base64 IS NULL AND final_pdf_sha256 IS NULL) NOT VALID;
