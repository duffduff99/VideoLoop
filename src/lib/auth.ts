import bcrypt from "bcryptjs";
import { prisma } from "./db";
import { readSessionCookie, SessionPayload } from "./session";

export async function verifyCredentials(username: string, password: string) {
  const user = await prisma.user.findUnique({ where: { username } });
  if (!user) return null;
  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return null;
  return user;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

// The signed-in user. Checked against the database so removing an account (or
// its admin rights) takes effect at once, not when the cookie expires.
export async function getSession(): Promise<SessionPayload | null> {
  const session = await readSessionCookie();
  if (!session) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.uid },
    select: { username: true, isAdmin: true },
  });
  return user && { ...session, ...user };
}
