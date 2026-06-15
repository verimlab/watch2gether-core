/**
 * Copyright (c) 2026 Team Lumino
 * Licensed under the Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)
 * For details, see the LICENSE file in the root of this repository or visit:
 * https://creativecommons.org/licenses/by-nc/4.0/
 */

import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import admin from 'firebase-admin';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import http, { createServer } from 'http';
import https from 'https';
import { Server } from 'socket.io';
import { spawn, execSync } from 'child_process';
import dns from 'dns';
import { promisify } from 'util';
import { extractVideoUrl, getYummyAnimePlayers, resolveYummyAnimeEmbed } from './extractor.js';

interface RoomParticipant {
  userId: string;
  socketId: string;
  name: string;
  photoURL?: string;
  isBuffering?: boolean;
  isTyping?: boolean;
}

interface RoomVideoState {
  url: string | null;
  isPlaying: boolean;
  currentTime: number;
  lastUpdated: number;
  isCaching?: boolean;
  metadata?: any;
  originalUrl?: string | null;
  subtitles?: { id: string; label: string; content?: string; src?: string }[];
}

interface PlaylistItem {
  id: string;
  url: string;
  title: string;
  addedBy: string;
}

interface Room {
  code: string;
  participants: Map<string, RoomParticipant>;
  videoState: RoomVideoState;
  screenShareHost?: string | null;
  hostId: string;
  controlMode: 'all' | 'host';
  playlist: PlaylistItem[];
  visibility: 'public' | 'friends' | 'private';
  deletionTimeout?: NodeJS.Timeout;
}

// In-memory room storage: roomCode -> Room
const rooms = new Map<string, Room>();

// Track socket connections per user UID: uid -> Set of socketIds
const userSockets = new Map<string, Set<string>>();

// Load environment variables
dotenv.config();

const app = express();
const port = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());

// Setup HTTP server wrapper for WebSockets
const server = createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e7, // 10MB payload limit
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  }
});

// Setup __dirname in ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);



function cleanYouTubeUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    if (urlObj.hostname.includes('youtube.com') || urlObj.hostname.includes('youtu.be')) {
      const videoId = urlObj.searchParams.get('v');
      const timeParam = urlObj.searchParams.get('t');

      if (videoId) {
        urlObj.search = '';
        urlObj.searchParams.set('v', videoId);
        if (timeParam) {
          urlObj.searchParams.set('t', timeParam);
        }
        return urlObj.toString();
      }

      if (urlObj.hostname.includes('youtu.be')) {
        const timeParam = urlObj.searchParams.get('t');
        urlObj.search = '';
        if (timeParam) {
          urlObj.searchParams.set('t', timeParam);
        }
        return urlObj.toString();
      }
    }
  } catch (err) {
    // ignore
  }
  return url;
}

const dnsLookup = promisify(dns.lookup);

async function isValidPublicUrl(urlString: string): Promise<boolean> {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const hostname = parsed.hostname;
    if (!hostname) return false;

    // Check if hostname is an IP address or domain
    let ip: string;
    try {
      const lookupResult = await dnsLookup(hostname);
      ip = lookupResult.address;
    } catch (err) {
      // If DNS lookup fails, it's not a valid reachable public host
      return false;
    }

    if (ip === 'localhost' || ip === '::1' || ip === '0.0.0.0') {
      return false;
    }

    const ipv4Parts = ip.split('.').map(Number);
    if (ipv4Parts.length === 4 && !ipv4Parts.some(isNaN)) {
      const [p1, p2] = ipv4Parts;
      // 127.0.0.0/8
      if (p1 === 127) return false;
      // 10.0.0.0/8
      if (p1 === 10) return false;
      // 172.16.0.0/12
      if (p1 === 172 && p2 >= 16 && p2 <= 31) return false;
      // 192.168.0.0/16
      if (p1 === 192 && p2 === 168) return false;
      // 169.254.0.0/16
      if (p1 === 169 && p2 === 254) return false;
    }

    if (ip.startsWith('fe80:') || ip.startsWith('fc00:') || ip.startsWith('fd00:')) {
      return false;
    }

    return true;
  } catch (err) {
    return false;
  }
}

// Initialize Firebase Admin SDK
let firebaseAdminInitialized = false;

if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    firebaseAdminInitialized = true;
    console.log('[firebase-admin]: Initialized successfully with FIREBASE_SERVICE_ACCOUNT environment variable.');
  } catch (err) {
    console.error('[firebase-admin]: Failed to parse FIREBASE_SERVICE_ACCOUNT environment variable:', err);
  }
} else {
  const serviceAccountPath = path.resolve(__dirname, '../firebase-service-account.json');
  if (fs.existsSync(serviceAccountPath)) {
    try {
      const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount)
      });
      firebaseAdminInitialized = true;
      console.log('[firebase-admin]: Initialized successfully with service account file.');
    } catch (err) {
      console.error('[firebase-admin]: Failed to parse service account key file:', err);
    }
  } else {
    console.warn('[firebase-admin]: Warning: Neither FIREBASE_SERVICE_ACCOUNT env variable nor firebase-service-account.json found. Discord/Telegram auth features will fail until it is added.');
  }
}

async function updateUserStatus(uid: string, status: 'online' | 'offline' | 'in-room', activeRoomCode: string | null = null) {
  if (!firebaseAdminInitialized) return;
  try {
    const db = admin.firestore();
    const updateData: any = { status };
    if (status === 'offline') {
      updateData.activeRoomCode = null;
    } else if (activeRoomCode !== null) {
      updateData.activeRoomCode = activeRoomCode;
    }
    await db.collection('users').doc(uid).set(updateData, { merge: true });
    console.log(`[firestore]: Updated user ${uid} status to ${status}`);
  } catch (err: any) {
    console.error(`[firestore]: Failed to update user ${uid} status:`, err.message);
  }
}

// Verification helper for Telegram signature
function verifyTelegramAuth(data: any, botToken: string): boolean {
  const { hash, ...fields } = data;
  if (!hash) return false;

  const dataCheckString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');

  const secretKey = crypto.createHash('sha256').update(botToken).digest();

  const calculatedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const authDate = parseInt(data.auth_date);
  const now = Math.floor(Date.now() / 1000);
  if (now - authDate > 86400) {
    console.warn('[telegram-auth]: Auth date is older than 24 hours');
    return false;
  }

  return calculatedHash === hash;
}

// Basic API routes
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Backend server is running smoothly',
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/video/players', async (req, res) => {
  const { url } = req.body;
  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  try {
    const players = await getYummyAnimePlayers(cleanYouTubeUrl(url));
    res.json({ players });
  } catch (err: any) {
    console.error('[players]: Failed to inspect video players:', err.message);
    res.status(500).json({ error: 'Failed to inspect video players' });
  }
});

