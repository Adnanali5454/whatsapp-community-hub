import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Activity, BarChart3, CalendarDays, Cog, LayoutDashboard, LibraryBig, LogOut, Menu, Plug, ServerCog, Smartphone, Users as UsersIcon, X, KeyRound, OctagonAlert } from "lucide-react";
import { useState } from "react";
import { Link, NavLink, Navigate, Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { api } from "./lib/api";
import { useAuth } from "./lib/auth";
import type { Role } from "./lib/types";
import { Spinner } from "./lib/ui";
import { ChangePasswordPage, LoginPage, SetupPage } from "./pages/Auth";
import Dashboard from "./pages/Dashboard";
import Numbers from "./pages/Numbers";
import CalendarPage from "./pages/Calendar";
import Library from "./pages/Library";
import Analytics from "./pages/Analytics";
import Users from "./pages/admin/Users";
import Settings from "./pages/admin/Settings";
import Integrations from "./pages/admin/Integrations";
import ActivityLog from "./pages/admin/ActivityLog";
import System from "./pages/admin/System";

interface NavItem { to: string; label: string; icon: typeof Activity; min: Role; end?: boolean }
const MAIN: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, min: "viewer", end: true },
  { to: "/calendar", label: "Calendar", icon: CalendarDays, min: "viewer" },
  { to: "/numbers", label: "Numbers and groups", icon: Smartphone, min: "viewer" },
  { to: "/library", label: "Templates", icon: LibraryBig, min: "editor" },
  { to: "/analytics", label: "Analytics", icon: BarChart3, min: "viewer" },
];
const ADMIN: NavItem[] = [
  { to: "/admin/users", label: "People", icon: UsersIcon, min: "admin" },
  { to: "/admin/integrations", label: "API and webhooks", icon: Plug, min: "admin" },
  { to: "/admin/settings", label: "Settings", icon: Cog, min: "admin" },
  { to: "/admin/activity", label: "Activity log", icon: Activity, min: "admin" },
  { to: "/admin/system", label: "System", icon: ServerCog, min: "admin" },
];

function Layout() {
  const { me, config, can, refresh } = useAuth();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const status = useQuery({ queryKey: ["system-status-mini"], queryFn: () => api.get<{ worker: { running: boolean }; overdue: number }>("/system/status"), enabled: can("admin"), refetchInterval: 15_000 });
  const settings = useQuery({ queryKey: ["kill-switch"], queryFn: async () => (await api.get<{ settings: Array<{ key: string; value: unknown }> }>("/settings")).settings.find((s) => s.key === "kill_switch")?.value === true, enabled: can("admin"), refetchInterval: 15_000 });
  const link = (i: NavItem) => (
    <NavLink key={i.to} to={i.to} end={i.end} onClick={() => setOpen(false)} className={({ isActive }) => clsx("flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition", isActive ? "bg-brand-50 text-brand-700 dark:bg-brand-700/20 dark:text-brand-100" : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800")}>
      <i.icon className="h-4 w-4" /> {i.label}
    </NavLink>
  );
  const signOut = async () => { await api.post("/auth/logout"); await refresh(); nav("/"); };
  return (
    <div className="min-h-screen lg:flex">
      <aside className={clsx("fixed inset-y-0 left-0 z-40 w-64 transform border-r border-slate-200 bg-white p-4 transition dark:border-slate-800 dark:bg-slate-900 lg:static lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
        <div className="mb-6 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2 text-lg font-semibold"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-sm font-bold text-white">{config.appName.slice(0, 1)}</span>{config.appName}</Link>
          <button className="btn-ghost !p-1.5 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><X className="h-4 w-4" /></button>
        </div>
        <nav className="space-y-1">{MAIN.filter((i) => can(i.min)).map(link)}</nav>
        {can("admin") && <><div className="mb-1 mt-6 px-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Admin</div><nav className="space-y-1">{ADMIN.filter((i) => can(i.min)).map(link)}</nav></>}
        <div className="absolute inset-x-4 bottom-4 border-t border-slate-200 pt-3 text-sm dark:border-slate-800">
          <div className="truncate font-medium">{me?.name || me?.email}</div>
          <div className="mb-2 truncate text-xs text-slate-500">{me?.email} · {me?.role}</div>
          <div className="flex gap-1"><Link to="/password" className="btn-ghost flex-1 !px-2" onClick={() => setOpen(false)}><KeyRound className="h-4 w-4" /> Password</Link><button className="btn-ghost flex-1 !px-2" onClick={signOut}><LogOut className="h-4 w-4" /> Sign out</button></div>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-4 py-2.5 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90 lg:hidden">
          <button className="btn-ghost !p-1.5" onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button><span className="font-semibold">{config.appName}</span>
        </header>
        {can("admin") && settings.data && <div className="flex items-center gap-2 bg-red-600 px-4 py-2 text-sm font-medium text-white"><OctagonAlert className="h-4 w-4" /> All sending is stopped (emergency switch). <Link className="underline" to="/admin/system">Resume in System</Link></div>}
        {can("admin") && status.data && !status.data.worker.running && <div className="bg-amber-100 px-4 py-2 text-sm text-amber-900">The posting service is not running. Scheduled posts will not go out until it is started. <Link className="underline" to="/admin/system">Details</Link></div>}
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6"><Outlet /></main>
      </div>
    </div>
  );
}

export default function App() {
  const { me, config, loading } = useAuth();
  if (loading) return <div className="flex min-h-screen items-center justify-center"><Spinner /></div>;
  if (config.needsSetup) return <SetupPage />;
  if (!me) return <LoginPage />;
  if (me.mustChangePassword) return <ChangePasswordPage forced />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="calendar" element={<CalendarPage />} />
        <Route path="numbers" element={<Numbers />} />
        <Route path="library" element={<Library />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="password" element={<ChangePasswordPage />} />
        <Route path="admin/users" element={<Users />} />
        <Route path="admin/integrations" element={<Integrations />} />
        <Route path="admin/settings" element={<Settings />} />
        <Route path="admin/activity" element={<ActivityLog />} />
        <Route path="admin/system" element={<System />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
