CREATE TABLE "platform_config" (
	"id" serial PRIMARY KEY NOT NULL,
	"config_key" text DEFAULT 'default' NOT NULL,
	"top_up_presets_dinars" jsonb DEFAULT '[1000,2000,5000,10000,20000]'::jsonb NOT NULL,
	"customer_max_balance_centimes" bigint DEFAULT 20000000 NOT NULL,
	"customer_tx_limit_centimes" bigint DEFAULT 5000000 NOT NULL,
	"customer_daily_limit_centimes" bigint DEFAULT 10000000 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_config_config_key_unique" UNIQUE("config_key"),
	CONSTRAINT "config_max_balance_positive" CHECK ("platform_config"."customer_max_balance_centimes" > 0),
	CONSTRAINT "config_tx_limit_positive" CHECK ("platform_config"."customer_tx_limit_centimes" > 0),
	CONSTRAINT "config_daily_limit_positive" CHECK ("platform_config"."customer_daily_limit_centimes" > 0)
);
--> statement-breakpoint
CREATE TABLE "top_ups" (
	"id" serial PRIMARY KEY NOT NULL,
	"customer_id" integer NOT NULL,
	"agent_id" integer NOT NULL,
	"office_id" integer,
	"amount_centimes" bigint NOT NULL,
	"status" text DEFAULT 'pending_hand_in' NOT NULL,
	"hand_in_id" integer,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "top_up_amount_positive" CHECK ("top_ups"."amount_centimes" > 0)
);
--> statement-breakpoint
ALTER TABLE "top_ups" ADD CONSTRAINT "top_ups_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "top_ups" ADD CONSTRAINT "top_ups_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "top_ups" ADD CONSTRAINT "top_ups_office_id_offices_id_fk" FOREIGN KEY ("office_id") REFERENCES "public"."offices"("id") ON DELETE set null ON UPDATE no action;