// Discord OAuth2 Auth Endpoint
app.post('/api/auth/discord', async (req, res) => {
  const { code, redirectUri: clientRedirectUri } = req.body;
  if (!code) {
    return res.status(400).json({ error: 'Code parameter is required' });
  }

  if (!firebaseAdminInitialized) {
    return res.status(500).json({
      error: 'Firebase Admin is not initialized. Please ensure firebase-service-account.json is present in the backend directory.'
    });
  }

  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  const redirectUri = clientRedirectUri || process.env.DISCORD_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri || clientId === 'PLACEHOLDER_CLIENT_ID') {
    return res.status(500).json({
      error: 'Discord OAuth credentials (DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI) are not configured in backend .env'
    });
  }

  try {
    const tokenResponse = await axios.post(
      'https://discord.com/api/oauth2/token',
      new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );

    const { access_token } = tokenResponse.data;

    const userResponse = await axios.get('https://discord.com/api/users/@me', {
      headers: {
        Authorization: `Bearer ${access_token}`,
      },
    });

    const discordUser = userResponse.data;

    const uid = `discord:${discordUser.id}`;

    const avatarUrl = discordUser.avatar
      ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png`
      : `https://cdn.discordapp.com/embed/avatars/${parseInt(discordUser.id) % 5}.png`;

    try {
      await admin.auth().updateUser(uid, {
        displayName: discordUser.username,
        email: discordUser.email || undefined,
        photoURL: avatarUrl,
      });
    } catch (authErr: any) {
      if (authErr.code === 'auth/user-not-found') {
        await admin.auth().createUser({
          uid,
          displayName: discordUser.username,
          email: discordUser.email || undefined,
          photoURL: avatarUrl,
        });
      } else {
        throw authErr;
      }
    }

    const customToken = await admin.auth().createCustomToken(uid);

    res.json({
      customToken,
      user: {
        uid,
        displayName: discordUser.username,
        email: discordUser.email || null,
        photoURL: avatarUrl,
      }
    });

  } catch (err: any) {
    console.error('Error exchanging Discord code:', err.response?.data || err.message);
    res.status(500).json({
      error: 'Failed to authenticate with Discord',
      details: err.response?.data || err.message
    });
  }
});

// Yandex OAuth2 Auth Endpoint
app.post('/api/auth/yandex', async (req, res) => {
  const { code } = req.body;
  if (!code) {
    return res.status(400).json({ error: 'Code parameter is required' });
  }

  if (!firebaseAdminInitialized) {
    return res.status(500).json({
      error: 'Firebase Admin is not initialized. Please ensure firebase-service-account.json is present in the backend directory.'
    });
  }

  const clientId = process.env.YANDEX_CLIENT_ID;
  const clientSecret = process.env.YANDEX_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(500).json({
      error: 'Yandex OAuth credentials (YANDEX_CLIENT_ID, YANDEX_CLIENT_SECRET) are not configured in backend .env'
    });
  }

  try {
    const tokenResponse = await axios.post(
      'https://oauth.yandex.ru/token',
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: clientSecret,
      }),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );

    const { access_token } = tokenResponse.data;

    const userResponse = await axios.get('https://login.yandex.ru/info?format=json', {
      headers: {
        Authorization: `OAuth ${access_token}`,
      },
    });

    const yandexUser = userResponse.data;

    const uid = `yandex:${yandexUser.id}`;
    const displayName = yandexUser.real_name || yandexUser.display_name || yandexUser.login;

    const avatarUrl = yandexUser.default_avatar_id
      ? `https://avatars.yandex.net/get-yapic/${yandexUser.default_avatar_id}/islands-200`
      : `https://api.dicebear.com/7.x/bottts/svg?seed=${yandexUser.id}`;

    try {
      await admin.auth().updateUser(uid, {
        displayName: displayName,
        email: yandexUser.default_email || undefined,
        photoURL: avatarUrl,
      });
    } catch (authErr: any) {
      if (authErr.code === 'auth/user-not-found') {
        await admin.auth().createUser({
          uid,
          displayName: displayName,
          email: yandexUser.default_email || undefined,
          photoURL: avatarUrl,
        });
      } else {
        throw authErr;
      }
    }

    const customToken = await admin.auth().createCustomToken(uid);

    res.json({
      customToken,
      user: {
        uid,
        displayName: displayName,
        email: yandexUser.default_email || null,
        photoURL: avatarUrl,
      }
    });

  } catch (err: any) {
    console.error('Error exchanging Yandex code:', err.response?.data || err.message);
    res.status(500).json({
      error: 'Failed to authenticate with Yandex',
      details: err.response?.data || err.message
    });
  }
});

// Telegram Widget Auth Endpoint
app.post('/api/auth/telegram', async (req, res) => {
  const telegramData = req.body;

  if (!telegramData || !telegramData.hash || !telegramData.id) {
    return res.status(400).json({ error: 'Missing required Telegram parameters' });
  }

  if (!firebaseAdminInitialized) {
    return res.status(500).json({
      error: 'Firebase Admin is not initialized. Please ensure firebase-service-account.json is present in the backend directory.'
    });
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken || botToken === 'PLACEHOLDER_BOT_TOKEN') {
    return res.status(500).json({
      error: 'Telegram Bot Token is not configured in backend .env'
    });
  }

  const isValid = verifyTelegramAuth(telegramData, botToken);
  if (!isValid) {
    return res.status(401).json({ error: 'Telegram authentication signature verification failed' });
  }

  try {
    const uid = `telegram:${telegramData.id}`;

    const displayName = telegramData.username
      ? telegramData.username
      : [telegramData.first_name, telegramData.last_name].filter(Boolean).join(' ');

    const avatarUrl = telegramData.photo_url || null;

    try {
      await admin.auth().updateUser(uid, {
        displayName,
        photoURL: avatarUrl || undefined,
      });
    } catch (authErr: any) {
      if (authErr.code === 'auth/user-not-found') {
        await admin.auth().createUser({
          uid,
          displayName,
          photoURL: avatarUrl || undefined,
        });
      } else {
        throw authErr;
      }
    }

    const customToken = await admin.auth().createCustomToken(uid);

    res.json({
      customToken,
      user: {
        uid,
        displayName,
        photoURL: avatarUrl,
      }
    });

  } catch (err: any) {
    console.error('Error generating Telegram custom token:', err.message);
    res.status(500).json({
      error: 'Failed to authenticate with Telegram',
      details: err.message
    });
  }
});

/* ==========================================================================
   Video Downloader API & File Serving
   ========================================================================== */


let ytDlpExecutablePath = '';
let ytDlpPromise: Promise<string> | null = null;

