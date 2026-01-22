import { Router } from 'express';
import bcrypt from 'bcrypt';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { generateToken, generateRefreshToken } from '../middleware/auth';
import { badRequest, conflict } from '../middleware/error-handler';
import {
  AuthLoginRequest,
  AuthSignupRequest,
  AuthLoginResponse,
  AuthSignupResponse,
  AuthSessionResponse
} from '@fantasy-nhl/shared';

export const authRouter = Router();

// POST /v1/auth/signup
authRouter.post('/signup', async (req, res, next) => {
  try {
    const { email, password, display_name } = req.body as AuthSignupRequest;

    if (!email || !password || !display_name) {
      throw badRequest('Missing required fields');
    }

    // Check if user exists
    const existingUser = await query(
      'SELECT user_id FROM users WHERE email = $1',
      [email]
    );

    if (existingUser.rows.length > 0) {
      throw conflict('Email already registered');
    }

    // Hash password
    const password_hash = await bcrypt.hash(password, 10);

    // Create user
    const userId = `user_${nanoid()}`;
    await query(
      `INSERT INTO users (user_id, email, password_hash, display_name)
       VALUES ($1, $2, $3, $4)`,
      [userId, email, password_hash, display_name]
    );

    // Generate tokens
    const access_token = generateToken(userId);
    const refresh_token = generateRefreshToken(userId);
    const expires_at_utc = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    // Store session
    await query(
      `INSERT INTO sessions (session_id, user_id, access_token, refresh_token, expires_at_utc)
       VALUES ($1, $2, $3, $4, $5)`,
      [`session_${nanoid()}`, userId, access_token, refresh_token, expires_at_utc]
    );

    const response: AuthSignupResponse = {
      user_id: userId,
      access_token,
      refresh_token,
      expires_at_utc
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/auth/login
authRouter.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body as AuthLoginRequest;

    if (!email || !password) {
      throw badRequest('Missing required fields');
    }

    // Find user
    const result = await query(
      'SELECT user_id, password_hash FROM users WHERE email = $1',
      [email]
    );

    if (result.rows.length === 0) {
      throw badRequest('Invalid email or password');
    }

    const user = result.rows[0];

    // Verify password
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      throw badRequest('Invalid email or password');
    }

    // Generate tokens
    const access_token = generateToken(user.user_id);
    const refresh_token = generateRefreshToken(user.user_id);
    const expires_at_utc = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    // Store session
    await query(
      `INSERT INTO sessions (session_id, user_id, access_token, refresh_token, expires_at_utc)
       VALUES ($1, $2, $3, $4, $5)`,
      [`session_${nanoid()}`, user.user_id, access_token, refresh_token, expires_at_utc]
    );

    const response: AuthLoginResponse = {
      user_id: user.user_id,
      access_token,
      refresh_token,
      expires_at_utc
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/auth/session
authRouter.get('/session', async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      const response: AuthSessionResponse = {
        user_id: null,
        session_valid: false
      };
      return res.json(response);
    }

    const token = authHeader.substring(7);

    // Verify token
    const result = await query(
      'SELECT user_id FROM sessions WHERE access_token = $1 AND expires_at_utc > NOW()',
      [token]
    );

    if (result.rows.length === 0) {
      const response: AuthSessionResponse = {
        user_id: null,
        session_valid: false
      };
      return res.json(response);
    }

    const response: AuthSessionResponse = {
      user_id: result.rows[0].user_id,
      session_valid: true
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});
