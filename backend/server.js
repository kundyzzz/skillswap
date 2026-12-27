
require('dotenv').config();

const express = require('express');
const cors = require('cors');

const pool = require('./db');
const app = express();
const PORT = process.env.PORT || 3000;
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

app.use(cors());
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    message: 'SkillSwap API is running'
  });
});


app.get('/api/categories', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name FROM categories ORDER BY name'
    );

    res.status(200).json(result.rows);
  } catch (error) {
    console.error('Failed to fetch categories:', error.message);

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch categories'
      }
    });
  }
});


app.get('/api/skills', async (req, res) => {
  try {
    const { category } = req.query;

    let result;

    if (category) {
      result = await pool.query(
        'SELECT id, name, category_id FROM skills WHERE category_id = $1 ORDER BY name',
        [category]
      );
    } else {
      result = await pool.query(
        'SELECT id, name, category_id FROM skills ORDER BY name'
      );
    }

    res.status(200).json(result.rows);
  } catch (error) {
    console.error('Failed to fetch skills:', error.message);

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch skills'
      }
    });
  }
});

app.get('/api/categories/:id/skills', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, category_id FROM skills WHERE category_id = $1 ORDER BY name',
      [req.params.id]
    );

    res.status(200).json(result.rows);
  } catch (error) {
    console.error('Failed to fetch category skills:', error.message);

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch category skills'
      }
    });
  }
});


app.post('/api/auth/register', async (req, res) => {
  const { name, email, password, university } = req.body || {};

  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof email !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof password !== 'string' ||
    password.length < 8 ||
    (university !== undefined && typeof university !== 'string')
  ) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Valid name, email and password (min 8 characters) are required'
      }
    });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const userResult = await client.query(
      `INSERT INTO users (name, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, name, email`,
      [name.trim(), normalizedEmail, passwordHash]
    );

    const user = userResult.rows[0];

    await client.query(
      `INSERT INTO profiles (user_id, university)
       VALUES ($1, $2)`,
      [user.id, university?.trim() || null]
    );

    await client.query('COMMIT');

    return res.status(201).json(user);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Registration error:', error.message);

    if (error.code === '23505') {
      return res.status(409).json({
        error: {
          code: 'EMAIL_EXISTS',
          message: 'Email is already registered'
        }
      });
    }

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Registration failed'
      }
    });
  } finally {
    client.release();
  }
});


app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (typeof email !== 'string' || typeof password !== 'string' ||
        !email.trim() || !password) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Email and password are required'
        }
      });
    }

    const result = await pool.query(
      'SELECT id, email, password_hash FROM users WHERE email = $1',
      [email.trim().toLowerCase()]
    );

    const user = result.rows[0];

    const validPassword = user
      ? await bcrypt.compare(password, user.password_hash)
      : false;

    if (!validPassword) {
      return res.status(401).json({
        error: {
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid email or password'
        }
      });
    }

    if (!process.env.JWT_SECRET) {
      throw new Error('JWT_SECRET is missing');
    }

    const token = jwt.sign(
      { userId: user.id },
      process.env.JWT_SECRET,
      { expiresIn: '1d' }
    );

    return res.status(200).json({
      token,
      user_id: user.id
    });
  } catch (error) {
    console.error('Login error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Login failed'
      }
    });
  }
});


app.get('/api/auth/me', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required'
      }
    });
  }

  const token = authHeader.slice(7);

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const result = await pool.query(
      'SELECT id, name, email FROM users WHERE id = $1',
      [decoded.userId]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'User not found'
        }
      });
    }

    return res.status(200).json(result.rows[0]);
  } catch (error) {
    if (error.name === 'JsonWebTokenError' ||
        error.name === 'TokenExpiredError' ||
        error.name === 'NotBeforeError') {
      return res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid or expired token'
        }
      });
    }

    console.error('Auth me error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch user'
      }
    });
  }
});


// ---------- US-13: forgot password (reset by email) ----------
// 1) POST /api/auth/forgot-password  { email }           -> sends a one-time link by email
// 2) POST /api/auth/reset-password   { token, password } -> sets the new password
// Only a SHA-256 hash of the token is stored, the link works once and expires in 1 hour.

const RESET_TTL_MINUTES = 60;
const RESET_MAX_PER_HOUR = 3; // stops someone from flooding a mailbox

function hashResetToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function sendResetEmail(to, name, link) {
  // Without email settings (e.g. on a laptop) the link is printed in the backend console.
  if (!process.env.BREVO_API_KEY || !process.env.MAIL_FROM) {
    console.log(`[password reset] Email is not configured. Reset link for ${to}: ${link}`);
    return;
  }

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      sender: { name: 'SkillSwap', email: process.env.MAIL_FROM },
      to: [{ email: to, name }],
      subject: 'Reset your SkillSwap password',
      textContent:
        `Hi ${name},\n\n` +
        `Someone asked to reset the password for your SkillSwap account.\n` +
        `Open this link to choose a new password (it works for ${RESET_TTL_MINUTES} minutes, one time only):\n\n` +
        `${link}\n\n` +
        `If it wasn't you, just ignore this email. Your password stays the same.\n\n` +
        `SkillSwap`,
      htmlContent:
        `<p>Hi ${escapeHtml(name)},</p>` +
        `<p>Someone asked to reset the password for your SkillSwap account.</p>` +
        `<p><a href="${link}" style="display:inline-block;padding:12px 20px;background:#ff7a2f;color:#fff;` +
        `border-radius:10px;text-decoration:none;font-weight:bold">Choose a new password</a></p>` +
        `<p>The link works for ${RESET_TTL_MINUTES} minutes, one time only.</p>` +
        `<p>If it wasn't you, just ignore this email. Your password stays the same.</p>` +
        `<p>SkillSwap</p>`
    })
  });

  if (!response.ok) {
    throw new Error(`Email service answered ${response.status}: ${await response.text()}`);
  }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

app.post('/api/auth/forgot-password', async (req, res) => {
  const { email } = req.body || {};

  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Please enter a valid email address' }
    });
  }

  // Same answer whether the email is registered or not, so nobody can check who has an account.
  const answer = {
    message: 'If an account with this email exists, we have sent a link to reset the password.'
  };

  try {
    const userResult = await pool.query(
      'SELECT id, name, email FROM users WHERE email = $1',
      [email.trim().toLowerCase()]
    );
    const user = userResult.rows[0];
    if (!user) return res.status(200).json(answer);

    const recent = await pool.query(
      `SELECT COUNT(*)::int AS count FROM password_resets
       WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
      [user.id]
    );
    if (recent.rows[0].count >= RESET_MAX_PER_HOUR) return res.status(200).json(answer);

    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO password_resets (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + ($3 || ' minutes')::interval)`,
      [user.id, hashResetToken(token), String(RESET_TTL_MINUTES)]
    );

    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
    const link = `${frontendUrl}/#/reset-password?token=${token}`;

    try {
      await sendResetEmail(user.email, user.name, link);
    } catch (mailError) {
      console.error('Password reset email error:', mailError.message);
    }

    return res.status(200).json(answer);
  } catch (error) {
    console.error('Forgot password error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Could not send the reset link. Please try again.' }
    });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  const { token, password } = req.body || {};

  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    return res.status(400).json({
      error: { code: 'INVALID_TOKEN', message: 'This reset link is not valid.' }
    });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Password must be at least 8 characters' }
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const found = await client.query(
      `SELECT pr.id, pr.user_id, u.email
       FROM password_resets pr
       JOIN users u ON u.id = pr.user_id
       WHERE pr.token_hash = $1 AND pr.used_at IS NULL AND pr.expires_at > NOW()
       FOR UPDATE OF pr`,
      [hashResetToken(token)]
    );
    const reset = found.rows[0];

    if (!reset) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: {
          code: 'INVALID_TOKEN',
          message: 'This reset link has expired or was already used. Please ask for a new one.'
        }
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, reset.user_id]);
    // This link and any other unused links of the same student stop working.
    await client.query(
      'UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL',
      [reset.user_id]
    );

    await client.query('COMMIT');
    return res.status(200).json({ email: reset.email, message: 'Password changed' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Reset password error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Could not change the password. Please try again.' }
    });
  } finally {
    client.release();
  }
});


// ---------- Sprint 2: contact sharing (US-10, US-11) ----------

function getUserIdFromToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  try {
    return jwt.verify(authHeader.slice(7), process.env.JWT_SECRET).userId;
  } catch (error) {
    return null;
  }
}

// ---------- US-12: contact requests ----------
// A contact is visible when the owner shares it publicly (show_contact) OR
// when a contact request between the two students was accepted (either direction).
// A mutual match does NOT open a hidden contact by itself: it only highlights the request.

// The request between two students, if any (accepted wins over pending/declined).
async function findContactRequest(a, b) {
  const result = await pool.query(
    `SELECT id, from_user, to_user, status, message, created_at, responded_at, attempts
     FROM contact_requests
     WHERE (from_user = $1 AND to_user = $2) OR (from_user = $2 AND to_user = $1)
     ORDER BY (status = 'accepted') DESC, created_at DESC
     LIMIT 1`,
    [a, b]
  );
  return result.rows[0] || null;
}

// true when a teaches something b wants to learn AND b teaches something a wants to learn.
async function isMutualMatch(a, b) {
  const result = await pool.query(
    `SELECT
       EXISTS (SELECT 1 FROM user_skills t JOIN user_skills l ON l.skill_id = t.skill_id
               WHERE t.user_id = $1 AND t.type = 'teach' AND l.user_id = $2 AND l.type = 'learn') AS a_to_b,
       EXISTS (SELECT 1 FROM user_skills t JOIN user_skills l ON l.skill_id = t.skill_id
               WHERE t.user_id = $2 AND t.type = 'teach' AND l.user_id = $1 AND l.type = 'learn') AS b_to_a`,
    [a, b]
  );
  return result.rows[0].a_to_b && result.rows[0].b_to_a;
}