async function ensureYtDlpBinary(): Promise<string> {
  if (ytDlpExecutablePath) return ytDlpExecutablePath;
  if (ytDlpPromise) return ytDlpPromise;

  ytDlpPromise = (async () => {
    let binaryName = 'yt-dlp';
    let downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

    if (process.platform === 'win32') {
      binaryName = 'yt-dlp.exe';
      downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
    } else if (process.platform === 'darwin') {
      binaryName = 'yt-dlp_macos';
      downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';
    }

    const localPath = path.resolve(__dirname, '../', binaryName);

    // 1. Check if the local platform-specific binary exists
    if (fs.existsSync(localPath)) {
      console.log(`[yt-dlp]: Using local binary at ${localPath}`);
      return localPath;
    }

    // 2. Try to download it
    try {
      console.log(`[yt-dlp]: Local binary not found at ${localPath}. Attempting to download from ${downloadUrl}...`);
      const response = await axios({
        method: 'GET',
        url: downloadUrl,
        responseType: 'stream',
      });

      const writer = fs.createWriteStream(localPath);
      response.data.pipe(writer);

      await new Promise<void>((resolve, reject) => {
        writer.on('finish', resolve);
        writer.on('error', (err) => {
          writer.close();
          reject(err);
        });
      });

      // Make it executable on Unix/macOS
      if (process.platform !== 'win32') {
        fs.chmodSync(localPath, 0o755);
      }

      console.log(`[yt-dlp]: Successfully downloaded and prepared binary at ${localPath}`);
      return localPath;
    } catch (err: any) {
      console.error(`[yt-dlp]: Failed to download binary:`, err.message);

      // 3. Fallback: check if 'yt-dlp' is globally installed and available in PATH
      try {
        const execName = 'yt-dlp';
        const checkCmd = process.platform === 'win32' ? 'where yt-dlp' : 'which yt-dlp';
        execSync(checkCmd, { stdio: 'ignore' });
        console.log(`[yt-dlp]: Fallback to system-wide 'yt-dlp' binary found in PATH`);
        return execName;
      } catch (pathErr) {
        console.error(`[yt-dlp]: System-wide 'yt-dlp' not found in PATH.`);
        throw new Error(`Failed to find or download yt-dlp executable. Platform: ${process.platform}. Error: ${err.message}`);
      }
    }
  })();

  try {
    const res = await ytDlpPromise;
    ytDlpExecutablePath = res;
    return res;
  } catch (err) {
    ytDlpPromise = null; // Reset promise on error to allow retry
    throw err;
  }
}

async function getDirectUrl(url: string, overrideId?: string, overrideHash?: string, translationId?: string, season?: string, episode?: string, playerId?: string): Promise<{ directUrl: string; metadata?: any }> {
  let ytDlpSourceUrl = url;
  let selectedYummyPlayer: any = null;

  // Try custom extractor first if applicable
  try {
    const result = await extractVideoUrl(url, overrideId, overrideHash, translationId, season, episode, playerId);
    if (result && result.directUrl) {
      console.log(`[extractor]: Successfully extracted via custom extractor: ${result.directUrl}`);
      return { directUrl: result.directUrl, metadata: result.metadata };
    }
  } catch (err: any) {
    if (!err.message.includes('is not natively supported')) {
      console.error(`[extractor]: Custom extraction failed for ${url}:`, err.message);
      throw err;
    }

    try {
      const parsedFallbackUrl = new URL(url);
      if (playerId && (parsedFallbackUrl.hostname.includes('yummyanime.tv') || parsedFallbackUrl.hostname.includes('yummyanime'))) {
        const { embedUrl, player } = await resolveYummyAnimeEmbed(url, playerId);
        ytDlpSourceUrl = embedUrl;
        selectedYummyPlayer = player;
        console.log(`[extractor]: Using selected YummyAnime ${player.provider} embed for yt-dlp: ${ytDlpSourceUrl}`);
      }
    } catch (fallbackErr: any) {
      console.warn(`[extractor]: Failed to resolve selected YummyAnime embed for yt-dlp: ${fallbackErr.message}`);
    }
  }

  const ytDlpPath = await ensureYtDlpBinary();

  return new Promise<{ directUrl: string; metadata?: any }>((resolve, reject) => {
    console.log(`[extractor]: Extracting direct URL for ${ytDlpSourceUrl}`);

    const ytProcess = spawn(ytDlpPath, [
      '-j',
      '-f', 'best[height<=1080][ext=mp4][protocol^=http]/best[height<=1080][ext=mp4]/best[height<=1080]',
      '--no-playlist',
      ytDlpSourceUrl
    ]);

    let stdoutData = '';
    let stderrData = '';

    ytProcess.stdout.on('data', (data) => {
      stdoutData += data.toString();
    });

    ytProcess.stderr.on('data', (data) => {
      stderrData += data.toString();
    });

    ytProcess.on('close', (code) => {
      if (code === 0) {
        try {
          const info = JSON.parse(stdoutData.trim());
          const directUrl = info.url || '';
          if (directUrl) {
            const extractedSubs: any[] = [];

            const processSubs = (subDict: any, isAuto: boolean) => {
              if (!subDict) return;
              for (const lang of Object.keys(subDict)) {
                const tracks = subDict[lang];
                const bestTrack = tracks.find((t: any) => t.ext === 'vtt') || tracks.find((t: any) => t.ext === 'srt') || tracks[0];
                if (bestTrack && bestTrack.url) {
                  const label = `${lang.toUpperCase()}${isAuto ? ' (Авто)' : ''}`;
                  extractedSubs.push({
                    id: `yt-dlp-${lang}-${isAuto ? 'auto' : 'manual'}`,
                    label,
                    lang,
                    src: `/api/video/proxy?url=${encodeURIComponent(bestTrack.url)}&originalUrl=${encodeURIComponent(url)}`
                  });
                }
              }
            };

            processSubs(info.subtitles, false);
            processSubs(info.automatic_captions, true);

            resolve({
              directUrl,
              metadata: {
                title: info.title || url,
                selectedPlayerId: selectedYummyPlayer?.id,
                selectedPlayerProvider: selectedYummyPlayer?.provider,
                selectedPlayerTitle: selectedYummyPlayer?.title,
                subtitles: extractedSubs
              }
            });
          } else {
            reject(new Error('No URL returned by yt-dlp'));
          }
        } catch (err: any) {
          reject(new Error(`Failed to parse yt-dlp metadata: ${err.message}`));
        }
      } else {
        console.error(`[extractor]: Failed with code ${code}. Stderr: ${stderrData}`);
        reject(new Error(`yt-dlp extraction failed with code ${code}`));
      }
    });
  });
}

function resolveUrl(baseUrl: string, relativeUrl: string): string {
  try {
    return new URL(relativeUrl, baseUrl).toString();
  } catch (err) {
    return relativeUrl;
  }
}

const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });

function shouldSelfHeal(err: any): boolean {
  if (err.response) {
    const status = err.response.status;
    return status === 401 || status === 403 || status === 404 || status === 410 || status >= 500;
  }
  return true; // network reset or timeout
}

async function handleSelfHealing(decodedUrl: string, originalUrl: string, roomCode: string, freshDirectUrl: string) {
  const freshIsM3U8 = freshDirectUrl.includes('.m3u8');
  const freshProxyPath = freshIsM3U8 ? '/api/video/proxy/playlist.m3u8' : '/api/video/proxy/video.mp4';

  const updateRoomState = (r: Room, code: string) => {
    const freshProxyUrl = `${freshProxyPath}?url=${encodeURIComponent(freshDirectUrl)}&originalUrl=${encodeURIComponent(originalUrl)}&roomCode=${code}`;

    // Calculate current running seek time
    const currentSeekTime = r.videoState.currentTime + getRoomElapsedSeconds(r);

    r.videoState.url = freshProxyUrl;
    r.videoState.currentTime = currentSeekTime;
    r.videoState.lastUpdated = Date.now();

    console.log(`[proxy]: Self-healing updated room ${code} to: ${freshProxyUrl} (time: ${currentSeekTime}s)`);
    io.to(code).emit('video-changed', { videoState: r.videoState });
  };

  if (roomCode) {
    const r = rooms.get(roomCode);
    if (r) {
      updateRoomState(r, roomCode);
    }
  } else {
    // Fallback: search all rooms by decodedUrl
    for (const [code, r] of rooms.entries()) {
      if (r.videoState.url && r.videoState.url.includes(encodeURIComponent(decodedUrl))) {
        updateRoomState(r, code);
      }
    }
  }
}

