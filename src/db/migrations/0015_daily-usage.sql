CREATE TABLE `DailyUsage` (
	`day` text PRIMARY KEY NOT NULL,
	`swipes` integer DEFAULT 0 NOT NULL,
	`rooms` integer DEFAULT 0 NOT NULL
);
