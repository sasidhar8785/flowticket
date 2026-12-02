# FlowTicket web image: builds the React app and serves it with nginx (same-origin reverse proxy to `app`).
# Build context: the repository root (see docker-compose.yml).

FROM node:20-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Same-origin deployment: relative API URLs and a same-origin Socket.IO connection. nginx forwards /api, /auth/*,
# /sso and /socket.io to the app container, so the browser never needs another host (no CORS).
ENV VITE_API_BASE_URL="" \
    VITE_WEBSOCKET_URL="" \
    VITE_ANALYTICS_WEBSOCKET_URL="" \
    VITE_APM_ENABLED="false"
RUN npm run build

FROM nginx:alpine
# Replace the stock site and drop the default index
RUN rm -f /etc/nginx/conf.d/default.conf /usr/share/nginx/html/index.html /usr/share/nginx/html/50x.html
COPY docker/web/nginx.conf /etc/nginx/conf.d/flowticket.conf
COPY docker/web/snippets /etc/nginx/snippets
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -q --spider http://127.0.0.1/healthz || exit 1
