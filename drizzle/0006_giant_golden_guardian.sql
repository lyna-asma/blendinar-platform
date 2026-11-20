CREATE TABLE "passport_verifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"passport_hash" text NOT NULL,
	"masked_hint" text NOT NULL,
	"issuing_country" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"verification_status" text NOT NULL,
	"anomaly_reason" text,
	"verified_by_agent_id" integer,
	"verified_at" timestamp,
	"rejection_reason" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "passport_verifications_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "passport_verifications_passport_hash_unique" UNIQUE("passport_hash")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "passport_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_status" text DEFAULT 'unverified_passport' NOT NULL;--> statement-breakpoint
ALTER TABLE "passport_verifications" ADD CONSTRAINT "passport_verifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passport_verifications" ADD CONSTRAINT "passport_verifications_verified_by_agent_id_users_id_fk" FOREIGN KEY ("verified_by_agent_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;