CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`currency` text NOT NULL,
	`closed` integer DEFAULT false NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`icon` text
);
--> statement-breakpoint
CREATE TABLE `assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`category_id` text NOT NULL,
	`month` text NOT NULL,
	`amount_iqd` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assignments_category_month_uq` ON `assignments` (`category_id`,`month`) WHERE deleted = 0;--> statement-breakpoint
CREATE TABLE `budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`name` text NOT NULL,
	`base_currency` text DEFAULT 'IQD' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`group_id` text NOT NULL,
	`name` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`icon` text,
	`color` text,
	`system_key` text,
	`target` text
);
--> statement-breakpoint
CREATE TABLE `category_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`name` text NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`hidden` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outbox` (
	`table_name` text NOT NULL,
	`row_id` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`table_name`, `row_id`)
);
--> statement-breakpoint
CREATE TABLE `payees` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`name` text NOT NULL,
	`default_category_id` text
);
--> statement-breakpoint
CREATE TABLE `rates` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`currency` text NOT NULL,
	`rate_milli` integer NOT NULL,
	`source` text NOT NULL,
	`effective_at` text NOT NULL,
	`cleared` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `subtransactions` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`transaction_id` text NOT NULL,
	`category_id` text NOT NULL,
	`amount` integer NOT NULL,
	`amount_iqd` integer NOT NULL,
	`name` text
);
--> statement-breakpoint
CREATE INDEX `subtransactions_txn_idx` ON `subtransactions` (`transaction_id`);--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`time` text,
	`amount` integer NOT NULL,
	`amount_iqd` integer NOT NULL,
	`rate_milli` integer DEFAULT 1000 NOT NULL,
	`payee_id` text,
	`category_id` text,
	`name` text,
	`kind` text DEFAULT 'normal' NOT NULL,
	`transfer_peer_id` text,
	`transfer_account_id` text,
	`cleared` text DEFAULT 'uncleared' NOT NULL,
	`approved` integer DEFAULT true NOT NULL,
	`category_source` text DEFAULT 'manual' NOT NULL,
	`flag` text
);
--> statement-breakpoint
CREATE INDEX `transactions_account_date_idx` ON `transactions` (`account_id`,`date`);--> statement-breakpoint
CREATE TABLE `transfer_shortcuts` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`name` text NOT NULL,
	`from_account_id` text NOT NULL,
	`to_account_id` text NOT NULL,
	`amount` integer,
	`fee` integer
);
