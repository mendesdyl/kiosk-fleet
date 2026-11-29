CREATE TABLE `activity_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` integer NOT NULL,
	`actor` text NOT NULL,
	`device_id` integer,
	`device_name` text,
	`action` text NOT NULL,
	`detail` text,
	`result` text NOT NULL,
	`error` text,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `activity_ts` ON `activity_log` (`ts`);--> statement-breakpoint
CREATE INDEX `activity_device` ON `activity_log` (`device_id`,`ts`);--> statement-breakpoint
CREATE TABLE `device_control` (
	`device_id` integer PRIMARY KEY NOT NULL,
	`override_until` integer,
	`override_by` text,
	`lease_until` integer,
	`last_reconcile_at` integer,
	`last_reconcile_error` text,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `device_state` (
	`device_id` integer PRIMARY KEY NOT NULL,
	`last_seen` integer,
	`last_polled` integer,
	`reachable` integer DEFAULT false NOT NULL,
	`battery` integer,
	`charging` integer,
	`battery_state` text,
	`model` text,
	`os` text,
	`app_name` text,
	`app_version` text,
	`screensaver_disabled` integer,
	`screensaver_visible` integer,
	`blackout_visible` integer,
	`screen_on` integer,
	`last_error` text,
	`last_error_code` text,
	`offline_since` integer,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `devices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`group_id` integer,
	`provider` text NOT NULL,
	`host` text NOT NULL,
	`port` integer NOT NULL,
	`ssl` integer DEFAULT false NOT NULL,
	`verify_tls` integer DEFAULT false NOT NULL,
	`token_enc` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`preview_url` text,
	`notes` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `groups_name_unique` ON `groups` (`name`);--> statement-breakpoint
CREATE TABLE `schedule_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`schedule_id` integer NOT NULL,
	`device_id` integer NOT NULL,
	`due_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`last_error` text,
	FOREIGN KEY (`schedule_id`) REFERENCES `schedules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `schedule_runs_pending` ON `schedule_runs` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `schedules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` integer,
	`action` text NOT NULL,
	`params` text DEFAULT '{}' NOT NULL,
	`kind` text NOT NULL,
	`days` text DEFAULT '[1,2,3,4,5,6,7]' NOT NULL,
	`start_time` text,
	`end_time` text,
	`times` text DEFAULT '[]' NOT NULL,
	`cron` text,
	`timezone` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`planned_until` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id_hash` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`role` text NOT NULL,
	`csrf` text NOT NULL,
	`id_token` text,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