// Proxy endpoint to bypass CORS and IP lock for video streaming (supports progressive files and HLS M3U8 playlists)
app.get('/api/video/proxy*', async (req, res) => {
  const { url, originalUrl } = req.query;
  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }

  const roomCode = req.query.roomCode as string || '';
  const roomCodeParam = roomCode ? `&roomCode=${encodeURIComponent(roomCode)}` : '';

  const decodedUrl = decodeURIComponent(url as string);
  console.log(`[proxy]: Request for ${req.path} -> target: ${decodedUrl}`);

  const isValid = await isValidPublicUrl(decodedUrl);
  if (!isValid) {
    console.warn(`[proxy]: SSRF protection blocked request to URL: ${decodedUrl}`);
    return res.status(403).json({ error: 'Forbidden: Invalid or private URL' });
  }

  const range = req.headers.range;
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Referer': decodedUrl.includes('rutube') ? 'https://rutube.ru/'
      : (decodedUrl.includes('solodcdn.com') || decodedUrl.includes('kodik') || decodedUrl.includes('sky.solod')) ? 'https://kodikplayer.com/'
        : (decodedUrl.includes('aniboom') || decodedUrl.includes('boom')) ? 'https://aniboom.one/'
          : (decodedUrl.includes('animego') || decodedUrl.includes('goscdn') || decodedUrl.includes('cdngos')) ? 'https://animego.me/'
            : 'https://vk.com/'
  };

  if (range) {
    headers['Range'] = range;
  }

  const fetchAndStream = async (targetUrl: string, isRetry: boolean = false): Promise<any> => {
    const isM3U8 = targetUrl.includes('.m3u8');

    if (isM3U8) {
      try {
        const response = await axios({
          method: 'get',
          url: targetUrl,
          responseType: 'text',
          headers,
          timeout: 15000,
          httpAgent,
          httpsAgent
        });

        const lines = response.data.split('\n');
        const rewrittenLines = lines.map((line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return line;

          // Tag checks
          if (trimmed.startsWith('#')) {
            if (trimmed.includes('URI=')) {
              // Rewrite URI="..." attributes (like EXT-X-KEY or EXT-X-MAP)
              return line.replace(/URI="([^"]+)"/g, (m, p1) => {
                const resolved = resolveUrl(targetUrl, p1);
                const isPlaylist = resolved.includes('.m3u8');
                const proxyPath = isPlaylist ? '/api/video/proxy/playlist.m3u8' : '/api/video/proxy/key.key';
                return `URI="${proxyPath}?url=${encodeURIComponent(resolved)}&originalUrl=${encodeURIComponent(originalUrl as string || '')}${roomCodeParam}"`;
              });
            }
            return line;
          }

          // Segment or sub-playlist URL
          const resolved = resolveUrl(targetUrl, trimmed);
          const isSubPlaylist = resolved.includes('.m3u8');
          const proxyPath = isSubPlaylist ? '/api/video/proxy/playlist.m3u8' : '/api/video/proxy/segment.ts';
          return `${proxyPath}?url=${encodeURIComponent(resolved)}&originalUrl=${encodeURIComponent(originalUrl as string || '')}${roomCodeParam}`;
        });

        console.log(`[proxy]: Playlist sent successfully (length: ${rewrittenLines.join('\n').length})`);
        res.setHeader('content-type', (response.headers['content-type'] as string) || 'application/vnd.apple.mpegurl');
        return res.send(rewrittenLines.join('\n'));
      } catch (err: any) {
        if (!isRetry && originalUrl && shouldSelfHeal(err) && !req.destroyed) {
          console.log(`[proxy]: Playlist request failed (${err.message}). Attempting self-healing via re-extraction...`);
          try {
            let id: string | undefined;
            let hash: string | undefined;
            let translationId: string | undefined;
            let season: string | undefined;
            let episode: string | undefined;
            let playerId: string | undefined;

            if (roomCode) {
              const room = rooms.get(roomCode);
              if (room && room.videoState && room.videoState.metadata) {
                const meta = room.videoState.metadata;
                playerId = meta.selectedPlayerId;
                const selectedTranslation = meta.translations?.find((t: any) => t.selected);
                if (selectedTranslation) {
                  if (selectedTranslation.mediaId && selectedTranslation.mediaHash) {
                    id = selectedTranslation.mediaId;
                    hash = selectedTranslation.mediaHash;
                  } else {
                    translationId = selectedTranslation.value;
                  }
                }
                const selectedSeason = meta.seasons?.find((s: any) => s.selected);
                if (selectedSeason) {
                  season = selectedSeason.value;
                }
                const selectedEpisode = meta.episodes?.find((e: any) => e.selected);
                if (selectedEpisode) {
                  episode = selectedEpisode.value;
                }
              }
            }

            const { directUrl: freshDirectUrl } = await getDirectUrl(originalUrl as string, id, hash, translationId, season, episode, playerId);
            await handleSelfHealing(decodedUrl, originalUrl as string, roomCode, freshDirectUrl);
            return fetchAndStream(freshDirectUrl, true);
          } catch (extractionErr: any) {
            console.error('[proxy]: Self-healing extraction failed:', extractionErr.message);
          }
        }
        console.error('[proxy]: Failed to proxy m3u8 playlist:', err.message);
        return res.status(err.response?.status || 500).json({ error: 'Failed to proxy playlist', details: err.message });
      }
    } else {
      // B. Handle binary streams (progressive MP4 and TS segments)
      try {
        const response = await axios({
          method: 'get',
          url: targetUrl,
          responseType: 'stream',
          headers,
          timeout: 15000,
          httpAgent,
          httpsAgent
        });

        res.status(response.status);

        for (const [key, value] of Object.entries(response.headers)) {
          const lowerKey = key.toLowerCase();
          if ([
            'content-type',
            'content-length',
            'content-range',
            'accept-ranges',
            'cache-control'
          ].includes(lowerKey) && value) {
            res.setHeader(lowerKey, value as string);
          }
        }

        if (decodedUrl.includes('.vtt') || decodedUrl.includes('subtitle') || decodedUrl.includes('caption') || targetUrl.includes('.vtt')) {
          res.setHeader('content-type', 'text/vtt; charset=utf-8');
        }

        response.data.on('error', (streamErr: any) => {
          console.error('[proxy]: Upstream error during piping:', streamErr.message);
          if (!res.headersSent) {
            res.status(500).json({ error: 'Upstream stream error', details: streamErr.message });
          }
          response.data.destroy();
        });

        res.on('error', (resErr: any) => {
          console.error('[proxy]: Response write error:', resErr.message);
          response.data.destroy();
        });

        response.data.pipe(res);
        console.log(`[proxy]: Segment stream piped successfully for ${decodedUrl.split('/').pop()}`);

        req.on('close', () => {
          response.data.destroy();
        });
      } catch (err: any) {
        if (!isRetry && originalUrl && shouldSelfHeal(err) && !req.destroyed) {
          console.log(`[proxy]: Stream request failed (${err.message}). Attempting self-healing via re-extraction...`);
          try {
            let id: string | undefined;
            let hash: string | undefined;
            let translationId: string | undefined;
            let season: string | undefined;
            let episode: string | undefined;
            let playerId: string | undefined;

            if (roomCode) {
              const room = rooms.get(roomCode);
              if (room && room.videoState && room.videoState.metadata) {
                const meta = room.videoState.metadata;
                playerId = meta.selectedPlayerId;
                const selectedTranslation = meta.translations?.find((t: any) => t.selected);
                if (selectedTranslation) {
                  if (selectedTranslation.mediaId && selectedTranslation.mediaHash) {
                    id = selectedTranslation.mediaId;
                    hash = selectedTranslation.mediaHash;
                  } else {
                    translationId = selectedTranslation.value;
                  }
                }
                const selectedSeason = meta.seasons?.find((s: any) => s.selected);
                if (selectedSeason) {
                  season = selectedSeason.value;
                }
                const selectedEpisode = meta.episodes?.find((e: any) => e.selected);
                if (selectedEpisode) {
                  episode = selectedEpisode.value;
                }
              }
            }

            const { directUrl: freshDirectUrl } = await getDirectUrl(originalUrl as string, id, hash, translationId, season, episode, playerId);
            await handleSelfHealing(decodedUrl, originalUrl as string, roomCode, freshDirectUrl);
            if (!decodedUrl.includes('.ts')) {
              return fetchAndStream(freshDirectUrl, true);
            }
          } catch (extractionErr: any) {
            console.error('[proxy]: Self-healing extraction failed:', extractionErr.message);
          }
        }
        console.error('[proxy]: Proxy stream error:', err.message);
        if (err.response) {
          res.status(err.response.status).send(err.response.data);
        } else {
          res.status(500).json({ error: 'Failed to proxy stream', details: err.message });
        }
      }
    }
  };

  await fetchAndStream(decodedUrl);
});



