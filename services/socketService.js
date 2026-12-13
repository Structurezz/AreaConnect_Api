const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
// Lazy: callService requires this module back (for getIO).
const callService = () => require('./callService');
let io = null;

// ── In-memory podcast rooms ──────────────────────────────────────────────
// Keeps the "warm" state every late joiner needs to feel like they've been
// in the room all along: last 50 chat messages, cumulative likes, current
// background music + volume. Cleared when the show ends (see
// cleanupPodcastShow). Deliberately not persisted — this is ephemeral live
// state.
const CHAT_HISTORY_LIMIT = 50;
const podcastRooms = new Map(); // showId -> { chat: msg[], likes, nowPlaying, musicVolume }

function roomFor(showId) {
  const key = String(showId);
  let r = podcastRooms.get(key);
  if (!r) {
    r = { chat: [], likes: 0, nowPlaying: null, musicVolume: null };
    podcastRooms.set(key, r);
  }
  return r;
}

function cleanupPodcastShow(showId) {
  podcastRooms.delete(String(showId));
}

function sendPodcastStateSync(socket, showId) {
  const r = podcastRooms.get(String(showId));
  if (!r) return;
  socket.emit('podcast:state-sync', {
    showId,
    chat:        r.chat,
    likes:       r.likes,
    nowPlaying:  r.nowPlaying,
    musicVolume: r.musicVolume,
  });
}

