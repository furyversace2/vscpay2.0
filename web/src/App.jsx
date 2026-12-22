import React, { useCallback, useEffect, useState } from 'react';
import { api, adminApi, getToken, setToken, getAdminToken, setAdminToken } from './api.js';
import { Logo, Spinner } from './ui.jsx';
import Auth from './pages/Auth.jsx';
import Overview from './pages/Overview.jsx';
import Payments from './pages/Payments.jsx';
import Withdrawals from './pages/Withdrawals.jsx';
import Integrations from './pages/Integrations.jsx';
import Settings from './pages/Settings.jsx';
import Admin from './pages/Admin.jsx';

const NAV = [
  { id: 'overview', label: 'Visão geral', icon: '◫' },
  { id: 'payments', label: 'Cobranças Pix', icon: '⬡' },
  { id: 'withdrawals', label: 'Saques', icon: '⇪' },
  { id: 'integrations', label: 'Integrações & API', icon: '⇄' },
  { id: 'settings', label: 'Configurações', icon: '⚙' },
];

export default function App() {
  const [booting, setBooting] = useState(true);
  const [status, setStatus] = useState(null);
  const [user, setUser] = useState(null);
  const [admin, setAdmin] = useState(null);
  const [page, setPage] = useState('overview');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const st = await api.get('/api/auth/status', { auth: false });
        if (cancelled) return;
        setStatus(st);
        if (getAdminToken()) {
          try {
            const sess = await adminApi.get('/api/admin/session');
            if (!cancelled) setAdmin(sess.admin);
          } catch {
            setAdminToken(null);
          }
        }
        if (getToken()) {
          try {
            const me = await api.get('/api/auth/me');
            if (!cancelled) setUser(me.user);
          } catch {
            setToken(null);
          }
        }
      } catch {
        /* servidor indisponível: mostra tela de login com erro ao tentar */
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const onAuthed = useCallback((u) => {
    setUser(u);
    setPage('overview');
  }, []);

  async function logout() {
    try {
      await api.post('/api/auth/logout');
    } catch {
      /* ignora erro de logout */
    }
    setToken(null);
    setUser(null);
  }

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-950 text-sm text-slate-400">
        <Spinner className="mr-2" /> Carregando VSCPAY…
      </div>
    );
  }

  if (admin) {
    return (
      <Admin
        admin={admin}
        onExit={() => {
          setAdminToken(null);
          setAdmin(null);
        }}
      />
    );
  }

  if (!user) {
    return (
      <Auth
        status={status}
        onAuthed={onAuthed}
        onAdminAuthed={(a) => setAdmin(a || { email: 'Super Admin', scope: 'superadmin' })}
      />
    );
  }

  function navigate(id) {
    setPage(id);
    setMenuOpen(false);
  }

  return (
    <div className="min-h-screen bg-ink-950 text-slate-100">
      <div className="pointer-events-none fixed inset-x-0 top-0 h-64 bg-gradient-to-b from-violet-600/10 to-transparent" />

      {/* Sidebar desktop */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-white/[0.06] bg-ink-900/70 p-5 backdrop-blur-xl lg:flex">
        <div className="px-1">
          <Logo />
        </div>
        <nav className="mt-8 flex-1 space-y-1">
          {NAV.map((item) => (
            <button
              key={item.id}
              onClick={() => navigate(item.id)}
              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                page === item.id
                  ? 'bg-gradient-to-r from-violet-600/30 to-azure-600/15 text-white ring-1 ring-inset ring-violet-500/30'
                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
              }`}
            >
              <span className={page === item.id ? 'text-violet-300' : 'text-slate-500'}>{item.icon}</span>
              {item.label}
            </button>
          ))}
          <a
            href="/docs"
            target="_blank"
            rel="noreferrer"
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-400 transition hover:bg-white/[0.04] hover:text-slate-200"
          >
            <span className="text-slate-500">▤</span>
            Documentação da API ↗
          </a>
        </nav>
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
          <p className="truncate text-sm font-semibold text-white">{user.name || user.email}</p>
          <p className="truncate text-[11px] text-slate-500">{user.email}</p>
          <button className="mt-2.5 w-full rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300" onClick={logout}>
            Sair
          </button>
        </div>
      </aside>

      {/* Topbar mobile */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/[0.06] bg-ink-950/85 px-4 py-3 backdrop-blur-xl lg:hidden">
        <Logo />
        <button
          className="rounded-lg border border-white/10 p-2 text-slate-300"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="Menu"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
          </svg>
        </button>
      </header>
      {menuOpen && (
        <div className="fixed inset-x-0 top-[57px] z-30 border-b border-white/[0.06] bg-ink-900/95 p-3 backdrop-blur-xl lg:hidden">
          {NAV.map((item) => (
            <button
              key={item.id}
              onClick={() => navigate(item.id)}
              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium ${
                page === item.id ? 'bg-violet-600/25 text-white' : 'text-slate-300'
              }`}
            >
              <span>{item.icon}</span> {item.label}
            </button>
          ))}
          <a href="/docs" target="_blank" rel="noreferrer" className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-300">
            <span>▤</span> Documentação da API ↗
          </a>
          <button className="mt-1 w-full rounded-xl px-3 py-2.5 text-left text-sm text-rose-300" onClick={logout}>
            Sair ({user.email})
          </button>
        </div>
      )}

      <main className="relative px-4 pb-16 pt-6 sm:px-6 lg:ml-64 lg:px-10 lg:pt-9">
        <div className="mx-auto max-w-6xl">
          {page === 'overview' && <Overview onNavigate={navigate} />}
          {page === 'payments' && <Payments />}
          {page === 'withdrawals' && <Withdrawals />}
          {page === 'integrations' && <Integrations />}
          {page === 'settings' && <Settings />}
        </div>
      </main>
    </div>
  );
}