// Pressing "I can help" on someone's request = agreeing that this author may contact you.
async function offeredHelpTo(helper, author) {
  const result = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM request_responses rr
       JOIN requests r ON r.id = rr.request_id
       WHERE rr.user_id = $1 AND r.user_id = $2
     ) AS helped`,
    [helper, author]
  );
  return result.rows[0].helped;
}

// After a decline the sender may ask once more, 3 days later (2 attempts in total).
const RETRY_AFTER_DAYS = 3;
const MAX_ATTEMPTS = 2;

function retryInfo(link) {
  if (!link || link.status !== 'declined') return { final: false, retry_at: null, can_retry: false };
  if (link.attempts >= MAX_ATTEMPTS) return { final: true, retry_at: null, can_retry: false };
  const retryAt = new Date(new Date(link.responded_at || link.created_at).getTime() + RETRY_AFTER_DAYS * 864e5);
  return { final: false, retry_at: retryAt.toISOString(), can_retry: Date.now() >= retryAt.getTime() };
}

// Own full profile, including contact fields and the sharing switch.
app.get('/api/users/me', async (req, res) => {
  const userId = getUserIdFromToken(req);

  if (!userId) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' }
    });
  }

  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email,
              p.university, p.faculty, p.year, p.bio,
              p.whatsapp, p.telegram,
              COALESCE(p.show_contact, false) AS show_contact
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'User not found' }
      });
    }

    return res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error('Get own profile error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch profile' }
    });
  }
});

// Another student's WhatsApp/Telegram, only if they turned "Show my contact" on.
app.get('/api/users/:id/contact', async (req, res) => {
  const userId = getUserIdFromToken(req);

  if (!userId) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' }
    });
  }

  try {
    const result = await pool.query(
      `SELECT u.id, p.telegram, p.whatsapp, COALESCE(p.show_contact, false) AS show_contact
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'USER_NOT_FOUND', message: 'User not found' }
      });
    }

    const contact = result.rows[0];
    const telegram = contact.telegram || null;
    const whatsapp = contact.whatsapp || null;

    if (!telegram && !whatsapp) {
      return res.status(403).json({
        error: { code: 'CONTACT_HIDDEN', message: 'This student has not added contact details yet' }
      });
    }

    if (!contact.show_contact) {
      const link = await findContactRequest(userId, contact.id);
      const accepted = link && link.status === 'accepted';
      if (!accepted && !(await offeredHelpTo(contact.id, userId))) {
        return res.status(403).json({
          error: { code: 'CONTACT_HIDDEN', message: 'This student shares contact details only after accepting a request' }
        });
      }
    }

    return res.status(200).json({ user_id: contact.id, telegram, whatsapp });
  } catch (error) {
    if (error.code === '22P02') {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid user ID' }
      });
    }

    console.error('Get contact error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch contact' }
    });
  }
});

app.get('/api/users/:id', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
        u.id,
        u.name,
        p.university,
        p.faculty,
        p.year,
        p.bio,
        COALESCE(NULLIF(p.telegram, '') IS NOT NULL OR NULLIF(p.whatsapp, '') IS NOT NULL, false) AS has_contact,
        COALESCE(
          p.show_contact AND (NULLIF(p.telegram, '') IS NOT NULL OR NULLIF(p.whatsapp, '') IS NOT NULL),
          false
        ) AS contact_public
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User not found'
        }
      });
    }

    const skillsResult = await pool.query(
      `SELECT
        us.id,
        us.skill_id,
        s.name,
        s.category_id,
        us.type,
        us.level
       FROM user_skills us
       JOIN skills s ON s.id = us.skill_id
       WHERE us.user_id = $1
       ORDER BY s.name`,
      [req.params.id]
    );

    // What the person looking at this profile may do with the contact (US-10, US-11, US-12).
    const profile = result.rows[0];
    const viewerId = getUserIdFromToken(req);
    let contactRequest = null;
    let mutual = false;
    let offeredHelp = false;

    if (viewerId && viewerId !== profile.id) {
      const link = await findContactRequest(viewerId, profile.id);
      if (link) {
        const direction = link.from_user === viewerId ? 'outgoing' : 'incoming';
        contactRequest = {
          id: link.id,
          status: link.status,
          direction,
          message: link.message,
          attempts: link.attempts,
          // only the sender of a declined request gets retry details
          ...(direction === 'outgoing' ? retryInfo(link) : {})
        };
      }
      mutual = await isMutualMatch(viewerId, profile.id);
      offeredHelp = await offeredHelpTo(profile.id, viewerId);
    }

    return res.status(200).json({
      ...profile,
      // contact_available = the viewer can open the contact right now
      contact_available:
        profile.contact_public ||
        (profile.has_contact && (contactRequest?.status === 'accepted' || offeredHelp)),
      // they pressed "I can help" on one of the viewer's requests
      offered_help: offeredHelp,
      contact_request: contactRequest,
      mutual_match: mutual,
      skills: skillsResult.rows
    });
  } catch (error) {
    if (error.code === '22P02') {
      return res.status(404).json({
        error: { code: 'USER_NOT_FOUND', message: 'User not found' }
      });
    }

    console.error('Get profile error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch profile'
      }
    });
  }
});


