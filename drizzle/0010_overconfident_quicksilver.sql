CREATE TABLE "cash_hand_ins" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent_id" integer NOT NULL,
	"office_id" integer,
	"expected_amount_centimes" bigint NOT NULL,
	"confirmed_amount_centimes" bigint,
	"shortage_amount_centimes" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"confirmed_by_admin_id" integer,
	"notes" text,
	"submitted_at" timestamp DEFAULT now() NOT NULL,
	"confirmed_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "hand_in_expected_positive" CHECK ("cash_hand_ins"."expected_amount_centimes" > 0),
	CONSTRAINT "hand_in_confirmed_non_negative" CHECK ("cash_hand_ins"."confirmed_amount_centimes" IS NULL OR "cash_hand_ins"."confirmed_amount_centimes" >= 0),
	CONSTRAINT "hand_in_shortage_non_negative" CHECK ("cash_hand_ins"."shortage_amount_centimes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "cash_hand_ins" ADD CONSTRAINT "cash_hand_ins_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_hand_ins" ADD CONSTRAINT "cash_hand_ins_office_id_offices_id_fk" FOREIGN KEY ("office_id") REFERENCES "public"."offices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_hand_ins" ADD CONSTRAINT "cash_hand_ins_confirmed_by_admin_id_users_id_fk" FOREIGN KEY ("confirmed_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "top_ups" ADD CONSTRAINT "top_ups_hand_in_id_cash_hand_ins_id_fk" FOREIGN KEY ("hand_in_id") REFERENCES "public"."cash_hand_ins"("id") ON DELETE set null ON UPDATE no action;