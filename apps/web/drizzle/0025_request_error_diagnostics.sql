ALTER TABLE "web_request_errors" ADD COLUMN "code" text;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "action" text;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "scrim_id" uuid;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "match_id" uuid;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "game_number" integer;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "expected_revision" integer;--> statement-breakpoint
ALTER TABLE "web_request_errors" ADD COLUMN "actual_revision" integer;