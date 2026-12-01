"use client";

import { Settings } from "lucide-react";
import { resolveLocale } from "@neoboard/components/format-locale";
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@neoboard/components";

/** The tags the select offers; any other tag already stored is listed as it is. */
const LOCALES = [
  { tag: "en-US", label: "English (US)" },
  { tag: "en-GB", label: "English (UK)" },
  { tag: "it-IT", label: "Italiano" },
  { tag: "de-DE", label: "Deutsch" },
  { tag: "fr-FR", label: "Français" },
  { tag: "es-ES", label: "Español" },
] as const;

/** A number, a percent, a compact figure and a date, the way the cards will write them. */
function sampleLine(locale: string | undefined): string {
  const tag = resolveLocale(locale) ?? "en-US";
  return [
    new Intl.NumberFormat(tag, { maximumFractionDigits: 20 }).format(12345.6),
    new Intl.NumberFormat(tag, {
      style: "percent",
      maximumFractionDigits: 2,
    }).format(0.2005),
    new Intl.NumberFormat(tag, { notation: "compact" }).format(1200000),
    new Intl.DateTimeFormat(tag, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(Date.UTC(2016, 0, 3)),
  ].join(" · ");
}

/**
 * The Dashboard settings sheet (#2483), opened from the edit header by an
 * icon-only button. The locale is part of the layout: picking one re-renders
 * the cards behind the sheet at once; Save keeps it and Cancel drops it.
 */
export function DashboardSettingsSheet({
  locale,
  onLocaleChange,
}: Readonly<{
  locale: string | undefined;
  onLocaleChange: (locale: string) => void;
}>) {
  const current = locale ?? "en-US";
  const options = LOCALES.some((l) => l.tag === current)
    ? LOCALES
    : [...LOCALES, { tag: current, label: current }];

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Dashboard settings"
          title="Dashboard settings"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Dashboard settings</SheetTitle>
          <SheetDescription className="sr-only">
            Settings that apply to every reader of this dashboard.
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-2">
          <Label htmlFor="dashboard-locale">Numbers and dates</Label>
          <p className="text-sm text-muted-foreground">
            How numbers and dates read on this dashboard, for everyone who opens
            it, whatever language their browser uses.
          </p>
          <Select value={current} onValueChange={onLocaleChange}>
            <SelectTrigger id="dashboard-locale" aria-label="Numbers and dates">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((l) => (
                <SelectItem key={l.tag} value={l.tag}>
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-sm">
            <span className="text-muted-foreground">Reads as </span>
            <span data-testid="locale-sample" className="tabular-nums">
              {sampleLine(locale)}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            The cards change as you pick. Save keeps it; Cancel puts it back.
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}