app.post('/api/video/download', async (req, res) => {
  let { url, roomCode, id, hash, translationId, season, episode, playerId } = req.body;
  if (!url || !roomCode) {
    return res.status(400).json({ error: 'URL and roomCode are required' });
  }
  url = cleanYouTubeUrl(url);

  console.log(`[server][DEBUG] /api/video/download body: id=${id}, hash=${hash ? hash.slice(0, 8) + '...' : 'none'}, translationId=${translationId}, season=${season}, episode=${episode}, playerId=${playerId || 'none'}`);

  const room = rooms.get(roomCode);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }

  // Perform quick URL extraction and instant stream proxy startup
  io.to(roomCode).emit('download-status', {
    status: 'starting',
    message: 'Получение прямой ссылки на видео...',
    progress: 0
  });

  try {
    const { directUrl, metadata } = await getDirectUrl(url, id, hash, translationId, season, episode, playerId);
    const isM3U8 = directUrl.includes('.m3u8');
    const proxyPath = isM3U8 ? '/api/video/proxy/playlist.m3u8' : '/api/video/proxy/video.mp4';
    const proxyUrl = `${proxyPath}?url=${encodeURIComponent(directUrl)}&originalUrl=${encodeURIComponent(url)}&roomCode=${roomCode}`;

    room.videoState = {
      url: proxyUrl,
      isPlaying: false,
      currentTime: 0,
      lastUpdated: Date.now(),
      isCaching: false,
      metadata,
      originalUrl: url,
      subtitles: metadata?.subtitles || []
    };

    console.log(`[downloader]: Room ${roomCode} video set to instant proxy URL: ${proxyUrl}`);
    io.to(roomCode).emit('video-changed', { videoState: room.videoState });

    // Hide loader overlay by emitting finished status
    io.to(roomCode).emit('download-status', {
      status: 'finished',
      message: 'Видео запущено!',
      progress: 100
    });

    res.json({ success: true, message: 'Instant playback started' });
  } catch (err: any) {
    console.error('[downloader]: Failed to start instant playback:', err.message);
    io.to(roomCode).emit('download-status', {
      status: 'error',
      message: 'Не удалось получить ссылку на видео. Проверьте адрес.',
      progress: 0
    });
    res.status(500).json({ error: 'Failed to extract video' });
  }
});

async function triggerVideoChange(room: Room, roomCode: string, url: string) {
  io.to(roomCode).emit('download-status', {
    status: 'starting',
    message: 'Запуск следующего видео...',
    progress: 0
  });
  try {
    const { directUrl, metadata } = await getDirectUrl(url);
    const isM3U8 = directUrl.includes('.m3u8');
    const proxyPath = isM3U8 ? '/api/video/proxy/playlist.m3u8' : '/api/video/proxy/video.mp4';
    const proxyUrl = `${proxyPath}?url=${encodeURIComponent(directUrl)}&originalUrl=${encodeURIComponent(url)}&roomCode=${roomCode}`;

    room.videoState = {
      url: proxyUrl,
      isPlaying: true, // Auto play next video
      currentTime: 0,
      lastUpdated: Date.now(),
      isCaching: false,
      metadata,
      originalUrl: url,
      subtitles: metadata?.subtitles || []
    };

    console.log(`[playlist]: Room ${roomCode} auto-syncing next playlist video: ${proxyUrl}`);
    io.to(roomCode).emit('video-changed', { videoState: room.videoState });

    io.to(roomCode).emit('download-status', {
      status: 'finished',
      message: 'Видео запущено!',
      progress: 100
    });
  } catch (err: any) {
    console.error('[playlist]: Failed to load next video:', err.message);
    io.to(roomCode).emit('download-status', {
      status: 'error',
      message: `Не удалось загрузить следующее видео: ${err.message}`,
      progress: 0
    });
  }
}

app.post('/api/playlist/add', async (req, res) => {
  let { url, roomCode, username } = req.body;
  if (!url || !roomCode) {
    return res.status(400).json({ error: 'URL and roomCode are required' });
  }
  url = cleanYouTubeUrl(url);

  const room = rooms.get(roomCode);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }

  try {
    console.log(`[playlist]: Adding URL ${url} to room ${roomCode} queue`);
    const { metadata } = await getDirectUrl(url);
    const title = metadata?.title || url;

    const item: PlaylistItem = {
      id: crypto.randomUUID(),
      url,
      title,
      addedBy: username || 'Guest'
    };

    if (!room.playlist) room.playlist = [];
    room.playlist.push(item);
    io.to(roomCode).emit('playlist-updated', { playlist: room.playlist });
    res.json({ success: true, item });
  } catch (err: any) {
    console.warn('[playlist]: Failed to resolve full metadata for queue item, adding fallback:', err.message);
    const item: PlaylistItem = {
      id: crypto.randomUUID(),
      url,
      title: url,
      addedBy: username || 'Guest'
    };
    if (!room.playlist) room.playlist = [];
    room.playlist.push(item);
    io.to(roomCode).emit('playlist-updated', { playlist: room.playlist });
    res.json({ success: true, item });
  }
});

