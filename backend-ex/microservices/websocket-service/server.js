import { Server } from 'socket.io';
import { createServer } from 'http';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import { createRequire } from 'module';
import { installSocketAuth, isValidServiceKey, tenantRoom as tenantRoomName, userRoom } from '../../shared/socket-auth.js';
import roles from '../../shared/roles.cjs';
import { createInternalPushHandler } from './internalPush.js';
import { createTicketFeed } from './ticketFeed.js';

// Import metrics
const require = createRequire(import.meta.url);
const jwtConfig = require('../../shared/jwt-config.cjs');
jwtConfig.assertJwtConfig(); // refuse to start in production with a missing / default / weak JWT_SECRET
const { register, httpRequestsTotal, httpRequestDuration, setServiceName } = require('../../shared/simple-metrics.cjs');
const { init: initMetrics, trackWebsocketConnections } = require('../../shared/business-metrics.cjs');
setServiceName('websocket-service');
initMetrics.websocket();

const PORT = process.env.WEBSOCKET_PORT || 3021;

// Create HTTP server for Socket.IO
const server = createServer();

// Initialize Socket.IO with CORS configuration
const io = new Server(server, {
  cors: {
    origin: (process.env.CORS_ORIGINS || 'http://localhost:8080,http://localhost:8081,http://localhost:8082,http://localhost:5173').split(',').map(o => o.trim()),
    methods: ['GET', 'POST'],
    credentials: true
  },
  pingTimeout: 60000,
  pingInterval: 25000
});

// JWT handshake authentication (shared with every other Socket.IO server). The tenant always comes from the verified
// token; tokens without a tenant are refused (they would all land in one shared room). Backend services are not
// clients of this relay.
installSocketAuth(io, { jwt, jwtConfig, joinUserRoom: true, allowService: false });

// websocket_connections_active: authenticated sockets, read on every scrape
trackWebsocketConnections(() => io.of('/').sockets.size);

// Store active connections
const activeConnections = new Map();
const tenantRooms = new Map();

