-- Saved queries published as MCP tools, and the per-user option to manage them (#2419). Idempotent.
CREATE TABLE IF NOT EXISTS "mcp_tool" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text DEFAULT 'default' NOT NULL,
	"slug" text NOT NULL,
	"description" text NOT NULL,
	"template_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"database" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "mcp_tool_tenant_slug_unique" UNIQUE("tenant_id","slug")
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "can_manage_tools" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "mcp_tool" ADD CONSTRAINT "mcp_tool_template_id_widget_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."widget_template"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "mcp_tool" ADD CONSTRAINT "mcp_tool_tenant_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."connection"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_tool_template_idx" ON "mcp_tool" USING btree ("template_id");
