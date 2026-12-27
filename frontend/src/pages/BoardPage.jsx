// US-08 post a help request, US-09 respond "I can help".
import { useEffect, useState } from 'react';
import * as api from '../api';
import { useAuth } from '../auth';
import { Link } from '../router';
import Page from '../components/Page';
import Avatar from '../components/Avatar';
import UndoStrip from '../components/UndoStrip';
import { useUndo } from '../useUndo';

const TITLE_LIMIT = 120;

function timeAgo(date) {
  const minutes = Math.floor((Date.now() - new Date(date).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export default function BoardPage() {
  const { user } = useAuth();
  const [categories, setCategories] = useState([]);
  const [requests, setRequests] = useState(null);
  const [error, setError] = useState('');

  const load = () => api.getRequests().then(setRequests);

  useEffect(() => {
    Promise.all([api.getCategories(), api.getRequests()])
      .then(([cats, reqs]) => {
        setCategories(cats);
        setRequests(reqs);
      })
      .catch((e) => setError(e.message));
  }, []);

  if (error) {
    return (
      <Page>
        <div className="alert error">{error}</div>
      </Page>
    );
  }
  if (!requests) return <div className="spinner">Loading requests…</div>;

  return <Board user={user} categories={categories} requests={requests} reload={load} />;
}

// Open requests are the board. A closed request leaves the board:
// its author finds it under "Your closed requests" (folded) and can reopen it there.
function Board({ user, categories, requests, reload }) {
  const undo = useUndo(5000);
  const [showClosed, setShowClosed] = useState(false);

  const openRequests = requests.filter((r) => r.status === 'open');
  const myClosed = requests.filter((r) => r.status === 'closed' && r.author.id === user.id);

  // Close = the card turns into "Request closed · Undo (5)"; sent to the server after 5 s.
  const closeRequest = (r) =>
    undo.start(r.id, 'Request closed.', async () => {
      try {
        await api.setRequestStatus(r.id, 'closed');
      } finally {
        await reload();
      }
    });

  return (
    <Page>
      <h1 className="page-title">Ask for help</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Post what you need help with. Anyone who knows the subject can answer “I can help”.
      </p>

      <div className="board-grid">
        <NewRequestForm categories={categories} onCreated={reload} />

        <section>
          <div className="results-bar" style={{ marginTop: 0 }}>
            <span className="small-caps" data-testid="request-count">
              {openRequests.length} open {openRequests.length === 1 ? 'request' : 'requests'}
            </span>
          </div>
          {openRequests.length === 0 && (
            <div className="empty">No open requests right now. Be the first to ask!</div>
          )}
          <div className="request-list">
            {openRequests.map((r) =>
              undo.items[r.id] ? (
                <UndoStrip
                  key={r.id}
                  label={undo.items[r.id].label}
                  seconds={undo.secondsLeft(r.id)}
                  onUndo={() => undo.undo(r.id)}
                />
              ) : (
                <RequestCard
                  key={r.id}
                  request={r}
                  isMine={r.author.id === user.id}
                  onChange={reload}
                  onClose={() => closeRequest(r)}
                />
              )
            )}
          </div>

          {myClosed.length > 0 && (
            <div className="closed-section" data-testid="closed-section">
              <button
                type="button"
                className="closed-toggle"
                aria-expanded={showClosed}
                onClick={() => setShowClosed((v) => !v)}
              >
                <span className={`closed-arrow ${showClosed ? 'open' : ''}`}>›</span>
                Your closed requests ({myClosed.length})
              </button>
              {showClosed && (
                <div className="closed-list">
                  {myClosed.map((r) => (
                    <ClosedRow key={r.id} request={r} onChange={reload} />
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}

// One line in "Your closed requests": title, category and Reopen.
function ClosedRow({ request: r, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reopen = async () => {
    setBusy(true);
    setError('');
    try {
      await api.setRequestStatus(r.id, 'open');
      await onChange();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="closed-row" data-testid="closed-row">
      <div className="closed-row-text">
        <div className="closed-row-title">{r.title}</div>
        <span className="muted">
          {r.category_name} · {r.responders.length === 0 ? 'no responders' : `${r.responders.length} could help`}
        </span>
        {error && <div className="field-error">{error}</div>}
      </div>
      <button className="btn small" disabled={busy} onClick={reopen}>
        {busy ? 'Reopening…' : 'Reopen'}
      </button>
    </div>
  );
}

function NewRequestForm({ categories, onCreated }) {
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setMessage('');
    const next = {};
    if (!title.trim()) next.title = 'Please describe what you need help with';
    else if (title.trim().length > TITLE_LIMIT) next.title = `Title must not exceed ${TITLE_LIMIT} characters`;
    if (!categoryId) next.category = 'Please choose a category';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    try {
      await api.createRequest(title.trim(), categoryId);
      setTitle('');
      setCategoryId('');
      setMessage('Your request is on the board.');
      await onCreated();
    } catch (err) {
      setErrors({ title: err.message });
    } finally {
      setBusy(false);
    }
  };

  const tooLong = title.trim().length > TITLE_LIMIT;

  return (
    <form className="card" onSubmit={submit} noValidate data-testid="new-request">
      <h3>New request</h3>
      <div className="field section-gap">
        <label htmlFor="rq-title">What do you need help with?</label>
        <textarea
          id="rq-title"
          className={`textarea ${errors.title ? 'invalid' : ''}`}
          placeholder="Need help with SQL joins"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ minHeight: 70 }}
        />
        <div className="muted" style={{ textAlign: 'right', color: tooLong ? 'var(--red)' : undefined }}>
          {title.trim().length}/{TITLE_LIMIT}
        </div>
        {errors.title && (
          <div className="field-error" role="alert">
            {errors.title}
          </div>
        )}
      </div>
      <div className="field">
        <label htmlFor="rq-category">Category</label>
        <select
          id="rq-category"
          className={`select ${errors.category ? 'invalid' : ''}`}
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">Choose a category</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {errors.category && <div className="field-error">{errors.category}</div>}
      </div>
      {message && (
        <div className="alert success" role="status">
          {message}
        </div>
      )}
      <button className="btn primary block" type="submit" disabled={busy}>
        {busy ? 'Posting…' : 'Post request'}
      </button>
    </form>
  );
}

function RequestCard({ request: r, isMine, onChange, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const act = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await onChange();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const closed = r.status === 'closed';

  return (
    <article className={`card request-card ${closed ? 'closed' : ''}`} data-testid="request-card">
      <div className="space-between" style={{ alignItems: 'flex-start' }}>
        <h3 className="request-title">{r.title}</h3>
        <span className={`match-badge ${closed ? 'closed' : 'mutual'}`}>{closed ? 'Closed' : 'Open'}</span>
      </div>
      <div className="request-meta">
        <span className="chip static">{r.category_name}</span>
        <span className="muted">
          by{' '}
          {isMine ? (
            <b>you</b>
          ) : (
            <Link to={`/users/${r.author.id}`} className="link-btn">
              {r.author.name}
            </Link>
          )}{' '}
          · {timeAgo(r.created_at)}
        </span>
      </div>

      {isMine ? (
        <div className="section-gap">
          <div className="small-caps" style={{ marginBottom: 6 }}>
            {r.responders.length === 0 ? 'No responders yet' : `${r.responders.length} can help`}
          </div>
          {r.responders.length > 0 && (
            <p className="muted" style={{ margin: '0 0 8px' }}>
              Open a profile to see their skills and contact details.
            </p>
          )}
          <div className="chips" data-testid="responders">
            {r.responders.map((p) => (
              <Link key={p.id} to={`/users/${p.id}`} className="chip">
                <Avatar name={p.name} size={20} /> {p.name}
              </Link>
            ))}
          </div>
          <button className="btn small section-gap" disabled={busy} onClick={onClose}>
            Close request
          </button>
        </div>
      ) : (
        <div className="space-between section-gap">
          <span className="muted">
            {r.responses_count} {r.responses_count === 1 ? 'student' : 'students'} can help
          </span>
          {r.responded_by_me ? (
            <div className="row-gap">
              <span className="match-badge oneway">✓ You offered help</span>
              {!closed && (
                <button
                  className="btn small"
                  disabled={busy}
                  onClick={() => act(() => api.cancelResponse(r.id))}
                  data-testid="cancel-response"
                >
                  {busy ? 'Cancelling…' : 'Cancel'}
                </button>
              )}
            </div>
          ) : (
            <button
              className="btn primary small"
              disabled={busy || closed}
              onClick={() => act(() => api.respondToRequest(r.id))}
            >
              {busy ? 'Sending…' : 'I can help'}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="alert error section-gap" role="alert" style={{ marginBottom: 0 }}>
          {error}
        </div>
      )}
    </article>
  );
}
