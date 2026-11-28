CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`plan` text NOT NULL,
	`status` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `conversations` (
	`user_id` text PRIMARY KEY NOT NULL,
	`messages` text NOT NULL,
	`transcript` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `kv` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`request_key` text NOT NULL,
	`question` text NOT NULL,
	`signature` text NOT NULL,
	`plan` text NOT NULL,
	`params` text NOT NULL,
	`fixtures` text NOT NULL,
	`result_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `runs_user_request` ON `runs` (`user_id`,`request_key`);--> statement-breakpoint
CREATE INDEX `runs_user_signature` ON `runs` (`user_id`,`signature`);--> statement-breakpoint
CREATE TABLE `tools` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`signature` text NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`input_schema` text NOT NULL,
	`definition` text NOT NULL,
	`learned_from` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tools_owner_signature` ON `tools` (`owner_id`,`signature`);--> statement-breakpoint
CREATE UNIQUE INDEX `tools_owner_name` ON `tools` (`owner_id`,`name`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace` text NOT NULL,
	`persona` text NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_token` ON `users` (`token`);--> statement-breakpoint
CREATE INDEX `users_workspace` ON `users` (`workspace`);