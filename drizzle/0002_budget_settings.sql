CREATE TABLE `budget_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`budget_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL
);
