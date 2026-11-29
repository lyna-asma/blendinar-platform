CREATE TABLE "config_audits" (
	"id" serial PRIMARY KEY NOT NULL,
	"admin_id" integer NOT NULL,
	"previous_config" jsonb NOT NULL,
	"new_config" jsonb NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "unverified_merchant_tx_limit_centimes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "verified_merchant_tx_limit_centimes" bigint DEFAULT 5000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "individual_agent_exposure_limit_centimes" bigint DEFAULT 5000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "fixed_office_exposure_limit_centimes" bigint DEFAULT 25000000 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "merchant_fee_bps" integer DEFAULT 200 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "merchant_monthly_subscription_centimes" bigint DEFAULT 200000 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "min_payout_centimes" bigint DEFAULT 100000 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_config" ADD COLUMN "accumulated_fees_centimes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "config_audits" ADD CONSTRAINT "config_audits_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_unverified_merchant_limit_non_negative" CHECK ("platform_config"."unverified_merchant_tx_limit_centimes" >= 0);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_verified_merchant_limit_positive" CHECK ("platform_config"."verified_merchant_tx_limit_centimes" > 0);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_indiv_agent_exposure_positive" CHECK ("platform_config"."individual_agent_exposure_limit_centimes" > 0);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_fixed_office_exposure_positive" CHECK ("platform_config"."fixed_office_exposure_limit_centimes" > 0);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_merchant_fee_bps_bounds" CHECK ("platform_config"."merchant_fee_bps" >= 0 AND "platform_config"."merchant_fee_bps" < 10000);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_merchant_sub_positive" CHECK ("platform_config"."merchant_monthly_subscription_centimes" > 0);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_min_payout_non_negative" CHECK ("platform_config"."min_payout_centimes" >= 0);--> statement-breakpoint
ALTER TABLE "platform_config" ADD CONSTRAINT "config_accumulated_fees_non_negative" CHECK ("platform_config"."accumulated_fees_centimes" >= 0);