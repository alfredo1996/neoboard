-- The tenant's one language-model provider (#2417). Idempotent.
CREATE TABLE IF NOT EXISTS "model_provider" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text DEFAULT 'default' NOT NULL,
	"kind" text NOT NULL,
	"base_url" text,
	"credentials_encrypted" text,
	"model" text NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "model_provider_tenant_unique" UNIQUE("tenant_id")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "model_provider" ADD CONSTRAINT "model_provider_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
