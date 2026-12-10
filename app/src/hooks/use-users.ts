"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrapResponse } from "@/lib/api/api-client";
import type { UserRole } from "@/lib/db/schema";

export interface UserListItem {
  id: string;
  name: string | null;
  email: string | null;
  role: UserRole;
  canWrite: boolean;
  /** An admin allowed this user to manage MCP tools (#2419). */
  canManageTools: boolean;
  /** Set while the account is disabled: no sign-in, no API keys (#2006). */
  disabledAt: string | null;
  createdAt: string;
}

export interface CreateUserInput {
  name: string;
  email: string;
  password: string;
  role?: UserRole;
  canWrite?: boolean;
  forcePasswordChange?: boolean;
}

export function useUsers() {
  return useQuery<UserListItem[]>({
    queryKey: ["users"],
    queryFn: async () => {
      // limit=1000 (API MAX_LIMIT): the users page has no pagination UI yet
      // (#839), so fetching only the default page (25) made newly created
      // users invisible to admins (#1000). Proper pagination replaces this.
      const res = await fetch("/api/users?limit=1000");
      return unwrapResponse<UserListItem[]>(res);
    },
    // Don't retry permission errors — retrying a 403 won't help.
    retry: (_count, error) =>
      !(error instanceof Error && error.message === "Forbidden"),
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: CreateUserInput) => {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return unwrapResponse<UserListItem>(res);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

/** PATCH /api/users/:id with the fields to change. */
async function patchUser(
  id: string,
  fields: {
    role?: UserRole;
    canWrite?: boolean;
    canManageTools?: boolean;
    disabled?: boolean;
  },
) {
  const res = await fetch(`/api/users/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  return unwrapResponse(res);
}

export function useUpdateUserRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, role }: { id: string; role: UserRole }) =>
      patchUser(id, { role }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

export function useUpdateUserCanWrite() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, canWrite }: { id: string; canWrite: boolean }) =>
      patchUser(id, { canWrite }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

/** Allow a creator to manage MCP tools, or take it away (#2419). */
export function useUpdateUserCanManageTools() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      id,
      canManageTools,
    }: {
      id: string;
      canManageTools: boolean;
    }) => patchUser(id, { canManageTools }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

/** Disable or re-enable a user's account (#2049). */
export function useSetUserDisabled() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      patchUser(id, { disabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

export function useDeleteUser() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/users/${id}`, { method: "DELETE" });
      return unwrapResponse(res);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}

export function useResetPassword() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      generatePassword,
      forcePasswordChange,
    }: {
      id: string;
      generatePassword?: boolean;
      forcePasswordChange?: boolean;
    }) => {
      const res = await fetch(`/api/users/${id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generatePassword, forcePasswordChange }),
      });
      return unwrapResponse<{ reset: boolean; generatedPassword?: string }>(
        res,
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
}
