import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";

const files = import.meta.glob<string>(
  ["../public/instagram/*.html", "../public/assets/*.{css,js}", "../public/favicon.svg"],
  { eager: true, query: "?raw", import: "default" },
);
const mime: Record<string, string> = {
  html: "text/html", css: "text/css", js: "text/javascript", svg: "image/svg+xml",
};

function publicFile(request: Request) {
  const url = new URL(request.url);
  if (url.pathname === "/instagram") {
    url.pathname += "/";
    return Response.redirect(url, 308);
  }
  const path = url.pathname === "/instagram/" ? "/instagram/index.html" : url.pathname;
  const body = files["../public" + path];
  if (typeof body !== "string") return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  return new Response(request.method === "HEAD" ? null : body, {
    headers: {
      "Content-Type": mime[path.slice(path.lastIndexOf(".") + 1)] + "; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}

export default {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, async () => {
      const response = publicFile(request) ?? await handler.fetch(request, env, ctx);
      const headers = new Headers(response.headers);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
      if (!headers.has("Content-Security-Policy")) {
        headers.set(
          "Content-Security-Policy",
          "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://tools.auspex-ai.cn; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
        );
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    });
  },
};
