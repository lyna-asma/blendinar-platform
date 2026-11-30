CREATE TABLE "office_float_audits" (
	"id" serial PRIMARY KEY NOT NULL,
	"office_id" integer NOT NULL,
	"admin_id" integer,
	"agent_id" integer,
	"refund_request_id" integer,
	"event_type" text NOT NULL,
	"amount_centimes" bigint NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "office_float_audit_amount_positive" CHECK ("office_float_audits"."amount_centimes" > 0)
);
--> statement-breakpoint
CREATE TABLE "refund_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"customer_id" integer NOT NULL,
	"office_id" integer NOT NULL,
	"amount_centimes" bigint NOT NULL,
	"fee_amount_centimes" bigint DEFAULT 0 NOT NULL,
	"pickup_code" text NOT NULL,
	"cash_source_type" text NOT NULL,
	"status" text NOT NULL,
	"funded_by_admin_id" integer,
	"funded_at" timestamp,
	"paid_by_agent_id" integer,
	"paid_at" timestamp,
	"cancelled_at" timestamp,
	"expired_at" timestamp,
	"disputed_reason" text,
	"expiry_reminder_sent" boolean DEFAULT false NOT NULL,
	"lock_transaction_id" integer,
	"unlock_transaction_id" integer,
	"payout_transaction_id" integer,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "refund_requests_pickup_code_unique" UNIQUE("pickup_code"),
	CONSTRAINT "refund_request_amount_positive" CHECK ("refund_requests"."amount_centimes" > 0),
	CONSTRAINT "refund_request_zero_customer_fee" CHECK ("refund_requests"."fee_amount_centimes" = 0)
);
--> statement-breakpoint
CREATE TABLE "user_notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"category" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"reference_id" integer,
	"is_read" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "locked_refund_balance" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "office_float_audits" ADD CONSTRAINT "office_float_audits_office_id_offices_id_fk" FOREIGN KEY ("office_id") REFERENCES "public"."offices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_float_audits" ADD CONSTRAINT "office_float_audits_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_float_audits" ADD CONSTRAINT "office_float_audits_agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_float_audits" ADD CONSTRAINT "office_float_audits_refund_request_id_refund_requests_id_fk" FOREIGN KEY ("refund_request_id") REFERENCES "public"."refund_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_office_id_offices_id_fk" FOREIGN KEY ("office_id") REFERENCES "public"."offices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_funded_by_admin_id_users_id_fk" FOREIGN KEY ("funded_by_admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_paid_by_agent_id_users_id_fk" FOREIGN KEY ("paid_by_agent_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_lock_transaction_id_transactions_id_fk" FOREIGN KEY ("lock_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_unlock_transaction_id_transactions_id_fk" FOREIGN KEY ("unlock_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_payout_transaction_id_transactions_id_fk" FOREIGN KEY ("payout_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "locked_refund_balance_non_negative" CHECK ("wallets"."locked_refund_balance" >= 0);