app.put('/api/users/me', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required'
      }
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(
      authHeader.slice(7),
      process.env.JWT_SECRET
    );
  } catch (error) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired token'
      }
    });
  }

  const { name, university, faculty, year, bio, whatsapp, telegram, show_contact } = req.body || {};

  if (
    (name !== undefined && (typeof name !== 'string' || !name.trim())) ||
    [university, faculty, bio, whatsapp, telegram].some(
      value => value !== undefined && value !== null && typeof value !== 'string'
    ) ||
    (year !== undefined && year !== null &&
      (!Number.isInteger(year) || year < 1 || year > 7)) ||
    (show_contact !== undefined && typeof show_contact !== 'boolean')
  ) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid profile data'
      }
    });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    if (name !== undefined) {
      const updated = await client.query(
        'UPDATE users SET name = $1 WHERE id = $2 RETURNING id',
        [name.trim(), decoded.userId]
      );

      if (updated.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(401).json({
          error: { code: 'UNAUTHORIZED', message: 'User not found' }
        });
      }
    }

    await client.query(
      `INSERT INTO profiles (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [decoded.userId]
    );

    await client.query(
      `UPDATE profiles
       SET university = COALESCE($1, university),
           faculty = COALESCE($2, faculty),
           year = COALESCE($3, year),
           bio = COALESCE($4, bio),
           whatsapp = COALESCE($5, whatsapp),
           telegram = COALESCE($6, telegram)
       WHERE user_id = $7`,
      [university, faculty, year, bio, whatsapp, telegram, decoded.userId]
    );

    // US-11: contact can be shown only if a Telegram or WhatsApp is saved
    if (show_contact !== undefined) {
      if (show_contact === true) {
        const saved = await client.query(
          'SELECT telegram, whatsapp FROM profiles WHERE user_id = $1',
          [decoded.userId]
        );
        const { telegram: savedTelegram, whatsapp: savedWhatsapp } = saved.rows[0] || {};

        if (!savedTelegram?.trim() && !savedWhatsapp?.trim()) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: {
              code: 'CONTACT_REQUIRED',
              message: 'Add a Telegram username or WhatsApp number first'
            }
          });
        }
      }

      await client.query(
        'UPDATE profiles SET show_contact = $1 WHERE user_id = $2',
        [show_contact, decoded.userId]
      );
    }

    const result = await client.query(
      `SELECT u.id, u.name, u.email,
              p.university, p.faculty, p.year, p.bio,
              p.whatsapp, p.telegram, p.show_contact
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [decoded.userId]
    );

    await client.query('COMMIT');
    return res.status(200).json(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Update profile error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to update profile'
      }
    });
  } finally {
    client.release();
  }
});


