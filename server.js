const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PRIMARY_PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8080;
const USERS_FILE = path.join(__dirname, 'users.json');

// --- User Storage ---
function loadUsers() {
    try {
        if (fs.existsSync(USERS_FILE)) {
            return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
        }
    } catch (e) {
        console.error('Error reading users.json:', e);
    }
    return {};
}

function saveUsers(users) {
    try {
        fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
    } catch (e) {
        console.error('Error saving users.json:', e);
    }
}

const users = loadUsers();
const sessions = new Map(); // token -> { user, expiresAt }

function createOrGetUser(email, password, displayName) {
    const key = email.trim().toLowerCase();
    const name = displayName || email.split('@')[0] || 'User';
    const avatar = `https://api.dicebear.com/9.x/identicon/svg?seed=${encodeURIComponent(name)}`;

    if (!users[key]) {
        users[key] = {
            id: 'usr_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 5),
            email: key,
            password: password || '123456',
            name: name,
            avatar_url: avatar,
            createdAt: Date.now()
        };
        saveUsers(users);
    }

    const user = users[key];
    const token = 'tok_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 9);
    sessions.set(token, { user, expiresAt: Date.now() + 30 * 24 * 3600 * 1000 });
    return { token, user };
}

function getUserByToken(token) {
    if (!token) return null;
    const cleanToken = token.replace(/^Bearer\s+/i, '').trim();
    const session = sessions.get(cleanToken);
    if (!session) return null;
    if (session.expiresAt < Date.now()) {
        sessions.delete(cleanToken);
        return null;
    }
    return session.user;
}

