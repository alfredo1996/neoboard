"use client";

import React, { useState, useRef } from "react";
import { Plus, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import type { DashboardPage } from "@/lib/db/schema";
import {
  Button,
  Tabs,
  TabsList,
  TabsTrigger,
  Input,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  ConfirmDialog,
  focusedMenuTrigger,
  cn,
} from "@neoboard/components";
import { pluralWidgets } from "@/lib/widget/plural-widgets";

interface PageTabsProps {
  pages: DashboardPage[];
  activeIndex: number;
  editable?: boolean;
  onSelect: (index: number) => void;
  onAdd?: () => void;
  onRemove?: (index: number) => void;
  onRename?: (index: number, title: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
}

export function PageTabs({
  pages,
  activeIndex,
  editable = false,
  onSelect,
  onAdd,
  onRemove,
  onRename,
  onReorder,
}: Readonly<PageTabsProps>) {
  const [renamingIndex, setRenamingIndex] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLButtonElement>(null);

  // The page Delete page was asked on (#2055), and the menu button focus goes
  // back to. Kept after the dialog closes so its fade-out still names the
  // page; `confirmOpen` alone opens and closes it.
  const [deleteTarget, setDeleteTarget] = useState<{
    index: number;
    page: DashboardPage;
    returnFocusTo: HTMLElement | null;
  } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  function requestDelete(index: number) {
    // An empty page takes nothing with it, so it goes without asking.
    if (pages[index].widgets.length === 0) {
      onRemove?.(index);
      return;
    }
    setDeleteTarget({
      index,
      page: pages[index],
      returnFocusTo: focusedMenuTrigger(),
    });
    setConfirmOpen(true);
  }

  // Drag-and-drop state
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);

  function startRename(index: number) {
    setRenamingIndex(index);
    setRenameValue(pages[index].title);
    setTimeout(() => inputRef.current?.select(), 0);
  }

  function commitRename() {
    if (renamingIndex !== null && renameValue.trim()) {
      onRename?.(renamingIndex, renameValue.trim());
    }
    setRenamingIndex(null);
  }

  function handleRenameKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    if (e.key === "Enter") commitRename();
    else setRenamingIndex(null);
    // The key took the field away: focus goes back to the button it replaced.
    setTimeout(() => optionsRef.current?.focus(), 0);
  }

  const canDrag = editable && !!onReorder;
  // Absent when an imported layout has no pages.
  const activePage = pages[activeIndex];

  // Bound on every tab, so each handler checks `canDrag` itself: a view-mode
  // tab must not accept a drop.
  function handleDragStart(e: React.DragEvent, index: number) {
    if (!canDrag) return;
    setDragIndex(index);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));
  }

  function handleDragOver(e: React.DragEvent, index: number) {
    if (!canDrag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragIndex === null || dragIndex === index) {
      setDropTargetIndex(null);
      return;
    }
    setDropTargetIndex(index);
  }

  function handleDrop(e: React.DragEvent, index: number) {
    if (!canDrag) return;
    e.preventDefault();
    const from = Number.parseInt(e.dataTransfer.getData("text/plain"), 10);
    if (!Number.isNaN(from) && from !== index) {
      onReorder?.(from, index);
    }
    setDragIndex(null);
    setDropTargetIndex(null);
  }

  function handleDragEnd() {
    pressedRef.current = false;
    setDragIndex(null);
    setDropTargetIndex(null);
  }

  // Radix selects on mousedown, which would open a page the moment you grab
  // it to drag. In edit mode a press is swallowed here and the click opens it.
  const pressedRef = useRef(false);

  return (
    <div className="flex min-w-0 items-stretch">
      {/* A tablist may own only tabs (#2107): page options, the rename field
          and Add page sit after it, pinned right, and act on the active page. */}
      <Tabs
        value={activePage?.id ?? ""}
        onValueChange={(id) => {
          if (pressedRef.current) return;
          const index = pages.findIndex((p) => p.id === id);
          if (index !== -1) onSelect(index);
        }}
        className="min-w-0 flex-1"
      >
        <TabsList aria-label="Pages" className="border-b-0">
          {pages.map((page, index) => (
            <TabsTrigger
              key={page.id}
              value={page.id}
              data-testid="page-tab"
              // Page content stays mounted behind `hidden`, not in a Radix
              // panel, so there is nothing for aria-controls to point at.
              aria-controls={undefined}
              className={cn(
                canDrag && "cursor-grab",
                canDrag && dragIndex === index && "opacity-50",
                canDrag &&
                  dropTargetIndex === index &&
                  dragIndex !== null &&
                  dragIndex !== index &&
                  "shadow-[inset_2px_0_0_hsl(var(--ring))]",
              )}
              draggable={canDrag}
              onDragStart={(e) => handleDragStart(e, index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDrop={(e) => handleDrop(e, index)}
              onDragEnd={handleDragEnd}
              onMouseDown={() => {
                pressedRef.current = canDrag;
              }}
              onMouseUp={() => {
                pressedRef.current = false;
              }}
              onClick={(e) => {
                // Keyboard activation already selected via Radix's keydown;
                // the click the browser synthesises from it has detail 0.
                if (canDrag && e.detail > 0) onSelect(index);
              }}
            >
              {page.title}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {editable && (
        <div className="ml-1 mr-[var(--tabs-gutter,12px)] flex shrink-0 items-center gap-0.5 border-l border-border pl-2">
          {activePage &&
            (renamingIndex === null ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={optionsRef}
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    aria-label={`Page options for ${activePage.title}`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => startRename(activeIndex)}>
                    <Pencil className="mr-2 h-3 w-3" />
                    Rename
                  </DropdownMenuItem>
                  {pages.length > 1 && (
                    <DropdownMenuItem
                      className="text-destructive focus:text-destructive"
                      onClick={() => requestDelete(activeIndex)}
                    >
                      <Trash2 className="mr-2 h-3 w-3" />
                      Delete page…
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Input
                ref={inputRef}
                aria-label={`Rename page ${pages[renamingIndex].title}`}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={commitRename}
                onKeyDown={handleRenameKeyDown}
                className="h-8 w-32 text-sm px-2 my-1"
                autoFocus
              />
            ))}

          {
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={onAdd}
              aria-label="Add page"
            >
              <Plus className="h-4 w-4" />
            </Button>
          }
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        action="Delete"
        object="page"
        name={deleteTarget?.page.title}
        consequences={`Its ${pluralWidgets(deleteTarget?.page.widgets.length ?? 0)} ${deleteTarget?.page.widgets.length === 1 ? "goes" : "go"} with it when you save.`}
        returnFocusTo={deleteTarget?.returnFocusTo}
        onConfirm={() => {
          if (deleteTarget) onRemove?.(deleteTarget.index);
        }}
      />
    </div>
  );
}
