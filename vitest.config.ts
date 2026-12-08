import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  esbuild: { jsx: 'automatic' },
  test: {
    setupFiles: ['./src/test/browser-environment.ts'],
    // Security regression suites run with mocked persistence, never the shared database.
    environment: 'jsdom',
    include: ['server/routes/security-isolation.test.ts', 'server/middleware/route-inventory.test.ts', 'server/services/security-migration.test.ts', 'server/middleware/authorization-defaults.test.ts', 'server/middleware/clinic-administration.test.ts', 'server/services/abacate-signup.test.ts', 'src/components/onboarding/onboarding.test.tsx', 'src/components/team/*.test.tsx', 'server/services/lead-transfer.test.ts', 'server/services/credential-isolation.test.ts', 'server/routes/usuarios.test.ts', 'server/routes/conversas.access.test.ts', 'server/services/conversation-access.test.ts', 'server/middleware/action-permissions.test.ts', 'server/services/change-password.test.ts', 'src/pages/settings-navigation.test.tsx', 'src/pages/PrecosPage.test.tsx', 'src/pages/Integrations.test.tsx', 'src/pages/settings/*.test.tsx', 'server/routes/metas.test.ts', 'server/routes/appointments.test.ts', 'src/pages/Dashboard.test.tsx', 'src/lib/dashboard.test.ts', 'src/lib/funnel.test.ts', 'src/pages/SalesFunnel.test.tsx', 'src/components/funnel/ProposalDialog.test.tsx', 'server/routes/leads.test.ts', 'src/pages/list-pagination.test.ts', 'src/hooks/*.test.tsx', 'server/routes/funnelConfig.test.ts'],
  },
});