app.get('/api/users/me/skills', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required'
      }
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(
      authHeader.slice(7),
      process.env.JWT_SECRET
    );
  } catch (error) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired token'
      }
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         us.id,
         us.skill_id,
         s.name,
         s.category_id,
         us.type,
         us.level
       FROM user_skills us
       JOIN skills s ON s.id = us.skill_id
       WHERE us.user_id = $1
       ORDER BY s.name`,
      [decoded.userId]
    );

    return res.status(200).json(result.rows);
  } catch (error) {
    console.error('Get user skills error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch user skills'
      }
    });
  }
});


app.post('/api/users/me/skills', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required'
      }
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(
      authHeader.slice(7),
      process.env.JWT_SECRET
    );
  } catch (error) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired token'
      }
    });
  }

  const { skill_id, type, level } = req.body || {};

  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (
    typeof skill_id !== 'string' ||
    !uuidRegex.test(skill_id) ||
    !['teach', 'learn'].includes(type) ||
    !['beginner', 'intermediate', 'advanced'].includes(level)
  ) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid skill_id, type or level'
      }
    });
  }

  try {
    const result = await pool.query(
      `INSERT INTO user_skills (user_id, skill_id, type, level)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, skill_id, type, level`,
      [decoded.userId, skill_id, type, level]
    );

    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error: {
          code: 'SKILL_EXISTS',
          message: 'Skill already added'
        }
      });
    }

    if (error.code === '23503') {
      return res.status(404).json({
        error: {
          code: 'SKILL_NOT_FOUND',
          message: 'Skill not found'
        }
      });
    }

    console.error('Add user skill error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to add user skill'
      }
    });
  }
});


app.put('/api/users/me/skills/:id', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required'
      }
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(
      authHeader.slice(7),
      process.env.JWT_SECRET
    );
  } catch (error) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired token'
      }
    });
  }

  const { type, level } = req.body || {};

  if (
    (type === undefined && level === undefined) ||
    (type !== undefined && !['teach', 'learn'].includes(type)) ||
    (level !== undefined &&
      !['beginner', 'intermediate', 'advanced'].includes(level))
  ) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid type or level'
      }
    });
  }

  try {
    const result = await pool.query(
      `UPDATE user_skills
       SET type = COALESCE($1, type),
           level = COALESCE($2, level)
       WHERE id = $3 AND user_id = $4
       RETURNING id, user_id, skill_id, type, level`,
      [type ?? null, level ?? null, req.params.id, decoded.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: {
          code: 'SKILL_NOT_FOUND',
          message: 'User skill not found'
        }
      });
    }

    return res.status(200).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error: {
          code: 'SKILL_EXISTS',
          message: 'This skill already exists'
        }
      });
    }

    if (error.code === '22P02') {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid skill ID'
        }
      });
    }

    console.error('Update skill error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to update skill'
      }
    });
  }
});


app.delete('/api/users/me/skills/:id', async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required'
      }
    });
  }

  let decoded;

  try {
    decoded = jwt.verify(
      authHeader.slice(7),
      process.env.JWT_SECRET
    );
  } catch (error) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired token'
      }
    });
  }

  try {
    const result = await pool.query(
      `DELETE FROM user_skills
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.id, decoded.userId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({
        error: {
          code: 'SKILL_NOT_FOUND',
          message: 'User skill not found'
        }
      });
    }

    return res.status(204).send();
  } catch (error) {
    if (error.code === '22P02') {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid skill ID'
        }
      });
    }

    console.error('Delete skill error:', error.message);

    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to delete skill'
      }
    });
  }
});

// ---------- Sprint 2: matching, search, request board (US-06 – US-09) ----------

// Sends 401 and returns null when there is no valid token.
function requireUser(req, res) {
  const userId = getUserIdFromToken(req);

  if (!userId) {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' }
    });
    return null;
  }

  return userId;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Public card info for a list of users.
async function loadUserCards(userIds) {
  if (userIds.length === 0) return new Map();

  const result = await pool.query(
    `SELECT u.id, u.name, p.university, p.faculty, p.year, p.bio,
            COALESCE(
              p.show_contact AND (NULLIF(p.telegram, '') IS NOT NULL OR NULLIF(p.whatsapp, '') IS NOT NULL),
              false
            ) AS contact_available
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = ANY($1::uuid[])`,
    [userIds]
  );

  return new Map(result.rows.map(row => [row.id, row]));
}

// US-06: students whose skills complement mine.
// mutual        = they teach something I want to learn AND want something I teach
// can_teach_you = they teach something I want to learn (one-way)
app.get('/api/matches', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  try {
    const mine = await pool.query(
      'SELECT skill_id, type FROM user_skills WHERE user_id = $1',
      [userId]
    );

    const myTeach = mine.rows.filter(r => r.type === 'teach').map(r => r.skill_id);
    const myLearn = mine.rows.filter(r => r.type === 'learn').map(r => r.skill_id);

    if (myLearn.length === 0) {
      return res.status(200).json([]);
    }

    const others = await pool.query(
      `SELECT us.user_id, us.type, s.name
       FROM user_skills us
       JOIN skills s ON s.id = us.skill_id
       WHERE us.user_id <> $1
         AND (
           (us.type = 'teach' AND us.skill_id = ANY($2::uuid[])) OR
           (us.type = 'learn' AND us.skill_id = ANY($3::uuid[]))
         )`,
      [userId, myLearn, myTeach]
    );

    const byUser = new Map();
    for (const row of others.rows) {
      if (!byUser.has(row.user_id)) {
        byUser.set(row.user_id, { can_teach_you: [], wants_from_you: [] });
      }
      const entry = byUser.get(row.user_id);
      if (row.type === 'teach') entry.can_teach_you.push(row.name);
      else entry.wants_from_you.push(row.name);
    }

    // Only students who can teach me something are matches.
    const candidates = [...byUser.entries()].filter(([, e]) => e.can_teach_you.length > 0);
    const cards = await loadUserCards(candidates.map(([id]) => id));

    const matches = candidates
      .map(([id, e]) => ({
        ...cards.get(id),
        match_type: e.wants_from_you.length > 0 ? 'mutual' : 'can_teach_you',
        can_teach_you: e.can_teach_you.sort(),
        wants_from_you: e.wants_from_you.sort()
      }))
      .sort((a, b) =>
        (a.match_type === 'mutual' ? 0 : 1) - (b.match_type === 'mutual' ? 0 : 1) ||
        b.can_teach_you.length - a.can_teach_you.length ||
        a.name.localeCompare(b.name)
      )
      .slice(0, 20);

    return res.status(200).json(matches);
  } catch (error) {
    console.error('Matches error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch matches' }
    });
  }
});