app.get('/api/room/:code/status', (req, res) => {
  const { code } = req.params;
  const room = rooms.get(code?.toUpperCase());
  if (room && room.participants.size > 0) {
    return res.json({ active: true, participantsCount: room.participants.size });
  }
  res.json({ active: false, participantsCount: 0 });
});

app.get('/api/gifs/trending', async (req, res) => {
  const apiKey = process.env.GIPHY_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GIPHY API Key not configured' });
  }

  try {
    const limit = req.query.limit || 24;
    const rating = req.query.rating || 'g';
    const url = `https://api.giphy.com/v1/gifs/trending?api_key=${apiKey}&limit=${limit}&rating=${rating}`;

    const response = await axios.get(url);
    const gifs = response.data.data.map((gif: any) => ({
      id: gif.id,
      title: gif.title,
      url: gif.images.fixed_height.url,
      previewUrl: gif.images.fixed_height_small.url
    }));

    res.json({ success: true, gifs });
  } catch (err: any) {
    console.error('[giphy]: Trending fetch failed:', err.message);
    res.status(500).json({ error: 'Failed to fetch trending GIFs' });
  }
});

app.get('/api/gifs/search', async (req, res) => {
  const apiKey = process.env.GIPHY_API_KEY;
  const query = req.query.q;
  if (!apiKey) {
    return res.status(500).json({ error: 'GIPHY API Key not configured' });
  }
  if (!query) {
    return res.status(400).json({ error: 'Query parameter "q" is required' });
  }

  try {
    const limit = req.query.limit || 24;
    const rating = req.query.rating || 'g';
    const url = `https://api.giphy.com/v1/gifs/search?api_key=${apiKey}&q=${encodeURIComponent(query as string)}&limit=${limit}&rating=${rating}&lang=ru`;

    const response = await axios.get(url);
    const gifs = response.data.data.map((gif: any) => ({
      id: gif.id,
      title: gif.title,
      url: gif.images.fixed_height.url,
      previewUrl: gif.images.fixed_height_small.url
    }));

    res.json({ success: true, gifs });
  } catch (err: any) {
    console.error('[giphy]: Search fetch failed:', err.message);
    res.status(500).json({ error: 'Failed to search GIFs' });
  }
});

function isRoomBuffering(room: Room): boolean {
  return false; // Disabled room-wide buffering freeze
}

function updateRoomBufferingState(room: Room, wasBufferingBefore: boolean) {
  const isBufferingNow = isRoomBuffering(room);
  if (isBufferingNow && !wasBufferingBefore) {
    // Transition to buffering: freeze timeline at current seek time
    if (room.videoState.isPlaying) {
      const elapsed = (Date.now() - room.videoState.lastUpdated) / 1000;
      room.videoState.currentTime += elapsed;
      room.videoState.lastUpdated = Date.now();
    }
    console.log(`[socket][buffering]: Room ${room.code} timeline frozen at ${room.videoState.currentTime}s`);
  } else if (!isBufferingNow && wasBufferingBefore) {
    // Transition out of buffering: unfreeze timeline starting now
    room.videoState.lastUpdated = Date.now();
    console.log(`[socket][buffering]: Room ${room.code} timeline unfrozen`);
  }
}

function getRoomElapsedSeconds(room: Room): number {
  if (!room.videoState.isPlaying || isRoomBuffering(room)) {
    return 0;
  }
  return (Date.now() - room.videoState.lastUpdated) / 1000;
}

function getParticipantList(room: Room) {
  return Array.from(room.participants.values()).map(p => ({
    userId: p.userId,
    socketId: p.socketId,
    name: p.name,
    photoURL: p.photoURL
  }));
}

function broadcastPublicRooms() {
  const publicRoomsList = Array.from(rooms.values())
    .filter(room => room.visibility === 'public')
    .map(room => {
      const host = Array.from(room.participants.values()).find(p => p.userId === room.hostId);
      const hostName = host ? host.name : 'Пользователь';
      return {
        code: room.code,
        title: `Комната ${hostName}`,
        participants: room.participants.size,
        maxParticipants: 10,
        currentVideo: room.videoState.url ? (room.videoState.url.substring(0, 50) + (room.videoState.url.length > 50 ? '...' : '')) : 'Ожидание видео'
      };
    });
  io.emit('public-rooms-list', publicRoomsList);
}