// --- HTTP Request Handler ---
function handleHttpRequest(req, res) {
    // CORS
    const origin = req.headers.origin || '*';
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Allow-Credentials', 'true');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    // Health check
    if (pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', timestamp: Date.now() }));
        return;
    }

    // Tracks API & Audio Streaming & Media Proxy for tracks.monochrome.st
    if (pathname.startsWith('/api/tracks/') || pathname.startsWith('/proxy/')) {
        const targetPath = pathname.startsWith('/api/tracks/')
            ? req.url.replace(/^\/api\/tracks/, '')
            : req.url;
        const targetUrl = new URL(`https://tracks.monochrome.st${targetPath}`);

        const proxyHeaders = {
            ...req.headers,
            host: 'tracks.monochrome.st',
            origin: 'https://monochrome.st',
            referer: 'https://monochrome.st/',
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        };
        delete proxyHeaders['sec-fetch-dest'];
        delete proxyHeaders['sec-fetch-mode'];
        delete proxyHeaders['sec-fetch-site'];

        const proxyReq = https.request(targetUrl, {
            method: req.method,
            headers: proxyHeaders
        }, (proxyRes) => {
            const resHeaders = { ...proxyRes.headers };
            resHeaders['access-control-allow-origin'] = '*';
            resHeaders['access-control-allow-methods'] = 'GET, POST, OPTIONS, HEAD';
            resHeaders['access-control-allow-headers'] = '*';
            resHeaders['access-control-expose-headers'] = 'Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag, X-Cache';

            if (targetPath.startsWith('/track/') && (resHeaders['content-type'] === 'application/octet-stream' || !resHeaders['content-type'])) {
                resHeaders['content-type'] = 'audio/flac';
            }

            res.writeHead(proxyRes.statusCode, resHeaders);
            proxyRes.pipe(res);
        });

        proxyReq.on('error', (err) => {
            console.error('Tracks proxy error:', err);
            if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Tracks proxy error', details: err.message }));
            }
        });

        req.pipe(proxyReq);
        return;
    }

    // JSON Body Reader helper
    const readBody = (callback) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                callback(null, body ? JSON.parse(body) : {});
            } catch (err) {
                callback(err, null);
            }
        });
    };

    // Better-Auth email sign-in / sign-up
    if (pathname === '/api/auth/sign-in/email' || pathname === '/api/auth/sign-up/email') {
        readBody((err, data) => {
            if (err) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
                return;
            }

            const email = data.email || 'guest@party.local';
            const password = data.password || 'password';
            const name = data.name || email.split('@')[0];

            const { token, user } = createOrGetUser(email, password, name);

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                token,
                user: {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    image: user.avatar_url,
                    avatar_url: user.avatar_url
                }
            }));
        });
        return;
    }

    // Social sign-in fallback (auto-login as guest)
    if (pathname === '/api/auth/sign-in/social') {
        readBody((err, data) => {
            const provider = data.provider || 'guest';
            const { token, user } = createOrGetUser(`${provider}_user@party.local`, '123456', `${provider.toUpperCase()} User`);

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                token,
                user: {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    image: user.avatar_url,
                    avatar_url: user.avatar_url
                }
            }));
        });
        return;
    }

    // Get current session
    if (pathname === '/api/auth/get-session') {
        const authHeader = req.headers.authorization;
        const user = getUserByToken(authHeader);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (user) {
            res.end(JSON.stringify({
                session: { id: 'sess_1', userId: user.id },
                user: {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    image: user.avatar_url,
                    avatar_url: user.avatar_url
                }
            }));
        } else {
            res.end(JSON.stringify({ session: null, user: null }));
        }
        return;
    }

    // /api/me (Bearer auth)
    if (pathname === '/api/me') {
        const authHeader = req.headers.authorization;
        const user = getUserByToken(authHeader);

        if (!user) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Unauthorized' } }));
            return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            user: {
                id: user.id,
                email: user.email,
                name: user.name,
                image: user.avatar_url,
                avatar_url: user.avatar_url
            }
        }));
        return;
    }

    // Sign out
    if (pathname === '/api/auth/sign-out') {
        const authHeader = req.headers.authorization;
        if (authHeader) {
            const cleanToken = authHeader.replace(/^Bearer\s+/i, '').trim();
            sessions.delete(cleanToken);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
        return;
    }

    // Default welcome / status route
    if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
            <!DOCTYPE html>
            <html>
            <head>
                <title>Monochrome Party Server</title>
                <style>
                    body { font-family: system-ui, sans-serif; background: #121212; color: #fff; text-align: center; padding: 40px; }
                    .card { background: #1e1e1e; border: 1px solid #333; border-radius: 12px; padding: 30px; max-width: 500px; margin: 0 auto; }
                    h1 { margin-top: 0; color: #4ade80; }
                    .badge { background: #166534; color: #4ade80; padding: 4px 12px; border-radius: 99px; font-size: 14px; font-weight: bold; }
                    code { background: #2a2a2a; padding: 3px 8px; border-radius: 6px; font-size: 15px; color: #38bdf8; }
                </style>
            </head>
            <body>
                <div class="card">
                    <h1>Monochrome Party Server</h1>
                    <p><span class="badge">ONLINE</span></p>
                    <p>Servidor propio de Autenticaci&oacute;n y Listening Parties activo.</p>
                    <p>Endpoint HTTP: <code>/health</code></p>
                    <p>Endpoint WebSocket: <code>/api/parties/ws</code></p>
                    <p style="margin-top:20px; font-size: 13px; color: #888;">Listo para conectar tu cliente y el de tus amigos.</p>
                </div>
            </body>
            </html>
        `);
        return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not Found' } }));
}

// --- Listening Parties State ---
// partyId -> { id, name, hostToken, hostMemberId, current_track, is_playing, playback_time, playback_timestamp, queue, expand, members: Map(), messages: [], requests: [] }
const parties = new Map();
const socketToMember = new Map(); // ws -> { partyId, memberId }

function generatePartyId() {
    return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function sanitizeParty(party) {
    return {
        id: party.id,
        name: party.name,
        hostToken: party.hostToken,
        current_track: party.current_track,
        is_playing: party.is_playing,
        playback_time: party.playback_time,
        playback_timestamp: party.playback_timestamp,
        queue: party.queue,
        expand: party.expand
    };
}

function getMembersList(party) {
    return Array.from(party.members.values()).map(m => ({
        id: m.id,
        name: m.name,
        avatar_url: m.avatar_url,
        is_host: m.is_host,
        typing_until: m.typing_until || 0
    }));
}

function broadcastToParty(party, msg, excludeWs = null) {
    const json = JSON.stringify(msg);
    for (const member of party.members.values()) {
        if (member.ws && member.ws !== excludeWs && member.ws.readyState === 1 /* OPEN */) {
            try {
                member.ws.send(json);
            } catch (err) {
                console.error('Error broadcasting to member:', member.id, err);
            }
        }
    }
}

function sendMsg(ws, data) {
    if (ws.readyState === 1 /* OPEN */) {
        ws.send(JSON.stringify(data));
    }
}

// --- WebSocket Server ---
const wss = new WebSocketServer({ noServer: true });

function handleUpgrade(request, socket, head) {
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    if (url.pathname === '/api/parties/ws' || url.pathname === '/api/parties/ws/') {
        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request);
        });
    } else {
        socket.destroy();
    }
}

wss.on('connection', (ws) => {
    console.log('[WS] Cliente conectado');

    ws.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch (e) {
            console.error('[WS] Mensaje inválido:', e);
            return;
        }

        const { type, payload = {}, requestId } = msg;

        // 1. CREATE PARTY
        if (type === 'create') {
            const partyId = generatePartyId();
            const memberId = payload.memberId || ('mem_' + Date.now().toString(36));
            const profile = payload.profile || {};
            const hostName = profile.name || 'Host';
            const hostAvatar = profile.avatar_url || `https://api.dicebear.com/9.x/identicon/svg?seed=${encodeURIComponent(hostName)}`;

            const playback = payload.playback || {};
            const party = {
                id: partyId,
                name: payload.name || `${hostName}'s Party`,
                hostToken: payload.hostToken || ('tok_' + Math.random().toString(36)),
                hostMemberId: memberId,
                current_track: playback.current_track || null,
                is_playing: !!playback.is_playing,
                playback_time: playback.playback_time || 0,
                playback_timestamp: playback.playback_timestamp || Date.now(),
                queue: playback.queue || [],
                expand: {
                    host: {
                        display_name: hostName,
                        username: hostName
                    }
                },
                members: new Map(),
                messages: [],
                requests: []
            };

            const hostMember = {
                id: memberId,
                name: hostName,
                avatar_url: hostAvatar,
                is_host: true,
                typing_until: 0,
                ws
            };

            party.members.set(memberId, hostMember);
            parties.set(partyId, party);
            socketToMember.set(ws, { partyId, memberId });

            console.log(`[Party] Creada sala ${partyId} por "${hostName}" (${memberId})`);

            sendMsg(ws, {
                requestId,
                party: sanitizeParty(party),
                memberId,
                isHost: true,
                members: getMembersList(party),
                messages: party.messages,
                requests: party.requests
            });
            return;
        }

        // 2. JOIN PARTY
        if (type === 'join') {
            const partyId = (payload.partyId || '').trim().toUpperCase();
            const party = parties.get(partyId);

            if (!party) {
                console.warn(`[Party] Intento de unirse a sala inexistente: ${partyId}`);
                sendMsg(ws, {
                    requestId,
                    type: 'error',
                    error: `Listening party "${partyId}" not found or has ended.`
                });
                return;
            }

            const memberId = payload.memberId || ('mem_' + Date.now().toString(36));
            const isHost = (payload.hostToken && payload.hostToken === party.hostToken) || party.hostMemberId === memberId;
            const profile = payload.profile || {};
            const memberName = profile.name || (isHost ? 'Host' : 'Guest');
            const memberAvatar = profile.avatar_url || `https://api.dicebear.com/9.x/identicon/svg?seed=${encodeURIComponent(memberName)}`;

            const member = {
                id: memberId,
                name: memberName,
                avatar_url: memberAvatar,
                is_host: isHost,
                typing_until: 0,
                ws
            };

            party.members.set(memberId, member);
            socketToMember.set(ws, { partyId, memberId });

            console.log(`[Party] "${memberName}" se unió a ${partyId} (Total miembros: ${party.members.size})`);

            // Snapshot response para el que se une
            sendMsg(ws, {
                requestId,
                party: sanitizeParty(party),
                memberId,
                isHost,
                members: getMembersList(party),
                messages: party.messages,
                requests: party.requests
            });

            // Notificar a todos los demás en la sala sobre la lista de miembros actualizada
            broadcastToParty(party, {
                type: 'members',
                members: getMembersList(party)
            }, ws);
            return;
        }

        // Para los demás mensajes, obtenemos la sala del socket
        const mapping = socketToMember.get(ws);
        if (!mapping) return;
        const party = parties.get(mapping.partyId);
        if (!party) return;
        const member = party.members.get(mapping.memberId);
        if (!member) return;

        // 3. PLAYBACK SYNC (Del anfitrión a los invitados)
        if (type === 'playback') {
            party.current_track = payload.current_track;
            party.is_playing = payload.is_playing;
            party.playback_time = payload.playback_time;
            party.playback_timestamp = payload.playback_timestamp || Date.now();
            if (Array.isArray(payload.queue) && payload.syncQueue) {
                party.queue = payload.queue;
            }

            // Retransmitir a los invitados
            broadcastToParty(party, {
                type: 'party',
                party: sanitizeParty(party)
            }, ws);
            return;
        }

        // 3.1 QUEUE: ADD SONG (Cualquier miembro o anfitrión puede añadir a la cola)
        if (type === 'queue:add') {
            if (!payload.track) return;
            const track = payload.track;
            const queueItem = {
                queueId: 'q_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 5),
                ...track,
                requestedBy: member.name || 'Miembro',
                requestedById: member.id,
                addedAt: Date.now()
            };

            if (!Array.isArray(party.queue)) {
                party.queue = [];
            }

            const hadNoTrack = !party.current_track;
            if (hadNoTrack) {
                party.current_track = queueItem;
                party.is_playing = true;
                party.playback_time = 0;
                party.playback_timestamp = Date.now();
            } else {
                party.queue.push(queueItem);
            }

            // También mantener party.requests sincronizado para compatibilidad
            party.requests.push({
                id: queueItem.queueId,
                track: queueItem,
                requested_by: member.name,
                requestedBy: member.name,
                timestamp: Date.now()
            });
            if (party.requests.length > 50) party.requests.shift();

            // Mensaje de sistema en el chat
            const chatMsg = {
                id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                sender: {
                    id: 'system',
                    name: 'Party',
                    avatar_url: `https://api.dicebear.com/9.x/bottts/svg?seed=party`
                },
                content: `🎵 ${member.name} agregó "${track.title || 'una canción'}" ${hadNoTrack ? 'a reproducir ahora' : 'a la cola'}`,
                timestamp: Date.now()
            };
            party.messages.push(chatMsg);
            if (party.messages.length > 100) party.messages.shift();

            broadcastToParty(party, {
                type: 'party',
                party: sanitizeParty(party)
            });
            broadcastToParty(party, {
                type: 'requests',
                requests: party.requests
            });
            broadcastToParty(party, {
                type: 'message',
                message: chatMsg
            });
            return;
        }

        // 3.2 QUEUE: REMOVE SONG
        if (type === 'queue:remove') {
            const queueId = payload.queueId;
            const trackId = payload.trackId;
            if (!Array.isArray(party.queue)) party.queue = [];

            const itemToRemove = party.queue.find(q => q.queueId === queueId || (trackId && (q.id === trackId || q.trackId === trackId)));
            if (itemToRemove && (member.is_host || itemToRemove.requestedById === member.id)) {
                party.queue = party.queue.filter(q => q !== itemToRemove);
                party.requests = party.requests.filter(r => r.id !== queueId && r.track?.id !== trackId);
                broadcastToParty(party, {
                    type: 'party',
                    party: sanitizeParty(party)
                });
                broadcastToParty(party, {
                    type: 'requests',
                    requests: party.requests
                });
            }
            return;
        }

        // 3.3 QUEUE: NEXT / ADVANCE
        if (type === 'queue:next' || type === 'playback:next') {
            if (!Array.isArray(party.queue)) party.queue = [];

            if (party.queue.length > 0) {
                const nextTrack = party.queue.shift();
                party.requests = party.requests.filter(r => r.id !== nextTrack.queueId);
                party.current_track = nextTrack;
                party.is_playing = true;
                party.playback_time = 0;
                party.playback_timestamp = Date.now();
            } else {
                party.current_track = null;
                party.is_playing = false;
                party.playback_time = 0;
                party.playback_timestamp = Date.now();
            }

            broadcastToParty(party, {
                type: 'party',
                party: sanitizeParty(party)
            });
            broadcastToParty(party, {
                type: 'requests',
                requests: party.requests
            });
            return;
        }

        // 3.4 QUEUE: PLAY SPECIFIC NOW (Host only)
        if (type === 'queue:play_now') {
            const queueId = payload.queueId;
            if (member.is_host && Array.isArray(party.queue)) {
                const itemIndex = party.queue.findIndex(q => q.queueId === queueId);
                if (itemIndex !== -1) {
                    const [targetTrack] = party.queue.splice(itemIndex, 1);
                    party.requests = party.requests.filter(r => r.id !== targetTrack.queueId);
                    party.current_track = targetTrack;
                    party.is_playing = true;
                    party.playback_time = 0;
                    party.playback_timestamp = Date.now();
                    broadcastToParty(party, {
                        type: 'party',
                        party: sanitizeParty(party)
                    });
                    broadcastToParty(party, {
                        type: 'requests',
                        requests: party.requests
                    });
                }
            }
            return;
        }

        // 4. CHAT MESSAGE
        if (type === 'chat') {
            if (!payload.content || !payload.content.trim()) return;

            const chatMsg = {
                id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                sender: {
                    id: member.id,
                    name: member.name,
                    avatar_url: member.avatar_url
                },
                content: payload.content.trim(),
                timestamp: Date.now()
            };

            party.messages.push(chatMsg);
            if (party.messages.length > 100) party.messages.shift();

            broadcastToParty(party, {
                type: 'message',
                message: chatMsg
            });
            return;
        }

        // 5. TYPING INDICATOR
        if (type === 'typing') {
            member.typing_until = payload.typing_until || 0;
            broadcastToParty(party, {
                type: 'members',
                members: getMembersList(party)
            });
            return;
        }

        // 6. SONG REQUEST (Compatibilidad con versiones anteriores)
        if (type === 'request') {
            if (!payload.track) return;
            const track = payload.track;
            const queueItem = {
                queueId: 'q_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
                ...track,
                requestedBy: member.name,
                requestedById: member.id,
                timestamp: Date.now()
            };
            if (!Array.isArray(party.queue)) party.queue = [];
            const hadNoTrack = !party.current_track;
            if (hadNoTrack) {
                party.current_track = queueItem;
                party.is_playing = true;
                party.playback_time = 0;
                party.playback_timestamp = Date.now();
            } else {
                party.queue.push(queueItem);
            }
            const reqItem = {
                id: queueItem.queueId,
                track: queueItem,
                requested_by: member.name,
                requestedBy: member.name,
                timestamp: Date.now()
            };
            party.requests.push(reqItem);
            if (party.requests.length > 50) party.requests.shift();

            broadcastToParty(party, {
                type: 'party',
                party: sanitizeParty(party)
            });
            broadcastToParty(party, {
                type: 'requests',
                requests: party.requests
            });
            return;
        }

        // 7. REMOVE SONG REQUEST
        if (type === 'request:remove') {
            if (!payload.requestId) return;
            party.requests = party.requests.filter(r => r.id !== payload.requestId);
            if (Array.isArray(party.queue)) {
                party.queue = party.queue.filter(q => q.queueId !== payload.requestId);
            }
            broadcastToParty(party, {
                type: 'party',
                party: sanitizeParty(party)
            });
            broadcastToParty(party, {
                type: 'requests',
                requests: party.requests
            });
            return;
        }

        // 8. HEARTBEAT
        if (type === 'heartbeat') {
            // Keep-alive silencioso
            return;
        }

        // 9. LEAVE PARTY
        if (type === 'leave') {
            if (payload.end || member.is_host) {
                console.log(`[Party] Anfitrión cerró la sala ${party.id}`);
                broadcastToParty(party, { type: 'ended' });
                parties.delete(party.id);
            } else {
                console.log(`[Party] "${member.name}" salió de ${party.id}`);
                party.members.delete(member.id);
                broadcastToParty(party, {
                    type: 'members',
                    members: getMembersList(party)
                });
            }
            socketToMember.delete(ws);
            return;
        }
    });

    ws.on('close', () => {
        const mapping = socketToMember.get(ws);
        if (!mapping) return;
        socketToMember.delete(ws);

        const party = parties.get(mapping.partyId);
        if (!party) return;

        const member = party.members.get(mapping.memberId);
        if (!member) return;

        console.log(`[WS] Desconectado "${member.name}" de la sala ${party.id}`);

        if (member.is_host) {
            // Dar gracia de 10 segundos antes de cerrar si el host se desconectó
            setTimeout(() => {
                const current = parties.get(party.id);
                if (current && (!current.members.get(member.id)?.ws || current.members.get(member.id)?.ws.readyState !== 1)) {
                    console.log(`[Party] Host no volvió, terminando sala ${party.id}`);
                    broadcastToParty(party, { type: 'ended' });
                    parties.delete(party.id);
                }
            }, 10000);
        } else {
            party.members.delete(member.id);
            broadcastToParty(party, {
                type: 'members',
                members: getMembersList(party)
            });
        }
    });
});

const server = http.createServer(handleHttpRequest);
server.on('upgrade', handleUpgrade);

server.listen(PRIMARY_PORT, '0.0.0.0', () => {
    console.log(`=======================================================`);
    console.log(` Monochrome Auth & Listening Parties Server`);
    console.log(` Corriendo en puerto primario: ${PRIMARY_PORT}`);
    console.log(` Health check: /health`);
    console.log(` WebSocket:    /api/parties/ws`);
    console.log(`=======================================================`);
});

// Listener secundario en puertos estándar (8080, 3001) para garantizar que Railway o local siempre respondan
const OTHER_PORTS = [8080, 3001].filter(p => p !== PRIMARY_PORT);
for (const secPort of OTHER_PORTS) {
    try {
        const secServer = http.createServer(handleHttpRequest);
        secServer.on('upgrade', handleUpgrade);
        secServer.listen(secPort, '0.0.0.0', () => {
            console.log(`[MultiPort] También escuchando en puerto secundario: ${secPort}`);
        }).on('error', (err) => {
            console.log(`[MultiPort] Puerto ${secPort} omitido (${err.message})`);
        });
    } catch (_e) {}
}
