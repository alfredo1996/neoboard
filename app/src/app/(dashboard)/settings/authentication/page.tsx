"use client";

import {
  Fragment,
  useRef,
  useState,
  type MouseEventHandler,
  type RefObject,
} from "react";
import { Plus, Trash2, Globe, ToggleLeft, ToggleRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { getProviders } from "next-auth/react";
import {
  Button,
  CopyButton,
  Input,
  Status,
  Switch,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  EmptyState,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  PasswordInput,
  Field,
} from "@neoboard/components";
import { PageHeader } from "@neoboard/components/kit";
import { SettingsTabs } from "../settings-tabs";
import { useSettingsCrumb } from "../settings-crumb";
import {
  useSsoProviders,
  useCreateSsoProvider,
  useDeleteSsoProvider,
} from "@/hooks/use-sso-providers";
import type {
  SsoProviderListItem,
  CreateSsoProviderInput,
} from "@/hooks/use-sso-providers";
import { FeatureGate } from "@/components/feature-gate";
import { EnterpriseRequiredEmptyState } from "@/components/enterprise-required-empty-state";
import { returnFocus } from "@/lib/return-focus";
import { ssoProviderId } from "@/lib/auth/sso/provider-id";

// ---------------------------------------------------------------------------
// Add Provider Dialog
// ---------------------------------------------------------------------------

const EMPTY_FORM: CreateSsoProviderInput = {
  name: "",
  issuer: "",
  clientId: "",
  clientSecret: "",
  scopes: "openid profile email",
  autoProvision: true,
  defaultRole: "creator",
  enforceSso: false,
};

function AddProviderDialog({
  open,
  onClose,
  onCreated,
  onCloseAutoFocus,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
  onCloseAutoFocus: () => void;
}>) {
  const [form, setForm] = useState<CreateSsoProviderInput>(EMPTY_FORM);
  const [claimKey, setClaimKey] = useState("");
  const [adminValue, setAdminValue] = useState("");
  const [creatorValue, setCreatorValue] = useState("");
  const [readerValue, setReaderValue] = useState("");
  const createMutation = useCreateSsoProvider();

  const handleCreate = async () => {
    const claimMappings = claimKey.trim()
      ? {
          claimKey: claimKey.trim(),
          ...(adminValue.trim() && { adminValue: adminValue.trim() }),
          ...(creatorValue.trim() && { creatorValue: creatorValue.trim() }),
          ...(readerValue.trim() && { readerValue: readerValue.trim() }),
        }
      : undefined;

    await createMutation.mutateAsync({ ...form, claimMappings });
    onCreated();
    handleClose();
  };

  const handleClose = () => {
    setForm(EMPTY_FORM);
    setClaimKey("");
    setAdminValue("");
    setCreatorValue("");
    setReaderValue("");
    createMutation.reset();
    onClose();
  };

  const update = (field: keyof CreateSsoProviderInput, value: unknown) =>
    setForm((prev) => ({ ...prev, [field]: value }));

  const isValid =
    form.name.trim() &&
    form.issuer.trim() &&
    form.clientId.trim() &&
    form.clientSecret.trim();

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent
        className="sm:max-w-[560px] max-h-[85vh] overflow-y-auto"
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Add SSO Provider</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Provider Details */}
          <Field label="Display Name" id="sso-name">
            <Input
              placeholder='e.g. "Company SSO" or "Okta"'
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
            />
          </Field>

          <Field
            label="Issuer URL"
            id="sso-issuer"
            help="The OIDC discovery endpoint will be resolved from this URL."
          >
            <Input
              placeholder="https://idp.example.com"
              value={form.issuer}
              onChange={(e) => update("issuer", e.target.value)}
            />
          </Field>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Client ID" id="sso-client-id">
              <Input
                placeholder="client-id"
                value={form.clientId}
                onChange={(e) => update("clientId", e.target.value)}
              />
            </Field>
            <Field label="Client Secret" id="sso-client-secret">
              <PasswordInput
                placeholder="client-secret"
                value={form.clientSecret}
                onChange={(e) => update("clientSecret", e.target.value)}
              />
            </Field>
          </div>

          <Field label="Scopes" optional id="sso-scopes">
            <Input
              placeholder="openid profile email"
              value={form.scopes ?? "openid profile email"}
              onChange={(e) => update("scopes", e.target.value)}
            />
          </Field>

          {/* Claim Mapping */}
          <div className="rounded-lg border p-4 space-y-3">
            <h4 className="text-sm font-medium">Role Claim Mapping</h4>
            <p className="text-xs text-muted-foreground">
              Map an IdP claim to NeoBoard roles. Leave empty to use the default
              role for all SSO users.
            </p>

            <Field label="IdP Claim Key" optional id="sso-claim-key">
              <Input
                placeholder='e.g. "groups" or "realm_access.roles"'
                value={claimKey}
                onChange={(e) => setClaimKey(e.target.value)}
              />
            </Field>

            {claimKey.trim() && (
              <div className="grid grid-cols-3 gap-3">
                <Field label="Admin" optional id="sso-admin-value">
                  <Input
                    placeholder="neoboard-admins"
                    value={adminValue}
                    onChange={(e) => setAdminValue(e.target.value)}
                    className="text-sm"
                  />
                </Field>
                <Field label="Creator" optional id="sso-creator-value">
                  <Input
                    placeholder="neoboard-editors"
                    value={creatorValue}
                    onChange={(e) => setCreatorValue(e.target.value)}
                    className="text-sm"
                  />
                </Field>
                <Field label="Reader" optional id="sso-reader-value">
                  <Input
                    placeholder="neoboard-viewers"
                    value={readerValue}
                    onChange={(e) => setReaderValue(e.target.value)}
                    className="text-sm"
                  />
                </Field>
              </div>
            )}
          </div>

          {/* Provisioning Options */}
          <div className="rounded-lg border p-4 space-y-3">
            <h4 className="text-sm font-medium">Provisioning</h4>

            <div className="flex items-center justify-between">
              <div>
                <p id="sso-auto-label" className="text-sm">
                  Auto-provision new users
                </p>
                <p id="sso-auto-help" className="text-xs text-muted-foreground">
                  Automatically create accounts for new SSO users.
                </p>
              </div>
              <Switch
                stateLabel
                aria-labelledby="sso-auto-label"
                aria-describedby="sso-auto-help"
                checked={form.autoProvision ?? true}
                onCheckedChange={(checked) => update("autoProvision", checked)}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <p id="sso-role-label" className="text-sm">
                  Default role
                </p>
                <p id="sso-role-help" className="text-xs text-muted-foreground">
                  Role assigned when no claim mapping matches.
                </p>
              </div>
              <Select
                value={form.defaultRole ?? "creator"}
                onValueChange={(v) => update("defaultRole", v)}
              >
                <SelectTrigger
                  className="w-[130px]"
                  aria-labelledby="sso-role-label"
                  aria-describedby="sso-role-help"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="creator">Creator</SelectItem>
                  <SelectItem value="reader">Reader</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between">
              <div>
                <p id="sso-enforce-label" className="text-sm">
                  Enforce SSO
                </p>
                <p
                  id="sso-enforce-help"
                  className="text-xs text-muted-foreground"
                >
                  Only the bootstrap admin can still sign in with a password.
                  Sign-up is off.
                </p>
              </div>
              <Switch
                stateLabel
                aria-labelledby="sso-enforce-label"
                aria-describedby="sso-enforce-help"
                checked={form.enforceSso ?? false}
                onCheckedChange={(checked) => update("enforceSso", checked)}
              />
            </div>
          </div>

          {createMutation.error && (
            <p className="text-sm text-destructive">
              {createMutation.error.message}
            </p>
          )}

          <DialogFooter>
            <Button variant="secondary" onClick={handleClose}>
              Cancel
            </Button>
            <Button
              onClick={handleCreate}
              disabled={!isValid || createMutation.isPending}
            >
              {createMutation.isPending ? "Saving..." : "Add Provider"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Provider Row
// ---------------------------------------------------------------------------

function ProviderRow({
  provider,
  redirectUri,
  redirectUriFailed,
  onDelete,
  heading,
}: Readonly<{
  provider: SsoProviderListItem;
  redirectUri: string | undefined;
  redirectUriFailed: boolean;
  onDelete: (id: string) => void;
  heading: RefObject<HTMLHeadingElement | null>;
}>) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  // The dialog has no Trigger: where focus goes when it closes (#2125).
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);

  return (
    <Fragment>
      <tr>
        <td className="px-4 py-3">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-medium">{provider.name}</span>
          </div>
        </td>
        <td className="px-4 py-3 text-sm text-muted-foreground break-all">
          {provider.issuer}
        </td>
        <td className="px-4 py-3 text-sm">
          <Status tone={provider.enabled ? "good" : "none"}>
            {provider.enabled ? "Enabled" : "Disabled"}
          </Status>
        </td>
        <td className="px-4 py-3 text-sm text-muted-foreground">
          {provider.defaultRole}
        </td>
        <td className="px-4 py-3 text-sm">
          {provider.enforceSso ? (
            <ToggleRight className="h-4 w-4 text-primary" />
          ) : (
            <ToggleLeft className="h-4 w-4 text-muted-foreground" />
          )}
        </td>
        <td className="px-4 py-3 text-right">
          <Button
            variant="danger"
            size="icon"
            onClick={(e) => {
              setReturnFocusTo(e.currentTarget);
              setConfirmOpen(true);
            }}
            aria-label={"Delete " + provider.name}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            action="Delete"
            object="provider"
            name={provider.name}
            consequences="People can no longer sign in with it."
            returnFocusTo={returnFocusTo}
            onConfirm={() => {
              // The row leaves once the list refetches: land on the heading.
              setReturnFocusTo(heading.current);
              onDelete(provider.id);
              setConfirmOpen(false);
            }}
          />
        </td>
      </tr>
      {/* A row of its own, button first: the table can overrun a tablet (#2842). */}
      <tr className="border-b last:border-b-0">
        <td colSpan={6} className="px-4 pb-3">
          {redirectUriFailed && (
            <p className="text-xs text-muted-foreground">
              The redirect URI could not be loaded. Reload the page.
            </p>
          )}
          {redirectUri && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="shrink-0">Redirect URI</span>
              <CopyButton
                value={redirectUri}
                size="icon-sm"
                variant="ghost"
                aria-label={"Copy redirect URI for " + provider.name}
              />
              <code className="break-all text-foreground">{redirectUri}</code>
            </div>
          )}
        </td>
      </tr>
    </Fragment>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function AuthenticationPage() {
  return (
    <FeatureGate
      feature="sso"
      fallback={
        <AuthenticationPageShell>
          <EnterpriseRequiredEmptyState feature="sso" />
        </AuthenticationPageShell>
      }
    >
      <AuthenticationPageContent />
    </FeatureGate>
  );
}

/** Header around the page body. No tab strip: the fallback is reachable by URL only (#2339). */
function AuthenticationPageShell({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const settingsCrumb = useSettingsCrumb();
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        breadcrumb={[settingsCrumb, { label: "Authentication" }]}
        title="Authentication"
        meta="Configure single sign-on (SSO) providers for your organization."
      />
      <div className="flex-1 bg-page-ground p-4 md:p-7">{children}</div>
    </div>
  );
}

function AuthenticationPageContent() {
  const [createOpen, setCreateOpen] = useState(false);
  // The dialog has no Trigger: where focus goes when it closes (#2146).
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);
  const { data: providers = [], isLoading } = useSsoProviders();
  const deleteMutation = useDeleteSsoProvider();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const settingsCrumb = useSettingsCrumb();
  // Auth.js's own answer, built from NEXTAUTH_URL, so it matches the
  // redirect_uri a sign-in sends. Its listing has no disabled provider: take
  // the base from the password entry, always there.
  const { data: passwordCallback, isError: callbackFailed } = useQuery({
    queryKey: ["auth-password-callback"],
    queryFn: async () => {
      // null on any failure: throw, so React Query retries it.
      const listed = await getProviders();
      if (!listed) throw new Error("Auth.js did not list its providers");
      return listed.credentials.callbackUrl;
    },
  });

  const handleDelete = (id: string) => {
    deleteMutation.mutate(id);
  };

  const openCreate: MouseEventHandler<HTMLButtonElement> = (e) => {
    setReturnFocusTo(e.currentTarget);
    setCreateOpen(true);
  };

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        breadcrumb={[settingsCrumb, { label: "Authentication" }]}
        title="Authentication"
        titleRef={headingRef}
        meta="Configure single sign-on (SSO) providers for your organization."
        actions={
          <Button onClick={openCreate}>
            <Plus className="mr-2 h-4 w-4" />
            Add Provider
          </Button>
        }
        tabs={<SettingsTabs />}
      />

      <div className="flex-1 space-y-4 bg-page-ground p-4 md:p-7">
        {isLoading && (
          <div className="flex items-center justify-center py-12">
            <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        )}

        {!isLoading && providers.length === 0 && (
          <EmptyState
            title="No SSO providers"
            description="Add an OIDC provider to enable single sign-on for your organization."
            action={
              <Button variant="secondary" onClick={openCreate}>
                <Plus className="mr-2 h-4 w-4" />
                Add Provider
              </Button>
            }
          />
        )}

        {!isLoading && providers.length > 0 && (
          <div className="rounded-lg border">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Provider
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Issuer
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Status
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Default Role
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    SSO Enforced
                  </th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {providers.map((provider) => (
                  <ProviderRow
                    key={provider.id}
                    provider={provider}
                    redirectUri={passwordCallback?.replace(
                      /credentials$/,
                      ssoProviderId(provider.id),
                    )}
                    redirectUriFailed={callbackFailed && !passwordCallback}
                    onDelete={handleDelete}
                    heading={headingRef}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <AddProviderDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          // The empty state and its button leave with the refetch, after the
          // close.
          if (providers.length === 0) setReturnFocusTo(headingRef.current);
        }}
        onCloseAutoFocus={() => returnFocus(returnFocusTo, headingRef.current)}
      />
    </div>
  );
}
