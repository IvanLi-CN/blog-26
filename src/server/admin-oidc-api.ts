import {
  completeAdminOidcCallbackResponse,
  createAdminOidcStartResponse,
  getAdminOidcPublicConfigResponse,
} from "@/lib/admin-oidc";

function methodNotAllowed() {
  return Response.json(
    { error: "Method Not Allowed" },
    { status: 405, headers: { allow: "GET", "cache-control": "no-store" } }
  );
}

function notFound() {
  return Response.json(
    { error: "Not Found" },
    { status: 404, headers: { "cache-control": "no-store" } }
  );
}

export async function handleAdminOidcRequest(request: Request, subPath: string) {
  const normalized = subPath.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  const pathname = normalized.startsWith("/oidc/") ? normalized.slice("/oidc".length) : normalized;
  if (request.method !== "GET") return methodNotAllowed();

  if (pathname === "/config") {
    return getAdminOidcPublicConfigResponse();
  }
  if (pathname === "/start") {
    return createAdminOidcStartResponse(request);
  }
  if (pathname === "/callback") {
    return completeAdminOidcCallbackResponse(request);
  }
  return notFound();
}
