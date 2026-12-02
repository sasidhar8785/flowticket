// Socket.IO endpoint of the notification (websocket) service.
//
// - VITE_WEBSOCKET_URL=http://host:3021   explicit URL (development default, see .env.development.example)
// - VITE_WEBSOCKET_URL=                   empty: same origin as the page. Used by the all-in-one Docker image, where
//                                         nginx forwards /socket.io to the websocket service.
// - not defined at all                    http://localhost:3021 (local backend started with `npm run dev:all`)
const configured = import.meta.env.VITE_WEBSOCKET_URL as string | undefined;

export const WEBSOCKET_URL: string =
  configured === undefined ? 'http://localhost:3021' : (configured.replace(/\/+$/, '') || window.location.origin);

// Socket.IO endpoint of the advanced analytics service (live ticket counts on the Analytics page). Same rules as above:
// - VITE_ANALYTICS_WEBSOCKET_URL=http://host:3032   explicit URL (development default)
// - VITE_ANALYTICS_WEBSOCKET_URL=                   empty: same origin, under /analytics-socket/ (nginx in the Docker image)
// - not defined at all                              http://localhost:3032
const analyticsConfigured = import.meta.env.VITE_ANALYTICS_WEBSOCKET_URL as string | undefined;

export const ANALYTICS_WEBSOCKET_URL: string =
  analyticsConfigured === undefined
    ? 'http://localhost:3032'
    : (analyticsConfigured.replace(/\/+$/, '') || window.location.origin);

/** Socket.IO `path` of the analytics service: its own prefix behind the same-origin proxy, the default otherwise. */
export const ANALYTICS_SOCKET_PATH: string =
  analyticsConfigured !== undefined && analyticsConfigured.replace(/\/+$/, '') === ''
    ? '/analytics-socket/socket.io'
    : '/socket.io';
