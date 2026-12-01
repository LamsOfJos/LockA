import React, { useState } from 'react';

const navItems = [
  { id: 'dashboard', label: 'Dashboard', icon: '⬡' },
  { id: 'patient', label: 'Patient Portal', icon: '♥' },
  { id: 'provider', label: 'Provider Portal', icon: '✚' },
  { id: 'records', label: 'Medical Records', icon: '⊞' },
  { id: 'admin', label: 'Admin', icon: '⚙' },
];

export function Navbar({ account, username, isConnecting, error, onConnect, onDisconnect, currentPage, onNavigate }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <nav className="glass-bright sticky top-0 z-40 border-b border-blue-900/30">
      <div className="max-w-7xl mx-auto px-4">
        <div className="flex items-center justify-between h-16">
          <button className="flex items-center gap-3 flex-shrink-0" onClick={() => onNavigate('dashboard')}>
            <img src="/locka-logo.png" alt="LockA Medical Passport logo" className="w-10 h-10 rounded-xl object-contain bg-white/95 p-0.5 shadow-lg" />
            <span className="text-base font-bold tracking-tight text-white">Lock<span className="gradient-text">A</span></span>
          </button>

          <div className="hidden lg:flex items-center gap-1">
            {navItems.map((item) => (
              <button key={item.id} onClick={() => onNavigate(item.id)} className={`nav-link ${currentPage === item.id ? 'active' : ''}`}>
                <span className="mr-1.5 opacity-70">{item.icon}</span>{item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {account ? (
              <>
                <span className="hidden sm:inline-flex items-center gap-2 glass rounded-lg px-3 py-1.5 text-xs text-slate-300">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  @{username || 'Pi Pioneer'} <span className="badge badge-cyan text-[10px]">Pi</span>
                </span>
                <button onClick={onDisconnect} className="btn-secondary text-xs px-3 py-1.5 rounded-lg">Sign out</button>
              </>
            ) : (
              <button onClick={onConnect} disabled={isConnecting} className="btn-primary text-sm px-4 py-2 rounded-lg flex items-center gap-2">
                {isConnecting ? <><span className="spinner" style={{ width: 14, height: 14 }} />Signing in…</> : 'Sign in with Pi'}
              </button>
            )}
            <button onClick={() => setMobileMenuOpen(!mobileMenuOpen)} className="lg:hidden btn-secondary p-2 rounded-lg" aria-label="Toggle navigation">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                {mobileMenuOpen ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /> : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />}
              </svg>
            </button>
          </div>
        </div>

        {error && <div className="pb-3 text-xs text-red-300" role="alert">{error}</div>}

        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-blue-900/30 py-3 animate-fade-in">
            {account && <div className="px-2 py-2 mb-2 text-xs text-slate-400">Signed in to Pi as @{username || 'Pioneer'}</div>}
            {!account && <button onClick={() => { onConnect(); setMobileMenuOpen(false); }} className="btn-primary w-full text-sm px-4 py-2 rounded-lg mb-2">Sign in with Pi</button>}
            {navItems.map((item) => (
              <button key={item.id} onClick={() => { onNavigate(item.id); setMobileMenuOpen(false); }} className={`nav-link w-full text-left mb-1 ${currentPage === item.id ? 'active' : ''}`}>
                <span className="mr-2">{item.icon}</span>{item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </nav>
  );
}
