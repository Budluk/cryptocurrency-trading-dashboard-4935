import React, { Suspense, useEffect, useState } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, Outlet } from "react-router-dom";
import { PositionsProvider } from "@/contexts/PositionsContext";
import { supabase } from "@/integrations/supabase/client";
import Index from "./pages/Index";
import Auth from "./pages/Auth";
import ResetPassword from "./pages/ResetPassword";

// Lazy load heavy components for code splitting
const MultiAssetTrader = React.lazy(() => import("./components/MultiAssetTrader"));
const OrderFlowDashboard = React.lazy(() => import("./components/OrderFlowDashboard").then((m) => ({ default: m.OrderFlowDashboard })));
const AdvancedAnalytics = React.lazy(() => import("./components/AdvancedAnalytics").then((m) => ({ default: m.AdvancedAnalytics })));
const PerformanceDashboard = React.lazy(() => import("./components/PerformanceDashboard"));
const MLAdaptiveSettings = React.lazy(() => import("./components/MLAdaptiveSettings"));

// Suspense fallback for lazy components
const LazyFallback = () => (
  <div className="flex items-center justify-center h-64">
    <div className="animate-spin rounded-full h-12 w-12 border-4 border-primary border-t-transparent" />
  </div>
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60000,
      gcTime: 300000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: 1,
    },
  },
});

// Protected route wrapper - redirects to /auth if no signed-in (non-anonymous) session.
// Trading functions only answer to signed-in administrators.
const ProtectedRoute = () => {
  const [state, setState] = useState<'loading' | 'in' | 'out'>('loading');
  useEffect(() => {
    const apply = (user: { is_anonymous?: boolean } | null | undefined) =>
      setState(user && !user.is_anonymous ? 'in' : 'out');
    supabase.auth.getSession().then(({ data }) => apply(data.session?.user));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => apply(session?.user));
    return () => sub.subscription.unsubscribe();
  }, []);
  if (state === 'loading') return null;
  return state === 'in' ? <Outlet /> : <Navigate to="/auth" replace />;
};

const PublicRoute = () => {
  return <Outlet />;
};

const App = () => {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <PositionsProvider>
            <Routes>
              {/* Public routes */}
              <Route element={<PublicRoute />}>
                <Route path="/auth" element={<Auth />} />
                <Route path="/reset-password" element={<ResetPassword />} />
              </Route>
              
              {/* Protected routes - JWT verified by edge functions */}
              <Route element={<ProtectedRoute />}>
                <Route path="/" element={<Index />} />
              </Route>
              
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </PositionsProvider>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
};

export default App;
