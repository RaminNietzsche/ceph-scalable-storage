-- D1 database book-feedback: where a newsletter subscriber signed up.
-- 'book' = the form on the book site (all rows before this migration), 'drill' = the opt-in of the incident drill.
-- Run once, before the ceph-drill Worker that writes `source` is deployed.
ALTER TABLE subscribers ADD COLUMN source TEXT NOT NULL DEFAULT 'book';
