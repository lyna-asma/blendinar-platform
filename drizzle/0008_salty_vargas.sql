CREATE TABLE "agent_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"agent_type" text NOT NULL,
	"office_id" integer,
	"verification_code" text NOT NULL,
	"area_or_address" text NOT NULL,
	"opening_hours" text NOT NULL,
	"contact_info" text NOT NULL,
	"cash_exposure_limit_centimes" bigint NOT NULL,
	"current_exposure_centimes" bigint DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_profiles_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "agent_profiles_verification_code_unique" UNIQUE("verification_code"),
	CONSTRAINT "agent_exposure_limit_positive" CHECK ("agent_profiles"."cash_exposure_limit_centimes" > 0),
	CONSTRAINT "agent_current_exposure_non_negative" CHECK ("agent_profiles"."current_exposure_centimes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "offices" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"city" text,
	"opening_hours" text NOT NULL,
	"contact_info" text NOT NULL,
	"cash_exposure_limit_centimes" bigint DEFAULT 25000000 NOT NULL,
	"refund_petty_float_balance" bigint DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "office_exposure_limit_positive" CHECK ("offices"."cash_exposure_limit_centimes" > 0),
	CONSTRAINT "office_refund_petty_float_non_negative" CHECK ("offices"."refund_petty_float_balance" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_office_id_offices_id_fk" FOREIGN KEY ("office_id") REFERENCES "public"."offices"("id") ON DELETE set null ON UPDATE no action;