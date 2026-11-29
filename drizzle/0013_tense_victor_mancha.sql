CREATE TABLE "checkout_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_token" text NOT NULL,
	"merchant_id" integer NOT NULL,
	"api_key_id" integer,
	"amount_centimes" bigint NOT NULL,
	"fee_amount_centimes" bigint DEFAULT 0 NOT NULL,
	"net_amount_centimes" bigint DEFAULT 0 NOT NULL,
	"order_reference" text,
	"description" text,
	"return_url" text NOT NULL,
	"cancel_url" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"paid_by_customer_id" integer,
	"transaction_id" integer,
	"expires_at" timestamp NOT NULL,
	"paid_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "checkout_sessions_session_token_unique" UNIQUE("session_token"),
	CONSTRAINT "checkout_session_amount_positive" CHECK ("checkout_sessions"."amount_centimes" > 0),
	CONSTRAINT "checkout_session_fee_non_negative" CHECK ("checkout_sessions"."fee_amount_centimes" >= 0),
	CONSTRAINT "checkout_session_net_non_negative" CHECK ("checkout_sessions"."net_amount_centimes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "merchant_api_keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"merchant_id" integer NOT NULL,
	"label" text DEFAULT 'Default Storefront Key' NOT NULL,
	"api_key" text NOT NULL,
	"secret_hash" text NOT NULL,
	"secret_prefix" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_used_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "merchant_api_keys_api_key_unique" UNIQUE("api_key")
);
--> statement-breakpoint
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_merchant_id_users_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_api_key_id_merchant_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."merchant_api_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_paid_by_customer_id_users_id_fk" FOREIGN KEY ("paid_by_customer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "merchant_api_keys" ADD CONSTRAINT "merchant_api_keys_merchant_id_users_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;