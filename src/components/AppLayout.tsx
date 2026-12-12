import { Outlet, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { AppSidebar } from '@/components/AppSidebar';
import { BillingBanner } from '@/components/BillingBanner';
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';

const AppLayout = () => {
  const { professional, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!professional) {
    return <Navigate to="/entrar" replace />;
  }

  const isFullScreen = location.pathname === '/conversas';
  const showOnboarding = professional.onboardingCompleted !== true;

  return (
    <div className="app-shell w-full overflow-hidden bg-background font-body">
      {showOnboarding && <OnboardingWizard />}
      <AppSidebar />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <BillingBanner />
        {isFullScreen ? (
          <div className="min-h-0 flex-1 overflow-hidden">
            <RouteErrorBoundary key={location.pathname}>
              <Outlet />
            </RouteErrorBoundary>
          </div>
        ) : (
          <main key={location.pathname} className="min-h-0 w-full flex-1 overflow-y-auto overscroll-y-contain px-4 py-4 sm:px-6 sm:py-6 md:px-8 md:py-8 xl:px-10">
            <div className="mx-auto max-w-[1400px]">
              <RouteErrorBoundary key={location.pathname}>
                <Outlet />
              </RouteErrorBoundary>
            </div>
          </main>
        )}
      </div>
    </div>
  );
};

export default AppLayout;