io.on('connection', (socket) => {
  console.log(`🔌 WebSocket: User connected - ${socket.userEmail} (${socket.id})`);
  
  // Store connection info
  activeConnections.set(socket.id, {
    userId: socket.userId,
    tenantId: socket.tenantId,
    email: socket.userEmail,
    role: socket.userRole,
    connectedAt: new Date()
  });

  // Tenant room (already joined by installSocketAuth for staff, from the verified token)
  const tenantRoom = tenantRoomName(socket.tenantId);

  // Customers (viewer) only listen to their own user room (installSocketAuth keeps them out of the tenant room).
  // They are not allowed to publish: every event below is relayed to the whole tenant room (staff), so a customer
  // could forge ticket / SLA / maintenance events and learn who is online. See docs/guides/ROLES.md.
  if (roles.isCustomer({ role: socket.userRole })) {
    socket.emit('connected', {
      message: 'Connected to FlowTicket real-time service',
      userId: socket.userId,
      tenantId: socket.tenantId,
      serverTime: new Date()
    });
    socket.on('disconnect', () => { activeConnections.delete(socket.id); });
    socket.on('error', (error) => console.error(`WebSocket error for ${socket.userEmail}:`, error));
    return;
  }
  
  // Track tenant connections
  if (!tenantRooms.has(socket.tenantId)) {
    tenantRooms.set(socket.tenantId, new Set());
  }
  tenantRooms.get(socket.tenantId).add(socket.id);

  // Private notifications use a TENANT-SCOPED user room: user ids from another tenant cannot be targeted.

  // Emit connection status to tenant
  socket.to(tenantRoom).emit('user:online', {
    userId: socket.userId,
    email: socket.userEmail,
    timestamp: new Date()
  });

  // Send initial connection confirmation
  socket.emit('connected', {
    message: 'Connected to FlowTicket real-time service',
    userId: socket.userId,
    tenantId: socket.tenantId,
    serverTime: new Date()
  });

  // Handle ticket events
  socket.on('ticket:created', (data) => {
    console.log(`📋 Ticket created by ${socket.userEmail}:`, data.ticketId);
    socket.to(tenantRoom).emit('ticket:new', {
      ...data,
      createdBy: socket.userEmail,
      timestamp: new Date()
    });
  });

  socket.on('ticket:updated', (data) => {
    console.log(`📋 Ticket updated by ${socket.userEmail}:`, data.ticketId);
    socket.to(tenantRoom).emit('ticket:updated', {
      ...data,
      updatedBy: socket.userEmail,
      timestamp: new Date()
    });
  });

  socket.on('ticket:status_changed', (data) => {
    console.log(`📋 Ticket status changed by ${socket.userEmail}:`, data.ticketId, '→', data.status);
    socket.to(tenantRoom).emit('ticket:status_changed', {
      ...data,
      changedBy: socket.userEmail,
      timestamp: new Date()
    });
  });

  socket.on('ticket:assigned', (data) => {
    console.log(`📋 Ticket assigned by ${socket.userEmail}:`, data.ticketId, '→', data.assigneeId);
    
    // Notify tenant room
    socket.to(tenantRoom).emit('ticket:assigned', {
      ...data,
      assignedBy: socket.userEmail,
      timestamp: new Date()
    });

    // Notify specific assignee
    if (data.assigneeId) {
      socket.to(userRoom(socket.tenantId, data.assigneeId)).emit('notification', {
        type: 'ticket_assigned',
        title: 'New Ticket Assignment',
        message: `You have been assigned to ticket #${data.ticketId}`,
        ticketId: data.ticketId,
        from: socket.userEmail,
        timestamp: new Date()
      });
    }
  });

  socket.on('ticket:comment_added', (data) => {
    console.log(`💬 Comment added by ${socket.userEmail} on ticket:`, data.ticketId);
    socket.to(tenantRoom).emit('ticket:comment_added', {
      ...data,
      commentBy: socket.userEmail,
      timestamp: new Date()
    });

    // Notify ticket assignee if different from commenter
    if (data.assigneeId && data.assigneeId !== socket.userId) {
      socket.to(userRoom(socket.tenantId, data.assigneeId)).emit('notification', {
        type: 'ticket_comment',
        title: 'New Comment',
        message: `${socket.userEmail} commented on ticket #${data.ticketId}`,
        ticketId: data.ticketId,
        from: socket.userEmail,
        timestamp: new Date()
      });
    }
  });

  // Handle workflow events
  socket.on('workflow:executed', (data) => {
    console.log(`⚡ Workflow executed by ${socket.userEmail}:`, data.workflowId);
    socket.to(tenantRoom).emit('workflow:executed', {
      ...data,
      executedBy: socket.userEmail,
      timestamp: new Date()
    });
  });

  // Handle SLA breach events
  socket.on('sla:breach', (data) => {
    console.log(`🚨 SLA breach detected:`, data.ticketId);
    socket.to(tenantRoom).emit('sla:breach', {
      ...data,
      timestamp: new Date()
    });

    // Notify admins about SLA breach
    socket.to(tenantRoom).emit('notification', {
      type: 'sla_breach',
      title: 'SLA Breach Alert',
      message: `Ticket #${data.ticketId} has breached SLA`,
      ticketId: data.ticketId,
      severity: 'high',
      timestamp: new Date()
    });
  });

  // Handle user activity
  socket.on('user:activity', (data) => {
    socket.to(tenantRoom).emit('user:activity', {
      userId: socket.userId,
      email: socket.userEmail,
      activity: data.activity,
      page: data.page,
      timestamp: new Date()
    });
  });

  // Handle typing indicators
  socket.on('comment:typing', (data) => {
    socket.to(tenantRoom).emit('comment:typing', {
      userId: socket.userId,
      email: socket.userEmail,
      ticketId: data.ticketId,
      isTyping: data.isTyping,
      timestamp: new Date()
    });
  });

  // Handle bulk operations
  socket.on('bulk:operation', (data) => {
    console.log(`📦 Bulk operation by ${socket.userEmail}:`, data.operation, 'on', data.count, 'items');
    socket.to(tenantRoom).emit('bulk:operation', {
      ...data,
      performedBy: socket.userEmail,
      timestamp: new Date()
    });
  });

  // Handle system events
  socket.on('system:maintenance', (data) => {
    // Only admins can send system notifications. A tenant admin reaches ONLY their own tenant; platform-wide
    // announcements are reserved for global admins.
    const payload = { ...data, announcedBy: socket.userEmail, timestamp: new Date() };
    if (socket.userRole === 'global_admin') {
      io.emit('system:maintenance', payload);
    } else if (roles.isTenantAdmin({ role: socket.userRole })) {
      io.to(tenantRoom).emit('system:maintenance', payload);
    }
  });

  // Handle disconnection
  socket.on('disconnect', (reason) => {
    console.log(`🔌 WebSocket: User disconnected - ${socket.userEmail} (${socket.id}) - Reason: ${reason}`);
    
    // Remove from active connections
    activeConnections.delete(socket.id);
    
    // Remove from tenant room tracking
    if (tenantRooms.has(socket.tenantId)) {
      tenantRooms.get(socket.tenantId).delete(socket.id);
      if (tenantRooms.get(socket.tenantId).size === 0) {
        tenantRooms.delete(socket.tenantId);
      }
    }

    // Notify tenant about user going offline
    socket.to(tenantRoom).emit('user:offline', {
      userId: socket.userId,
      email: socket.userEmail,
      timestamp: new Date(),
      reason
    });
  });

  // Handle errors
  socket.on('error', (error) => {
    console.error(`❌ WebSocket error for ${socket.userEmail}:`, error);
  });
});