// US-07: students who TEACH a subject. ?subject=physics&category=<category_id>
app.get('/api/search', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const subject = typeof req.query.subject === 'string' ? req.query.subject.trim() : '';
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';

  if (category && !UUID_REGEX.test(category)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid category' }
    });
  }

  try {
    const result = await pool.query(
      `SELECT us.user_id, s.name, s.category_id
       FROM user_skills us
       JOIN skills s ON s.id = us.skill_id
       WHERE us.type = 'teach'
         AND us.user_id <> $1
         AND ($2 = '' OR s.name ILIKE '%' || $2 || '%')
         AND ($3 = '' OR s.category_id::text = $3)
       ORDER BY s.name`,
      [userId, subject, category]
    );

    const byUser = new Map();
    for (const row of result.rows) {
      if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
      byUser.get(row.user_id).push(row.name);
    }

    // Search by student name too ("Yasmin"): a name match shows the student
    // with everything they teach, even if they teach nothing yet.
    if (subject) {
      const byName = await pool.query(
        `SELECT u.id AS user_id, s.name
         FROM users u
         LEFT JOIN user_skills us ON us.user_id = u.id AND us.type = 'teach'
         LEFT JOIN skills s ON s.id = us.skill_id
         WHERE u.id <> $1
           AND u.name ILIKE '%' || $2 || '%'
           AND ($3 = '' OR s.category_id::text = $3)
         ORDER BY s.name`,
        [userId, subject, category]
      );
      for (const row of byName.rows) {
        if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
        const list = byUser.get(row.user_id);
        if (row.name && !list.includes(row.name)) list.push(row.name);
      }
    }

    const cards = await loadUserCards([...byUser.keys()]);
    const students = [...byUser.entries()]
      .map(([id, teaches]) => ({ ...cards.get(id), teaches: teaches.sort() }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 50);

    return res.status(200).json(students);
  } catch (error) {
    console.error('Search error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Search failed' }
    });
  }
});

// US-08: public request board, newest first.
app.get('/api/requests', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  try {
    const result = await pool.query(
      `SELECT r.id, r.title, r.category_id, c.name AS category_name, r.status, r.created_at,
              u.id AS author_id, u.name AS author_name,
              COUNT(rr.id)::int AS responses_count,
              COALESCE(BOOL_OR(rr.user_id = $1), false) AS responded_by_me
       FROM requests r
       JOIN users u ON u.id = r.user_id
       JOIN categories c ON c.id = r.category_id
       LEFT JOIN request_responses rr ON rr.request_id = r.id
       GROUP BY r.id, c.name, u.id
       ORDER BY r.created_at DESC
       LIMIT 100`,
      [userId]
    );

    // Authors see who responded to their own requests (US-09).
    const ownIds = result.rows.filter(r => r.author_id === userId).map(r => r.id);
    const responders = new Map();

    if (ownIds.length > 0) {
      const resp = await pool.query(
        `SELECT rr.request_id, u.id, u.name
         FROM request_responses rr
         JOIN users u ON u.id = rr.user_id
         WHERE rr.request_id = ANY($1::uuid[])
         ORDER BY rr.created_at`,
        [ownIds]
      );
      for (const row of resp.rows) {
        if (!responders.has(row.request_id)) responders.set(row.request_id, []);
        responders.get(row.request_id).push({ id: row.id, name: row.name });
      }
    }

    return res.status(200).json(
      result.rows.map(r => ({
        id: r.id,
        title: r.title,
        category_id: r.category_id,
        category_name: r.category_name,
        status: r.status,
        created_at: r.created_at,
        author: { id: r.author_id, name: r.author_name },
        responses_count: r.responses_count,
        responded_by_me: r.responded_by_me,
        ...(r.author_id === userId ? { responders: responders.get(r.id) || [] } : {})
      }))
    );
  } catch (error) {
    console.error('Get requests error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch requests' }
    });
  }
});

app.post('/api/requests', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const { title, category_id } = req.body || {};
  const cleanTitle = typeof title === 'string' ? title.trim() : '';

  if (!cleanTitle) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Please describe what you need help with' }
    });
  }
  if (cleanTitle.length > 120) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Title must not exceed 120 characters' }
    });
  }
  if (typeof category_id !== 'string' || !UUID_REGEX.test(category_id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Please choose a category' }
    });
  }

  try {
    const result = await pool.query(
      `INSERT INTO requests (user_id, title, category_id)
       VALUES ($1, $2, $3)
       RETURNING id, title, category_id, status, created_at`,
      [userId, cleanTitle, category_id]
    );

    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23503') {
      return res.status(404).json({
        error: { code: 'CATEGORY_NOT_FOUND', message: 'Category not found' }
      });
    }

    console.error('Create request error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to create request' }
    });
  }
});

