import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db, pool } from '../db/index.js';
import { users, wallets } from '../db/schema.js';
import { normalizeEmail } from '../services/auth.js';

export async function seedAdmin(options = {}) {
  const hasExplicitEmail = options.email !== undefined;
  const hasExplicitPhone = options.phone !== undefined;

  const rawEmail = hasExplicitEmail
    ? options.email
    : hasExplicitPhone
      ? undefined
      : process.env.ADMIN_EMAIL;

  const rawPhone = hasExplicitPhone
    ? options.phone
    : hasExplicitEmail
      ? undefined
      : process.env.ADMIN_PHONE;

  const rawPassword =
    options.password !== undefined ? options.password : process.env.ADMIN_PASSWORD;

  const hasEmail = typeof rawEmail === 'string' && rawEmail.trim() !== '';
  const hasPhone = typeof rawPhone === 'string' && rawPhone.trim() !== '';

  if (
    (!hasEmail && !hasPhone) ||
    typeof rawPassword !== 'string' ||
    rawPassword.trim() === ''
  ) {
    throw new Error(
      'ADMIN_PHONE and ADMIN_PASSWORD must be explicitly provided to seed an admin account'
    );
  }

  const email = hasEmail
    ? normalizeEmail(rawEmail)
    : `admin-${rawPhone.trim().toLowerCase()}@blendinar.local`;
  const phone = hasPhone ? rawPhone.trim() : null;
  const password = rawPassword;

  const rawName = options.name ?? process.env.ADMIN_NAME;
  const name =
    typeof rawName === 'string' && rawName.trim() !== ''
      ? rawName.trim()
      : 'Platform Admin';

  const lookupCondition = hasEmail ? eq(users.email, email) : eq(users.phone, phone);

  const [existingUser] = await db
    .select()
    .from(users)
    .where(lookupCondition)
    .limit(1);

  if (existingUser) {
    let resolvedUser = existingUser;
    if (!existingUser.emailVerified || !existingUser.isVerified) {
      const [updated] = await db
        .update(users)
        .set({ emailVerified: true, isVerified: true })
        .where(eq(users.id, existingUser.id))
        .returning();
      resolvedUser = updated;
    }

    await db
      .insert(wallets)
      .values({
        userId: resolvedUser.id,
        balance: 0,
      })
      .onConflictDoNothing({ target: wallets.userId });

    console.log(
      `Admin account (${hasEmail ? resolvedUser.email : resolvedUser.phone}) already exists. Seed is idempotent.`
    );
    return resolvedUser;
  }

  const passwordHash = await bcrypt.hash(password, 10);

  const [newUser] = await db
    .insert(users)
    .values({
      email,
      phone,
      name,
      passwordHash,
      role: 'admin',
      isVerified: true,
      emailVerified: true,
      phoneVerified: false,
    })
    .returning();

  await db
    .insert(wallets)
    .values({
      userId: newUser.id,
      balance: 0,
    })
    .onConflictDoNothing({ target: wallets.userId });

  console.log(
    `Admin account created successfully (${hasEmail ? newUser.email : newUser.phone}).`
  );
  return newUser;
}

// Execute when invoked directly from CLI
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].replace(/\\/g, '/').endsWith('src/scripts/seed-admin.js') ||
    process.argv[1].replace(/\\/g, '/').endsWith('src/scripts/seed-admin'));

if (isDirectRun) {
  seedAdmin()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Failed to seed admin:', err);
      await pool.end();
      process.exit(1);
    });
}
