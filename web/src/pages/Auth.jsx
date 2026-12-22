import React, { useState } from 'react';
import { api, setToken } from '../api.js';
import { Alert, Logo, Spinner } from '../ui.jsx';

export default function Auth({ status, onAuthed }) {
  const [mode, setMode] = useState(status?.needs_bootstrap ? 'register' : 'login');
  const [form, setForm] = useState({ name: '', email: '', password: '', registration_token: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const canRegister = Boolean(status?.registration_open);
  const isBootstrap = Boolean(status?.needs_bootstrap);

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'login') {
        const res = await api.post('/api/auth/login', { email: form.email, password: form.password }, { auth: false });
        setToken(res.token);
        onAuthed(res.user);
      } else {
        const res = await api.post(
          '/api/auth/register',
          {
            name: form.name,
            email: form.email,
            password: form.password,
            registration_token: form.registration_token || undefined,
          },
          { auth: false },
        );
        setToken(res.token);
        onAuthed(res.user);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-ink-950 px-4 py-10">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[720px] -translate-x-1/2 rounded-full bg-violet-600/25 blur-[120px]" />
      <div className="pointer-events-none absolute bottom-[-180px] right-[-120px] h-[420px] w-[420px] rounded-full bg-azure-600/20 blur-[110px]" />

      <div className="relative w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>
        <div className="panel p-7">
          <h1 className="text-center text-xl font-bold text-white">
            {mode === 'register' ? (isBootstrap ? 'Criar conta do proprietário' : 'Criar conta') : 'Entrar na VSCPAY'}
          </h1>
          <p className="mt-1.5 text-center text-sm text-slate-400">
            {mode === 'register'
              ? isBootstrap
                ? 'Este é o primeiro acesso: a conta criada será a proprietária do gateway.'
                : 'O cadastro exige o token de registro configurado no servidor.'
              : 'Gateway privado de pagamentos Pix com API própria.'}
          </p>

          {error && (
            <div className="mt-4">
              <Alert tone="error">{error}</Alert>
            </div>
          )}

          <form className="mt-5 space-y-4" onSubmit={submit}>
            {mode === 'register' && (
              <label className="block">
                <span className="label">Nome</span>
                <input
                  className="input"
                  value={form.name}
                  onChange={(e) => update('name', e.target.value)}
                  placeholder="Seu nome"
                  autoComplete="name"
                />
              </label>
            )}
            <label className="block">
              <span className="label">E-mail</span>
              <input
                className="input"
                type="email"
                required
                value={form.email}
                onChange={(e) => update('email', e.target.value)}
                placeholder="voce@email.com"
                autoComplete="email"
              />
            </label>
            <label className="block">
              <span className="label">Senha</span>
              <input
                className="input"
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(e) => update('password', e.target.value)}
                placeholder="Mínimo de 8 caracteres"
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              />
            </label>
            {mode === 'register' && !isBootstrap && (
              <label className="block">
                <span className="label">Token de registro</span>
                <input
                  className="input"
                  value={form.registration_token}
                  onChange={(e) => update('registration_token', e.target.value)}
                  placeholder="Informe o token configurado"
                />
              </label>
            )}
            <button className="btn-primary w-full" type="submit" disabled={busy}>
              {busy && <Spinner />}
              {mode === 'register' ? 'Criar conta' : 'Entrar'}
            </button>
          </form>

          {canRegister && !isBootstrap && (
            <p className="mt-5 text-center text-xs text-slate-400">
              {mode === 'login' ? (
                <>
                  Precisa de acesso?{' '}
                  <button className="font-semibold text-violet-300 hover:underline" onClick={() => setMode('register')}>
                    Criar conta
                  </button>
                </>
              ) : (
                <>
                  Já tem conta?{' '}
                  <button className="font-semibold text-violet-300 hover:underline" onClick={() => setMode('login')}>
                    Entrar
                  </button>
                </>
              )}
            </p>
          )}
        </div>
        <p className="mt-6 text-center text-[11px] text-slate-500">
          VSCPAY · Gateway privado · Pagamentos processados por provedor financeiro autorizado
        </p>
      </div>
    </div>
  );
}
