CREATE TABLE "risk_flags" (
	"id" serial PRIMARY KEY NOT NULL,
	"flag_type" text NOT NULL,
	"severity" text DEFAULT 'warning' NOT NULL,
	"agent_id" integer,
	"hand_in_id" integer,
	"message" text NOT NULL,
	"informational_only" boolean DEFAULT true NOT NULL,
	"acknowledged" boolean DEFAULT false NOT NULL,
	"acknowledged_by_admin_id" integer,
	"acknowledged_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shortage_audits" (
	"id" serial PRIMARY KEY NOT NULL,
	"hand_in_id" integer NOT NULL,
	"agent_id" integer NOT NULL,
	"admin_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"expected_amount_centimes" bigint NOT NULL,
	"received_amount_centimes" bigint NOT NULL,
	"shortage_amount_centimes" bigint NOT NULL,
	"confirmed_top_up_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disputed_top_up_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "shortage_audit_expected_positive" CHECK ("shortage_audits"."expected_amount_centimes" > 0),
	CONSTRAINT "shortage_audit_received_non_negative" CHECK ("shortage_audits"."received_amount_centimes" >= 0),
	CONSTRAINT "shortage_audit_shortage_non_negative" CHECK ("shortage_audits"."shortage_amount_centimes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_hand_in_id_cash_hand_ins_id_fk" FOREIGN KEY ("hand_in_id") REFERENCES "public"."cash_hand_ins"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_acknowledged_by_admin_id_users_id_fk" FOREIGN KEY ("acknowledged_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortage_audits" ADD CONSTRAINT "shortage_audits_hand_in_id_cash_hand_ins_id_fk" FOREIGN KEY ("hand_in_id") REFERENCES "public"."cash_hand_ins"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortage_audits" ADD CONSTRAINT "shortage_audits_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortage_audits" ADD CONSTRAINT "shortage_audits_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;