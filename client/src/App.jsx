import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Navbar } from './components/Navbar.jsx';
import { Dashboard } from './components/Dashboard.jsx';
import { PatientPortal } from './components/PatientPortal.jsx';
import { ProviderPortal } from './components/ProviderPortal.jsx';
import { MedicalRecords } from './components/MedicalRecords.jsx';
import { Toast, useToast } from './components/Toast.jsx';
import { usePiAuth } from './hooks/usePiAuth.js';
import { createLockaStore, resetPrototypeState } from './services/lockaService.js';
import {
  getProviderStatusLabel,
  getProviderTypeLabel,
  parseAppError,
  statusToBadgeClass,
  truncateIdentifier,
} from './utils/helpers.js';

export default function App() {
  const [page, setPage] = useState('dashboard');
  const { toasts, toast, removeToast } = useToast();
  const piAuth = usePiAuth();
  const service = useMemo(() => createLockaStore(piAuth.account), [piAuth.account]);

  const sharedProps = {
    account: piAuth.account,
    service,
    toast,
  };

  return (
    <div className="min-h-screen" style={{ background: 'linear-gradient(135deg,#050810 0%,#0a0f1e 50%,#050c1a 100%)' }}>
      <Navbar
        account={piAuth.account}
        username={piAuth.username}
        isConnecting={piAuth.isConnecting}
        error={piAuth.error}
        onConnect={piAuth.connect}
        onDisconnect={piAuth.disconnect}
        currentPage={page}
        onNavigate={setPage}
      />
      <main className="pb-16">
        {page === 'dashboard' && (
          <Dashboard
            {...sharedProps}
            onNavigate={setPage}
            onConnect={piAuth.connect}
          />
        )}
        {page === 'patient' && <PatientPortal {...sharedProps} />}
        {page === 'provider' && <ProviderPortal {...sharedProps} />}
        {page === 'records' && <MedicalRecords {...sharedProps} />}
        {page === 'admin' && <AdminPanel {...sharedProps} />}
      </main>
      <Toast toasts={toasts} removeToast={removeToast} />
    </div>
  );
}

function AdminPanel({ account, service, toast }) {
  const [providers, setProviders] = useState([]);
  const [stats, setStats] = useState(null);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [actionLoading, setActionLoading] = useState({});

  const loadProviders = useCallback(async () => {
    setLoadingProviders(true);
    try {
      const [list, globalStats] = await Promise.all([service.getAllProviders(), service.getGlobalStats()]);
      setProviders(list);
      setStats(globalStats);
    } catch (err) {
      toast.error(parseAppError(err));
    } finally {
      setLoadingProviders(false);
    }
  }, [service, toast]);

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  async function handleProviderAction(providerId, action) {
    setActionLoading((prev) => ({ ...prev, [providerId]: action }));
    try {
      if (action === 'verify') await service.verifyProvider(providerId);
      if (action === 'suspend') await service.suspendProvider(providerId);
      if (action === 'reactivate') await service.reactivateProvider(providerId);
      toast.success(`Provider ${action === 'verify' ? 'verified' : action === 'suspend' ? 'suspended' : 'reactivated'}`);
      await loadProviders();
    } catch (err) {
      toast.error(parseAppError(err));
    } finally {
      setActionLoading((prev) => ({ ...prev, [providerId]: null }));
    }
  }

  function handleResetPrototypeData() {
    if (!window.confirm('Clear all locally stored prototype passports, providers, records, and consent grants?')) return;
    resetPrototypeState();
    toast.info('Prototype data cleared. Reloading…');
    setTimeout(() => window.location.reload(), 600);
  }

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 animate-fade-in">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-white mb-1">Admin Panel</h1>
        <p className="text-slate-400 text-sm">
          Review healthcare provider applications in this prototype
        </p>
      </div>

      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-6">
          {[
            { label: 'Patients', value: stats.patients },
            { label: 'Providers', value: stats.providers },
            { label: 'Pending', value: stats.pendingProviders },
            { label: 'Records', value: stats.records },
            { label: 'Access requests', value: stats.pendingAccess },
          ].map((item) => (
            <div key={item.label} className="glass rounded-xl p-4">
              <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide mb-2">
                {item.label}
              </div>
              <div className="text-2xl font-bold text-white">{item.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="glass rounded-xl p-6 mb-6">
        <div className="flex items-center justify-between mb-4">
          <div className="section-header mb-0">Provider Verification Queue</div>
          <button onClick={loadProviders} disabled={loadingProviders} className="btn-secondary text-xs px-3 py-1.5 rounded-lg">
            {loadingProviders ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {providers.length === 0 ? (
          <p className="text-slate-400 text-sm">No providers registered yet.</p>
        ) : (
          <div className="space-y-3">
            {providers.map((provider) => (
              <div key={provider.providerId} className="rounded-xl p-4" style={{ background: 'rgba(5,8,16,0.4)' }}>
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0">
                    <div className="text-xs text-slate-500 mb-1">Provider ID</div>
                    <div className="font-mono text-xs text-slate-300 truncate">{provider.providerId}</div>
                    <div className="text-xs text-slate-400 mt-2">
                      {getProviderTypeLabel(provider.providerType)} · {provider.country}
                    </div>
                    <div className="text-xs text-slate-500 font-mono mt-1">{truncateIdentifier(provider.piUid, 8)}</div>
                  </div>
                  <span className={`badge ${statusToBadgeClass(provider.status, 'provider')}`}>
                    {getProviderStatusLabel(provider.status)}
                  </span>
                </div>
                <div className="flex gap-2 mt-3 flex-wrap">
                  {provider.status !== 1 && (
                    <button
                      onClick={() => handleProviderAction(provider.providerId, 'verify')}
                      disabled={!!actionLoading[provider.providerId]}
                      className="btn-green text-xs px-3 py-1.5 rounded-lg"
                    >
                      ✓ Verify
                    </button>
                  )}
                  {provider.status === 1 && (
                    <button
                      onClick={() => handleProviderAction(provider.providerId, 'suspend')}
                      disabled={!!actionLoading[provider.providerId]}
                      className="btn-amber text-xs px-3 py-1.5 rounded-lg"
                    >
                      Suspend
                    </button>
                  )}
                  {provider.status === 2 && (
                    <button
                      onClick={() => handleProviderAction(provider.providerId, 'reactivate')}
                      disabled={!!actionLoading[provider.providerId]}
                      className="btn-secondary text-xs px-3 py-1.5 rounded-lg"
                    >
                      Reactivate
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="glass rounded-xl p-5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-sm font-semibold text-white">Prototype data</p>
            <p className="text-xs text-slate-500 mt-1">
              {account
                ? 'Signed in with Pi. Prototype records are stored only in this browser.'
                : 'Sign in with Pi to review registrations and prototype records.'}
            </p>
          </div>
          <button onClick={handleResetPrototypeData} className="btn-danger text-xs px-4 py-2 rounded-lg">
            Reset Prototype Data
          </button>
        </div>
      </div>
    </div>
  );
}
