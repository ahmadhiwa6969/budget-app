CREATE TABLE `scheduled_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`account_id` text NOT NULL,
	`transfer_account_id` text,
	`category_id` text,
	`payee_id` text,
	`name` text,
	`amount` integer NOT NULL,
	`rule` text NOT NULL,
	`anchor_day` integer NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`max_count` integer,
	`entered_count` integer DEFAULT 0 NOT NULL,
	`next_date` text,
	`remind` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE `transactions` ADD `schedule_id` text;