io.on('connection', (socket) => {
  console.log(`[socket]: Client connected: ${socket.id}`);

  const uid = socket.handshake.auth?.uid;
  if (uid) {
    (socket as any).userId = uid;
    if (!userSockets.has(uid)) {
      userSockets.set(uid, new Set());
    }
    const sockets = userSockets.get(uid)!;
    if (sockets.size === 0) {
      updateUserStatus(uid, 'online');
    }
    sockets.add(socket.id);
  }

  // Send the current public rooms list to the connected client
  const initialPublicRooms = Array.from(rooms.values())
    .filter(room => room.visibility === 'public')
    .map(room => {
      const host = Array.from(room.participants.values()).find(p => p.userId === room.hostId);
      const hostName = host ? host.name : 'Пользователь';
      return {
        code: room.code,
        title: `Комната ${hostName}`,
        participants: room.participants.size,
        maxParticipants: 10,
        currentVideo: room.videoState.url ? (room.videoState.url.substring(0, 50) + (room.videoState.url.length > 50 ? '...' : '')) : 'Ожидание видео'
      };
    });
  socket.emit('public-rooms-list', initialPublicRooms);

  // Event 1: Create a room
  socket.on('create-room', ({ user }) => {
    let roomCode = '';
    do {
      roomCode = Math.random().toString(36).substring(2, 8).toUpperCase();
    } while (rooms.has(roomCode));

    const userId = user.uid || socket.id;
    const room: Room = {
      code: roomCode,
      participants: new Map(),
      videoState: {
        url: null,
        isPlaying: false,
        currentTime: 0,
        lastUpdated: Date.now(),
        subtitles: []
      },
      hostId: userId,
      controlMode: 'all',
      playlist: [],
      visibility: 'private'
    };
    rooms.set(roomCode, room);

    console.log(`[socket]: Room created: ${roomCode} by socket ${socket.id}`);

    // Join the creator's socket immediately
    socket.join(roomCode);
    room.participants.set(userId, {
      userId: userId,
      socketId: socket.id,
      name: user.displayName || 'Guest User',
      photoURL: user.photoURL
    });

    (socket as any).roomCode = roomCode;
    (socket as any).userId = userId;

    const creatorParticipant = {
      userId: userId,
      socketId: socket.id,
      name: user.displayName || 'Guest User',
      photoURL: user.photoURL
    };

    socket.emit('room-created', {
      roomCode,
      participantsCount: 1,
      videoState: room.videoState,
      participants: [creatorParticipant],
      hostId: room.hostId,
      controlMode: room.controlMode,
      playlist: room.playlist,
      visibility: room.visibility
    });
  });

  // Event 2: Join a room
  socket.on('join-room', ({ roomCode, user }) => {
    const room = rooms.get(roomCode);
    if (!room) {
      socket.emit('join-error', { message: 'Room not found. Please check the code.' });
      return;
    }

    if (room.deletionTimeout) {
      clearTimeout(room.deletionTimeout);
      room.deletionTimeout = undefined;
      console.log(`[socket]: Cancelled deletion timeout for room ${roomCode} as user joined`);
    }

    socket.join(roomCode);

    const userId = user.uid || socket.id;
    const participantName = user.displayName || 'Guest User';

    room.participants.set(userId, {
      userId: userId,
      socketId: socket.id,
      name: participantName,
      photoURL: user.photoURL
    });

    console.log(`[socket]: User ${participantName} (${userId}) joined room ${roomCode}`);

    (socket as any).roomCode = roomCode;
    (socket as any).userId = userId;

    // Calculate current running seek time if video is currently playing
    let currentSeekTime = room.videoState.currentTime;
    if (room.videoState.url) {
      currentSeekTime += getRoomElapsedSeconds(room);
    }

    const participantList = getParticipantList(room);

    // Acknowledge join success and send video state
    socket.emit('room-joined', {
      roomCode,
      participantsCount: room.participants.size,
      videoState: {
        ...room.videoState,
        currentTime: currentSeekTime
      },
      participants: participantList,
      screenShareHost: room.screenShareHost || null,
      hostId: room.hostId,
      controlMode: room.controlMode,
      playlist: room.playlist || [],
      visibility: room.visibility
    });

    // Notify room participants about the new participant count and list
    io.to(roomCode).emit('room-update', {
      participantsCount: room.participants.size,
      participants: participantList
    });
    broadcastPublicRooms();
  });

  socket.on('change-room-visibility', ({ visibility }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (room) {
      if (room.hostId !== userId) {
        socket.emit('control-error', { message: 'Only the host can change room visibility.' });
        return;
      }
      room.visibility = visibility;
      io.to(roomCode).emit('room-visibility-updated', { visibility });
      console.log(`[socket]: Room ${roomCode} visibility updated to: ${visibility}`);
      broadcastPublicRooms();
    }
  });

  /* --- Video Synchronization Event Listeners --- */

  // Load a new video url
  socket.on('change-video', ({ url }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);

    if (room) {
      if (room.controlMode === 'host' && room.hostId !== userId) {
        socket.emit('control-error', { message: 'Only the host can change the video.' });
        return;
      }

      room.videoState = {
        url: url || null,
        isPlaying: false,
        currentTime: 0,
        lastUpdated: Date.now(),
        isCaching: false,
        originalUrl: url || null,
        subtitles: []
      };
      console.log(`[socket]: Video changed in room ${roomCode} to: ${url}`);

      // Broadcast the video change to everyone in the room
      io.to(roomCode).emit('video-changed', { videoState: room.videoState });
      broadcastPublicRooms();
    }
  });

  // Play Video
  socket.on('play-video', ({ currentTime }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);

    if (room) {
      if (room.controlMode === 'host' && room.hostId !== userId) {
        socket.emit('control-error', { message: 'Only the host can control playback.' });
        return;
      }

      room.videoState.isPlaying = true;
      room.videoState.currentTime = currentTime;
      room.videoState.lastUpdated = Date.now();
      console.log(`[socket]: Play video in room ${roomCode} at ${currentTime}s`);
      // Broadcast to other room members
      socket.to(roomCode).emit('play-video', { currentTime });
    }
  });

  // Pause Video
  socket.on('pause-video', ({ currentTime }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);

    if (room) {
      if (room.controlMode === 'host' && room.hostId !== userId) {
        socket.emit('control-error', { message: 'Only the host can control playback.' });
        return;
      }

      room.videoState.isPlaying = false;
      room.videoState.currentTime = currentTime;
      room.videoState.lastUpdated = Date.now();
      console.log(`[socket]: Pause video in room ${roomCode} at ${currentTime}s`);
      // Broadcast to other room members
      socket.to(roomCode).emit('pause-video', { currentTime });
    }
  });

  // Seek/Rewind Video
  socket.on('seek-video', ({ currentTime }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);

    if (room) {
      if (room.controlMode === 'host' && room.hostId !== userId) {
        socket.emit('control-error', { message: 'Only the host can control playback.' });
        return;
      }

      room.videoState.currentTime = currentTime;
      room.videoState.lastUpdated = Date.now();
      console.log(`[socket]: Seek video in room ${roomCode} to ${currentTime}s`);
      // Broadcast to other room members
      socket.to(roomCode).emit('seek-video', { currentTime });
    }
  });

  // WebRTC Signaling & Screen Sharing Events
  socket.on('webrtc-offer', ({ to, offer }) => {
    io.to(to).emit('webrtc-offer', { from: socket.id, offer });
  });

  socket.on('webrtc-answer', ({ to, answer }) => {
    io.to(to).emit('webrtc-answer', { from: socket.id, answer });
  });

  socket.on('webrtc-candidate', ({ to, candidate }) => {
    io.to(to).emit('webrtc-candidate', { from: socket.id, candidate });
  });

  socket.on('start-screen-share', () => {
    const { roomCode } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (room) {
      room.screenShareHost = socket.id;
      socket.to(roomCode).emit('screen-share-started', { hostSocketId: socket.id });
      console.log(`[socket]: Screen share started in room ${roomCode} by ${socket.id}`);
    }
  });

  socket.on('stop-screen-share', () => {
    const { roomCode } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (room && room.screenShareHost === socket.id) {
      room.screenShareHost = null;
      io.to(roomCode).emit('screen-share-stopped');
      console.log(`[socket]: Screen share stopped in room ${roomCode}`);
    }
  });

  // Change Permission Control Mode
  socket.on('change-control-mode', ({ mode }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);

    if (room && room.hostId === userId) {
      if (mode === 'host' || mode === 'all') {
        room.controlMode = mode;
        console.log(`[socket]: Control mode in room ${roomCode} changed to ${mode} by host`);
        io.to(roomCode).emit('control-mode-updated', { controlMode: room.controlMode });
      }
    }
  });

  // Remove item from playlist
  socket.on('remove-from-playlist', ({ id }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);

    if (room) {
      // Permission check: only host if mode is host
      if (room.controlMode === 'host' && room.hostId !== userId) {
        socket.emit('control-error', { message: 'Only the host can modify the playlist.' });
        return;
      }

      if (room.playlist) {
        const initialLen = room.playlist.length;
        room.playlist = room.playlist.filter(item => item.id !== id);
        if (room.playlist.length !== initialLen) {
          console.log(`[socket]: Item ${id} removed from playlist in room ${roomCode}`);
          io.to(roomCode).emit('playlist-updated', { playlist: room.playlist });
        }
      }
    }
  });

  // Play next video from playlist
  socket.on('play-next-video', () => {
    const { roomCode, userId } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (!room) return;

    if (room.controlMode === 'host' && room.hostId !== userId) {
      socket.emit('control-error', { message: 'Only the host can skip videos.' });
      return;
    }

    if (room.playlist && room.playlist.length > 0) {
      const nextItem = room.playlist.shift();
      if (nextItem) {
        io.to(roomCode).emit('playlist-updated', { playlist: room.playlist });
        triggerVideoChange(room, roomCode, nextItem.url);
      }
    }
  });

  // Ephemeral room chat
  socket.on('send-message', ({ text, gifUrl, imageUrl, replyTo }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode || (!text && !gifUrl && !imageUrl)) return;

    const room = rooms.get(roomCode);
    if (room) {
      const participant = room.participants.get(userId);
      const name = participant ? participant.name : 'Guest User';
      const photoURL = participant ? participant.photoURL : undefined;

      const message = {
        id: crypto.randomUUID(),
        text: text ? text.trim() : undefined,
        gifUrl: gifUrl || undefined,
        imageUrl: imageUrl || undefined,
        replyTo: replyTo || undefined,
        sender: {
          userId,
          name,
          photoURL
        },
        timestamp: Date.now()
      };

      console.log(`[socket][chat]: Room ${roomCode} message from ${name}: ${text ? text.slice(0, 30) : imageUrl ? '[IMAGE]' : '[GIF]'}`);
      io.to(roomCode).emit('message-received', { message });
    }
  });

  socket.on('toggle-reaction', ({ messageId, emoji }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode || !messageId || !emoji) return;

    const room = rooms.get(roomCode);
    if (room) {
      const participant = room.participants.get(userId);
      const name = participant ? participant.name : 'Guest User';

      // Broadcast reaction toggles to everyone in the room
      io.to(roomCode).emit('reaction-toggled', { messageId, emoji, userId, name });
    }
  });

  socket.on('send-screen-effect', ({ emoji }) => {
    const { roomCode } = socket as any;
    if (!roomCode || !emoji) return;
    io.to(roomCode).emit('screen-effect-received', { emoji });
  });

  socket.on('buffering-status', ({ isBuffering }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode || !userId) return;
    const room = rooms.get(roomCode);
    if (room) {
      const participant = room.participants.get(userId);
      if (participant) {
        const wasBufferingBefore = isRoomBuffering(room);
        participant.isBuffering = !!isBuffering;

        // Apply timeline freeze/resume side effects on buffering transition
        updateRoomBufferingState(room, wasBufferingBefore);

        const bufferingList = Array.from(room.participants.values())
          .filter(p => p.isBuffering)
          .map(p => p.name);
        console.log(`[socket][buffering]: Room ${roomCode} buffering list:`, bufferingList);
        io.to(roomCode).emit('buffering-update', { bufferingUsers: bufferingList });
      }
    }
  });

  socket.on('typing-status', ({ isTyping }) => {
    const { roomCode, userId } = socket as any;
    if (!roomCode || !userId) return;
    const room = rooms.get(roomCode);
    if (room) {
      const participant = room.participants.get(userId);
      if (participant) {
        participant.isTyping = !!isTyping;
        const typingList = Array.from(room.participants.values())
          .filter(p => p.isTyping)
          .map(p => p.name);
        io.to(roomCode).emit('typing-update', { typingUsers: typingList });
      }
    }
  });

  socket.on('add-subtitle', ({ label, content, src }) => {
    const { roomCode } = socket as any;
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (room) {
      if (!room.videoState.subtitles) {
        room.videoState.subtitles = [];
      }
      const newTrack = {
        id: crypto.randomUUID(),
        label: label || 'Субтитры',
        content,
        src
      };
      room.videoState.subtitles.push(newTrack);
      console.log(`[socket][subtitles]: Subtitle added to room ${roomCode}: ${label}`);
      io.to(roomCode).emit('video-changed', { videoState: room.videoState });
    }
  });

  // Event 3: Leave a room explicitly
  socket.on('leave-room', () => {
    handleUserLeaving(socket);
  });

  // Event 4: Disconnect
  socket.on('disconnect', () => {
    console.log(`[socket]: Client disconnected: ${socket.id}`);
    handleUserLeaving(socket);

    const uid = (socket as any).userId;
    if (uid) {
      const sockets = userSockets.get(uid);
      if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) {
          userSockets.delete(uid);
          updateUserStatus(uid, 'offline');
        }
      }
    }
  });
});

