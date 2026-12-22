import React, { useEffect, useMemo, useState } from 'react';
import { api, adminApi, setToken, setAdminToken } from '../api.js';
import { Alert, Logo, Spinner } from '../ui.jsx';

function readQueryParam(name) {
  try {
    return new URLSearchParams(window.location.search).get(name) || '';
  } catch {
    return '';
  }
}

export default function Auth({ status, onAuthed, onAdminAuthed }) {
  const initialToken = useMemo(
    () => readQueryParam('reset_token') || readQueryParam('verify_token') || readQueryParam('token'),
    [],
  );
  const initialPurpose = useMemo(() => {
    if (readQueryParam('reset_token')) return 'reset';
    if (readQueryParam('verify_token') || readQueryParam('verify_email')) return 'verify';
    return null;
  }, []);

  const [mode, setMode] = useState(() => {
    if (initialPurpose === 'reset') return 'reset';
    if (initialPurpose === 'verify') return 'verify';
    return 'welcome';
  });
  const [form, setForm] = useState({ name: '', email: '', password: '', confirmPassword: '', adminPassword: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  // Fluxo administrativo (senha -> 2FA por e-mail)
  const [adminStep, setAdminStep] = useState('password');
  const [adminChallenge, setAdminChallenge] = useState(null);
  const [adminCode, setAdminCode] = useState('');
  const [adminForm, setAdminForm] = useState({ password: '' });
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return undefined;
    const t = setInterval(() => setResendIn((v) => (v > 0 ? v - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [resendIn]);

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  function switchMode(next) {
    setError(null);
    setNotice(null);
    setMode(next);
  }

  // ---------------- Usuário comum ----------------
  async function submitUser(e) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (mode === 'login') {
        const res = await api.post('/api/auth/login', { email: form.email, password: form.password }, { auth: false });
        setToken(res.token);
        onAuthed(res.user);
      } else if (mode === 'register') {
        if (form.password !== form.confirmPassword) {
          throw new Error('As senhas não coincidem.');
        }
        const res = await api.post(
          '/api/auth/register',
          { name: form.name, email: form.email, password: form.password, confirm_password: form.confirmPassword },
          { auth: false },
        );
        if (res.requires_verification) {
          setNotice(res.message || 'Conta criada. Confirme seu e-mail para entrar.');
          setMode('login');
        } else {
          setToken(res.token);
          onAuthed(res.user);
        }
      } else if (mode === 'forgot') {
        const res = await api.post('/api/auth/forgot-password', { email: form.email }, { auth: false });
        setNotice(res.message || 'Se este e-mail estiver cadastrado, você receberá instruções para redefinir a senha.');
        setMode('login');
      } else if (mode === 'reset') {
        if (form.password !== form.confirmPassword) {
          throw new Error('As senhas não coincidem.');
        }
        const res = await api.post(
          '/api/auth/reset-password',
          { token: initialToken, password: form.password, confirm_password: form.confirmPassword },
          { auth: false },
        );
        setNotice(res.message || 'Senha redefinida com sucesso. Faça login com a nova senha.');
        setMode('login');
      }
    } catch (err) {
      setError(err.message || 'Não foi possível concluir a operação.');
    } finally {
      setBusy(false);
    }
  }

  async function verifyEmail() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.post('/api/auth/verify-email', { token: initialToken }, { auth: false });
      setToken(res.token);
      onAuthed(res.user);
    } catch (err) {
      setError(err.message || 'Não foi possível confirmar o e-mail.');
    } finally {
      setBusy(false);
    }
  }

  async function resendVerification() {
    setError(null);
    setBusy(true);
    try {
      const res = await api.post('/api/auth/resend-verification', { email: form.email }, { auth: false });
      setNotice(res.message || 'Se o e-mail estiver pendente de confirmação, enviaremos um novo link.');
    } catch (err) {
      setError(err.message || 'Não foi possível reenviar o e-mail.');
    } finally {
      setBusy(false);
    }
  }

  // ---------------- Administrador ----------------
  function openAdmin() {
    setError(null);
    setNotice(null);
    setAdminStep('password');
    setAdminChallenge(null);
    setAdminCode('');
    setAdminForm({ password: '' });
    setMode('admin');
  }

  async function submitAdminPassword(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await adminApi.post('/api/admin/auth/password', { password: adminForm.password }, { auth: false, admin: true });
      setAdminChallenge(res);
      setAdminCode('');
      setResendIn(Number(res.resend_cooldown_seconds || 60));
      setAdminStep('2fa');
      setNotice(res.message || 'Enviamos um código de verificação para o e-mail administrativo.');
      setAdminForm({ password: '' });
    } catch (err) {
      setError(err.message || 'Credenciais administrativas inválidas.');
    } finally {
      setBusy(false);
    }
  }

  async function submitAdminCode(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await adminApi.post(
        '/api/admin/auth/2fa/verify',
        { challenge_token: adminChallenge?.challenge_token, code: adminCode },
        { admin: true },
      );
      setAdminToken(res.token);
      onAdminAuthed(res.admin);
    } catch (err) {
      setError(err.message || 'Código inválido.');
    } finally {
      setBusy(false);
    }
  }

  async function resendAdminCode() {
    setError(null);
    setBusy(true);
    try {
      const res = await adminApi.post(
        '/api/admin/auth/2fa/resend',
        { challenge_token: adminChallenge?.challenge_token },
        { admin: true },
      );
      setNotice(res.message || 'Novo código enviado.');
      setResendIn(Number(res.resend_cooldown_seconds || adminChallenge?.resend_cooldown_seconds || 60));
    } catch (err) {
      setError(err.message || 'Não foi possível reenviar o código.');
      if (err.code === 'challenge_invalid') setAdminStep('password');
    } finally {
      setBusy(false);
    }
  }

  const isAdmin = mode === 'admin';

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-ink-950 px-4 py-10">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[720px] -translate-x-1/2 rounded-full bg-violet-600/25 blur-[120px]" />
      <div className="pointer-events-none absolute bottom-[-180px] right-[-120px] h-[420px] w-[420px] rounded-full bg-azure-600/20 blur-[110px]" />

      <div className="relative w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>

        <div className="panel p-7">
          {/* ---------------- Tela inicial: duas opções bem visíveis ---------------- */}
          {mode === 'welcome' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Bem-vindo à VSCPAY</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">
                Gateway privado de pagamentos Pix com API própria.
              </p>
              <div className="mt-6 space-y-3">
                <button className="btn-primary w-full" onClick={() => switchMode('register')} disabled={!status?.registration_open}>
                  Criar conta
                </button>
                <button className="btn-secondary w-full" onClick={() => switchMode('login')}>
                  Entrar na conta
                </button>
              </div>
              {notice && (
                <div className="mt-4">
                  <Alert tone="success">{notice}</Alert>
                </div>
              )}
              {status && !status.registration_open && (
                <p className="mt-4 text-center text-[11px] text-slate-500">
                  O cadastro público está temporariamente fechado.
                </p>
              )}
            </>
          )}

          {/* ---------------- Entrar na conta ---------------- */}
          {mode === 'login' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Entrar na conta</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">Acesse seu dashboard da VSCPAY.</p>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              {notice && (
                <div className="mt-4">
                  <Alert tone="success">{notice}</Alert>
                </div>
              )}
              <form className="mt-5 space-y-4" onSubmit={submitUser}>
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
                    value={form.password}
                    onChange={(e) => update('password', e.target.value)}
                    placeholder="Sua senha"
                    autoComplete="current-password"
                  />
                </label>
                <button className="btn-primary w-full" type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  Entrar
                </button>
              </form>
              <div className="mt-4 flex items-center justify-between text-xs">
                <button className="font-medium text-violet-300 hover:underline" onClick={() => switchMode('forgot')}>
                  Esqueci minha senha
                </button>
                <button className="font-medium text-slate-400 hover:text-slate-200" onClick={() => switchMode('register')} disabled={!status?.registration_open}>
                  Criar conta
                </button>
              </div>
              {status?.email_configured === false && (
                <p className="mt-4 text-center text-[11px] text-slate-500">
                  Recuperação de senha e verificação de e-mail dependem do envio de e-mail configurado no servidor.
                </p>
              )}
            </>
          )}

          {/* ---------------- Criar conta ---------------- */}
          {mode === 'register' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Criar conta</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">
                Cadastre-se para acessar seu dashboard e sua API própria.
              </p>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              <form className="mt-5 space-y-4" onSubmit={submitUser}>
                <label className="block">
                  <span className="label">Nome completo</span>
                  <input
                    className="input"
                    required
                    minLength={2}
                    value={form.name}
                    onChange={(e) => update('name', e.target.value)}
                    placeholder="Seu nome completo"
                    autoComplete="name"
                  />
                </label>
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
                    autoComplete="new-password"
                  />
                </label>
                <label className="block">
                  <span className="label">Confirmar senha</span>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={8}
                    value={form.confirmPassword}
                    onChange={(e) => update('confirmPassword', e.target.value)}
                    placeholder="Repita a senha"
                    autoComplete="new-password"
                  />
                </label>
                <button className="btn-primary w-full" type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  Criar minha conta
                </button>
              </form>
              <p className="mt-4 text-center text-xs text-slate-400">
                Já tem conta?{' '}
                <button className="font-semibold text-violet-300 hover:underline" onClick={() => switchMode('login')}>
                  Entrar
                </button>
              </p>
            </>
          )}

          {/* ---------------- Esqueci minha senha ---------------- */}
          {mode === 'forgot' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Recuperar senha</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">
                Informe seu e-mail para receber as instruções de redefinição.
              </p>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              <form className="mt-5 space-y-4" onSubmit={submitUser}>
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
                <button className="btn-primary w-full" type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  Enviar instruções
                </button>
              </form>
              <p className="mt-4 text-center text-xs text-slate-400">
                <button className="font-semibold text-violet-300 hover:underline" onClick={() => switchMode('login')}>
                  Voltar para o login
                </button>
              </p>
            </>
          )}

          {/* ---------------- Redefinir senha ---------------- */}
          {mode === 'reset' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Definir nova senha</h1>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              <form className="mt-5 space-y-4" onSubmit={submitUser}>
                <label className="block">
                  <span className="label">Nova senha</span>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={8}
                    value={form.password}
                    onChange={(e) => update('password', e.target.value)}
                    placeholder="Mínimo de 8 caracteres"
                    autoComplete="new-password"
                  />
                </label>
                <label className="block">
                  <span className="label">Confirmar nova senha</span>
                  <input
                    className="input"
                    type="password"
                    required
                    minLength={8}
                    value={form.confirmPassword}
                    onChange={(e) => update('confirmPassword', e.target.value)}
                    placeholder="Repita a nova senha"
                    autoComplete="new-password"
                  />
                </label>
                <button className="btn-primary w-full" type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  Redefinir senha
                </button>
              </form>
            </>
          )}

          {/* ---------------- Confirmar e-mail ---------------- */}
          {mode === 'verify' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Confirmar e-mail</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">Confirme seu endereço para ativar a conta.</p>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              <button className="btn-primary mt-5 w-full" onClick={verifyEmail} disabled={busy}>
                {busy && <Spinner />}
                Confirmar meu e-mail
              </button>
              <button className="btn-secondary mt-3 w-full" onClick={() => switchMode('login')}>
                Ir para o login
              </button>
            </>
          )}

          {/* ---------------- Administrador — Etapa 1: senha ---------------- */}
          {isAdmin && adminStep === 'password' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Acesso administrativo</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">
                Área restrita ao Super Administrador. Após a senha, enviaremos um código 2FA por e-mail.
              </p>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              {status && status.admin_configured === false && (
                <div className="mt-4">
                  <Alert tone="warning">
                    O Super Admin ainda não foi configurado no servidor (variável de ambiente VSCPAY_ADMIN_PASSWORD).
                  </Alert>
                </div>
              )}
              <form className="mt-5 space-y-4" onSubmit={submitAdminPassword}>
                <label className="block">
                  <span className="label">Senha administrativa</span>
                  <input
                    className="input"
                    type="password"
                    required
                    value={adminForm.password}
                    onChange={(e) => setAdminForm({ password: e.target.value })}
                    placeholder="Senha do Super Administrador"
                    autoComplete="off"
                  />
                </label>
                <button className="btn-primary w-full" type="submit" disabled={busy}>
                  {busy && <Spinner />}
                  Continuar
                </button>
              </form>
              <p className="mt-4 text-center text-xs text-slate-400">
                <button className="font-semibold text-slate-400 hover:text-slate-200" onClick={() => switchMode('welcome')}>
                  Voltar
                </button>
              </p>
            </>
          )}

          {/* ---------------- Administrador — Etapa 2: código 2FA ---------------- */}
          {isAdmin && adminStep === '2fa' && (
            <>
              <h1 className="text-center text-xl font-bold text-white">Verificação em duas etapas</h1>
              <p className="mt-1.5 text-center text-sm text-slate-400">
                Enviamos um código de 6 dígitos para <span className="font-semibold text-slate-200">{adminChallenge?.sent_to || 'o e-mail administrativo'}</span>.
                Ele expira em {Math.max(1, Math.round((adminChallenge?.expires_in_seconds || 300) / 60))} minuto(s).
              </p>
              {error && (
                <div className="mt-4">
                  <Alert tone="error">{error}</Alert>
                </div>
              )}
              {notice && (
                <div className="mt-4">
                  <Alert tone="info">{notice}</Alert>
                </div>
              )}
              <form className="mt-5 space-y-4" onSubmit={submitAdminCode}>
                <label className="block">
                  <span className="label">Código de verificação</span>
                  <input
                    className="input text-center text-lg tracking-[0.5em]"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={adminCode}
                    onChange={(e) => setAdminCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    autoComplete="one-time-code"
                  />
                </label>
                <button className="btn-primary w-full" type="submit" disabled={busy || adminCode.length !== 6}>
                  {busy && <Spinner />}
                  Confirmar e acessar
                </button>
              </form>
              <div className="mt-4 flex items-center justify-between text-xs">
                <button
                  className="font-medium text-violet-300 hover:underline disabled:cursor-not-allowed disabled:text-slate-600"
                  onClick={resendAdminCode}
                  disabled={busy || resendIn > 0}
                >
                  {resendIn > 0 ? `Reenviar código em ${resendIn}s` : 'Reenviar código'}
                </button>
                <button className="font-medium text-slate-400 hover:text-slate-200" onClick={() => switchMode('welcome')}>
                  Cancelar
                </button>
              </div>
            </>
          )}
        </div>

        {/* Opção discreta "Administrador" na tela inicial de login */}
        {!isAdmin && (
          <p className="mt-6 text-center text-[11px] text-slate-500">
            <button className="text-slate-500 underline-offset-2 transition hover:text-slate-300 hover:underline" onClick={openAdmin}>
              Administrador
            </button>
          </p>
        )}
        <p className="mt-2 text-center text-[11px] text-slate-500">
          VSCPAY · Gateway privado · Pagamentos processados por provedor financeiro autorizado
        </p>
      </div>
    </div>
  );
}
