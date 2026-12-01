import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { type ComponentType, lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { getToken } from "./api/client";
import "./index.css";
import { PageSkeleton } from "./shared/QueryState";
import { useMe } from "./shared/session";

/**
 * Every page is a chunk of its own, loaded when it is opened: a kiosk (the operator screen, the TV, the QR
 * passport) downloads its page and what it shares, not the analytics, the repairs, the administration or the
 * charts (ECharts lives in the chunk of shared/Chart.tsx, wanted only by pages with charts).
 */
// biome-ignore lint/suspicious/noExplicitAny: a lazy page takes whatever props its route gives
function page<K extends string, M extends Record<K, ComponentType<any>>>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((module) => ({ default: module[name] })));
}

const LoginPage = page(() => import("./features/auth/LoginPage"), "LoginPage");
const OperatorPage = page(() => import("./features/operator/OperatorPage"), "OperatorPage");
const DashboardPage = page(() => import("./features/dashboard/DashboardPage"), "DashboardPage");
const MachinesPage = page(() => import("./features/dashboard/MachinesPage"), "MachinesPage");
const PassportPage = page(() => import("./features/passport/PassportPage"), "PassportPage");
const Shell = page(() => import("./shared/Shell"), "Shell");
const OverviewPage = page(() => import("./features/overview/OverviewPage"), "OverviewPage");
const AnalyticsPage = page(() => import("./features/analytics/AnalyticsPage"), "AnalyticsPage");
const DowntimePage = page(() => import("./features/downtime/DowntimePage"), "DowntimePage");
const AlarmsPage = page(() => import("./features/alarms/AlarmsPage"), "AlarmsPage");
const RepairsPage = page(() => import("./features/repairs/RepairsPage"), "RepairsPage");
const ServicePage = page(() => import("./features/service/ServicePage"), "ServicePage");
const MachineCardPage = page(() => import("./features/geometry/MachineCardPage"), "MachineCardPage");
const AdminPage = page(() => import("./features/admin/AdminPage"), "AdminPage");
const ProfilePage = page(() => import("./features/profile/ProfilePage"), "ProfilePage");

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

/** Start page by kind of access: a kiosk opens its machine, a TV its area, a person with analytics the
 * overview, anyone else the first allowed section (as before the overview). */
function Home() {
  const { data: me, isLoading } = useMe();
  if (!getToken()) return <Navigate to="/login" replace />;
  if (isLoading || !me) return <PageSkeleton />;
  if (me.kiosk?.machine_id) return <Navigate to={`/operator/${me.kiosk.machine_id}`} replace />;
  if (me.kiosk?.area_id) return <Navigate to={`/dashboard/${me.kiosk.area_id}`} replace />;
  // people with analytics get the overview of the enterprise right here, inside the application frame
  if (me.menu.analytics)
    return (
      <Shell>
        <Suspense fallback={<PageSkeleton />}>
          <OverviewPage />
        </Suspense>
      </Shell>
    );
  if (me.menu.dashboard) return <Navigate to="/dashboard" replace />;
  return <Navigate to="/admin" replace />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Suspense fallback={<PageSkeleton />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<Home />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/dashboard/:areaId" element={<DashboardPage />} />
            <Route path="/operator/:machineId" element={<OperatorPage />} />
            <Route path="/m/:code" element={<PassportPage />} />
            <Route element={<Shell />}>
              <Route path="/machines" element={<MachinesPage />} />
              <Route path="/analytics" element={<AnalyticsPage />} />
              <Route path="/downtime" element={<DowntimePage />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="/alarms" element={<AlarmsPage />} />
              <Route path="/repairs" element={<RepairsPage />} />
              <Route path="/service" element={<ServicePage />} />
              <Route path="/machines/:machineId" element={<MachineCardPage />} />
              <Route path="/profile" element={<ProfilePage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
