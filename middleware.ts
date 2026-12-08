import { NextRequest, NextResponse } from "next/server";

// Gatekeeping only: presence of the session cookie decides whether the
// browser gets the app shell or the login page. Whether that cookie is
// actually a live session is decided server-side — /api/auth/me on load,
// and requireUser() inside every write route — so a forged cookie shows an
// empty shell but can neither read job data nor save anything.
const SESSION_COOKIE = "session_token";

// Lets the Electron shell (electron/main.cjs) tell this app apart from any
// other local server that happens to be listening on the same port — e.g.
// Agent CRM, a separate app built the same way, which also defaults to 3000.
// Without this, a desktop shortcut that finds *something* already on the
// port has no way to know it's the wrong app before loading it.
export const APP_ID_HEADER = "x-eternalgy-app";
export const APP_ID = "installation-ops";

function withAppId(response: NextResponse) {
  response.headers.set(APP_ID_HEADER, APP_ID);
  return response;
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const isPublic =
    pathname === "/login" ||
    pathname === "/warehouse" ||
    pathname.startsWith("/api/auth/") ||
    // The sign-in screen's calendar. Everything under /api/public/ is readable
    // by anyone who can reach the app, so nothing may be added here without
    // deciding that its contents are safe to publish — see the route itself.
    pathname.startsWith("/api/public/") ||
    pathname.startsWith("/_next/") ||
    pathname === "/favicon.ico" ||
    // Inventory Management as an installable app (PWA): its manifest, service worker and offline
    // page. Static files with no data in them; the phone fetches them before anyone signs in.
    pathname === "/warehouse.webmanifest" ||
    pathname === "/warehouse-sw.js" ||
    pathname === "/warehouse-offline.html" ||
    // The "How to use" video on the sign-in page (customer details blurred in it).
    /^\/training\/[\w-]+\.mp4$/.test(pathname) ||
    /\.(png|jpg|jpeg|svg|gif|ico|webp)$/.test(pathname);

  if (isPublic) return withAppId(NextResponse.next());

  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value);
  // The Inventory Management sign-in has its own cookie. It is let through only for the warehouse
  // routes and a job's drawings; each route still checks it against the database.
  const hasWarehouseSession =
    Boolean(request.cookies.get("wh_session")?.value) &&
    (pathname.startsWith("/api/warehouse/") || /^\/api\/jobs\/[^/]+\/files$/.test(pathname));
  if (hasSession || hasWarehouseSession) return withAppId(NextResponse.next());

  if (pathname.startsWith("/api/")) {
    return withAppId(NextResponse.json({ error: "Not signed in." }, { status: 401 }));
  }

  const loginUrl = request.nextUrl.clone();
  // The Inventory Management Railway site (inventory-managementsystem.up.railway.app)
  // is shared as a bare link, so a signed-out visitor to "/" there lands on
  // /warehouse. Every other host, the Scheduling system's Railway site
  // (schedulingsystem-project.up.railway.app) included, keeps the Scheduling
  // login; /login and /warehouse stay reachable everywhere.
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  const isInventorySite = host.startsWith("inventory") && host.endsWith(".up.railway.app");
  loginUrl.pathname = pathname === "/" && isInventorySite ? "/warehouse" : "/login";
  loginUrl.search = "";
  return withAppId(NextResponse.redirect(loginUrl));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
