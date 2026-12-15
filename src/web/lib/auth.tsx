import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, onApiError } from "./api";
import type { Me, PublicConfig, Role } from "./types";

interface AuthState { me: Me | null; config: PublicConfig; loading: boolean; refresh: () => Promise<unknown>; can: (min: Role) => boolean }
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };
const Ctx = createContext<AuthState>({ me: null, config: { appName: "Community Hub", needsSetup: false, timezone: "UTC" }, loading: true, refresh: async () => {}, can: () => false });
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ["public-config"], queryFn: () => api.get<PublicConfig>("/public-config"), staleTime: 60_000 });
  const me = useQuery({ queryKey: ["me"], queryFn: async () => (await api.get<{ user: Me }>("/auth/me")).user, retry: false, staleTime: 30_000 });
  useEffect(() => onApiError(() => { qc.invalidateQueries({ queryKey: ["me"] }); }), [qc]);
  const user = me.isError ? null : me.data ?? null;
  const value: AuthState = {
    me: user, config: cfg.data ?? { appName: "Community Hub", needsSetup: false, timezone: "UTC" }, loading: cfg.isLoading || me.isLoading,
    refresh: async () => { await Promise.all([cfg.refetch(), me.refetch()]); },
    can: (min) => !!user && RANK[user.role] >= RANK[min],
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
