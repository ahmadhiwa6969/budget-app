CREATE TABLE `capture_apps` (
	`pkg` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`iqd_account_id` text,
	`usd_account_id` text
);
--> statement-breakpoint
CREATE TABLE `capture_items` (
	`id` text PRIMARY KEY NOT NULL,
	`pkg` text NOT NULL,
	`posted_at` integer NOT NULL,
	`text` text,
	`status` text NOT NULL,
	`reason` text,
	`detail` text,
	`signed_amount` integer,
	`currency` text,
	`transaction_id` text,
	`keep_both` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `capture_names` (
	`key` text PRIMARY KEY NOT NULL,
	`payee_id` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `capture_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`pkg` text NOT NULL,
	`shape` text NOT NULL,
	`action` text NOT NULL,
	`amount_index` integer NOT NULL,
	`currency` text NOT NULL,
	`reading` text NOT NULL,
	`payee_id` text,
	`other_account_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `capture_rules_pkg_shape_uq` ON `capture_rules` (`pkg`,`shape`);