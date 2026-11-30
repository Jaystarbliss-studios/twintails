import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { formatFirebaseAuthError, useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { ASSETS } from '../data/animeCatalog';
import { validateAuthCredentials } from '../utils/catalogLogic';
import { BrandLogo } from '../components/BrandLogo';
import { consumeSignInReturnPath } from '../components/SignInGateModal';

interface AuthPageProps {
  mode: 'login' | 'register' | 'reset';
  onNavigate: (path: string) => void;
}

export function AuthPage({ mode, onNavigate }: AuthPageProps) {
  const { loginWithEmail, registerWithEmail, loginWithGoogle, resetPassword } = useAuth();
  const { notify } = useLibrary();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const validationError = validateAuthCredentials({
      mode,
      email,
      password,
      displayName,
    });
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await loginWithEmail(email, password);
        notify('success', 'Welcome back to TwinTails.');
        onNavigate(consumeSignInReturnPath());
      } else if (mode === 'register') {
        await registerWithEmail(email, password, displayName);
        notify('success', 'Account created! Welcome to TwinTails.');
        onNavigate(consumeSignInReturnPath());
      } else {
        await resetPassword(email);
        setSuccessMsg(
          'Password reset email sent. Check your inbox and follow the link to choose a new password.'
        );
      }
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      setErrorMsg(formatted.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogle = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await loginWithGoogle();
      notify('success', 'Signed in with Google.');
      onNavigate(consumeSignInReturnPath());
    } catch (err) {
      setErrorMsg(formatFirebaseAuthError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  const heading =
    mode === 'login'
      ? 'Sign in to TwinTails'
      : mode === 'register'
      ? 'Create your TwinTails account'
      : 'Reset your password';

  const subtitle =
    mode === 'login'
      ? 'Sync your watchlist, playback progress, and reviews across every device.'
      : mode === 'register'
      ? 'Join to curate watchlists, rate series, and resume episodes seamlessly.'
      : 'Enter your registered email address and we will send a secure reset link.';

  return (
    <main className="min-h-screen bg-[#07070B] pt-24 pb-16 px-4 flex items-center justify-center relative overflow-hidden">
      {/* Subtle Background Cinema Frame */}
      <img
        src={ASSETS.heroShrine}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-[#07070B] via-[#07070B]/85 to-[#07070B]/70" />

      <div className="relative z-10 max-w-md w-full space-y-6">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2.5">
            <BrandLogo size={34} />
            <span className="font-display text-lg font-bold tracking-tight text-white">TwinTails</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">{heading}</h1>
          <p className="text-sm text-slate-400 leading-relaxed">{subtitle}</p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Username / Display Name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Akira Sato"
                className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
            />
          </div>

          {mode !== 'reset' && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="auth-password" className="text-xs font-medium text-slate-300">
                  Password
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => onNavigate('/reset-password')}
                    className="p-0 bg-transparent border-0 text-xs text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <input
                id="auth-password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-madder-500"
              />
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2.5 text-xs text-rose-300 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="flex items-start gap-2.5 text-xs text-madder-300 leading-relaxed"
            >
              <CheckCircle2 className="w-4 h-4 text-madder-400 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="p-0 bg-transparent border-0 disabled:opacity-60 text-sm font-semibold text-madder-400 hover:text-madder-300 inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {mode === 'login'
                ? 'Sign In'
                : mode === 'register'
                ? 'Create Account'
                : 'Send Reset Link'}
            </span>
          </button>
        </form>

        {mode !== 'reset' && (
          <div className="space-y-4">
            <div className="relative flex items-center justify-center">
              <span className="border-t border-white/10 w-full" />
              <span className="px-3 text-xs text-slate-500 shrink-0">or</span>
              <span className="border-t border-white/10 w-full" />
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogle}
              className="p-0 bg-transparent border-0 text-sm font-medium text-white hover:text-madder-300 transition-colors cursor-pointer"
            >
              Continue with Google
            </button>
          </div>
        )}

        <div className="pt-2 border-t border-white/[0.08] text-xs text-slate-400">
          {mode === 'login' && (
            <>
              New to TwinTails?{' '}
              <button
                type="button"
                onClick={() => onNavigate('/register')}
                className="p-0 bg-transparent border-0 text-madder-400 hover:text-madder-300 font-semibold cursor-pointer"
              >
                Create an account
              </button>
            </>
          )}
          {mode === 'register' && (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="p-0 bg-transparent border-0 text-madder-400 hover:text-madder-300 font-semibold cursor-pointer"
              >
                Sign in
              </button>
            </>
          )}
          {mode === 'reset' && (
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="p-0 bg-transparent border-0 text-madder-400 hover:text-madder-300 font-semibold cursor-pointer"
            >
              Back to Sign In
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
