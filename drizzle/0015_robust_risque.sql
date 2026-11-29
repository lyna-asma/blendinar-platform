CREATE TABLE "merchant_payout_audits" (
	"id" serial PRIMARY KEY NOT NULL,
	"payout_id" integer NOT NULL,
	"merchant_id" integer NOT NULL,
	"admin_id" integer NOT NULL,
	"previous_status" text,
	"new_status" text NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "merchant_payout_batches" (
	"id" serial PRIMARY KEY NOT NULL,
	"cutoff_key" text NOT NULL,
	"payout_mode" text DEFAULT 'daily_min_threshold' NOT NULL,
	"min_threshold_centimes" bigint DEFAULT 100000 NOT NULL,
	"total_merchants_count" integer DEFAULT 0 NOT NULL,
	"total_gross_centimes" bigint DEFAULT 0 NOT NULL,
	"total_fee_centimes" bigint DEFAULT 0 NOT NULL,
	"total_net_centimes" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"prepared_by_admin_id" integer,
	"settled_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_payout_batches_cutoff_key_unique" UNIQUE("cutoff_key"),
	CONSTRAINT "payout_batch_min_threshold_non_negative" CHECK ("merchant_payout_batches"."min_threshold_centimes" >= 0),
	CONSTRAINT "payout_batch_total_gross_non_negative" CHECK ("merchant_payout_batches"."total_gross_centimes" >= 0),
	CONSTRAINT "payout_batch_total_fee_non_negative" CHECK ("merchant_payout_batches"."total_fee_centimes" >= 0),
	CONSTRAINT "payout_batch_total_net_non_negative" CHECK ("merchant_payout_batches"."total_net_centimes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "merchant_payouts" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" integer NOT NULL,
	"merchant_id" integer NOT NULL,
	"cutoff_key" text NOT NULL,
	"business_name_snapshot" text NOT NULL,
	"ccp_account_snapshot" text NOT NULL,
	"gross_amount_centimes" bigint NOT NULL,
	"fee_amount_centimes" bigint DEFAULT 0 NOT NULL,
	"net_amount_centimes" bigint NOT NULL,
	"is_closeout_payout" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"up_to_transaction_id" integer,
	"settlement_transaction_id" integer,
	"reversal_transaction_id" integer,
	"settled_by_admin_id" integer,
	"status_reason" text,
	"settled_at" timestamp,
	"reversed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_payouts_merchant_cutoff_unique" UNIQUE("merchant_id","cutoff_key"),
	CONSTRAINT "merchant_payout_gross_positive" CHECK ("merchant_payouts"."gross_amount_centimes" > 0),
	CONSTRAINT "merchant_payout_fee_non_negative" CHECK ("merchant_payouts"."fee_amount_centimes" >= 0),
	CONSTRAINT "merchant_payout_net_positive" CHECK ("merchant_payouts"."net_amount_centimes" > 0),
	CONSTRAINT "merchant_payout_gross_minus_fee_equals_net" CHECK ("merchant_payouts"."gross_amount_centimes" - "merchant_payouts"."fee_amount_centimes" = "merchant_payouts"."net_amount_centimes")
);
--> statement-breakpoint
ALTER TABLE "merchant_payout_audits" ADD CONSTRAINT "merchant_payout_audits_payout_id_merchant_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."merchant_payouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payout_audits" ADD CONSTRAINT "merchant_payout_audits_merchant_id_users_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payout_audits" ADD CONSTRAINT "merchant_payout_audits_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payout_batches" ADD CONSTRAINT "merchant_payout_batches_prepared_by_admin_id_users_id_fk" FOREIGN KEY ("prepared_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payouts" ADD CONSTRAINT "merchant_payouts_batch_id_merchant_payout_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."merchant_payout_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payouts" ADD CONSTRAINT "merchant_payouts_merchant_id_users_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payouts" ADD CONSTRAINT "merchant_payouts_up_to_transaction_id_transactions_id_fk" FOREIGN KEY ("up_to_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payouts" ADD CONSTRAINT "merchant_payouts_settlement_transaction_id_transactions_id_fk" FOREIGN KEY ("settlement_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payouts" ADD CONSTRAINT "merchant_payouts_reversal_transaction_id_transactions_id_fk" FOREIGN KEY ("reversal_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_payouts" ADD CONSTRAINT "merchant_payouts_settled_by_admin_id_users_id_fk" FOREIGN KEY ("settled_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;