// US-09: "I can help"
app.post('/api/requests/:id/responses', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  if (!UUID_REGEX.test(req.params.id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request ID' }
    });
  }

  try {
    const found = await pool.query(
      'SELECT user_id, status FROM requests WHERE id = $1',
      [req.params.id]
    );

    if (found.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'REQUEST_NOT_FOUND', message: 'Request not found' }
      });
    }
    if (found.rows[0].user_id === userId) {
      return res.status(400).json({
        error: { code: 'OWN_REQUEST', message: 'You cannot respond to your own request' }
      });
    }
    if (found.rows[0].status !== 'open') {
      return res.status(400).json({
        error: { code: 'REQUEST_CLOSED', message: 'This request is closed' }
      });
    }

    const result = await pool.query(
      `INSERT INTO request_responses (request_id, user_id)
       VALUES ($1, $2)
       RETURNING id, request_id, user_id, created_at`,
      [req.params.id, userId]
    );

    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error: { code: 'ALREADY_RESPONDED', message: 'You already responded to this request' }
      });
    }

    console.error('Respond to request error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to respond' }
    });
  }
});

// Withdraw my "I can help" (only my own response; the request must still be open).
app.delete('/api/requests/:id/responses', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  if (!UUID_REGEX.test(req.params.id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request ID' }
    });
  }

  try {
    const found = await pool.query('SELECT status FROM requests WHERE id = $1', [req.params.id]);

    if (found.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'REQUEST_NOT_FOUND', message: 'Request not found' }
      });
    }
    if (found.rows[0].status !== 'open') {
      return res.status(400).json({
        error: { code: 'REQUEST_CLOSED', message: 'This request is closed' }
      });
    }

    const result = await pool.query(
      'DELETE FROM request_responses WHERE request_id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'RESPONSE_NOT_FOUND', message: 'You have not responded to this request' }
      });
    }

    return res.status(204).send();
  } catch (error) {
    console.error('Cancel response error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to cancel response' }
    });
  }
});

// Author closes or reopens a request.
app.patch('/api/requests/:id', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const { status } = req.body || {};

  if (!['open', 'closed'].includes(status) || !UUID_REGEX.test(req.params.id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid status or request ID' }
    });
  }

  try {
    const result = await pool.query(
      `UPDATE requests SET status = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, status`,
      [status, req.params.id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'REQUEST_NOT_FOUND', message: 'Request not found' }
      });
    }

    return res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error('Update request error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to update request' }
    });
  }
});

// ---------- US-12: contact request endpoints ----------

// Everything about my contact requests, for Home, Profile and the header badges:
// incoming = waiting for my answer, outgoing = sent by me (any status),
// contacts = accepted in either direction, unseen = answers to my requests I have not opened yet.
app.get('/api/contact-requests', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  try {
    const result = await pool.query(
      `SELECT cr.id, cr.from_user, cr.to_user, cr.status, cr.message, cr.created_at,
              cr.responded_at, cr.seen_by_sender
       FROM contact_requests cr
       WHERE cr.from_user = $1 OR cr.to_user = $1
       ORDER BY COALESCE(cr.responded_at, cr.created_at) DESC
       LIMIT 200`,
      [userId]
    );

    const otherIds = result.rows.map(r => (r.from_user === userId ? r.to_user : r.from_user));
    const cards = await loadUserCards([...new Set(otherIds)]);
    const card = id => cards.get(id) || { id, name: 'Student' };

    const incoming = [];
    const outgoing = [];
    const contacts = [];
    let unseen = 0;

    for (const row of result.rows) {
      const mine = row.from_user === userId;
      const other = mine ? row.to_user : row.from_user;

      if (row.status === 'accepted') {
        contacts.push({ request_id: row.id, since: row.responded_at, user: card(other) });
      }

      if (mine) {
        const isNew = row.status !== 'pending' && !row.seen_by_sender;
        if (isNew) unseen += 1;
        outgoing.push({
          id: row.id,
          status: row.status,
          message: row.message,
          created_at: row.created_at,
          responded_at: row.responded_at,
          is_new: isNew,
          to: card(other)
        });
      } else if (row.status === 'pending') {
        incoming.push({
          id: row.id,
          status: row.status,
          message: row.message,
          created_at: row.created_at,
          from: card(other),
          mutual_match: await isMutualMatch(userId, other)
        });
      }
    }

    return res.status(200).json({ incoming, outgoing, contacts, unseen });
  } catch (error) {
    console.error('Get contact requests error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch contact requests' }
    });
  }
});

// The sender has seen the answers to their requests (clears the badge on Profile).
app.post('/api/contact-requests/seen', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  try {
    await pool.query(
      `UPDATE contact_requests SET seen_by_sender = true
       WHERE from_user = $1 AND status <> 'pending' AND seen_by_sender = false`,
      [userId]
    );
    return res.status(204).send();
  } catch (error) {
    console.error('Mark contact requests seen error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to update requests' }
    });
  }
});

