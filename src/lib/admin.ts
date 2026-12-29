import { getSession } from "./auth";

// The signed-in user if they are (still) an administrator. getSession() reads
// the role from the database, so a removed or demoted admin loses access
// immediately.
export async function requireAdmin() {
  const session = await getSession();
  return session?.isAdmin ? session : null;
}
