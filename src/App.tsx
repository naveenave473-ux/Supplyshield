import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppLayout } from './components/layout/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { DataImportsPage } from './pages/DataImportsPage';
import { PurchaseOrdersPage } from './pages/PurchaseOrdersPage';
import { InventoryRisksPage } from './pages/InventoryRisksPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { RecommendationsPage } from './pages/RecommendationsPage';
import { CommunicationsPage } from './pages/CommunicationsPage';
import { SettingsPage } from './pages/SettingsPage';

const AppRoutes: React.FC = () => {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#060608] text-white">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 rounded-full border-2 border-[#0FD3F2]/30 border-t-[#0FD3F2] animate-spin" />
          <span className="text-xs font-mono text-white/60 tracking-wider uppercase">
            Connecting to SupplyShield API...
          </span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/imports" element={<DataImportsPage />} />
        <Route path="/purchase-orders" element={<PurchaseOrdersPage />} />
        <Route path="/inventory-risks" element={<InventoryRisksPage />} />
        <Route path="/suppliers" element={<SuppliersPage />} />
        <Route path="/recommendations" element={<RecommendationsPage />} />
        <Route path="/communications" element={<CommunicationsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
};

export const App: React.FC = () => {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
};

export default App;
