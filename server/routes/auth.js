import { withTransaction } from '../services/recycle-bin.js';
import express from 'express';
import { verifyPassword } from '../auth/passwords.js';
import { requireAuth } from '../auth/middleware.js';
import { createFailureLimiter } from '../services/failure-limiter.js';
import {
  createSession,
  PERSISTENT_SESSION_EXPIRES_AT,
  revokeSessionByToken,
  SESSION_COOKIE_NAME,
  SESSION_IDLE_MILLISECONDS
} from '../auth/sessions.js';

function parseUser(value) {
  if (value && typeof value === 'object') return value;
  return JSON.parse(value);
}

export function toSafeUser(user) {
  return {
    id: user.id,
    nickname: user.nickname,
    department: user.department,
    role: user.role,
    permission: user.permission,
    isDefaultAdmin: user.isDefaultAdmin === true,
    avatar: user.avatar || '',
    lastReadMap: user.lastReadMap,
    lastActive: user.lastActive,
    preferences: user.preferences
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLastReadMap(value) {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 500) return null;

  const normalized = {};
  for (const [channelId, timestamp] of entries) {
    if (
      channelId.length === 0 ||
      channelId.length > 200 ||
      typeof timestamp !== 'string' ||
      timestamp.length > 100 ||
      !Number.isFinite(Date.parse(timestamp)) ||
      ['__proto__','constructor','prototype'].includes(channelId)
    ) {
      return null;
    }
    normalized[channelId] = new Date(timestamp).toISOString();
  }
  return normalized;
}

export function createAuthRouter({
  pool,
  loginLimiter = createFailureLimiter()
}) {
  const router = express.Router();

  router.post('/login', async (req, res, next) => {
    try {
      const username = String(req.body?.username || '').trim().toLowerCase();
      const password = typeof req.body?.password === 'string'
        ? req.body.password
        : '';
      if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required' });
      }
      if (username.length > 100 || password.length > 1024) {
        return res.status(400).json({ error: 'Username or password is too long' });
      }

      const limiterKey = `${req.ip}:${username}`;
      if (loginLimiter.isBlocked(limiterKey)) {
        return res.status(429).json({ error: 'Too many login attempts' });
      }

      const [rows] = await pool.query(
        `SELECT id, json_data
        FROM users
        WHERE LOWER(JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.nickname'))) = ?
        LIMIT 1`,
        [username]
      );
      const user = rows.length > 0 ? parseUser(rows[0].json_data) : null;
      if (!user || !(await verifyPassword(password, user.password))) {
        loginLimiter.recordFailure(limiterKey);
        return res.status(401).json({ error: 'Invalid username or password' });
      }

      loginLimiter.clear(limiterKey);
      const persistent = req.body?.persistent === true;
      const session = await createSession(pool, user.id, {
        userAgent: req.get('user-agent') || '',
        ipAddress: req.ip,
        persistent
      });
      const cookieOptions = {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/'
      };
      if (persistent) {
        cookieOptions.expires = PERSISTENT_SESSION_EXPIRES_AT;
      } else {
        cookieOptions.maxAge = SESSION_IDLE_MILLISECONDS;
      }
      res.cookie(SESSION_COOKIE_NAME, session.token, cookieOptions);
      return res.json({ user: toSafeUser(user) });
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: toSafeUser(req.authUser) });
  });

  router.patch('/me', requireAuth, async (req, res, next) => {
    try {
      const updates = {};
      if ('preferences' in req.body) {
        if (!isRecord(req.body.preferences)) {
          return res.status(400).json({ error: 'Preferences must be an object' });
        }
        updates.preferences = req.body.preferences;
      }
      if ('lastReadMap' in req.body) {
        const lastReadMap = normalizeLastReadMap(req.body.lastReadMap);
        if (!lastReadMap) {
          return res.status(400).json({ error: 'Invalid chat read state' });
        }
        updates.lastReadMap = lastReadMap;
      }
      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ error: 'No supported profile fields' });
      }

      // 同一账号的多端回执按频道取较晚时间，防止旧设备覆盖新进度。
      const updatedUser = await withTransaction(pool, async connection => {
        const [rows] = await connection.query('SELECT json_data FROM users WHERE id = ? LIMIT 1 FOR UPDATE',[req.authUser.id]);
        if (!rows.length) return null;
        const current = parseUser(rows[0].json_data);
        for (const [id,time] of Object.entries(updates.lastReadMap || {})) {
          if (Date.parse(current.lastReadMap?.[id]) >= Date.parse(time)) delete updates.lastReadMap[id];
        }
        await connection.query(
          'UPDATE users SET json_data = JSON_MERGE_PATCH(json_data, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [JSON.stringify(updates), req.authUser.id]
        );
        const [saved] = await connection.query('SELECT json_data FROM users WHERE id = ? LIMIT 1',[req.authUser.id]);
        return parseUser(saved[0].json_data);
      });
      if (!updatedUser) return res.status(404).json({error:'User not found'});
      req.authUser = updatedUser;
      return res.json({ user: toSafeUser(updatedUser) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/heartbeat', requireAuth, async (req, res, next) => {
    try {
      const lastActive = new Date().toISOString();
      const updatedUser = {
        ...req.authUser,
        lastActive
      };
      const [result] = await pool.query(
        `UPDATE users
        SET json_data = JSON_SET(json_data, '$.lastActive', ?),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
        [lastActive, req.authUser.id]
      );
      if (result.affectedRows !== 1) {
        return res.status(404).json({ error: 'User not found' });
      }

      req.authUser = updatedUser;
      return res.json({ user: toSafeUser(updatedUser) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', requireAuth, async (req, res, next) => {
    try {
      await revokeSessionByToken(pool, req.sessionToken);
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/'
      });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
