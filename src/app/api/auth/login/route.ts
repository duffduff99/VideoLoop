import { NextRequest, NextResponse } from "next/server";
import { verifyCredentials } from "@/lib/auth";
import { beginAttempt, clearAttempts, lockedMessage } from "@/lib/loginLimit";
import { createToken, setSessionCookie } from "@/lib/session";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const username = body?.username?.toString().trim();
  const password = body?.password?.toString();
  const remember = Boolean(body?.remember);

  if (!username || !password) {
    return NextResponse.json(
      { error: "Username and password are required" },
      { status: 400 }
    );
  }

  const wait = beginAttempt(username);
  if (wait) {
    return NextResponse.json({ error: lockedMessage(wait) }, { status: 429 });
  }
  const user = await verifyCredentials(username, password);
  if (!user) {
    return NextResponse.json(
      { error: "Invalid username or password" },
      { status: 401 }
    );
  }

  clearAttempts(username);

  const token = await createToken(
    { uid: user.id, username: user.username, isAdmin: user.isAdmin, remember },
    remember
  );
  await setSessionCookie(token, remember);

  return NextResponse.json({ ok: true });
}