const initSocket = (server) => {
  const { Server } = require('socket.io');

  const originFn = (origin, callback) => {
    if (!origin) return callback(null, true);
    if (
      /\.area-connector\.com$/.test(origin) ||
      /\.areaconnect\.pro$/.test(origin) ||
      /\.up\.railway\.app$/.test(origin) ||
      /^http:\/\/localhost:\d+$/.test(origin)
    ) {
      return callback(null, true);
    }
    callback(new Error(`Socket CORS: origin ${origin} not allowed`));
  };

  io = new Server(server, {
    cors: {
      origin: process.env.NODE_ENV === 'production' ? originFn : true,
      credentials: true,
    },
    transports: ['polling', 'websocket'],
    allowEIO3: true,
  });

  const connectedUsers = new Map(); // userId -> socketId

  io.on('connection', (socket) => {
    console.log('Socket connected:', socket.id);

    // Room membership is decided server-side from the user's real record —
    // never from the role/estate the client claims. Web apps send their JWT in
    // the handshake (verified); older mobile builds only send userId, so we
    // fall back to looking that user up. Either way the role and estate come
    // from the database, so a client can't join another estate's staff or
    // security rooms, and mobile apps that never sent a role (and so never
    // received staff/security alerts) now land in the right rooms.
    socket.on('join', async () => {
      try {
        // Identity comes ONLY from a signed access token — never from a
        // client-sent userId (that let anyone join another user's or estate's
        // rooms). An expired token is accepted for up to 7 days so a guard
        // whose 15-minute token lapsed keeps receiving alerts; the account
        // must still be active (checked below).
        const token = socket.handshake?.auth?.token;
        if (!token) return socket.emit('join_error', { message: 'Sign in required' });
        let payload;
        try { payload = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true, algorithms: ['HS256'] }); }
        catch { return socket.emit('join_error', { message: 'Invalid token' }); }
        if (payload.purpose) return socket.emit('join_error', { message: 'Invalid token' });
        if (payload.exp && payload.exp * 1000 < Date.now() - 7 * 24 * 3600 * 1000) return socket.emit('join_error', { message: 'Session expired' });
        const userId = payload.userId;
        if (!userId || !mongoose.isValidObjectId(userId)) return;

        const user = await User.findById(userId).select('role estateId isActive').lean();
        if (!user || !user.isActive) return;

        for (const room of [...socket.rooms]) {
          if (room.startsWith('estate:') || room.startsWith('user:')) socket.leave(room);
        }
        // Personal room for everyone (calls, direct notifications) — including
        // AreaConnector admins, who don't belong to an estate.
        socket.join(`user:${userId}`);
        socket.data.userId = String(userId);
        socket.data.role = user.role;
        // Platform admins get a live feed of activity across every estate
        if (user.role === 'super_admin') socket.join('platform:admins');
        if (!user.estateId) return;

        const estateId = String(user.estateId);
        socket.data.estateId = estateId;
        socket.join(`estate:${estateId}`);
        if (user.role === 'security') {
          socket.join(`estate:${estateId}:security`);
          socket.join(`estate:${estateId}:staff`);
        } else if (user.role === 'estate_manager' || user.role === 'super_admin') {
          socket.join(`estate:${estateId}:estate_manager`);
          socket.join(`estate:${estateId}:staff`);
        }
        connectedUsers.set(String(userId), socket.id);
      } catch (e) {
        console.error('[socket join]', e.message);
      }
    });

    // ── 1:1 calls ── signalling only flows between the two devices bound to
    // a call (see services/callService), never to arbitrary socket ids.
    // Ack once bound, so a device can wait before answering — otherwise the
    // caller's offer (sent the moment we answer) could arrive before this
    // device is registered and be dropped.
    socket.on('call:bind', ({ callId } = {}, ack) => {
      callService().bindDevice(socket, callId).catch(() => {}).finally(() => { if (typeof ack === 'function') ack(true); });
    });
    socket.on('call:signal', (msg) => { callService().relaySignal(socket, msg).catch(() => {}); });
    // Call audio relay (binary μ-law frames) — see callService.relayAudio.
    socket.on('call:audio', (callId, frame) => callService().relayAudio(socket, callId, frame));
    // Live location shared with estate staff (only while a share is active).
    socket.on('safety:location', (pos) => { if (socket.data.userId) require('./safetyService').updateShare(socket.data.userId, pos || {}); });

    // Messages are sent through the REST API, which emits them to the right
    // rooms. The old client relay let anyone inject messages into any estate.
    socket.on('send_message', () => {});

    // Typing indicator: only within the sender's own estate / to a real user,
    // and the sender is always the authenticated socket.
    socket.on('typing', ({ receiverId, isGroup } = {}) => {
      const me = socket.data.userId;
      if (!me) return;
      if (isGroup) {
        if (socket.data.estateId) socket.to(`estate:${socket.data.estateId}`).emit('user_typing', { senderId: me });
      } else if (receiverId && mongoose.isValidObjectId(receiverId)) {
        io.to(`user:${receiverId}`).emit('user_typing', { senderId: me });
      }
    });

    // ── Live audio (DJ + Podcast) ──────────────────────────────────────────
    // socket.data.live tracks what live rooms this socket is in so we can
    // clean up listener counts on disconnect.
    socket.data.live = { dj: null, podcast: null, role: null };

    const broadcastDJCount = (sessionId) => {
      const room = `dj:${sessionId}:listeners`;
      const size = io.sockets.adapter.rooms.get(room)?.size || 0;
      io.to(`dj:${sessionId}`).emit('dj:listener-count', { sessionId, count: size });
    };

    const broadcastPodcastCount = (showId) => {
      const room = `podcast:${showId}:listeners`;
      const size = io.sockets.adapter.rooms.get(room)?.size || 0;
      io.to(`podcast:${showId}`).emit('podcast:listener-count', { showId, count: size });
    };

    // DJ host — announces themselves so listeners can address offers
    socket.on('dj:host-ready', ({ sessionId }) => {
      if (!sessionId) return;
      socket.join(`dj:${sessionId}`);
      socket.join(`dj:${sessionId}:host`);
      socket.data.live.dj = sessionId;
      socket.data.live.role = 'host';
      broadcastDJCount(sessionId);
    });

    // Listener joining a DJ session
    socket.on('dj:listener-ready', ({ sessionId }) => {
      if (!sessionId) return;
      socket.join(`dj:${sessionId}`);
      socket.join(`dj:${sessionId}:listeners`);
      socket.data.live.dj = sessionId;
      socket.data.live.role = 'listener';
      // Tell the host a new listener is waiting for an offer
      io.to(`dj:${sessionId}:host`).emit('dj:new-listener', { socketId: socket.id });
      broadcastDJCount(sessionId);
    });

    socket.on('dj:leave', ({ sessionId }) => {
      if (!sessionId) return;
      socket.leave(`dj:${sessionId}`);
      socket.leave(`dj:${sessionId}:listeners`);
      socket.leave(`dj:${sessionId}:host`);
      socket.data.live.dj = null;
      broadcastDJCount(sessionId);
    });

    // Podcast host — same shape
    socket.on('podcast:host-ready', ({ showId }) => {
      if (!showId) return;
      socket.join(`podcast:${showId}`);
      socket.join(`podcast:${showId}:host`);
      socket.data.live.podcast = showId;
      socket.data.live.role = 'host';
      // Make sure the room exists even before the first message so late
      // listeners get a well-formed sync.
      roomFor(showId);
      sendPodcastStateSync(socket, showId);
      broadcastPodcastCount(showId);
    });

    socket.on('podcast:guest-ready', ({ showId, guestId, name }) => {
      if (!showId) return;
      socket.join(`podcast:${showId}`);
      socket.join(`podcast:${showId}:speakers`);
      socket.data.live.podcast = showId;
      socket.data.live.role = 'guest';
      socket.data.live.guestId = guestId;
      socket.data.live.guestName = name;
      sendPodcastStateSync(socket, showId);
      io.to(`podcast:${showId}:host`).emit('podcast:new-guest', { socketId: socket.id, guestId, name });
    });

    socket.on('podcast:listener-ready', ({ showId }) => {
      if (!showId) return;
      socket.join(`podcast:${showId}`);
      socket.join(`podcast:${showId}:listeners`);
      socket.data.live.podcast = showId;
      socket.data.live.role = 'listener';
      sendPodcastStateSync(socket, showId);
      io.to(`podcast:${showId}:host`).emit('podcast:new-listener', { socketId: socket.id });
      broadcastPodcastCount(showId);
    });

    socket.on('podcast:leave', ({ showId }) => {
      if (!showId) return;
      ['', ':host', ':speakers', ':listeners'].forEach(suffix =>
        socket.leave(`podcast:${showId}${suffix}`));
      socket.data.live.podcast = null;
      broadcastPodcastCount(showId);
    });

    // ── Twitch/IG-Live-style engagement for podcasts ─────────────────────────
    // Lightweight relay — ephemeral, no DB persistence. State lives on the
    // room and dies when the show ends.
    const chatRate = socket.data._podcastChatAt || 0;

    socket.on('podcast:chat:send', ({ showId, text, userId, userName, userPhoto }) => {
      if (!showId || !text) return;
      const trimmed = String(text).slice(0, 240).trim();
      if (!trimmed) return;
      // Simple per-socket rate limit: 1 msg per 400ms
      const now = Date.now();
      if (now - (socket.data._podcastChatAt || 0) < 400) return;
      socket.data._podcastChatAt = now;
      const msg = {
        id: `${now}-${Math.random().toString(36).slice(2, 6)}`,
        showId, userId, userName: (userName || 'Listener').slice(0, 40),
        userPhoto: userPhoto || null, text: trimmed, at: now,
      };
      // Push to room history so late joiners replay the last N messages
      const r = roomFor(showId);
      r.chat.push(msg);
      if (r.chat.length > CHAT_HISTORY_LIMIT) r.chat.splice(0, r.chat.length - CHAT_HISTORY_LIMIT);
      io.to(`podcast:${showId}`).emit('podcast:chat', msg);
    });

    socket.on('podcast:reaction:send', ({ showId, emoji, userId, userName }) => {
      if (!showId || !emoji) return;
      // Max one reaction per 150ms per socket
      const now = Date.now();
      if (now - (socket.data._podcastReactionAt || 0) < 150) return;
      socket.data._podcastReactionAt = now;
      io.to(`podcast:${showId}`).emit('podcast:reaction', {
        emoji: String(emoji).slice(0, 4),
        userId, userName: (userName || '').slice(0, 40),
        at: now,
      });
    });

    // Host updates the background music track. Persist + relay.
    socket.on('podcast:music-change', async ({ showId, nowPlaying }) => {
      if (!showId) return;
      const np = nowPlaying && nowPlaying.videoId ? {
        videoId: String(nowPlaying.videoId),
        title:   String(nowPlaying.title || ''),
        artist:  String(nowPlaying.artist || ''),
        startedAt: new Date(),
      } : null;
      try {
        const PodcastShow = require('../models/PodcastShow');
        await PodcastShow.updateOne({ _id: showId, status: 'live' }, { nowPlaying: np || {} });
      } catch (_) { /* best effort */ }
      // Mirror into room state so joiners get the current track + startedAt
      roomFor(showId).nowPlaying = np;
      io.to(`podcast:${showId}`).emit('podcast:music-change', { showId, nowPlaying: np || null });
    });

    // Host adjusts background music volume. Persist + relay.
    socket.on('podcast:volume', async ({ showId, volume }) => {
      if (!showId) return;
      if (typeof volume !== 'number') return;
      const vol = Math.max(0, Math.min(100, Math.round(volume)));
      try {
        const PodcastShow = require('../models/PodcastShow');
        await PodcastShow.updateOne({ _id: showId, status: 'live' }, { musicVolume: vol });
      } catch (_) { /* best effort */ }
      roomFor(showId).musicVolume = vol;
      io.to(`podcast:${showId}`).emit('podcast:volume', { showId, volume: vol });
    });

    socket.on('podcast:like:send', ({ showId, userId }) => {
      if (!showId) return;
      const now = Date.now();
      // Rate limit: 1 like per 100ms (so a long press feels responsive but doesn't flood)
      if (now - (socket.data._podcastLikeAt || 0) < 100) return;
      socket.data._podcastLikeAt = now;
      roomFor(showId).likes += 1;
      io.to(`podcast:${showId}`).emit('podcast:like', { userId, at: now });
    });

    // ── Call-ins (listener → raise hand → host approves → promoted to speaker) ─
    socket.on('podcast:raise-hand', ({ showId, userId, userName, userPhoto }) => {
      if (!showId) return;
      io.to(`podcast:${showId}:host`).emit('podcast:hand-raised', {
        socketId: socket.id, userId, userName, userPhoto, at: Date.now(),
      });
    });

    socket.on('podcast:lower-hand', ({ showId }) => {
      if (!showId) return;
      io.to(`podcast:${showId}:host`).emit('podcast:hand-lowered', { socketId: socket.id });
    });

    // Host approves/denies a raised hand
    socket.on('podcast:approve-hand', ({ showId, socketId }) => {
      if (!showId || !socketId) return;
      // Promote target listener to speaker
      const targetSocket = io.sockets.sockets.get(socketId);
      if (targetSocket) {
        targetSocket.leave(`podcast:${showId}:listeners`);
        targetSocket.join(`podcast:${showId}:speakers`);
        targetSocket.data.live.role = 'caller';
      }
      io.to(socketId).emit('podcast:hand-approved', { showId });
      io.to(`podcast:${showId}:host`).emit('podcast:caller-promoted', { socketId });
      broadcastPodcastCount(showId);
    });

    socket.on('podcast:deny-hand', ({ showId, socketId }) => {
      if (!showId || !socketId) return;
      io.to(socketId).emit('podcast:hand-denied', { showId });
    });

    // Host removes a caller (demote back to listener)
    socket.on('podcast:remove-caller', ({ showId, socketId }) => {
      if (!showId || !socketId) return;
      const targetSocket = io.sockets.sockets.get(socketId);
      if (targetSocket) {
        targetSocket.leave(`podcast:${showId}:speakers`);
        targetSocket.join(`podcast:${showId}:listeners`);
        targetSocket.data.live.role = 'listener';
      }
      io.to(socketId).emit('podcast:caller-removed', { showId });
      broadcastPodcastCount(showId);
    });

    // ── Twitch/IG-Live-style engagement for DJ-type rooms ──────────────────
    // (dj / announcement / prayer / chat / podcast kinds — anything in a
    //  `dj:${sessionId}` room). Mirrors the podcast:* relays — ephemeral.
    socket.on('dj:chat:send', ({ sessionId, text, userId, userName, userPhoto }) => {
      if (!sessionId || !text) return;
      const trimmed = String(text).slice(0, 240).trim();
      if (!trimmed) return;
      const now = Date.now();
      if (now - (socket.data._djChatAt || 0) < 400) return;
      socket.data._djChatAt = now;
      io.to(`dj:${sessionId}`).emit('dj:chat', {
        id: `${now}-${Math.random().toString(36).slice(2, 6)}`,
        sessionId, userId, userName: (userName || 'Listener').slice(0, 40),
        userPhoto: userPhoto || null, text: trimmed, at: now,
      });
    });

    socket.on('dj:reaction:send', ({ sessionId, emoji, userId, userName }) => {
      if (!sessionId || !emoji) return;
      const now = Date.now();
      if (now - (socket.data._djReactionAt || 0) < 150) return;
      socket.data._djReactionAt = now;
      io.to(`dj:${sessionId}`).emit('dj:reaction', {
        sessionId, emoji: String(emoji).slice(0, 4),
        userId, userName: (userName || '').slice(0, 40), at: now,
      });
    });

    socket.on('dj:like:send', ({ sessionId, userId }) => {
      if (!sessionId) return;
      const now = Date.now();
      if (now - (socket.data._djLikeAt || 0) < 100) return;
      socket.data._djLikeAt = now;
      io.to(`dj:${sessionId}`).emit('dj:like', { sessionId, userId, at: now });
    });

    // Persist music volume so late joiners get the current level.
    // Clients emit dj:volume → server writes it to the session and broadcasts.
    socket.on('dj:volume', async ({ sessionId, volume }) => {
      if (!sessionId || typeof volume !== 'number') return;
      const vol = Math.max(0, Math.min(100, Math.round(volume)));
      try {
        const DJSession = require('../models/DJSession');
        await DJSession.updateOne({ _id: sessionId, isLive: true }, { musicVolume: vol });
      } catch (_) { /* best-effort persist */ }
      io.to(`dj:${sessionId}`).emit('dj:volume', { sessionId, volume: vol });
    });

    // Generic WebRTC signaling relay (works for DJ + Podcast)
    socket.on('rtc:offer',  ({ to, sdp, meta }) => {
      if (!to) return;
      io.to(to).emit('rtc:offer', { from: socket.id, sdp, meta });
    });
    socket.on('rtc:answer', ({ to, sdp, meta }) => {
      if (!to) return;
      io.to(to).emit('rtc:answer', { from: socket.id, sdp, meta });
    });
    socket.on('rtc:ice',    ({ to, candidate, meta }) => {
      if (!to) return;
      io.to(to).emit('rtc:ice', { from: socket.id, candidate, meta });
    });

    // Live reactions (💃🔥👏 etc.) — ephemeral, no persistence
    socket.on('live:reaction', ({ roomType, roomId, emoji, userName }) => {
      if (!roomType || !roomId || !emoji) return;
      const room = `${roomType}:${roomId}`;
      io.to(room).emit('live:reaction', { emoji, userName, at: Date.now() });
    });

    socket.on('disconnect', () => {
      callService().handleDisconnect(socket);
      // Cleanup live-audio room membership (counts are tracked by room size,
      // so leaving via socket.leave on disconnect is implicit — but we still
      // need to broadcast the updated count to the room).
      const { dj, podcast } = socket.data.live || {};
      if (dj) setTimeout(() => broadcastDJCount(dj), 0);
      if (podcast) setTimeout(() => broadcastPodcastCount(podcast), 0);

      for (const [userId, socketId] of connectedUsers.entries()) {
        if (socketId === socket.id) {
          connectedUsers.delete(userId);
          break;
        }
      }
    });
  });

  return io;
};

