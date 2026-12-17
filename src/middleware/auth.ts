import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { count, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';

function getOrganizerEmail(): string {
  const configured = process.env['ORGANIZER_EMAIL']?.trim().toLowerCase();
  return configured && configured.includes('@') ? configured : 'amouz06@gmail.com';
}

export interface DbUser {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
  role: string;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: DbUser;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string,
): Promise<DbUser> {
  try {
    const existing = await db
      .select()
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);

    const organizerEmail = getOrganizerEmail();
    let defaultRole =
      email.toLowerCase() === organizerEmail ? 'organizer' : 'customer';

    if (existing.length === 0 && defaultRole !== 'organizer') {
      const [{ total }] = await db.select({ total: count() }).from(users);
      if (Number(total) === 0) {
        defaultRole = 'organizer';
      }
    }

    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: displayName ?? null,
        role: defaultRole,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          ...(displayName ? { displayName } : {}),
          ...(email.toLowerCase() === organizerEmail
            ? { role: 'organizer' }
            : {}),
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Failed to synchronize account. Please try again later.', {
      cause: error,
    });
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sign in required to perform this action.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Invalid authentication token.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    req.dbUser = await getOrCreateUser(
      decoded.uid,
      decoded.email ?? `${decoded.uid}@users.local`,
      typeof decoded.name === 'string' ? decoded.name : undefined,
    );
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
  }
};

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token) {
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        req.user = decoded;
        req.dbUser = await getOrCreateUser(
          decoded.uid,
          decoded.email ?? `${decoded.uid}@users.local`,
          typeof decoded.name === 'string' ? decoded.name : undefined,
        );
      } catch {
        // Ignore invalid optional token on public read routes
      }
    }
  }
  next();
};

export const requireOrganizer = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (
    req.dbUser.role !== 'organizer' &&
    req.dbUser.email.toLowerCase() !== getOrganizerEmail()
  ) {
    res.status(403).json({ error: 'Organizer permissions required for this action.' });
    return;
  }
  next();
};