// Health check and metrics endpoint
const handleInternalPush = createInternalPushHandler({ io, isValidServiceKey, userRoom });

server.on('request', (req, res) => {
  if (req.url === '/internal/push' && req.method === 'POST') {
    handleInternalPush(req, res);
  } else if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'healthy',
      service: 'websocket-service',
      timestamp: new Date().toISOString(),
      connections: activeConnections.size,
      tenants: tenantRooms.size
    }));
  } else if (req.url === '/metrics' && req.method === 'GET') {
    register.metrics().then(metrics => {
      res.writeHead(200, { 'Content-Type': register.contentType });
      res.end(metrics);
    }).catch(err => {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(err.message);
    });
  } else if (!req.url.startsWith('/socket.io/')) {
    // Socket.IO / engine.io answers its own paths. This listener runs for those requests too, so it must not
    // write a second response there ("Cannot write headers after they are sent" crashed the service).
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }
});

// Start server
server.listen(PORT, () => {
  console.log(`\n🌐 === FlowTicket WebSocket Service ===`);
  console.log(`📍 WebSocket server running on port ${PORT}`);
  console.log(`❤️ Health check: http://localhost:${PORT}/health`);
  console.log(`⏰ Started at: ${new Date().toISOString()}`);
  console.log('=========================================\n');
  // Live ticket changes from the database (see ticketFeed.js); the relay keeps working without it
  import('../shared/database.js')
    .then(({ pool: dbPool }) => createTicketFeed({ io, tenantRoom: tenantRoomName, poolOptions: dbPool.options }).start())
    .catch((e) => console.error('Ticket feed did not start (live ticket updates are off):', e.message));
});

// Handle graceful shutdown
process.on('SIGTERM', () => {
  console.log('🛑 Received SIGTERM, shutting down gracefully...');
  server.close(() => {
    console.log('✅ WebSocket server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('🛑 Received SIGINT, shutting down gracefully...');
  server.close(() => {
    console.log('✅ WebSocket server closed');
    process.exit(0);
  });
});

export default io;