/**
 * Emit a security alert. Room targeting is derived from alert.audience:
 *   'all'            → everyone in the estate
 *   'staff'          → security + estate_manager
 *   'estate_manager' → estate_manager only
 *   'security'       → security only
 * Legacy alerts without an audience field are treated as 'all'.
 */
/** Mirror an estate event to platform admins (Operations live feed). Never throws. */
const emitPlatform = (kind, estateId, data = {}) => {
  try {
    if (!io) return;
    // The demo site (social Reel recordings) stays off the Operations feed.
    if (estateId && require('../utils/demoSite').isDemoEstateSync(estateId)) return;
    io.to('platform:admins').emit('platform:event', { kind, estateId: estateId ? String(estateId) : null, at: new Date().toISOString(), ...data });
  } catch { /* ignore */ }
};

const emitAlert = (estateId, alert) => {
  if (!io) return;
  const audience = alert && alert.audience;
  let room = `estate:${estateId}`;
  if (audience === 'staff') room = `estate:${estateId}:staff`;
  else if (audience === 'estate_manager') room = `estate:${estateId}:estate_manager`;
  else if (audience === 'security') room = `estate:${estateId}:security`;
  // The raiser always hears about their own alert too (e.g. a resident whose
  // staff-only alert gets acknowledged). Socket.io de-duplicates sockets that
  // are in both rooms.
  const raiser = alert?.residentId?._id || alert?.residentId;
  let target = io.to(room);
  if (raiser) target = target.to(`user:${raiser}`);
  // Site staff the alert was routed to (alertRouting) follow its updates too
  for (const id of alert?.routedTo || []) target = target.to(`user:${id?._id || id}`);
  target.emit('new_alert', alert);
  emitPlatform('alert', estateId, {
    id: alert?._id, type: alert?.type, severity: alert?.severity, status: alert?.status, title: alert?.title,
    note: alert?.note, isEmergencyBroadcast: !!alert?.isEmergencyBroadcast,
  });
};

