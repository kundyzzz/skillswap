// US-13: the page opened from the reset email (#/reset-password?token=...).
import { useState } from 'react';
import * as api from '../api';
import { useAuth } from '../auth';
import { navigate, setNextAuthMode } from '../router';
import Page from '../components/Page';

export default function ResetPasswordPage({ token }) {
  const { login, logout } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [linkBroken, setLinkBroken] = useState(!token);
  const [busy, setBusy] = useState(false);

  const goToLogin = () => {
    setNextAuthMode('login');
    navigate('/auth');
  };

  const submit = async (e) => {
    e.preventDefault();
    setServerError('');
    const next = {};
    if (password.length < 8) next.password = 'Password must be at least 8 characters';
    if (confirm !== password) next.confirm = 'Passwords do not match';
    setErrors(next);
    if (Object.keys(next).length) return;

    setBusy(true);
    try {
      const { email } = await api.resetPassword(token, password);
      // Log straight in with the new password (and out of any other account first).
      logout();
      try {
        await login(email, password);
        navigate('/');
      } catch {
        goToLogin();
      }
    } catch (err) {
      if (err.code === 'INVALID_TOKEN') setLinkBroken(true);
      setServerError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page variant="auth">
      <section className="card auth-card reset-card">
        {linkBroken ? (
          <div>
            <h2>Link is not valid</h2>
            <div className="alert error" role="alert">
              <span>{serverError || 'This reset link is not valid.'} Links work for 1 hour and only once.</span>
            </div>
            <button type="button" className="btn primary block" onClick={goToLogin}>
              Back to log in
            </button>
            <p className="muted center-text" style={{ marginBottom: 0 }}>
              On the log in page press <strong>Forgot password?</strong> to get a new link.
            </p>
          </div>
        ) : (
          <form onSubmit={submit} noValidate>
            <h2>Choose a new password</h2>
            <p className="muted" style={{ marginTop: 0, marginBottom: 18 }}>
              After saving you will be logged in with the new password.
            </p>

            {serverError && (
              <div className="alert error" role="alert">
                {serverError}
              </div>
            )}

            <div className="field">
              <label htmlFor="rp-password">New password</label>
              <input
                id="rp-password"
                type="password"
                className={`input ${errors.password ? 'invalid' : ''}`}
                placeholder="At least 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                autoFocus
              />
              {errors.password && <div className="field-error">{errors.password}</div>}
            </div>

            <div className="field">
              <label htmlFor="rp-confirm">Repeat new password</label>
              <input
                id="rp-confirm"
                type="password"
                className={`input ${errors.confirm ? 'invalid' : ''}`}
                placeholder="Type it once more"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
              />
              {errors.confirm && <div className="field-error">{errors.confirm}</div>}
            </div>

            <button className="btn primary block" type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save new password'}
            </button>
          </form>
        )}
      </section>
    </Page>
  );
}