function handleUserLeaving(socket: any) {
  const { roomCode, userId } = socket;
  if (!roomCode) return;

  const room = rooms.get(roomCode);
  if (room) {
    const wasBufferingBefore = isRoomBuffering(room);
    room.participants.delete(userId);
    console.log(`[socket]: User ${userId} left room ${roomCode}. Remaining: ${room.participants.size}`);

    if (room.screenShareHost === socket.id) {
      room.screenShareHost = null;
      io.to(roomCode).emit('screen-share-stopped');
      console.log(`[socket]: Screen share host left room. Screen share stopped in room ${roomCode}`);
    }

    if (room.participants.size === 0) {
      if (room.deletionTimeout) {
        clearTimeout(room.deletionTimeout);
      }
      room.deletionTimeout = setTimeout(() => {
        rooms.delete(roomCode);
        console.log(`[socket]: Room ${roomCode} was empty for 30s and has been deleted.`);
        broadcastPublicRooms();
      }, 30000);
      console.log(`[socket]: Room ${roomCode} is empty. Scheduled deletion in 30s.`);
    } else {
      if (room.hostId === userId) {
        const nextHostId = room.participants.keys().next().value;
        if (nextHostId) {
          room.hostId = nextHostId;
          console.log(`[socket]: Host left. Reassigned host to ${nextHostId} in room ${roomCode}`);
          io.to(roomCode).emit('host-changed', { hostId: room.hostId });
        }
      }

      // If the room transitioned out of buffering because this participant left, update timeline
      updateRoomBufferingState(room, wasBufferingBefore);

      const participantList = getParticipantList(room);

      io.to(roomCode).emit('room-update', {
        participantsCount: room.participants.size,
        participants: participantList
      });

      const bufferingList = Array.from(room.participants.values())
        .filter(p => p.isBuffering)
        .map(p => p.name);
      io.to(roomCode).emit('buffering-update', { bufferingUsers: bufferingList });

      const typingList = Array.from(room.participants.values())
        .filter(p => p.isTyping)
        .map(p => p.name);
      io.to(roomCode).emit('typing-update', { typingUsers: typingList });
    }
  }

  socket.roomCode = null;
  broadcastPublicRooms();
}

// Start HTTP + Socket.io Server
server.listen(port, async () => {
  console.log(`[server]: Server is running at http://localhost:${port}`);
  try {
    await ensureYtDlpBinary();
  } catch (err: any) {
    console.error(`[server]: Failed to initialize/download yt-dlp binary on startup:`, err.message);
  }
});
