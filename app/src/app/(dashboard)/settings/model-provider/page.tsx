"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Label,
  LoadingButton,
  RadioGroup,
  RadioGroupItem,
  Skeleton,
  Switch,
  Tag,
  useToast,
} from "@neoboard/components";
import { PageHeader, SettingsSection } from "@neoboard/components/kit";
import { unwrapResponse } from "@/lib/api/api-client";
import { SettingsTabs } from "../settings-tabs";
import {
  KINDS,
  asListed,
  draftFrom,
  isDirty,
  keyHelp,
  keepsSavedKey,
  kindInfo,
  savedEndpoint,
  ticksToSend,
  toBody,
  validate,
  type Draft,
  type Kind,
  type ProviderData,
} from "./fields";
import { ModelTicks } from "./model-ticks";

type TestState =
  | { state: "idle" }
  | { state: "busy" }
  | { state: "done"; success: boolean; message: string };
const IDLE: TestState = { state: "idle" };

const JSON_HEADERS = { "Content-Type": "application/json" };

export default function ModelProviderPage() {
  const { toast } = useToast();
  const [data, setData] = useState<ProviderData | null>(null);
  const [failed, setFailed] = useState(false);
  const [denied, setDenied] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [test, setTest] = useState<TestState>(IDLE);
  const [saving, setSaving] = useState(false);
  // A new key can list other models: the list loaded with the old one goes.
  const [keySaves, setKeySaves] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const load = useCallback(() => {
    void (async () => {
      try {
        const r = await fetch("/api/model-provider");
        if (r.status === 403) {
          setDenied(true);
          return;
        }
        const d = await unwrapResponse<ProviderData>(r);
        setData(d);
        setDraft(draftFrom(d));
      } catch {
        setFailed(true);
      }
    })();
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load: a useCallback with no dependencies, so this runs once, on mount
  useEffect(load, []);

  // Bumped on every edit, so a Test answer for an older draft is dropped.
  const testGen = useRef(0);
  function resetTest() {
    testGen.current++;
    setTest(IDLE);
  }

  function edit(patch: Partial<Draft>) {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    resetTest();
  }

  function pickKind(kind: Kind) {
    if (!data || !draft || kind === draft.kind) return;
    // A key typed for one kind is never carried to another.
    const same = data.configured && data.kind === kind;
    setDraft({
      kind,
      baseUrl: same ? (data.baseUrl ?? "") : "",
      apiKey: "",
      model: same ? data.model : "",
      models: same ? (data.models ?? []) : [],
      allowSummaries: same && !!data.allowSummaries,
    });
    resetTest();
  }

  async function runTest() {
    if (!draft) return;
    const gen = ++testGen.current;
    setTest({ state: "busy" });
    try {
      const res = await fetch("/api/model-provider/test", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(toBody(draft)),
      });
      const r = await unwrapResponse<{ success: boolean; message: string }>(
        res,
      );
      if (gen !== testGen.current) return;
      setTest({ state: "done", success: r.success, message: r.message });
    } catch (e) {
      if (gen !== testGen.current) return;
      setTest({
        state: "done",
        success: false,
        message: e instanceof Error ? e.message : "The test could not run.",
      });
    }
  }

  async function save() {
    if (!data || !draft) return;
    const sent = draft;
    // Only a flipped switch is sent: another admin may have turned it off since
    // this page loaded, and a save of something else must not turn it on again.
    const flipped =
      data.configured &&
      savedEndpoint(data, draft) &&
      draft.allowSummaries !== !!data.allowSummaries;
    setSaving(true);
    try {
      const res = await fetch("/api/model-provider", {
        method: "PUT",
        headers: JSON_HEADERS,
        // Ticks and the switch belong to the endpoint they were loaded from,
        // and only a changed one is sent: the server leaves the rest as saved.
        body: JSON.stringify({
          ...toBody(draft),
          models: ticksToSend(data, draft),
          ...(flipped && { allowSummaries: draft.allowSummaries }),
        }),
      });
      await unwrapResponse(res);
      const fresh = await unwrapResponse<ProviderData>(
        await fetch("/api/model-provider"),
      );
      setData(fresh);
      if (sent.apiKey) setKeySaves((n) => n + 1);
      // Edits typed while the save ran are kept. Ticks and a switch left alone
      // meanwhile follow the saved ones, or the next save would send the old.
      setDraft((d) => {
        const saved = draftFrom(fresh);
        if (d === sent) return saved;
        if (!d) return d;
        return {
          ...d,
          models: d.models === sent.models ? saved.models : d.models,
          allowSummaries:
            d.allowSummaries === sent.allowSummaries
              ? saved.allowSummaries
              : d.allowSummaries,
        };
      });
      resetTest();
      toast({ title: "Saved. AI features are on." });
    } catch (e) {
      toast({
        title: "Couldn't save",
        description: e instanceof Error ? e.message : "Something went wrong.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    try {
      await unwrapResponse(
        await fetch("/api/model-provider", { method: "DELETE" }),
      );
      const off: ProviderData = { configured: false };
      setData(off);
      setDraft(draftFrom(off));
      resetTest();
      toast({ title: "Provider removed. AI features are off." });
    } catch (e) {
      toast({
        title: "Couldn't remove the provider",
        description: e instanceof Error ? e.message : "Something went wrong.",
        variant: "destructive",
      });
    }
  }

  function status(d: ProviderData) {
    if (!d.configured) {
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Tag>Off</Tag>
          AI features stay off until a provider is saved.
        </p>
      );
    }
    const when = d.updatedAt
      ? new Date(d.updatedAt).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : null;
    return (
      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Tag>On</Tag>
          {d.updatedByName && when
            ? `Saved by ${d.updatedByName} on ${when}.`
            : "A provider is saved."}
        </p>
        {d.hasKey && !d.keyReadable && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              The saved key can&apos;t be read: the server&apos;s encryption key
              has changed. Enter the key again and save.
            </AlertDescription>
          </Alert>
        )}
      </div>
    );
  }

  function testResult() {
    if (test.state === "busy") {
      return (
        <Alert role="status">
          <AlertDescription>Sending one short request…</AlertDescription>
        </Alert>
      );
    }
    if (test.state !== "done") return null;
    return (
      <Alert
        variant={test.success ? "default" : "destructive"}
        role={test.success ? "status" : "alert"}
      >
        <AlertDescription>{test.message}</AlertDescription>
      </Alert>
    );
  }

  function body() {
    if (denied) {
      return (
        <Alert role="alert">
          <AlertDescription>
            Only admins can see the AI provider.
          </AlertDescription>
        </Alert>
      );
    }
    if (failed) {
      return (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            <b>Couldn&apos;t load the AI provider.</b> Nothing was changed.{" "}
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setFailed(false);
                load();
              }}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    if (!data || !draft) {
      return (
        <div data-testid="model-provider-loading" className="space-y-4">
          <Skeleton className="h-64 w-full" />
        </div>
      );
    }
    const info = kindInfo(draft.kind);
    const errors = validate(data, draft);
    const valid = Object.keys(errors).length === 0;
    const dirty = isDirty(data, draft);
    const busy = saving || test.state === "busy";
    return (
      <>
        <form
          aria-label="Provider"
          noValidate
          onSubmit={(e: React.SubmitEvent<HTMLFormElement>) => {
            e.preventDefault();
            if (dirty && valid && !busy) void save();
          }}
        >
          <SettingsSection
            title="Provider"
            description="The language model behind AI features, such as writing a query from a question in the widget editor. One provider for everyone here."
            footer={
              <>
                <Button
                  type="button"
                  variant="secondary"
                  className="mr-auto"
                  disabled={!valid || busy}
                  onClick={() => void runTest()}
                >
                  {test.state === "busy" ? "Testing…" : "Test"}
                </Button>
                {data.configured && dirty && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setDraft(draftFrom(data));
                      resetTest();
                    }}
                  >
                    Cancel
                  </Button>
                )}
                <LoadingButton
                  type="submit"
                  loading={saving}
                  loadingText="Saving..."
                  disabled={!dirty || !valid || busy}
                >
                  Save
                </LoadingButton>
              </>
            }
          >
            {status(data)}
            <div className="space-y-1.5">
              <Label id="kind-label">Kind</Label>
              <RadioGroup
                aria-labelledby="kind-label"
                value={draft.kind}
                onValueChange={(v: string) => pickKind(v as Kind)}
              >
                {KINDS.map((k) => (
                  <Label
                    key={k.kind}
                    htmlFor={`kind-${k.kind}`}
                    className="grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 rounded-sm border border-input px-3 py-2.5 font-normal has-[[data-state=checked]]:border-ring"
                  >
                    <RadioGroupItem value={k.kind} id={`kind-${k.kind}`} />
                    <span className="font-medium">{k.label}</span>
                    <span className="col-start-2 text-xs text-muted-foreground">
                      {k.blurb}
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </div>
            {info.needsAddress && (
              <Field
                label="Address"
                id="f-baseUrl"
                help={
                  <>
                    Where the API answers, ending in <code>/v1</code>.{" "}
                    <code>localhost</code> reaches this machine, also when
                    NeoBoard runs in Docker.
                  </>
                }
                error={errors.baseUrl}
              >
                <Input
                  className="font-mono"
                  value={draft.baseUrl}
                  placeholder="http://localhost:11434/v1"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => edit({ baseUrl: e.target.value })}
                />
              </Field>
            )}
            <Field
              label="API key"
              id="f-apiKey"
              optional={info.keyOptional}
              help={keyHelp(data, draft)}
              error={errors.apiKey}
            >
              <Input
                className="font-mono"
                type="password"
                value={draft.apiKey}
                placeholder={
                  keepsSavedKey(data, draft)
                    ? "Saved, leave empty to keep"
                    : info.keyPlaceholder
                }
                autoComplete="new-password"
                spellCheck={false}
                onChange={(e) => edit({ apiKey: e.target.value })}
              />
            </Field>
            <Field
              label="Model"
              id="f-model"
              help="The model id exactly as the provider names it. Test checks that it exists."
              error={errors.model}
            >
              <Input
                className="font-mono"
                value={draft.model}
                placeholder={info.modelPlaceholder}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => edit({ model: e.target.value })}
              />
            </Field>
            {data.configured && savedEndpoint(data, draft) && (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-3">
                    <Switch
                      id="allow-summaries"
                      stateLabel
                      aria-describedby="allow-summaries-help"
                      checked={draft.allowSummaries}
                      onCheckedChange={(allowSummaries: boolean) =>
                        edit({ allowSummaries })
                      }
                    />
                    <Label htmlFor="allow-summaries">
                      Allow summaries of results
                    </Label>
                  </div>
                  <p
                    id="allow-summaries-help"
                    className="text-xs text-muted-foreground"
                  >
                    Adds a Summarise button to the widget editor&apos;s chat.
                    Each press sends up to 200 rows of the result to this
                    provider.
                  </p>
                </div>
                <ModelTicks
                  key={`${data.kind} ${data.baseUrl} ${keySaves}`}
                  ticked={draft.models}
                  unsaved={draft.apiKey !== ""}
                  onChange={(models) => edit({ models })}
                  onListed={(listed) =>
                    setDraft((d) => d && { ...d, models: asListed(d, listed) })
                  }
                />
              </>
            )}
            {testResult()}
          </SettingsSection>
        </form>

        {data.configured && (
          <SettingsSection
            title="Remove provider"
            description="Turns AI features off for everyone here and deletes the saved key."
          >
            <div>
              <Button
                type="button"
                variant="danger"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
              >
                Remove provider
              </Button>
            </div>
          </SettingsSection>
        )}
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          action="Remove"
          object="provider"
          name="the AI provider"
          consequences="AI features turn off for everyone here, at once. The saved key is deleted and can't be recovered; you'd enter it again to set the provider up."
          onConfirm={() => void remove()}
        />
      </>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        breadcrumb={[{ label: "Settings" }, { label: "AI provider" }]}
        title="AI provider"
        meta="The language model AI features use. Admins only."
        tabs={<SettingsTabs />}
      />
      <div className="flex-1 space-y-4 bg-page-ground p-4 md:p-7">{body()}</div>
    </div>
  );
}
