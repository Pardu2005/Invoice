CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`invoice_id` text NOT NULL,
	`timestamp` text NOT NULL,
	`action` text NOT NULL,
	`details_json` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`file_name` text NOT NULL,
	`mime_type` text DEFAULT '' NOT NULL,
	`file_data` text,
	`file_hash` text NOT NULL,
	`vendor_name_normalized` text NOT NULL,
	`invoice_number_normalized` text NOT NULL,
	`invoice_date` text NOT NULL,
	`total_amount` integer NOT NULL,
	`currency` text NOT NULL,
	`extraction_json` text,
	`verdict` text NOT NULL,
	`verdict_reasons_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`reviewed_at` text,
	`reviewer_edits_json` text
);
