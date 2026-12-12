import type { Config, Context } from "@netlify/functions";
import { currentPortalActor } from "./_shared/portal-role.mts";

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    },
  });
}

export default async (request: Request, _context: Context) => {
  const current = await currentPortalActor();
  if (!current) return json({ message: "Nicht angemeldet." }, 401);

  const local = current;
  const metadata = current.user.userMetadata;
  const data = {
    id: current.userId,
    userId: current.userId,
    email: current.email,
    fullName: String(metadata?.full_name || ""),
  };
  if (local?.role === 'scheduler') {
    return json({ ...data, role: 'scheduler' });
  }

  if (current.role === 'employee') {
    return json({
      userId: data.userId || data.id,
      id: data.id || data.userId,
      email: data.email,
      fullName: data.fullName,
      role: 'employee',
    });
  }

  return json({ ...data, role: current.role, location: String(metadata?.location || ""),
    status: current.role === "pending" ? "pending" : "active" });
};

export const config: Config = { path: "/api/session" };
