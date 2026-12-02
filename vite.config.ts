import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // The API gateway (backend-ex/api-gateway-direct.js) is the only backend entry point. Code that calls
  // fetch('/api/...') with a relative URL is proxied to it in development; the shared API client
  // (src/lib/api-client.ts) talks to VITE_API_BASE_URL directly. Do NOT proxy individual services here:
  // that bypasses the gateway's tenant validation, rate limiting and path rewriting.
  const env = loadEnv(mode, process.cwd(), '');
  const gatewayTarget = env.VITE_API_BASE_URL || 'http://localhost:3080';

  return {
  server: {
    host: "::",
    port: 8080,
    // Vite 5.4.12+ answers cross-origin preflights itself and refuses unknown origins. Turn that off so the proxied
    // OAuth and API routes get the gateway's own CORS answer (the OAuth connectors depend on it).
    cors: false,
    proxy: {
      '/api': {
        target: gatewayTarget,
        changeOrigin: true,
        secure: false
      },
      // MCP server for AI assistants (gateway -> mcp-service), so http://localhost:8080/mcp works in development too.
      '/mcp': { target: gatewayTarget, changeOrigin: true, secure: false },
      // OAuth for web connectors (claude.ai, ChatGPT ...): discovery documents and /oauth/register|authorize|token|revoke are served
      // by the gateway (mcp-service). The consent page itself is the frontend route /connect-assistant.
      '/oauth': { target: gatewayTarget, changeOrigin: true, secure: false },
      '/.well-known/oauth-': { target: gatewayTarget, changeOrigin: true, secure: false },
      // Google sign-in is served by the gateway too. Only these two prefixes: /auth/callback is a frontend route.
      '/auth/google': { target: gatewayTarget, changeOrigin: true, secure: false },
      '/auth/sso': { target: gatewayTarget, changeOrigin: true, secure: false }
    }
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  };
});