/** Emit visitor check-in/out event */
const emitVisitorUpdate = (estateId, visitor) => {
  if (io) {
    io.to(`estate:${estateId}`).emit('visitor_update', visitor);
    emitPlatform('visitor', estateId, { id: visitor?._id, name: visitor?.name, status: visitor?.status, checkedOut: !!visitor?.checkOutTime });
  }
};

/** A visitor has shown up early and the guard is waiting for the host's call */
const emitEarlyArrival = (hostUserId, payload) => {
  if (!io || !hostUserId) return;
  io.to(`user:${hostUserId}`).emit('visitor_early_arrival', payload);
};

/** Host has approved early entry — tell any guard on duty in the estate */
const emitEarlyApproved = (estateId, payload) => {
  if (!io) return;
  io.to(`estate:${estateId}:security`).emit('visitor_early_approved', payload);
  io.to(`estate:${estateId}:staff`).emit('visitor_early_approved', payload);
};

const emitAnnouncement = (estateId, announcement) => {
  if (io) {
    io.to(`estate:${estateId}`).emit('new_announcement', announcement);
  }
};

const emitNkechiTyping = (estateId, isTyping) => {
  if (io) {
    io.to(`estate:${estateId}`).emit('nkechi_typing', { isTyping });
  }
};

const emitGroupMessage = (estateId, message) => {
  if (io) {
    io.to(`estate:${estateId}`).emit('new_message', message);
  }
};

