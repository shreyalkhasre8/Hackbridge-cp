/**
 * HackBridge Security Configuration
 * Centralizes JWT secret resolution and CORS origin validation.
 */

import crypto from 'crypto';

function resolveJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length > 0) {
    return process.env.JWT_SECRET.trim();
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'CRITICAL SECURITY ERROR: JWT_SECRET environment variable must be configured in production.'
    );
  }

  // Generate an ephemeral per-process secret for local development / automated test runs
  const ephemeralSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[Security] JWT_SECRET not set in environment; generated ephemeral runtime key for development/test.');
  return ephemeralSecret;
}

export const JWT_SECRET = resolveJwtSecret();

export function getAllowedOrigins() {
  const configured = [];

  if (process.env.ALLOWED_ORIGINS) {
    configured.push(
      ...process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean)
    );
  }

  if (process.env.CLIENT_URL) {
    configured.push(process.env.CLIENT_URL.trim());
  }

  if (process.env.NODE_ENV !== 'production') {
    configured.push(
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:3000',
      'http://127.0.0.1:3000'
    );
  }

  return Array.from(new Set(configured));
}

export function isOriginAllowed(origin) {
  // Allow same-origin, server-to-server, curl, and Node test requests without an Origin header
  if (!origin) return true;

  const allowed = getAllowedOrigins();
  if (allowed.includes(origin)) return true;

  return false;
}