// Ask a student with a hidden contact to share it.
app.post('/api/contact-requests', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const { to_user_id, message } = req.body || {};
  const cleanMessage = typeof message === 'string' ? message.trim() : '';

  if (typeof to_user_id !== 'string' || !UUID_REGEX.test(to_user_id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid student ID' }
    });
  }
  if (to_user_id === userId) {
    return res.status(400).json({
      error: { code: 'OWN_PROFILE', message: 'You cannot request your own contact' }
    });
  }
  if (cleanMessage.length > 200) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Message must not exceed 200 characters' }
    });
  }

  try {
    const target = await pool.query(
      `SELECT u.id,
              COALESCE(NULLIF(p.telegram, '') IS NOT NULL OR NULLIF(p.whatsapp, '') IS NOT NULL, false) AS has_contact,
              COALESCE(p.show_contact, false) AS show_contact
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [to_user_id]
    );

    if (target.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'USER_NOT_FOUND', message: 'Student not found' }
      });
    }
    if (!target.rows[0].has_contact) {
      return res.status(400).json({
        error: { code: 'NO_CONTACT', message: 'This student has not added contact details yet' }
      });
    }
    if (target.rows[0].show_contact) {
      return res.status(400).json({
        error: { code: 'CONTACT_PUBLIC', message: 'This contact is already visible' }
      });
    }

    const existing = await findContactRequest(userId, to_user_id);

    // My earlier request was declined: one more try is allowed after 3 days.
    if (existing && existing.status === 'declined' && existing.from_user === userId) {
      const retry = retryInfo(existing);
      if (retry.final) {
        return res.status(409).json({
          error: { code: 'DECLINED_FINAL', message: 'This student declined twice. You cannot send another request' }
        });
      }
      if (!retry.can_retry) {
        return res.status(409).json({
          error: {
            code: 'DECLINED_WAIT',
            message: `You can ask again after ${retry.retry_at.slice(0, 10)}`,
            retry_at: retry.retry_at
          }
        });
      }
      const again = await pool.query(
        `UPDATE contact_requests
         SET status = 'pending', attempts = attempts + 1, message = $2,
             created_at = NOW(), responded_at = NULL, seen_by_sender = false
         WHERE id = $1
         RETURNING id, status, message, created_at, attempts`,
        [existing.id, cleanMessage || null]
      );
      return res.status(201).json(again.rows[0]);
    }

    // I declined THEIR request earlier and now ask them myself: allowed (a new request).
    if (existing && !(existing.status === 'declined' && existing.from_user !== userId)) {
      const codes = {
        accepted: ['ALREADY_ACCEPTED', 'You can already see this contact'],
        pending:
          existing.from_user === userId
            ? ['ALREADY_REQUESTED', 'You already sent a request']
            : ['INCOMING_PENDING', 'This student already asked for your contact. Accept it on your Home page']
      };
      const [code, text] = codes[existing.status];
      return res.status(409).json({ error: { code, message: text } });
    }

    const result = await pool.query(
      `INSERT INTO contact_requests (from_user, to_user, message)
       VALUES ($1, $2, $3)
       RETURNING id, status, message, created_at`,
      [userId, to_user_id, cleanMessage || null]
    );

    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error: { code: 'ALREADY_REQUESTED', message: 'You already sent a request' }
      });
    }
    console.error('Create contact request error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to send request' }
    });
  }
});

// The receiver accepts or declines a pending request.
app.patch('/api/contact-requests/:id', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  const { status } = req.body || {};

  if (!['accepted', 'declined'].includes(status) || !UUID_REGEX.test(req.params.id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid status or request ID' }
    });
  }

  try {
    const result = await pool.query(
      `UPDATE contact_requests SET status = $1, responded_at = NOW(), seen_by_sender = false
       WHERE id = $2 AND to_user = $3 AND status = 'pending'
       RETURNING id, status`,
      [status, req.params.id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'REQUEST_NOT_FOUND', message: 'Request not found or already answered' }
      });
    }

    return res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error('Answer contact request error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to answer request' }
    });
  }
});

// The sender cancels a request that is still pending,
// or either student removes an accepted contact (they can request again later).
app.delete('/api/contact-requests/:id', async (req, res) => {
  const userId = requireUser(req, res);
  if (!userId) return;

  if (!UUID_REGEX.test(req.params.id)) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request ID' }
    });
  }

  try {
    const result = await pool.query(
      `DELETE FROM contact_requests
       WHERE id = $1
         AND ((from_user = $2 AND status = 'pending')
           OR (status = 'accepted' AND (from_user = $2 OR to_user = $2)))
       RETURNING id`,
      [req.params.id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: { code: 'REQUEST_NOT_FOUND', message: 'Request not found' }
      });
    }

    return res.status(204).send();
  } catch (error) {
    console.error('Cancel contact request error:', error.message);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to cancel request' }
    });
  }
});

app.listen(PORT, () => {
  console.log(`SkillSwap backend running on http://localhost:${PORT}`);
});