/**
 * Emit a notification to a specific user or (fallback) everyone in an estate.
 * Shape: { id, type, title, body, amount?, meta?, createdAt }
 * Pass userId to target one user; omit/null to broadcast estate-wide.
 */
const emitNotification = (estateId, notification, userId = null) => {
  if (!io) return;
  // Non-estate sites get their own words ("unit" → "ward", …)
  require('../utils/siteWording').rewordNotification(estateId, notification)
    .catch(() => notification)
    .then((n) => sendNotification(estateId, n || notification, userId));
};

const sendNotification = (estateId, notification, userId) => {
  if (io) {
    const room = userId ? `user:${userId}` : `estate:${estateId}`;
    io.to(room).emit('notification', {
      ...notification,
      createdAt: notification.createdAt || new Date().toISOString(),
    });
    emitPlatform('notification', estateId, { type: notification?.type, title: notification?.title, body: notification?.body, amount: notification?.amount });
  }
};

const getIO = () => io;

/**
 * Broadcast a notification to every connected client (across all estates).
 * Used for platform-wide events like AreaConnector FM going live.
 */
const emitGlobalNotification = (notification) => {
  if (!io) return;
  io.emit('notification', {
    ...notification,
    createdAt: notification.createdAt || new Date().toISOString(),
  });
};

module.exports = {
  initSocket, emitAlert, emitVisitorUpdate, emitEarlyArrival, emitEarlyApproved,
  emitAnnouncement, emitNkechiTyping, emitGroupMessage, emitNotification,
  emitGlobalNotification, getIO, emitPlatform,
  cleanupPodcastShow,
};
