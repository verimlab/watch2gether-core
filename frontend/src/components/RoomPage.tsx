/**
 * Copyright (c) 2026 Team Lumino
 * Licensed under the Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)
 * For details, see the LICENSE file in the root of this repository or visit:
 * https://creativecommons.org/licenses/by-nc/4.0/
 */

import React, { useState, useEffect, useRef } from 'react';
import ReactPlayer from 'react-player';
import type { Socket } from 'socket.io-client';
import tuntuntunVideo from '../assets/tuntuntun.mp4';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || `http://${window.location.hostname}:3001`;

const cleanYouTubeUrl = (url: string): string => {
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
};

const resolveVideoUrl = (rawUrl: string | null) => {
  if (!rawUrl) return null;
  if (rawUrl.startsWith('/downloads/') || rawUrl.startsWith('/api/')) {
    return `${BACKEND_URL}${rawUrl}`;
  }
  return cleanYouTubeUrl(rawUrl);
};

const TEMPORARY_INFINITE_LOADING = false; // Set to false to restore normal video loading

const EMOJIS = ['❤️', '👍', '👎', '😂', '😮', '😢', '😡', '🔥', '👏', '🎉', '💡', '🤔', '💯'];

interface ShareSettings {
  resolution: '1080p' | '720p' | '480p' | '360p';
  fps: 60 | 30 | 15 | 5;
  bitrate: 'unlimited' | number;
}

const PRESETS: Record<string, ShareSettings> = {
  cinema: { resolution: '1080p', fps: 30, bitrate: 2500000 },
  gaming: { resolution: '720p', fps: 60, bitrate: 3000000 },
  document: { resolution: '1080p', fps: 5, bitrate: 300000 },
  'poor-internet': { resolution: '480p', fps: 15, bitrate: 400000 }
};

interface RoomPageProps {
  roomCode: string;
  socket: Socket | null;
  initialVideoState: {
    url: string | null;
    isPlaying: boolean;
    currentTime: number;
    isCaching?: boolean;
    metadata?: any;
    originalUrl?: string | null;
  } | null;
  initialParticipants: any[];
  initialScreenShareHost: string | null;
  initialHostId?: string | null;
  initialControlMode?: 'all' | 'host';
  initialPlaylist?: any[];
  currentUser: any;
}


export const RoomPage: React.FC<RoomPageProps> = ({
  roomCode,
  socket,
  initialVideoState,
  initialParticipants = [],
  initialScreenShareHost = null,
  initialHostId = null,
  initialControlMode = 'all',
  initialPlaylist = [],
  currentUser,
}) => {


  // Video State
  const [url, setUrl] = useState<string | null>(resolveVideoUrl(initialVideoState?.url || null));
  const isYouTubeUrl = url ? (url.includes('youtube.com') || url.includes('youtu.be')) : false;
  const [playing, setPlaying] = useState<boolean>(initialVideoState?.isPlaying || false);
  const [inputUrl, setInputUrl] = useState('');
  const [metadata, setMetadata] = useState<any>(initialVideoState?.metadata || null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(initialVideoState?.originalUrl || null);

  const pendingSyncRef = useRef<{ currentTime: number; isPlaying: boolean } | null>(
    initialVideoState ? { currentTime: initialVideoState.currentTime, isPlaying: initialVideoState.isPlaying } : null
  );

  // Ref to track playing state and prevent stale closures in event listeners
  const playingRef = useRef<boolean>(playing);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  // Programmatic action lock to prevent loopback/bounce sync events
  const lastProgrammaticActionTime = useRef<number>(0);

  // Download State
  const [downloadStatus, setDownloadStatus] = useState<'starting' | 'downloading' | 'finished' | 'error' | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number>(0);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);
  const [, setBufferingParticipants] = useState<any[]>([]);
  const [autoSyncSpeedAdjust, setAutoSyncSpeedAdjust] = useState<number>(1.0);
  const wasBufferingRef = useRef<boolean>(false);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const typingTimeoutRef = useRef<any>(null);
  const isCurrentlyTypingRef = useRef<boolean>(false);


  const playerRef = useRef<ReactPlayer>(null);
  const hasSyncedInitial = useRef<boolean>(false);
  const playerWrapperOuterRef = useRef<HTMLDivElement | null>(null);
  const controlsTimeoutRef = useRef<any>(null);

  const [videoMuted, setVideoMuted] = useState(false);
  const [videoVolume, setVideoVolume] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPip, setIsPip] = useState(false);
  const [showControls, setShowControls] = useState(false);

  // Custom Player Controls Extension (non-YouTube)
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedFraction, setBufferedFraction] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isDraggingProgress, setIsDraggingProgress] = useState(false);
  const [dragProgressTime, setDragProgressTime] = useState<number | null>(null);
  const [hoverProgressTime, setHoverProgressTime] = useState<number | null>(null);
  const [hoverPositionX, setHoverPositionX] = useState<number>(0);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);

  const timelineRef = useRef<HTMLDivElement | null>(null);

  // Feedback overlay state for action animations
  const [feedback, setFeedback] = useState<{
    type: 'play' | 'pause' | 'volume' | 'seek';
    icon: string;
    text?: string;
    triggerKey: number;
  } | null>(null);

  // Auto-sync states & refs
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const lastActionTimeRef = useRef<number>(Date.now());
  const roomTimeBaselineRef = useRef<{
    currentTime: number;
    isPlaying: boolean;
    lastUpdated: number;
  }>({
    currentTime: initialVideoState?.currentTime || 0,
    isPlaying: initialVideoState?.isPlaying || false,
    lastUpdated: Date.now()
  });

  // Permission role & playlist queue states
  const [hostId, setHostId] = useState<string | null>(initialHostId);
  const [controlMode, setControlMode] = useState<'all' | 'host'>(initialControlMode);
  const [playlist, setPlaylist] = useState<any[]>(initialPlaylist);
  const [playlistInputUrl, setPlaylistInputUrl] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'chat' | 'queue'>('chat');

  // Sidebar Width Drag Resize
  const [sidebarWidth, setSidebarWidth] = useState(360);
  const isResizingRef = useRef(false);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const startX = e.clientX;
    const startWidth = sidebarWidth;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current) return;
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(280, Math.min(600, startWidth - deltaX));
      setSidebarWidth(newWidth);
    };

    const handleMouseUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  };

  // Chat states
  const [messages, setMessages] = useState<any[]>([]);
  const [chatInput, setChatInput] = useState<string>('');
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const [activeReactionsPopoverId, setActiveReactionsPopoverId] = useState<string | null>(null);
  const messageTouchStatesRef = useRef<Map<string, {
    startX: number;
    startY: number;
    lastTapTime: number;
    longPressTimer: any;
    isSwipeCancelled: boolean;
  }>>(new Map());

  const getTouchState = (msgId: string) => {
    const states = messageTouchStatesRef.current;
    if (!states.has(msgId)) {
      states.set(msgId, {
        startX: 0,
        startY: 0,
        lastTapTime: 0,
        longPressTimer: null,
        isSwipeCancelled: false
      });
    }
    return states.get(msgId)!;
  };

  useEffect(() => {
    const handleGlobalClick = (e: MouseEvent | TouchEvent) => {
      if (activeReactionsPopoverId) {
        const target = e.target as HTMLElement;
        if (!target.closest('.emoji-trigger-container') && !target.closest('.emoji-popover')) {
          setActiveReactionsPopoverId(null);
        }
      }
    };
    document.addEventListener('mousedown', handleGlobalClick);
    document.addEventListener('touchstart', handleGlobalClick);
    return () => {
      document.removeEventListener('mousedown', handleGlobalClick);
      document.removeEventListener('touchstart', handleGlobalClick);
    };
  }, [activeReactionsPopoverId]);

  const adjustPopoverPosition = (container: HTMLElement) => {
    const rect = container.getBoundingClientRect();
    const chatContainer = container.closest('.chat-messages-container');
    if (chatContainer) {
      const containerRect = chatContainer.getBoundingClientRect();
      const spaceAbove = rect.top - containerRect.top;
      const popover = container.querySelector('.emoji-popover') as HTMLElement;
      if (popover) {
        // 1. Vertical check
        if (spaceAbove < 60) {
          popover.classList.add('popover-down');
        } else {
          popover.classList.remove('popover-down');
        }

        // 2. Horizontal check
        const containerWidth = containerRect.width;
        const triggerRelativeX = rect.left - containerRect.left;
        const popoverWidth = 230; // Approx popover width

        if (triggerRelativeX - popoverWidth / 2 < 10) {
          popover.classList.add('popover-left');
          popover.classList.remove('popover-right');
        } else if (triggerRelativeX + popoverWidth / 2 > containerWidth - 10) {
          popover.classList.add('popover-right');
          popover.classList.remove('popover-left');
        } else {
          popover.classList.remove('popover-left', 'popover-right');
        }
      }
    }
  };

  useEffect(() => {
    if (activeReactionsPopoverId) {
      const timer = setTimeout(() => {
        const msgElement = document.getElementById(`msg-${activeReactionsPopoverId}`);
        if (msgElement) {
          const container = msgElement.querySelector('.emoji-trigger-container') as HTMLElement;
          if (container) {
            adjustPopoverPosition(container);
          }
        }
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [activeReactionsPopoverId]);

  // Emit buffering status to the room
  useEffect(() => {
    socket?.emit('buffering-status', { isBuffering });
  }, [isBuffering, socket]);

  // Reset speed adjustment when video is paused or URL changed
  useEffect(() => {
    if (!playing || !url) {
      setAutoSyncSpeedAdjust(1.0);
    }
  }, [playing, url]);

  const isRoomBuffering = isBuffering;

  useEffect(() => {
    const wasBuffering = wasBufferingRef.current;
    if (isRoomBuffering && !wasBuffering) {
      // Transition from normal playback to buffering pause:
      // Update baseline currentTime to the expected room time at this moment,
      // and set lastUpdated to now.
      const baseline = roomTimeBaselineRef.current;
      if (baseline.isPlaying) {
        const elapsed = (Date.now() - baseline.lastUpdated) / 1000;
        roomTimeBaselineRef.current = {
          ...baseline,
          currentTime: baseline.currentTime + elapsed,
          lastUpdated: Date.now()
        };
      }
      console.log('[Auto-Sync]: Room entered buffering state. Room baseline frozen at:', roomTimeBaselineRef.current.currentTime);
    } else if (!isRoomBuffering && wasBuffering) {
      // Transition from buffering pause back to normal playback:
      // Just update lastUpdated to now so that elapsed time starts from 0.
      const baseline = roomTimeBaselineRef.current;
      roomTimeBaselineRef.current = {
        ...baseline,
        lastUpdated: Date.now()
      };
      console.log('[Auto-Sync]: Room left buffering state. Resuming room baseline timeline.');
    }
    wasBufferingRef.current = isRoomBuffering;
  }, [isRoomBuffering]);

  const shouldActuallyPlay = playing;
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const [showGifPicker, setShowGifPicker] = useState<boolean>(false);
  const [gifs, setGifs] = useState<any[]>([]);
  const [gifSearch, setGifSearch] = useState<string>('');
  const [loadingGifs, setLoadingGifs] = useState<boolean>(false);

  const isUserHost = hostId !== null && (hostId === currentUser?.uid || hostId === socket?.id);
  const hasControlPermissions = controlMode === 'all' || isUserHost;

  // WebRTC Screen Sharing States & Refs
  const [participants, setParticipants] = useState<any[]>(initialParticipants);
  const [screenShareHost, setScreenShareHost] = useState<string | null>(initialScreenShareHost);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnections = useRef<Map<string, RTCPeerConnection>>(new Map());
  const videoElementRef = useRef<HTMLVideoElement | null>(null);

  // Screen sharing quality states & refs
  const [sharePreset, setSharePreset] = useState<'cinema' | 'gaming' | 'document' | 'poor-internet' | 'custom'>('cinema');
  const [shareResolution, setShareResolution] = useState<'1080p' | '720p' | '480p' | '360p'>('1080p');
  const [shareFps, setShareFps] = useState<60 | 30 | 15 | 5>(30);
  const [shareBitrate, setShareBitrate] = useState<'unlimited' | number>(2500000);
  const [showShareSettingsModal, setShowShareSettingsModal] = useState(false);

  // Fullscreen emoji floating effects
  const [floatingEmojis, setFloatingEmojis] = useState<{ id: string; emoji: string; left: number; delay: number; size: number; rotateStart: number; rotateEnd: number }[]>([]);
  const [showEffectsBar, setShowEffectsBar] = useState(false);
  const [showAttachMenu, setShowAttachMenu] = useState(false);

  // ICE Candidates Queue to prevent timing/synchronization issues in production
  const screenIceCandidatesQueue = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());

  // Shared AudioContext for notification sounds (lazy init on user interaction)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const getAudioContext = (): AudioContext | null => {
    if (!audioCtxRef.current) {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioCtx) return null;
        audioCtxRef.current = new AudioCtx();
      } catch (err) {
        console.warn('[audio]: Failed to create AudioContext', err);
        return null;
      }
    }
    // Resume if suspended (autoplay policy)
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => { });
    }
    return audioCtxRef.current;
  };

  // Pre-initialize AudioContext on first user interaction to comply with autoplay policy
  const initAudioRef = useRef(false);
  useEffect(() => {
    const handleFirstInteraction = () => {
      if (initAudioRef.current) return;
      initAudioRef.current = true;
      // Force create and resume AudioContext
      getAudioContext();
      document.removeEventListener('click', handleFirstInteraction);
      document.removeEventListener('touchstart', handleFirstInteraction);
      document.removeEventListener('keydown', handleFirstInteraction);
    };
    document.addEventListener('click', handleFirstInteraction, { once: true });
    document.addEventListener('touchstart', handleFirstInteraction, { once: true });
    document.addEventListener('keydown', handleFirstInteraction, { once: true });
    return () => {
      document.removeEventListener('click', handleFirstInteraction);
      document.removeEventListener('touchstart', handleFirstInteraction);
      document.removeEventListener('keydown', handleFirstInteraction);
    };
  }, []);

  const sharePresetRef = useRef(sharePreset);
  const shareResolutionRef = useRef(shareResolution);
  const shareFpsRef = useRef(shareFps);
  const shareBitrateRef = useRef(shareBitrate);

  useEffect(() => { sharePresetRef.current = sharePreset; }, [sharePreset]);
  useEffect(() => { shareResolutionRef.current = shareResolution; }, [shareResolution]);
  useEffect(() => { shareFpsRef.current = shareFps; }, [shareFps]);
  useEffect(() => { shareBitrateRef.current = shareBitrate; }, [shareBitrate]);

  // Synchronize preset choices to individual configurations
  useEffect(() => {
    if (sharePreset !== 'custom') {
      const presetSettings = PRESETS[sharePreset];
      if (presetSettings) {
        setShareResolution(presetSettings.resolution);
        setShareFps(presetSettings.fps);
        setShareBitrate(presetSettings.bitrate);
      }
    }
  }, [sharePreset]);

  // Helper to apply resolution, FPS, and bitrate settings dynamically
  const applySettingsToTrackAndSenders = async (
    resolution: '1080p' | '720p' | '480p' | '360p',
    fps: 60 | 30 | 15 | 5,
    bitrate: 'unlimited' | number
  ) => {
    const stream = localStreamRef.current;
    if (!stream) return;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      let width = 1920;
      let height = 1080;
      if (resolution === '720p') {
        width = 1280;
        height = 720;
      } else if (resolution === '480p') {
        width = 854;
        height = 480;
      } else if (resolution === '360p') {
        width = 640;
        height = 360;
      }

      const constraints: MediaTrackConstraints = {
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: fps, max: fps }
      };

      try {
        console.log('[WebRTC]: Applying dynamic constraints to video track:', constraints);
        await videoTrack.applyConstraints(constraints);
      } catch (err) {
        console.error('[WebRTC]: Failed to apply track constraints:', err);
      }
    }

    // Apply bitrate limit to all active peer connection senders
    peerConnections.current.forEach(async (pc, targetSocketId) => {
      const senders = pc.getSenders();
      const videoSender = senders.find(s => s.track && s.track.kind === 'video');
      if (videoSender) {
        try {
          const params = videoSender.getParameters();
          if (params.encodings && params.encodings.length > 0) {
            if (bitrate === 'unlimited') {
              delete params.encodings[0].maxBitrate;
            } else {
              params.encodings[0].maxBitrate = Number(bitrate);
            }
            console.log(`[WebRTC]: Applying maxBitrate ${bitrate} to sender for peer ${targetSocketId}`);
            await videoSender.setParameters(params);
          }
        } catch (err) {
          console.error(`[WebRTC]: Failed to set parameters for peer ${targetSocketId}:`, err);
        }
      }
    });
  };

  // Re-apply settings whenever configuration values or the local stream changes
  useEffect(() => {
    if (localStreamRef.current) {
      applySettingsToTrackAndSenders(shareResolution, shareFps, shareBitrate);
    }
  }, [shareResolution, shareFps, shareBitrate]);

  // Close share settings modal if screen share is stopped
  useEffect(() => {
    if (!screenShareHost) {
      setShowShareSettingsModal(false);
    }
  }, [screenShareHost]);

  // Sync mute/volume on screenshare mount/start
  useEffect(() => {
    if (screenShareHost) {
      const isHost = screenShareHost === socket?.id;
      setVideoMuted(isHost);
      if (videoElementRef.current) {
        videoElementRef.current.muted = isHost;
        videoElementRef.current.volume = videoVolume;
      }
    }
  }, [screenShareHost, socket?.id]);

  // Sync fullscreen state change
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Sync picture-in-picture state change
  useEffect(() => {
    const videoEl = videoElementRef.current;
    if (!videoEl) return;

    const handleEnterPip = () => setIsPip(true);
    const handleLeavePip = () => setIsPip(false);

    videoEl.addEventListener('enterpictureinpicture', handleEnterPip);
    videoEl.addEventListener('leavepictureinpicture', handleLeavePip);

    return () => {
      videoEl.removeEventListener('enterpictureinpicture', handleEnterPip);
      videoEl.removeEventListener('leavepictureinpicture', handleLeavePip);
    };
  }, [screenShareHost]);

  // Cleanup controls timeout
  useEffect(() => {
    return () => {
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current);
      }
    };
  }, []);

  const handleMouseMoveControls = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current);
    }
    controlsTimeoutRef.current = setTimeout(() => {
      setShowControls(false);
    }, 2500);
  };

  const handleTimelineMouseDown = (e: React.MouseEvent) => {
    if (!timelineRef.current || duration === 0) return;
    setIsDraggingProgress(true);
    updateDragTime(e);
  };

  const updateDragTime = (e: React.MouseEvent | MouseEvent) => {
    if (!timelineRef.current || duration === 0) return;
    const rect = timelineRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const percentage = Math.max(0, Math.min(1, clickX / rect.width));
    const newTime = percentage * duration;
    setDragProgressTime(newTime);
  };

  useEffect(() => {
    if (!isDraggingProgress) return;

    const handleMouseMove = (e: MouseEvent) => {
      updateDragTime(e);
    };

    const handleMouseUp = (e: MouseEvent) => {
      updateDragTime(e);
      setIsDraggingProgress(false);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDraggingProgress, duration]);

  useEffect(() => {
    if (!isDraggingProgress && dragProgressTime !== null) {
      playerRef.current?.seekTo(dragProgressTime, 'seconds');
      triggerFeedback('seek', 'fa-solid fa-arrows-left-right');
      setDragProgressTime(null);
    }
  }, [isDraggingProgress]);

  const handleTimelineMouseMove = (e: React.MouseEvent) => {
    if (!timelineRef.current || duration === 0) return;
    const rect = timelineRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const percentage = Math.max(0, Math.min(1, mouseX / rect.width));
    setHoverProgressTime(percentage * duration);
    setHoverPositionX(mouseX);
  };

  const handleTimelineMouseLeave = () => {
    setHoverProgressTime(null);
  };

  const formatTime = (seconds: number) => {
    if (isNaN(seconds) || seconds === null) return '00:00';
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    const pad = (num: number) => String(num).padStart(2, '0');

    if (hrs > 0) {
      return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
    }
    return `${pad(mins)}:${pad(secs)}`;
  };

  const triggerFeedback = (type: 'play' | 'pause' | 'volume' | 'seek', icon: string, text?: string) => {
    setFeedback({
      type,
      icon,
      text,
      triggerKey: Date.now()
    });
  };

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => {
      setFeedback(null);
    }, 600);
    return () => clearTimeout(timer);
  }, [feedback]);

  // Global player keyboard controls (non-YouTube videos only)
  useEffect(() => {
    if (!url || isYouTubeUrl) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isTyping = activeEl && (
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.getAttribute('contenteditable') === 'true'
      );
      if (isTyping) return;

      const hasControl = controlMode === 'all' || hostId === currentUser?.uid || hostId === socket?.id;

      switch (e.key) {
        case ' ': // Space: Play/Pause
          e.preventDefault();
          if (TEMPORARY_INFINITE_LOADING) return;
          if (!hasControl) return;
          if (playingRef.current) {
            handlePause();
            triggerFeedback('pause', 'fa-solid fa-pause');
          } else {
            handlePlay();
            triggerFeedback('play', 'fa-solid fa-play');
          }
          break;

        case 'ArrowLeft': // Arrow Left: Seek 5s Back
          e.preventDefault();
          if (TEMPORARY_INFINITE_LOADING) return;
          if (!hasControl) return;
          if (playerRef.current) {
            const current = playerRef.current.getCurrentTime();
            const target = Math.max(0, current - 5);
            playerRef.current.seekTo(target, 'seconds');
            triggerFeedback('seek', 'fa-solid fa-backward', `-5 сек`);
          }
          break;

        case 'ArrowRight': // Arrow Right: Seek 5s Forward
          e.preventDefault();
          if (TEMPORARY_INFINITE_LOADING) return;
          if (!hasControl) return;
          if (playerRef.current) {
            const current = playerRef.current.getCurrentTime();
            const target = Math.min(duration, current + 5);
            playerRef.current.seekTo(target, 'seconds');
            triggerFeedback('seek', 'fa-solid fa-forward', `+5 сек`);
          }
          break;

        case 'ArrowUp': // Arrow Up: Volume Up
          e.preventDefault();
          setVideoVolume((prev) => {
            const next = Math.min(1, prev + 0.05);
            setVideoMuted(next === 0);
            triggerFeedback('volume', next === 0 ? 'fa-solid fa-volume-xmark' : next < 0.5 ? 'fa-solid fa-volume-low' : 'fa-solid fa-volume-high', `${Math.round(next * 100)}%`);
            return next;
          });
          break;

        case 'ArrowDown': // Arrow Down: Volume Down
          e.preventDefault();
          setVideoVolume((prev) => {
            const next = Math.max(0, prev - 0.05);
            setVideoMuted(next === 0);
            triggerFeedback('volume', next === 0 ? 'fa-solid fa-volume-xmark' : next < 0.5 ? 'fa-solid fa-volume-low' : 'fa-solid fa-volume-high', `${Math.round(next * 100)}%`);
            return next;
          });
          break;

        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [url, isYouTubeUrl, controlMode, hostId, socket?.id, currentUser?.uid, duration]);

  // Periodic video playback synchronization check (Auto-sync)
  useEffect(() => {
    if (TEMPORARY_INFINITE_LOADING) return;
    const interval = setInterval(() => {
      // 1. Only run if we have a player, video is loaded, not buffering, room is not buffering, and locally set to play
      if (!playerRef.current || !url || isBuffering || isRoomBuffering || !playing) return;

      const baseline = roomTimeBaselineRef.current;
      // 2. Only run if the room is playing
      if (!baseline.isPlaying) return;

      // 3. Cooldown check: wait at least 4 seconds after any seek/play/pause action to avoid collisions
      const now = Date.now();
      if (now - lastActionTimeRef.current < 4000) return;

      // 4. Calculate expected room time
      const elapsed = (now - baseline.lastUpdated) / 1000;
      const expectedTime = baseline.currentTime + elapsed;

      // 5. Get local player time
      const localTime = playerRef.current.getCurrentTime();

      // 6. Compare drift
      const drift = expectedTime - localTime;

      // If drift is large (> 3.0s), execute hard seek
      if (Math.abs(drift) > 3.0) {
        console.log(`[Auto-Sync]: Major drift detected: expected=${expectedTime.toFixed(2)}s, local=${localTime.toFixed(2)}s, drift=${drift.toFixed(2)}s. Executing hard seek...`);

        // Update programmatic time trackers to avoid loopback socket emissions
        lastProgrammaticActionTime.current = now;
        lastActionTimeRef.current = now;

        playerRef.current.seekTo(expectedTime, 'seconds');
        setAutoSyncSpeedAdjust(1.0);
      }
      // If lagging slightly (between 0.5s and 3.0s), speed up slightly (1.1x) to catch up smoothly
      else if (drift > 0.5) {
        if (autoSyncSpeedAdjust !== 1.1) {
          console.log(`[Auto-Sync]: Soft sync: speeding up player to 1.1x (lagging by ${drift.toFixed(2)}s)`);
          setAutoSyncSpeedAdjust(1.1);
        }
      }
      // If ahead slightly (between -0.5s and -3.0s), slow down slightly (0.9x) to wait for others
      else if (drift < -0.5) {
        if (autoSyncSpeedAdjust !== 0.9) {
          console.log(`[Auto-Sync]: Soft sync: slowing down player to 0.9x (ahead by ${Math.abs(drift).toFixed(2)}s)`);
          setAutoSyncSpeedAdjust(0.9);
        }
      }
      // In sync: reset speed adjustment to 1.0x
      else {
        if (autoSyncSpeedAdjust !== 1.0) {
          console.log(`[Auto-Sync]: Sync restored (drift=${drift.toFixed(2)}s), resetting speed.`);
          setAutoSyncSpeedAdjust(1.0);
        }
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [url, isBuffering, isRoomBuffering, playing, autoSyncSpeedAdjust]);

  // Configurable ICE/STUN/TURN server configuration for production/development
  // Incorporates Google's public STUNs and the Metered.ca Open Relay free TURN service for out-of-the-box NAT traversal
  const iceConfiguration = {
    iceServers: import.meta.env.VITE_ICE_SERVERS
      ? (() => {
        try {
          return JSON.parse(import.meta.env.VITE_ICE_SERVERS);
        } catch (e) {
          console.error('[WebRTC]: Failed to parse VITE_ICE_SERVERS env variable, falling back to Google STUNs', e);
          return [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' }
          ];
        }
      })()
      : [
        // Google STUNs (Direct P2P connections)
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun3.l.google.com:19302' },
        { urls: 'stun:stun4.l.google.com:19302' },

        // Open Relay Project (Metered.ca) Free public STUN/TURN servers to relay packets behind Symmetric CGNAT/Firewalls
        { urls: 'stun:openrelay.metered.ca:80' },
        {
          urls: 'turn:openrelay.metered.ca:80',
          username: 'openrelayproject',
          credential: 'openrelayproject'
        },
        {
          urls: 'turn:openrelay.metered.ca:443',
          username: 'openrelayproject',
          credential: 'openrelayproject'
        },
        {
          urls: 'turn:openrelay.metered.ca:443?transport=tcp',
          username: 'openrelayproject',
          credential: 'openrelayproject'
        }
      ]
  };

  // Process queued ICE candidates when connection is ready
  const processScreenIceQueue = async (fromSocketId: string, pc: RTCPeerConnection) => {
    const queue = screenIceCandidatesQueue.current.get(fromSocketId);
    if (queue && queue.length > 0) {
      console.log(`[WebRTC]: Processing ${queue.length} queued ICE candidates for ${fromSocketId}`);
      for (const candidate of queue) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.error('[WebRTC]: Error adding queued ICE candidate:', err);
        }
      }
      screenIceCandidatesQueue.current.delete(fromSocketId);
    }
  };

  // Bind active stream to video element when screen share changes
  useEffect(() => {
    const el = videoElementRef.current;
    if (!el) return;

    if (screenShareHost === socket?.id && localStreamRef.current) {
      if (el.srcObject !== localStreamRef.current) {
        console.log('[WebRTC]: Binding local stream to video element');
        el.srcObject = localStreamRef.current;
      }
    } else if (screenShareHost !== socket?.id && remoteStream) {
      if (el.srcObject !== remoteStream) {
        console.log('[WebRTC]: Binding remote stream to video element');
        el.srcObject = remoteStream;
      }
    } else {
      if (el.srcObject !== null) {
        console.log('[WebRTC]: Clearing video element stream');
        el.srcObject = null;
      }
    }
  }, [screenShareHost, remoteStream, socket?.id]);

  // Create WebRTC peer connection for a target socket
  const createPeerConnection = (targetSocketId: string, stream: MediaStream) => {
    console.log('[WebRTC]: Creating peer connection for', targetSocketId);

    // Close existing connection to this target if any
    if (peerConnections.current.has(targetSocketId)) {
      peerConnections.current.get(targetSocketId)!.close();
    }

    const pc = new RTCPeerConnection(iceConfiguration);

    // Add local tracks to peer connection
    stream.getTracks().forEach(track => {
      const sender = pc.addTrack(track, stream);
      if (track.kind === 'video') {
        const bitrate = shareBitrateRef.current;
        if (bitrate !== 'unlimited') {
          // Delay briefly to allow browser connection setup/initialization
          setTimeout(() => {
            try {
              const params = sender.getParameters();
              if (params.encodings && params.encodings.length > 0) {
                params.encodings[0].maxBitrate = Number(bitrate);
                sender.setParameters(params)
                  .then(() => {
                    console.log(`[WebRTC]: Initial maxBitrate ${bitrate} applied to new sender for peer ${targetSocketId}`);
                  })
                  .catch((err) => {
                    console.warn('[WebRTC]: Failed to set initial bitrate parameters:', err);
                  });
              } else {
                console.warn('[WebRTC]: Encodings array is empty or undefined, skipping initial bitrate limit');
              }
            } catch (err) {
              console.warn('[WebRTC]: Error preparing initial parameters:', err);
            }
          }, 100);
        }
      }
    });

    // Send ICE candidates to peer
    pc.onicecandidate = (event) => {
      if (event.candidate && socket) {
        socket.emit('webrtc-candidate', {
          to: targetSocketId,
          candidate: event.candidate
        });
      }
    };

    peerConnections.current.set(targetSocketId, pc);
    return pc;
  };

  // WebRTC handlers for incoming signaling messages
  const handleOffer = async (fromSocketId: string, offer: RTCSessionDescriptionInit) => {
    console.log('[WebRTC]: Received offer from', fromSocketId);

    const pc = new RTCPeerConnection(iceConfiguration);

    pc.onicecandidate = (event) => {
      if (event.candidate && socket) {
        socket.emit('webrtc-candidate', {
          to: fromSocketId,
          candidate: event.candidate
        });
      }
    };

    pc.ontrack = (event) => {
      console.log('[WebRTC]: Received track from', fromSocketId);
      const [remoteMediaStream] = event.streams;
      setRemoteStream(remoteMediaStream);

      // If the incoming stream contains audio tracks, play them via a separate audio element
      if (event.track.kind === 'audio' || remoteMediaStream.getAudioTracks().length > 0) {
        console.log('[WebRTC]: Screen share has audio track, creating audio element');
        const screenAudioId = `screenshare-audio-${fromSocketId}`;
        let screenAudioEl = document.getElementById(screenAudioId) as HTMLAudioElement;
        if (!screenAudioEl) {
          screenAudioEl = document.createElement('audio');
          screenAudioEl.id = screenAudioId;
          screenAudioEl.autoplay = true;
          screenAudioEl.setAttribute('playsinline', 'true');
          screenAudioEl.style.display = 'none';
          document.body.appendChild(screenAudioEl);
        }
        screenAudioEl.srcObject = remoteMediaStream;
        screenAudioEl.play().catch((err: any) => {
          console.warn(`[WebRTC]: Screen share audio autoplay blocked: ${err.message}. Will retry on user interaction.`);
          const retryPlay = () => {
            screenAudioEl?.play().catch(() => { });
            document.removeEventListener('click', retryPlay);
            document.removeEventListener('touchstart', retryPlay);
          };
          document.addEventListener('click', retryPlay, { once: true });
          document.addEventListener('touchstart', retryPlay, { once: true });
        });
      }
    };

    if (peerConnections.current.has(fromSocketId)) {
      peerConnections.current.get(fromSocketId)!.close();
    }
    peerConnections.current.set(fromSocketId, pc);

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      await processScreenIceQueue(fromSocketId, pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      if (socket) {
        socket.emit('webrtc-answer', {
          to: fromSocketId,
          answer: answer
        });
      }
    } catch (err) {
      console.error('[WebRTC]: Error handling offer:', err);
    }
  };

  const handleAnswer = async (fromSocketId: string, answer: RTCSessionDescriptionInit) => {
    console.log('[WebRTC]: Received answer from', fromSocketId);
    const pc = peerConnections.current.get(fromSocketId);
    if (pc) {
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(answer));
        await processScreenIceQueue(fromSocketId, pc);
      } catch (err) {
        console.error('[WebRTC]: Error setting remote answer:', err);
      }
    }
  };

  const handleCandidate = async (fromSocketId: string, candidate: RTCIceCandidateInit) => {
    const pc = peerConnections.current.get(fromSocketId);
    if (pc && pc.remoteDescription) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.error('[WebRTC]: Error adding ICE candidate:', err);
      }
    } else {
      if (!screenIceCandidatesQueue.current.has(fromSocketId)) {
        screenIceCandidatesQueue.current.set(fromSocketId, []);
      }
      screenIceCandidatesQueue.current.get(fromSocketId)!.push(candidate);
      console.log(`[WebRTC]: Queued ICE candidate from ${fromSocketId} because connection is not ready`);
    }
  };


  // Set up socket listeners
  useEffect(() => {
    if (!socket) return;

    socket.on('video-changed', ({ videoState }) => {
      console.log('[socket]: video-changed', videoState);

      // Calculate current running seek time if video is playing
      let targetTime = videoState.currentTime;
      if (videoState.isPlaying && videoState.lastUpdated) {
        const elapsed = (Date.now() - videoState.lastUpdated) / 1000;
        targetTime += elapsed;
      }

      pendingSyncRef.current = {
        currentTime: targetTime,
        isPlaying: videoState.isPlaying
      };

      // Reset trackers for new video
      lastProgrammaticActionTime.current = Date.now();
      lastActionTimeRef.current = Date.now();
      roomTimeBaselineRef.current = {
        currentTime: videoState.currentTime,
        isPlaying: videoState.isPlaying,
        lastUpdated: videoState.lastUpdated || Date.now()
      };

      hasSyncedInitial.current = false;
      setDownloadStatus(null);

      const resolvedUrl = resolveVideoUrl(videoState.url);
      setUrl(resolvedUrl);
      playingRef.current = videoState.isPlaying;
      setPlaying(videoState.isPlaying);
      setMetadata(videoState.metadata || null);
      setOriginalUrl(videoState.originalUrl || null);
    });

    socket.on('download-status', ({ status, message, progress }) => {
      console.log('[socket]: download-status', { status, message, progress });
      setDownloadStatus(status);
      setDownloadProgress(progress);
      setDownloadMessage(message);

      if (status === 'finished') {
        setTimeout(() => {
          setDownloadStatus((current) => (current === 'finished' ? null : current));
        }, 1500);
      }
    });

    socket.on('play-video', ({ currentTime }) => {
      console.log('[socket]: play-video at', currentTime);

      lastProgrammaticActionTime.current = Date.now();
      lastActionTimeRef.current = Date.now();
      roomTimeBaselineRef.current = {
        currentTime: currentTime,
        isPlaying: true,
        lastUpdated: Date.now()
      };

      if (TEMPORARY_INFINITE_LOADING) return;

      playingRef.current = true;
      setPlaying(true);

      if (playerRef.current) {
        const current = playerRef.current.getCurrentTime();
        if (Math.abs(current - currentTime) > 1.2) {
          playerRef.current.seekTo(currentTime, 'seconds');
        }
      }
    });

    socket.on('pause-video', ({ currentTime }) => {
      console.log('[socket]: pause-video at', currentTime);

      lastProgrammaticActionTime.current = Date.now();
      lastActionTimeRef.current = Date.now();
      roomTimeBaselineRef.current = {
        currentTime: currentTime,
        isPlaying: false,
        lastUpdated: Date.now()
      };

      if (TEMPORARY_INFINITE_LOADING) return;

      playingRef.current = false;
      setPlaying(false);

      if (playerRef.current) {
        const current = playerRef.current.getCurrentTime();
        if (Math.abs(current - currentTime) > 1.2) {
          playerRef.current.seekTo(currentTime, 'seconds');
        }
      }
    });

    socket.on('seek-video', ({ currentTime }) => {
      console.log('[socket]: seek-video to', currentTime);

      lastProgrammaticActionTime.current = Date.now();
      lastActionTimeRef.current = Date.now();
      roomTimeBaselineRef.current = {
        currentTime: currentTime,
        isPlaying: roomTimeBaselineRef.current.isPlaying,
        lastUpdated: Date.now()
      };

      if (TEMPORARY_INFINITE_LOADING) return;

      if (playerRef.current) {
        playerRef.current.seekTo(currentTime, 'seconds');
      }
    });

    // WebRTC Signaling Events
    socket.on('webrtc-offer', ({ from, offer }) => {
      handleOffer(from, offer);
    });

    socket.on('webrtc-answer', ({ from, answer }) => {
      handleAnswer(from, answer);
    });

    socket.on('webrtc-candidate', ({ from, candidate }) => {
      handleCandidate(from, candidate);
    });

    const playNotificationSound = (type: 'start' | 'stop') => {
      try {
        const audioCtx = getAudioContext();
        if (!audioCtx) return;
        const oscillator = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();

        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);

        if (type === 'start') {
          // Ascending two-tone chime for start
          oscillator.frequency.setValueAtTime(520, audioCtx.currentTime);
          oscillator.frequency.setValueAtTime(780, audioCtx.currentTime + 0.12);
          gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);
          gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
          oscillator.start(audioCtx.currentTime);
          oscillator.stop(audioCtx.currentTime + 0.35);
        } else {
          // Descending two-tone chime for stop
          oscillator.frequency.setValueAtTime(660, audioCtx.currentTime);
          oscillator.frequency.setValueAtTime(440, audioCtx.currentTime + 0.12);
          gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);
          gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
          oscillator.start(audioCtx.currentTime);
          oscillator.stop(audioCtx.currentTime + 0.35);
        }
      } catch (err) {
        // Audio context not supported or blocked
        console.warn('[notification]: Sound notification failed', err);
      }
    };

    socket.on('screen-share-started', ({ hostSocketId }) => {
      console.log('[socket]: screen-share-started by', hostSocketId);
      setScreenShareHost(hostSocketId);
      playNotificationSound('start');
    });

    socket.on('screen-share-stopped', () => {
      console.log('[socket]: screen-share-stopped');
      peerConnections.current.forEach(pc => pc.close());
      peerConnections.current.clear();
      setRemoteStream(null);
      setScreenShareHost(null);
      document.querySelectorAll('audio[id^="screenshare-audio-"]').forEach(el => el.remove());
    });

    socket.on('room-update', ({ participants: newParticipants }) => {
      console.log('[socket]: room-update', newParticipants);
      const newParts = newParticipants || [];

      // Detect join/leave and add system messages
      setParticipants((prevParticipants) => {
        if (hasSyncedInitial.current && prevParticipants.length > 0) {
          // Find who joined
          newParts.forEach((p: any) => {
            if (!prevParticipants.some((prev) => prev.userId === p.userId)) {
              setMessages((prevMsgs) => [
                ...prevMsgs,
                {
                  id: crypto.randomUUID(),
                  text: `${p.name} присоединился к комнате`,
                  isSystem: true,
                  timestamp: Date.now()
                }
              ]);
            }
          });

          // Find who left
          prevParticipants.forEach((p: any) => {
            if (!newParts.some((np: any) => np.userId === p.userId)) {
              setMessages((prevMsgs) => [
                ...prevMsgs,
                {
                  id: crypto.randomUUID(),
                  text: `${p.name} покинул комнату`,
                  isSystem: true,
                  timestamp: Date.now()
                }
              ]);
            }
          });
        }
        return newParts;
      });

      // If we are currently sharing our screen, connect with any new participants dynamically
      if (localStreamRef.current && socket) {
        newParts.forEach((peer: any) => {
          if (peer.socketId !== socket.id && !peerConnections.current.has(peer.socketId)) {
            console.log('[WebRTC]: New peer joined active screen share, initiating offer for:', peer.socketId);
            const pc = createPeerConnection(peer.socketId, localStreamRef.current!);
            pc.createOffer()
              .then((offer) => pc.setLocalDescription(offer))
              .then(() => {
                socket.emit('webrtc-offer', {
                  to: peer.socketId,
                  offer: pc.localDescription
                });
              })
              .catch((err) => console.error('[WebRTC]: Dynamic offer creation failed:', err));
          }
        });
      }

      // Close connections for peers that left
      const newSocketIds = new Set(newParts.map((p: any) => p.socketId));
      peerConnections.current.forEach((pc, id) => {
        if (!newSocketIds.has(id)) {
          console.log('[WebRTC]: Peer left, closing peer connection:', id);
          pc.close();
          peerConnections.current.delete(id);
        }
      });
    });

    socket.on('typing-update', ({ typingUsers: users }) => {
      // Exclude ourselves from typing list
      const filtered = (users || []).filter(
        (name: string) => name !== currentUser?.displayName
      );
      setTypingUsers(filtered);
    });

    socket.on('control-mode-updated', ({ controlMode }) => {
      console.log('[socket]: control-mode-updated', controlMode);
      setControlMode(controlMode);
    });

    socket.on('host-changed', ({ hostId }) => {
      console.log('[socket]: host-changed', hostId);
      setHostId(hostId);
    });

    socket.on('playlist-updated', ({ playlist }) => {
      console.log('[socket]: playlist-updated', playlist);
      setPlaylist(playlist || []);
    });

    socket.on('control-error', ({ message }) => {
      alert(message);
    });

    socket.on('message-received', ({ message }) => {
      console.log('[socket]: message-received', message);
      setMessages((prev) => [...prev, message]);
    });

    socket.on('reaction-toggled', ({ messageId, emoji, userId, name }) => {
      setMessages((prev) => {
        return prev.map((msg) => {
          if (msg.id !== messageId) return msg;

          const reactions = { ...msg.reactions };
          if (!reactions[emoji]) {
            reactions[emoji] = { userIds: [], displayNames: [] };
          }

          const emojiData = { ...reactions[emoji] };
          const userIdx = emojiData.userIds.indexOf(userId);

          if (userIdx > -1) {
            emojiData.userIds = emojiData.userIds.filter((id: any) => id !== userId);
            emojiData.displayNames = emojiData.displayNames.filter((n: any) => n !== name);
          } else {
            emojiData.userIds = [...emojiData.userIds, userId];
            emojiData.displayNames = [...emojiData.displayNames, name];
          }

          reactions[emoji] = emojiData;
          if (reactions[emoji].userIds.length === 0) {
            delete reactions[emoji];
          }

          return { ...msg, reactions };
        });
      });
    });

    socket.on('screen-effect-received', ({ emoji }) => {
      const burstCount = 15;
      const newEmojis = Array.from({ length: burstCount }).map(() => {
        const id = Math.random().toString(36).substring(2, 9) + '-' + Date.now();
        return {
          id,
          emoji,
          left: 5 + Math.random() * 90,
          delay: Math.random() * 0.8,
          size: 20 + Math.random() * 30,
          rotateStart: -45 + Math.random() * 90,
          rotateEnd: -180 + Math.random() * 360,
        };
      });
      setFloatingEmojis((prev) => [...prev, ...newEmojis]);
      setTimeout(() => {
        setFloatingEmojis((prev) => prev.filter((fe) => !newEmojis.some((ne) => ne.id === fe.id)));
      }, 4500);
    });

    socket.on('buffering-update', ({ bufferingUsers }) => {
      setBufferingParticipants(bufferingUsers || []);
    });

    return () => {
      socket.off('video-changed');
      socket.off('download-status');
      socket.off('play-video');
      socket.off('pause-video');
      socket.off('seek-video');
      socket.off('webrtc-offer');
      socket.off('webrtc-answer');
      socket.off('webrtc-candidate');
      socket.off('screen-share-started');
      socket.off('screen-share-stopped');
      socket.off('room-update');
      socket.off('control-mode-updated');
      socket.off('host-changed');
      socket.off('playlist-updated');
      socket.off('control-error');
      socket.off('message-received');
      socket.off('reaction-toggled');
      socket.off('screen-effect-received');
      socket.off('buffering-update');
      socket.off('typing-update');

      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach(track => track.stop());
      }
      peerConnections.current.forEach(pc => pc.close());
      peerConnections.current.clear();
    };
  }, [socket]);

  // Sync state once the player is ready
  const handleReady = () => {
    if (!hasSyncedInitial.current && pendingSyncRef.current) {
      hasSyncedInitial.current = true;

      const { currentTime, isPlaying } = pendingSyncRef.current;
      pendingSyncRef.current = null; // Clear after sync

      lastProgrammaticActionTime.current = Date.now();

      if (currentTime > 0) {
        playerRef.current?.seekTo(currentTime, 'seconds');
      }

      playingRef.current = isPlaying;
      setPlaying(isPlaying);
      console.log('[player]: sync ready. time:', currentTime, 'playing:', isPlaying);
    }
  };

  const handlePlay = () => {
    setIsBuffering(false);
    if (TEMPORARY_INFINITE_LOADING) {
      setPlaying(false);
      return;
    }
    // Ignore if already logically playing (e.g. resume after buffering)
    if (playing) {
      return;
    }
    const isProgrammatic = Date.now() - lastProgrammaticActionTime.current < 1500;
    console.log('[player]: local onPlay. isProgrammatic:', isProgrammatic);
    if (isProgrammatic) {
      return; // Ignore programmatic play event
    }

    if (!hasControlPermissions) {
      // Revert play action: force state back to baseline state
      setPlaying(roomTimeBaselineRef.current.isPlaying);
      return;
    }

    lastActionTimeRef.current = Date.now();
    playingRef.current = true;
    setPlaying(true);
    const currentTime = playerRef.current?.getCurrentTime() || 0;

    roomTimeBaselineRef.current = {
      currentTime: currentTime,
      isPlaying: true,
      lastUpdated: Date.now()
    };

    socket?.emit('play-video', { currentTime });
  };

  const handlePause = () => {
    setIsBuffering(false);
    if (TEMPORARY_INFINITE_LOADING) {
      setPlaying(false);
      return;
    }
    // Ignore if already logically paused
    if (!playing) {
      return;
    }
    const isProgrammatic = Date.now() - lastProgrammaticActionTime.current < 1500;
    console.log('[player]: local onPause. isProgrammatic:', isProgrammatic);
    if (isProgrammatic) {
      return; // Ignore programmatic pause event
    }

    if (!hasControlPermissions) {
      // Revert pause action: force state back to baseline state
      setPlaying(roomTimeBaselineRef.current.isPlaying);
      return;
    }

    lastActionTimeRef.current = Date.now();
    playingRef.current = false;
    setPlaying(false);
    const currentTime = playerRef.current?.getCurrentTime() || 0;

    roomTimeBaselineRef.current = {
      currentTime: currentTime,
      isPlaying: false,
      lastUpdated: Date.now()
    };

    socket?.emit('pause-video', { currentTime });
  };

  const handleSeek = (seconds: number) => {
    if (TEMPORARY_INFINITE_LOADING) {
      return;
    }
    const isProgrammatic = Date.now() - lastProgrammaticActionTime.current < 1500;
    console.log('[player]: local onSeek:', seconds, 'isProgrammatic:', isProgrammatic);
    if (isProgrammatic) {
      return; // Ignore programmatic seek event
    }

    if (!hasControlPermissions) {
      // Revert seek action: snap back to expected room time
      const baseline = roomTimeBaselineRef.current;
      const elapsed = (baseline.isPlaying && !isRoomBuffering) ? (Date.now() - baseline.lastUpdated) / 1000 : 0;
      const expectedTime = baseline.currentTime + elapsed;
      lastProgrammaticActionTime.current = Date.now();
      playerRef.current?.seekTo(expectedTime, 'seconds');
      return;
    }

    lastActionTimeRef.current = Date.now();

    roomTimeBaselineRef.current = {
      currentTime: seconds,
      isPlaying: playingRef.current,
      lastUpdated: Date.now()
    };

    socket?.emit('seek-video', { currentTime: seconds });
  };


  const handleLoadVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasControlPermissions) {
      alert('У вас нет прав для управления плеером в этой комнате.');
      return;
    }
    const trimmedUrl = inputUrl.trim();
    if (!trimmedUrl) return;

    // Detect YouTube URL
    const isYouTube = trimmedUrl.includes('youtube.com') || trimmedUrl.includes('youtu.be');

    if (isYouTube) {
      console.log('[load-video]: YouTube URL detected. Loading natively...');
      const cleanUrl = cleanYouTubeUrl(trimmedUrl);
      setDownloadStatus(null);
      socket?.emit('change-video', { url: cleanUrl });
      setInputUrl('');
      return;
    }



    setDownloadStatus('starting');
    setDownloadProgress(0);
    setDownloadMessage('Запуск воспроизведения...');

    try {
      const response = await fetch(`${BACKEND_URL}/api/video/download`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: trimmedUrl,
          roomCode,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Не удалось загрузить видео.');
      }

      setInputUrl('');
    } catch (err: any) {
      console.error('[load-video]:', err.message);
      setDownloadStatus('error');
      setDownloadMessage(err.message || 'Ошибка подключения к серверу.');
    }
  };

  const handleEpisodeChange = async (episodeValue: string) => {
    if (!hasControlPermissions) {
      alert('У вас нет прав для управления плеером в этой комнате.');
      return;
    }
    if (!originalUrl || !episodeValue) return;

    const selectedEp = metadata?.episodes?.find((ep: any) => ep.value === episodeValue);
    if (!selectedEp) return;

    // Optimistic UI update: immediately reflect new selection in dropdown
    setMetadata((prev: any) => {
      if (!prev) return prev;
      return {
        ...prev,
        episodes: prev.episodes.map((ep: any) => ({
          ...ep,
          selected: ep.value === episodeValue,
        })),
      };
    });

    setDownloadStatus('starting');
    setDownloadProgress(0);
    setDownloadMessage('Переключение серии...');

    try {
      const activeTranslation = metadata?.translations?.find((t: any) => t.selected);
      const currentSeason = metadata?.seasons?.find((s: any) => s.selected)?.value;

      const body: any = {
        url: originalUrl,
        roomCode,
        playerId: metadata?.selectedPlayerId,
      };

      if (activeTranslation && activeTranslation.mediaId && activeTranslation.mediaHash) {
        body.id = activeTranslation.mediaId;
        body.hash = activeTranslation.mediaHash;
        body.episode = episodeValue;
      } else {
        body.id = selectedEp.id;
        body.hash = selectedEp.hash;
      }

      if (currentSeason) {
        body.season = currentSeason;
      }

      const response = await fetch(`${BACKEND_URL}/api/video/download`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Не удалось переключить серию.');
      }
    } catch (err: any) {
      console.error('[episode-change]:', err.message);
      setDownloadStatus('error');
      setDownloadMessage(err.message || 'Ошибка подключения к серверу.');
    }
  };

  const handleSeasonChange = async (seasonValue: string) => {
    if (!hasControlPermissions) {
      alert('У вас нет прав для управления плеером в этой комнате.');
      return;
    }
    if (!originalUrl || !seasonValue) return;

    // Optimistic UI update: immediately reflect new selection in dropdown
    setMetadata((prev: any) => {
      if (!prev) return prev;
      return {
        ...prev,
        seasons: prev.seasons.map((s: any) => ({
          ...s,
          selected: s.value === seasonValue,
        })),
      };
    });

    setDownloadStatus('starting');
    setDownloadProgress(0);
    setDownloadMessage('Переключение сезона...');

    try {
      const currentTranslation = metadata?.translations?.find((t: any) => t.selected)?.value;
      const response = await fetch(`${BACKEND_URL}/api/video/download`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: originalUrl,
          roomCode,
          playerId: metadata?.selectedPlayerId,
          season: seasonValue,
          translationId: currentTranslation,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Не удалось переключить сезон.');
      }
    } catch (err: any) {
      console.error('[season-change]:', err.message);
      setDownloadStatus('error');
      setDownloadMessage(err.message || 'Ошибка подключения к серверу.');
    }
  };

  const handleTranslationChange = async (translation: any) => {
    if (!hasControlPermissions) {
      alert('У вас нет прав для управления плеером в этой комнате.');
      return;
    }
    if (!originalUrl || !translation) return;

    // Optimistic UI update: immediately reflect new selection in dropdown
    setMetadata((prev: any) => {
      if (!prev) return prev;
      return {
        ...prev,
        translations: prev.translations.map((t: any) => ({
          ...t,
          selected: t.value === translation.value,
        })),
      };
    });

    setDownloadStatus('starting');
    setDownloadProgress(0);
    setDownloadMessage('Переключение озвучки...');

    try {
      const currentEpisode = metadata?.episodes?.find((e: any) => e.selected);
      const currentSeason = metadata?.seasons?.find((s: any) => s.selected)?.value;
      const body: any = { url: originalUrl, roomCode, playerId: metadata?.selectedPlayerId };

      if (translation.mediaId && translation.mediaHash) {
        // translation.mediaId/mediaHash = Kodik serial-level IDs for the new translation.
        // Pass them as id/hash. The backend distinguishes:
        //   - id + hash + episode → serial translation switch (rebuilds serial URL)
        //   - id + hash only      → movie translation (rebuilds video URL) or direct episode switch
        body.id = translation.mediaId;
        body.hash = translation.mediaHash;
        if (metadata?.type === 'serial') {
          // For serials: also pass current episode/season so the backend can navigate
          // to the correct episode in the new translation's page
          if (currentEpisode) body.episode = currentEpisode.value;
          if (currentSeason) body.season = currentSeason;
        }
      } else {
        // Fallback: no mediaId/mediaHash — use translationId query param
        body.translationId = translation.value;
        if (currentEpisode) body.episode = currentEpisode.value;
        if (currentSeason) body.season = currentSeason;
      }

      const response = await fetch(`${BACKEND_URL}/api/video/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Не удалось переключить озвучку.');
      }
    } catch (err: any) {
      console.error('[translation-change]:', err.message);
      setDownloadStatus('error');
      setDownloadMessage(err.message || 'Ошибка подключения к серверу.');
    }
  };

  const handleClearVideo = () => {
    if (!hasControlPermissions) {
      alert('У вас нет прав для управления плеером в этой комнате.');
      return;
    }
    socket?.emit('change-video', { url: null });
  };

  const handleEnded = () => {
    // Only the host (or whoever has control permissions) should trigger next video
    // to prevent multiple clients triggering duplicate next signals.
    if (hasControlPermissions) {
      console.log('[player]: Video ended. Playing next item in playlist...');
      socket?.emit('play-next-video');
    }
  };

  const handleAddToPlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = playlistInputUrl.trim();
    if (!trimmed) return;

    try {
      const response = await fetch(`${BACKEND_URL}/api/playlist/add`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          url: trimmed,
          roomCode,
          username: currentUser?.displayName || 'Guest'
        })
      });

      if (!response.ok) {
        throw new Error('Failed to add item to playlist');
      }

      setPlaylistInputUrl('');
    } catch (err: any) {
      console.error('[playlist]: Error adding item:', err.message);
      alert('Не удалось добавить видео в очередь.');
    }
  };

  const handleRemoveFromPlaylist = (id: string) => {
    if (!hasControlPermissions) {
      alert('У вас нет прав для изменения плейлиста в этой комнате.');
      return;
    }
    socket?.emit('remove-from-playlist', { id });
  };

  const handlePlayNextVideo = () => {
    if (!hasControlPermissions) {
      alert('У вас нет прав для переключения видео.');
      return;
    }
    socket?.emit('play-next-video');
  };





  // Auto-scroll chat to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleChatInputChange = (text: string) => {
    setChatInput(text);
    if (!socket) return;

    // Reset typing timer on empty string
    if (text.trim().length === 0 && isCurrentlyTypingRef.current) {
      isCurrentlyTypingRef.current = false;
      socket.emit('typing-status', { isTyping: false });
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      return;
    }

    if (!isCurrentlyTypingRef.current && text.trim().length > 0) {
      isCurrentlyTypingRef.current = true;
      socket.emit('typing-status', { isTyping: true });
    }

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = setTimeout(() => {
      isCurrentlyTypingRef.current = false;
      socket.emit('typing-status', { isTyping: false });
    }, 2500);
  };

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;

    if (isCurrentlyTypingRef.current) {
      isCurrentlyTypingRef.current = false;
      socket?.emit('typing-status', { isTyping: false });
    }
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    }

    socket?.emit('send-message', {
      text: trimmed,
      replyTo: replyTo ? {
        messageId: replyTo.id,
        senderName: replyTo.sender.name,
        text: replyTo.text,
        imageUrl: replyTo.imageUrl,
        gifUrl: replyTo.gifUrl
      } : undefined
    });
    setChatInput('');
    setReplyTo(null);
  };

  // Fetch GIFs from GIPHY
  useEffect(() => {
    if (!showGifPicker) return;

    const fetchGifs = async () => {
      setLoadingGifs(true);
      try {
        let endpoint = `${BACKEND_URL}/api/gifs/trending?limit=24`;
        if (gifSearch.trim()) {
          endpoint = `${BACKEND_URL}/api/gifs/search?q=${encodeURIComponent(gifSearch.trim())}&limit=24`;
        }

        const response = await fetch(endpoint);
        if (response.ok) {
          const data = await response.json();
          if (data.success) {
            setGifs(data.gifs || []);
          }
        }
      } catch (err) {
        console.error('[Giphy]: Failed to load gifs:', err);
      } finally {
        setLoadingGifs(false);
      }
    };

    const delayDebounceFn = setTimeout(() => {
      fetchGifs();
    }, gifSearch.trim() ? 500 : 0);

    return () => clearTimeout(delayDebounceFn);
  }, [showGifPicker, gifSearch]);

  const handleSendGif = (gifUrl: string) => {
    socket?.emit('send-message', {
      gifUrl,
      replyTo: replyTo ? {
        messageId: replyTo.id,
        senderName: replyTo.sender.name,
        text: replyTo.text,
        imageUrl: replyTo.imageUrl,
        gifUrl: replyTo.gifUrl
      } : undefined
    });
    setShowGifPicker(false);
    setGifSearch('');
    setReplyTo(null);
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      alert('Размер файла не должен превышать 5МБ.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      socket?.emit('send-message', {
        imageUrl: dataUrl,
        replyTo: replyTo ? {
          messageId: replyTo.id,
          senderName: replyTo.sender.name,
          text: replyTo.text,
          imageUrl: replyTo.imageUrl,
          gifUrl: replyTo.gifUrl
        } : undefined
      });
      setReplyTo(null);
    };
    reader.onerror = (err) => {
      console.error('[photo-upload]: Failed to read file:', err);
    };
    reader.readAsDataURL(file);
  };

  const toggleReaction = (messageId: string, emoji: string) => {
    socket?.emit('toggle-reaction', { messageId, emoji });
  };

  const sendScreenEffect = (emoji: string) => {
    socket?.emit('send-screen-effect', { emoji });
    setShowEffectsBar(false);
  };



  return (
    <div className="room-layout">
      {/* Fullscreen Floating Emoji Effects Overlay */}
      {floatingEmojis.length > 0 && (
        <div className="screen-effects-overlay">
          {floatingEmojis.map((fe) => (
            <span
              key={fe.id}
              className="floating-emoji"
              style={{
                left: `${fe.left}%`,
                animationDelay: `${fe.delay}s`,
                fontSize: `${fe.size}px`,
                // Custom CSS properties for CSS keyframes
                ['--rotate-start' as any]: `${fe.rotateStart}deg`,
                ['--rotate-end' as any]: `${fe.rotateEnd}deg`,
              }}
            >
              {fe.emoji}
            </span>
          ))}
        </div>
      )}

      {/* Main Video Area */}
      <div className="video-area">


        {metadata && (
          <div className="serial-controls">
            {metadata.seasons && metadata.seasons.length > 0 && (
              <div className="selector-group">
                <span className="selector-label">Сезон</span>
                <select
                  value={metadata.seasons.find((s: any) => s.selected)?.value || ''}
                  onChange={(e) => handleSeasonChange(e.target.value)}
                  className="premium-select"
                  disabled={!hasControlPermissions}
                >
                  {metadata.seasons.map((season: any) => (
                    <option key={season.value} value={season.value}>
                      {season.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {metadata.episodes && metadata.episodes.length > 0 && (
              <div className="selector-group">
                <span className="selector-label">Серия</span>
                <select
                  value={metadata.episodes.find((e: any) => e.selected)?.value || ''}
                  onChange={(e) => {
                    handleEpisodeChange(e.target.value);
                  }}
                  className="premium-select"
                  disabled={!hasControlPermissions}
                >
                  {metadata.episodes.map((ep: any) => (
                    <option key={ep.value} value={ep.value}>
                      {ep.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {metadata.translations && metadata.translations.length > 0 && (
              <div className="selector-group">
                <span className="selector-label">Озвучка</span>
                <select
                  value={metadata.translations.find((t: any) => t.selected)?.value || ''}
                  onChange={(e) => {
                    const selected = metadata.translations.find((t: any) => t.value === e.target.value);
                    if (selected) handleTranslationChange(selected);
                  }}
                  className="premium-select"
                  disabled={!hasControlPermissions}
                >
                  {metadata.translations.map((translation: any) => (
                    <option key={translation.value} value={translation.value}>
                      {translation.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}







        <div className="player-wrapper-outer" ref={playerWrapperOuterRef}>

          {/* Progress Overlay */}
          {downloadStatus && downloadStatus !== 'finished' && downloadStatus !== 'error' && (
            <div className="download-overlay">
              <div className="download-progress-container">
                <video
                  src={tuntuntunVideo}
                  autoPlay
                  loop
                  muted
                  playsInline
                  style={{
                    width: '80px',
                    height: '80px',
                    borderRadius: '50%',
                    objectFit: 'cover',
                    marginBottom: '20px',
                    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
                    border: '2px solid rgba(255, 255, 255, 0.1)'
                  }}
                />
                <h3>{downloadMessage}</h3>
                <div className="progress-bar-bg">
                  <div className="progress-bar-fill" style={{ width: `${downloadProgress}%` }}></div>
                </div>
                <span className="progress-percent">{Math.round(downloadProgress)}%</span>
              </div>
            </div>
          )}

          {/* Error Overlay */}
          {downloadStatus === 'error' && (
            <div className="download-overlay error">
              <div className="download-progress-container">
                <span className="error-icon" style={{ fontSize: '48px', display: 'block', marginBottom: '16px' }}>⚠️</span>
                <h3>Ошибка загрузки</h3>
                <p style={{ fontSize: '14px', opacity: 0.8, marginBottom: '20px' }}>{downloadMessage}</p>
                <button type="button" className="action-btn-primary" onClick={() => setDownloadStatus(null)}>
                  ОК
                </button>
              </div>
            </div>
          )}

          {screenShareHost ? (
            <div
              className="player-wrapper"
              style={{ position: 'relative', overflow: 'hidden' }}
              onMouseMove={handleMouseMoveControls}
              onMouseLeave={() => setShowControls(false)}
            >
              <video
                ref={videoElementRef}
                autoPlay
                playsInline
                muted={screenShareHost === socket?.id}
                style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#000' }}
              />

              {/* Overlay for Viewer */}
              {screenShareHost !== socket?.id && (
                <div style={{
                  position: 'absolute',
                  top: '16px',
                  left: '16px',
                  background: 'rgba(0, 0, 0, 0.65)',
                  backdropFilter: 'blur(12px)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  padding: '8px 16px',
                  borderRadius: '30px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  fontSize: '13px',
                  color: '#ffffff',
                  zIndex: 10,
                  pointerEvents: 'none',
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)',
                  letterSpacing: '0.3px'
                }}>
                  <span className="pulse-dot" style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    background: '#4caf50',
                    display: 'inline-block',
                    boxShadow: '0 0 8px #4caf50',
                    animation: 'pulse-dot-anim 1.5s infinite ease-in-out'
                  }}></span>
                  <span style={{ fontWeight: 500, opacity: 0.9 }}>
                    Трансляция: <span style={{ fontWeight: 700 }}>{participants.find(p => p.socketId === screenShareHost)?.name || 'Host'}</span>
                  </span>
                </div>
              )}

              {/* Overlay for Streamer (Host) */}
              {screenShareHost === socket?.id && (
                <div style={{
                  position: 'absolute',
                  top: '16px',
                  left: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  zIndex: 10
                }}>
                  <div style={{
                    background: 'rgba(0, 0, 0, 0.65)',
                    backdropFilter: 'blur(12px)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    padding: '8px 16px',
                    borderRadius: '30px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    fontSize: '13px',
                    color: '#ffffff',
                    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)',
                    letterSpacing: '0.3px',
                    pointerEvents: 'none'
                  }}>
                    <span className="pulse-dot" style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: '#4caf50',
                      display: 'inline-block',
                      boxShadow: '0 0 8px #4caf50',
                      animation: 'pulse-dot-anim 1.5s infinite ease-in-out'
                    }}></span>
                    <span style={{ fontWeight: 500, opacity: 0.9 }}>Вы транслируете экран</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowShareSettingsModal(true)}
                    style={{
                      background: 'rgba(0, 0, 0, 0.65)',
                      backdropFilter: 'blur(12px)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      width: '36px',
                      height: '36px',
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#ffffff',
                      cursor: 'pointer',
                      boxShadow: '0 4px 16px rgba(0, 0, 0, 0.35)',
                      transition: 'all 0.2s ease',
                      padding: 0
                    }}
                    onMouseOver={(e) => {
                      e.currentTarget.style.background = 'rgba(255, 255, 255, 0.15)';
                      e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.2)';
                      e.currentTarget.style.transform = 'scale(1.05)';
                    }}
                    onMouseOut={(e) => {
                      e.currentTarget.style.background = 'rgba(0, 0, 0, 0.65)';
                      e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.08)';
                      e.currentTarget.style.transform = 'none';
                    }}
                    title="Настройки качества трансляции"
                  >
                    <i className="fa-solid fa-gear" style={{ fontSize: '14px' }}></i>
                  </button>
                </div>
              )}

              {/* Custom Player Controls Bar */}
              <div
                className="custom-player-controls-bar"
                style={{
                  position: 'absolute',
                  bottom: '16px',
                  left: '16px',
                  right: '16px',
                  background: 'rgba(0, 0, 0, 0.65)',
                  backdropFilter: 'blur(12px)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  height: '48px',
                  borderRadius: '12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0 16px',
                  boxShadow: '0 10px 30px rgba(0, 0, 0, 0.5)',
                  boxSizing: 'border-box',
                  zIndex: 20,
                  opacity: showControls ? 1 : 0,
                  transform: showControls ? 'translateY(0)' : 'translateY(10px)',
                  transition: 'opacity 0.25s cubic-bezier(0.4, 0, 0.2, 1), transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)'
                }}
              >
                {/* Left controls: Audio settings */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      if (videoElementRef.current) {
                        const nextMuted = !videoMuted;
                        setVideoMuted(nextMuted);
                        videoElementRef.current.muted = nextMuted;
                        if (!nextMuted && videoVolume === 0) {
                          setVideoVolume(0.5);
                          videoElementRef.current.volume = 0.5;
                        }
                      }
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      fontSize: '15px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '4px',
                      width: '28px',
                      height: '28px',
                      borderRadius: '50%',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    title={videoMuted ? 'Включить звук' : 'Выключить звук'}
                  >
                    <i className={videoMuted || videoVolume === 0 ? 'fa-solid fa-volume-xmark' : videoVolume < 0.5 ? 'fa-solid fa-volume-low' : 'fa-solid fa-volume-high'}></i>
                  </button>

                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={videoMuted ? 0 : videoVolume}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setVideoVolume(val);
                      if (videoElementRef.current) {
                        videoElementRef.current.volume = val;
                        if (val > 0) {
                          setVideoMuted(false);
                          videoElementRef.current.muted = false;
                        } else {
                          setVideoMuted(true);
                          videoElementRef.current.muted = true;
                        }
                      }
                    }}
                    style={{
                      width: '80px',
                      height: '4px',
                      accentColor: '#ffffff',
                      background: 'rgba(255, 255, 255, 0.2)',
                      border: 'none',
                      outline: 'none',
                      borderRadius: '2px',
                      cursor: 'pointer'
                    }}
                  />
                </div>

                {/* Right controls: PiP & Fullscreen */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {/* Picture in Picture */}
                  <button
                    type="button"
                    onClick={async () => {
                      if (!videoElementRef.current) return;
                      try {
                        if (document.pictureInPictureElement) {
                          await document.exitPictureInPicture();
                        } else {
                          await videoElementRef.current.requestPictureInPicture();
                        }
                      } catch (err) {
                        console.error('[PiP]: Failed to toggle Picture-in-Picture:', err);
                      }
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      fontSize: '15px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '4px',
                      width: '28px',
                      height: '28px',
                      borderRadius: '50%',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    title={isPip ? "Выйти из режима картинка в картинке" : "Картинка в картинке"}
                  >
                    <i className="fa-solid fa-window-restore"></i>
                  </button>

                  {/* Fullscreen */}
                  <button
                    type="button"
                    onClick={() => {
                      if (!playerWrapperOuterRef.current) return;
                      if (!document.fullscreenElement) {
                        playerWrapperOuterRef.current.requestFullscreen()
                          .catch((err) => console.error('[Fullscreen]: Failed to enter fullscreen:', err));
                      } else {
                        document.exitFullscreen();
                      }
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#ffffff',
                      cursor: 'pointer',
                      fontSize: '15px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '4px',
                      width: '28px',
                      height: '28px',
                      borderRadius: '50%',
                      transition: 'background-color 0.2s'
                    }}
                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    title={isFullscreen ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
                  >
                    <i className={isFullscreen ? 'fa-solid fa-compress' : 'fa-solid fa-expand'}></i>
                  </button>
                </div>
              </div>
            </div>
          ) : url ? (
            <div
              className="player-wrapper"
              style={{ position: 'absolute', overflow: 'hidden' }}
              onMouseMove={handleMouseMoveControls}
              onMouseLeave={() => {
                setShowControls(false);
                setShowSpeedMenu(false);
              }}
            >
              <ReactPlayer
                ref={playerRef}
                url={url}
                playing={TEMPORARY_INFINITE_LOADING ? false : shouldActuallyPlay}
                controls={TEMPORARY_INFINITE_LOADING ? false : isYouTubeUrl}
                volume={videoVolume}
                muted={videoMuted}
                playbackRate={playbackSpeed * autoSyncSpeedAdjust}
                pip={isPip}
                onEnablePIP={() => setIsPip(true)}
                onDisablePIP={() => setIsPip(false)}
                width="100%"
                height="100%"
                className="react-player"
                onPlay={handlePlay}
                onPause={handlePause}
                onSeek={handleSeek}
                onReady={handleReady}
                onBuffer={() => setIsBuffering(true)}
                onBufferEnd={() => setIsBuffering(false)}
                onEnded={handleEnded}
                onProgress={(progress) => {
                  if (!isDraggingProgress) {
                    setCurrentTime(progress.playedSeconds);
                  }
                  setBufferedFraction(progress.loaded);
                }}
                onDuration={(d) => setDuration(d)}
                onError={(err: any) => {
                  console.error('[player]: ReactPlayer error:', err);
                }}
                config={{
                  file: {
                    hlsOptions: {
                      maxBufferLength: 180, // Buffer up to 3 minutes ahead (default 30)
                      maxMaxBufferLength: 300, // Max max buffer 5 minutes (default 600)
                      maxBufferSize: 200 * 1024 * 1024, // Increase buffer size to 200MB (default 60MB)
                      enableWorker: true,
                      lowLatencyMode: false
                    }
                  }
                }}
              />

              {/* Transparent Video Play/Pause Click Overlay */}
              {!TEMPORARY_INFINITE_LOADING && !isYouTubeUrl && (
                <div
                  onClick={() => {
                    if (!hasControlPermissions) return;
                    if (playing) {
                      handlePause();
                      triggerFeedback('pause', 'fa-solid fa-pause');
                    } else {
                      handlePlay();
                      triggerFeedback('play', 'fa-solid fa-play');
                    }
                  }}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: '60px',
                    zIndex: 15,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}
                />
              )}

              {/* Buffering Spinner */}
              {(TEMPORARY_INFINITE_LOADING || (!isYouTubeUrl && isRoomBuffering)) && (
                <div style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  zIndex: 16,
                  pointerEvents: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '12px'
                }}>
                  <video
                    src={tuntuntunVideo}
                    autoPlay
                    loop
                    muted
                    playsInline
                    style={{
                      width: '80px',
                      height: '80px',
                      borderRadius: '50%',
                      objectFit: 'cover',
                      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
                      border: '2px solid rgba(255, 255, 255, 0.1)'
                    }}
                  />
                  {TEMPORARY_INFINITE_LOADING ? (
                    <span style={{ color: '#ffffff', fontSize: '14px', textShadow: '0 2px 4px rgba(0,0,0,0.8)', opacity: 0.8 }}>
                      Загрузка видео...
                    </span>
                  ) : (
                    isBuffering && (
                      <div style={{
                        background: 'rgba(0, 0, 0, 0.6)',
                        backdropFilter: 'blur(8px)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        padding: '8px 16px',
                        borderRadius: '20px',
                        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
                        color: '#ffffff',
                        fontSize: '13px',
                        textAlign: 'center',
                        pointerEvents: 'none',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px'
                      }}>
                        <i className="fa-solid fa-circle-notch fa-spin" style={{ color: '#10b981' }}></i>
                        <span>Буферизация...</span>
                      </div>
                    )
                  )}
                </div>
              )}

              {/* Centered Play Button when Paused */}
              {!TEMPORARY_INFINITE_LOADING && !isYouTubeUrl && !playing && !isBuffering && (
                <div style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  zIndex: 16,
                  pointerEvents: 'none',
                  background: 'rgba(0, 0, 0, 0.5)',
                  backdropFilter: 'blur(8px)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  width: '64px',
                  height: '64px',
                  borderRadius: '50%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ffffff',
                  fontSize: '24px',
                  boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)',
                  transition: 'opacity 0.2s, transform 0.2s',
                  opacity: showControls ? 1 : 0
                }}>
                  <i className="fa-solid fa-play" style={{ marginLeft: '4px' }}></i>
                </div>
              )}

              {/* Animated Action Feedback Overlay */}
              {!isYouTubeUrl && feedback && (
                <div
                  key={feedback.triggerKey}
                  className="player-feedback-overlay"
                  style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    zIndex: 17,
                    pointerEvents: 'none',
                    background: 'rgba(0, 0, 0, 0.72)',
                    backdropFilter: 'blur(16px)',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    width: '90px',
                    height: '90px',
                    borderRadius: '50%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#ffffff',
                    boxShadow: '0 12px 40px rgba(0, 0, 0, 0.65)'
                  }}
                >
                  <i className={feedback.icon} style={{ fontSize: '28px' }}></i>
                  {feedback.text && (
                    <span style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      marginTop: '8px',
                      whiteSpace: 'nowrap',
                      letterSpacing: '0.4px',
                      opacity: 0.95
                    }}>
                      {feedback.text}
                    </span>
                  )}
                </div>
              )}

              {/* Custom Player Controls Bar */}
              {!isYouTubeUrl && (
                <div
                  className="custom-player-controls-bar"
                  style={{
                    position: 'absolute',
                    bottom: '16px',
                    left: '16px',
                    right: '16px',
                    background: 'rgba(0, 0, 0, 0.65)',
                    backdropFilter: 'blur(12px)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    padding: '8px 16px 12px 16px',
                    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.5)',
                    boxSizing: 'border-box',
                    zIndex: 20,
                    opacity: showControls ? 1 : 0,
                    transform: showControls ? 'translateY(0)' : 'translateY(10px)',
                    transition: 'opacity 0.25s cubic-bezier(0.4, 0, 0.2, 1), transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)'
                  }}
                >
                  {/* Timeline Row */}
                  <div
                    className="custom-timeline-container"
                    style={{
                      position: 'relative',
                      width: '100%',
                      height: '16px',
                      display: 'flex',
                      alignItems: 'center',
                      cursor: TEMPORARY_INFINITE_LOADING ? 'not-allowed' : 'pointer',
                      marginBottom: '8px',
                      opacity: TEMPORARY_INFINITE_LOADING ? 0.5 : 1
                    }}
                    ref={timelineRef}
                    onMouseDown={(e) => {
                      if (TEMPORARY_INFINITE_LOADING) return;
                      handleTimelineMouseDown(e);
                    }}
                    onMouseMove={(e) => {
                      if (TEMPORARY_INFINITE_LOADING) return;
                      handleTimelineMouseMove(e);
                    }}
                    onMouseLeave={handleTimelineMouseLeave}
                  >
                    {/* Time hover tooltip */}
                    {hoverProgressTime !== null && (
                      <div style={{
                        position: 'absolute',
                        bottom: '24px',
                        left: `${hoverPositionX}px`,
                        transform: 'translateX(-50%)',
                        background: 'rgba(0, 0, 0, 0.8)',
                        backdropFilter: 'blur(4px)',
                        border: '1px solid rgba(255, 255, 255, 0.15)',
                        color: '#ffffff',
                        padding: '4px 8px',
                        borderRadius: '4px',
                        fontSize: '11px',
                        pointerEvents: 'none',
                        whiteSpace: 'nowrap',
                        zIndex: 30
                      }}>
                        {formatTime(hoverProgressTime)}
                      </div>
                    )}

                    {/* Progress Bar Tracks */}
                    <div style={{
                      position: 'relative',
                      width: '100%',
                      height: '4px',
                      background: 'rgba(255, 255, 255, 0.2)',
                      borderRadius: '2px',
                      transition: 'height 0.1s',
                      display: 'flex',
                      alignItems: 'center'
                    }}
                      className="custom-timeline-track"
                    >
                      {/* Buffered portion */}
                      <div style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: `${bufferedFraction * 100}%`,
                        background: 'rgba(255, 255, 255, 0.15)',
                        borderRadius: '2px'
                      }} />

                      {/* Played portion */}
                      <div style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: `${(isDraggingProgress ? (dragProgressTime || 0) : currentTime) / (duration || 1) * 100}%`,
                        background: '#ffffff',
                        borderRadius: '2px'
                      }} />

                      {/* Scrubber Knob */}
                      <div style={{
                        position: 'absolute',
                        left: `${(isDraggingProgress ? (dragProgressTime || 0) : currentTime) / (duration || 1) * 100}%`,
                        width: '12px',
                        height: '12px',
                        borderRadius: '50%',
                        background: '#ffffff',
                        transform: 'translateX(-50%)',
                        boxShadow: '0 0 4px rgba(0,0,0,0.5)',
                        transition: 'transform 0.1s',
                        display: isDraggingProgress ? 'block' : undefined
                      }}
                        className={`custom-timeline-thumb ${isDraggingProgress ? 'dragging' : ''}`}
                      />
                    </div>
                  </div>

                  {/* Buttons Row */}
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    height: '32px'
                  }}>
                    {/* Left controls */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      {/* Play/Pause */}
                      <button
                        type="button"
                        onClick={() => {
                          if (TEMPORARY_INFINITE_LOADING) return;
                          if (!hasControlPermissions) return;
                          if (playing) {
                            handlePause();
                            triggerFeedback('pause', 'fa-solid fa-pause');
                          } else {
                            handlePlay();
                            triggerFeedback('play', 'fa-solid fa-play');
                          }
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          cursor: TEMPORARY_INFINITE_LOADING ? 'not-allowed' : 'pointer',
                          fontSize: '15px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          transition: 'background-color 0.2s, transform 0.1s',
                          opacity: TEMPORARY_INFINITE_LOADING ? 0.5 : 1
                        }}
                        onMouseOver={(e) => {
                          if (TEMPORARY_INFINITE_LOADING) return;
                          e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)';
                        }}
                        onMouseOut={(e) => {
                          if (TEMPORARY_INFINITE_LOADING) return;
                          e.currentTarget.style.backgroundColor = 'transparent';
                        }}
                        title={TEMPORARY_INFINITE_LOADING ? 'Загрузка...' : playing ? 'Пауза' : 'Воспроизведение'}
                      >
                        <i className={playing ? 'fa-solid fa-pause' : 'fa-solid fa-play'}></i>
                      </button>

                      {/* Next Video / Skip */}
                      <button
                        type="button"
                        onClick={() => {
                          if (TEMPORARY_INFINITE_LOADING) return;
                          handlePlayNextVideo();
                          triggerFeedback('seek', 'fa-solid fa-forward', 'Следующее видео');
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          cursor: TEMPORARY_INFINITE_LOADING ? 'not-allowed' : 'pointer',
                          fontSize: '15px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          transition: 'background-color 0.2s, transform 0.1s',
                          opacity: TEMPORARY_INFINITE_LOADING ? 0.5 : 1
                        }}
                        onMouseOver={(e) => {
                          if (TEMPORARY_INFINITE_LOADING) return;
                          e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)';
                        }}
                        onMouseOut={(e) => {
                          if (TEMPORARY_INFINITE_LOADING) return;
                          e.currentTarget.style.backgroundColor = 'transparent';
                        }}
                        title="Следующее видео"
                      >
                        <i className="fa-solid fa-forward"></i>
                      </button>

                      {/* Volume Mute */}
                      <button
                        type="button"
                        onClick={() => {
                          const nextMuted = !videoMuted;
                          setVideoMuted(nextMuted);
                          if (!nextMuted && videoVolume === 0) {
                            setVideoVolume(0.5);
                          }
                          const targetVolumeVal = nextMuted ? 0 : (videoVolume === 0 ? 0.5 : videoVolume);
                          triggerFeedback('volume', nextMuted ? 'fa-solid fa-volume-xmark' : targetVolumeVal < 0.5 ? 'fa-solid fa-volume-low' : 'fa-solid fa-volume-high', nextMuted ? 'Выкл' : `${Math.round(targetVolumeVal * 100)}%`);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          cursor: 'pointer',
                          fontSize: '15px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          transition: 'background-color 0.2s'
                        }}
                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title={videoMuted ? 'Включить звук' : 'Выключить звук'}
                      >
                        <i className={videoMuted || videoVolume === 0 ? 'fa-solid fa-volume-xmark' : videoVolume < 0.5 ? 'fa-solid fa-volume-low' : 'fa-solid fa-volume-high'}></i>
                      </button>

                      {/* Volume Slider */}
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.05"
                        value={videoMuted ? 0 : videoVolume}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setVideoVolume(val);
                          if (val > 0) {
                            setVideoMuted(false);
                          } else {
                            setVideoMuted(true);
                          }
                          triggerFeedback('volume', val === 0 ? 'fa-solid fa-volume-xmark' : val < 0.5 ? 'fa-solid fa-volume-low' : 'fa-solid fa-volume-high', `${Math.round(val * 100)}%`);
                        }}
                        style={{
                          width: '70px',
                          height: '4px',
                          accentColor: '#ffffff',
                          background: 'rgba(255, 255, 255, 0.2)',
                          border: 'none',
                          outline: 'none',
                          borderRadius: '2px',
                          cursor: 'pointer'
                        }}
                      />

                      {/* Time Indicator */}
                      <span style={{
                        color: 'rgba(255, 255, 255, 0.8)',
                        fontSize: '13px',
                        marginLeft: '4px',
                        fontFamily: 'monospace',
                        userSelect: 'none'
                      }}>
                        {formatTime(isDraggingProgress && dragProgressTime !== null ? dragProgressTime : currentTime)} / {formatTime(duration)}
                      </span>
                    </div>

                    {/* Right controls */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', position: 'relative' }}>
                      {/* Speed button and popup menu */}
                      <div style={{ position: 'relative' }}>
                        <button
                          type="button"
                          onClick={() => setShowSpeedMenu(!showSpeedMenu)}
                          style={{
                            background: showSpeedMenu ? 'rgba(255, 255, 255, 0.12)' : 'transparent',
                            border: 'none',
                            color: '#ffffff',
                            cursor: 'pointer',
                            fontSize: '12px',
                            fontWeight: 600,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '4px 8px',
                            height: '28px',
                            borderRadius: '14px',
                            transition: 'background-color 0.2s',
                            gap: '4px'
                          }}
                          onMouseOver={(e) => { if (!showSpeedMenu) e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'; }}
                          onMouseOut={(e) => { if (!showSpeedMenu) e.currentTarget.style.backgroundColor = 'transparent'; }}
                          title="Скорость воспроизведения"
                        >
                          <span>{playbackSpeed}x</span>
                          <i className="fa-solid fa-chevron-up" style={{
                            fontSize: '8px',
                            transform: showSpeedMenu ? 'rotate(180deg)' : 'none',
                            transition: 'transform 0.2s'
                          }}></i>
                        </button>

                        {/* Speed Selection Popover Menu */}
                        {showSpeedMenu && (
                          <div
                            className="custom-player-speed-menu"
                            style={{
                              position: 'absolute',
                              bottom: '36px',
                              right: 0,
                              background: 'rgba(0, 0, 0, 0.85)',
                              backdropFilter: 'blur(16px)',
                              border: '1px solid rgba(255, 255, 255, 0.1)',
                              borderRadius: '8px',
                              padding: '4px 0',
                              display: 'flex',
                              flexDirection: 'column',
                              minWidth: '70px',
                              boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                              zIndex: 30
                            }}
                          >
                            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((speed) => (
                              <button
                                key={speed}
                                type="button"
                                onClick={() => {
                                  setPlaybackSpeed(speed);
                                  setShowSpeedMenu(false);
                                }}
                                style={{
                                  background: playbackSpeed === speed ? 'rgba(255, 255, 255, 0.15)' : 'transparent',
                                  border: 'none',
                                  color: playbackSpeed === speed ? '#ffffff' : 'rgba(255, 255, 255, 0.7)',
                                  padding: '6px 12px',
                                  fontSize: '12px',
                                  textAlign: 'center',
                                  cursor: 'pointer',
                                  transition: 'all 0.15s',
                                  fontWeight: playbackSpeed === speed ? 600 : 400
                                }}
                                onMouseOver={(e) => {
                                  e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)';
                                  e.currentTarget.style.color = '#ffffff';
                                }}
                                onMouseOut={(e) => {
                                  e.currentTarget.style.background = playbackSpeed === speed ? 'rgba(255, 255, 255, 0.15)' : 'transparent';
                                  e.currentTarget.style.color = playbackSpeed === speed ? '#ffffff' : 'rgba(255, 255, 255, 0.7)';
                                }}
                              >
                                {speed}x
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Picture in Picture */}
                      <button
                        type="button"
                        onClick={() => {
                          setIsPip(!isPip);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          cursor: 'pointer',
                          fontSize: '15px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          transition: 'background-color 0.2s'
                        }}
                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title={isPip ? "Выйти из режима картинка в картинке" : "Картинка в картинке"}
                      >
                        <i className="fa-solid fa-window-restore"></i>
                      </button>

                      {/* Fullscreen */}
                      <button
                        type="button"
                        onClick={() => {
                          if (!playerWrapperOuterRef.current) return;
                          if (!document.fullscreenElement) {
                            playerWrapperOuterRef.current.requestFullscreen()
                              .catch((err) => console.error('[Fullscreen]: Failed to enter fullscreen:', err));
                          } else {
                            document.exitFullscreen();
                          }
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          cursor: 'pointer',
                          fontSize: '15px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '4px',
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          transition: 'background-color 0.2s'
                        }}
                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255, 255, 255, 0.08)'}
                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title={isFullscreen ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
                      >
                        <i className={isFullscreen ? 'fa-solid fa-compress' : 'fa-solid fa-expand'}></i>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            !downloadStatus && (
              <div className="player-placeholder" style={{ position: 'absolute', overflow: 'hidden' }}>
                {/* Subtle watermark background icon */}
                <i className="fa-solid fa-clapperboard" style={{
                  position: 'absolute',
                  fontSize: '180px',
                  color: 'rgba(255, 255, 255, 0.03)',
                  pointerEvents: 'none',
                  zIndex: 0
                }}></i>

                <div className="placeholder-content" style={{ position: 'relative', zIndex: 1 }}>
                  <h3>Видео не загружено</h3>
                  <p>Вставьте ссылку на видео, чтобы смотреть что-то вместе с друзьями.</p>
                </div>
              </div>
            )
          )}
        </div>

        {/* Playback Queue Section was removed from here and relocated to the sidebar */}
      </div>

      {/* Sidebar Resize Handle */}
      <div
        className="sidebar-resize-handle"
        onMouseDown={handleMouseDown}
        style={{
          width: '8px',
          cursor: 'col-resize',
          alignSelf: 'stretch',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
          zIndex: 10,
          margin: '0 -20px 0 -12px',
          userSelect: 'none'
        }}
      >
        <div
          className="resize-handle-bar"
          style={{
            width: '2px',
            height: '40px',
            borderRadius: '1px',
            background: 'rgba(255, 255, 255, 0.1)',
            transition: 'background 0.2s, box-shadow 0.2s'
          }}
        ></div>
      </div>

      {/* Sidebar Controls */}
      <div className="room-sidebar" style={{ width: `${sidebarWidth}px` }}>
        {/* Sidebar Card */}
        <div className="room-card-sidebar chat-card" style={{ position: 'relative', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px', height: '100%' }}>

          {/* Toggle tabs for everyone */}
          <div className="sidebar-tabs-container">
            <button
              type="button"
              className={`sidebar-tab-btn ${activeTab === 'chat' ? 'active' : ''}`}
              onClick={() => setActiveTab('chat')}
            >
              <i className="fa-solid fa-comments"></i> Чат
            </button>
            <button
              type="button"
              className={`sidebar-tab-btn ${activeTab === 'queue' ? 'active' : ''}`}
              onClick={() => setActiveTab('queue')}
            >
              <i className="fa-solid fa-play"></i> Медиа ({playlist.length})
            </button>
          </div>


          {activeTab === 'chat' ? (
            <>
              {/* Chat Content */}
              <div className="chat-messages-container" style={{
                flex: 1,
                overflowY: 'auto',
                overflowX: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                paddingRight: '6px',
                minHeight: '220px'
              }}>
                {messages.length === 0 ? (
                  <div style={{ textAlign: 'center', margin: 'auto', fontSize: '13px', color: 'var(--text)', opacity: 0.6 }}>
                    Здесь пока ничего нет. Напишите первое сообщение!
                  </div>
                ) : (
                  messages.map((msg) => {
                    if (msg.isSystem) {
                      return (
                        <div
                          key={msg.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'center',
                            width: '100%',
                            margin: '6px 0',
                            padding: '0 10px'
                          }}
                        >
                          <div style={{
                            background: 'rgba(255, 255, 255, 0.04)',
                            border: '1px solid rgba(255, 255, 255, 0.02)',
                            borderRadius: '12px',
                            padding: '4px 12px',
                            fontSize: '11px',
                            color: 'rgba(255, 255, 255, 0.5)',
                            textAlign: 'center',
                            maxWidth: '90%',
                            boxShadow: '0 2px 8px rgba(0,0,0,0.1)'
                          }}>
                            {msg.text}
                          </div>
                        </div>
                      );
                    }

                    const isMsgHost = msg.sender?.userId === hostId;
                    const isCurrentUser = msg.sender?.userId === currentUser?.uid || msg.sender?.socketId === socket?.id;
                    const date = new Date(msg.timestamp);
                    const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

                    const handleTouchStart = (e: React.TouchEvent) => {
                      const touch = e.touches[0];
                      const state = getTouchState(msg.id);
                      state.startX = touch.clientX;
                      state.startY = touch.clientY;
                      state.isSwipeCancelled = false;

                      if (state.longPressTimer) clearTimeout(state.longPressTimer);
                      state.longPressTimer = setTimeout(() => {
                        if (navigator.vibrate) navigator.vibrate(50);
                        setActiveReactionsPopoverId(msg.id);
                        state.isSwipeCancelled = true;
                      }, 500); // 500ms long press
                    };

                    const handleTouchMove = (e: React.TouchEvent) => {
                      const touch = e.touches[0];
                      const state = getTouchState(msg.id);
                      const diffX = touch.clientX - state.startX;
                      const diffY = touch.clientY - state.startY;

                      if (Math.abs(diffX) > 10 || Math.abs(diffY) > 10) {
                        if (state.longPressTimer) {
                          clearTimeout(state.longPressTimer);
                          state.longPressTimer = null;
                        }
                      }

                      if (!state.isSwipeCancelled && diffX < 0 && Math.abs(diffY) < 30) {
                        const bubbleElement = e.currentTarget as HTMLElement;
                        const translateVal = Math.max(diffX, -60);
                        bubbleElement.style.transform = `translateX(${translateVal}px)`;
                        bubbleElement.style.transition = 'none';

                        const wrapper = bubbleElement.closest('.chat-message-bubble-wrapper');
                        if (wrapper) {
                          const indicator = wrapper.querySelector('.swipe-reply-indicator') as HTMLElement;
                          if (indicator) {
                            indicator.style.opacity = Math.min(Math.abs(diffX) / 50, 1).toString();
                          }
                        }
                      }
                    };

                    const handleTouchEnd = (e: React.TouchEvent) => {
                      const state = getTouchState(msg.id);
                      if (state.longPressTimer) {
                        clearTimeout(state.longPressTimer);
                        state.longPressTimer = null;
                      }

                      const bubbleElement = e.currentTarget as HTMLElement;
                      bubbleElement.style.transition = 'transform 0.2s cubic-bezier(0.16, 1, 0.3, 1)';
                      bubbleElement.style.transform = '';

                      const wrapper = bubbleElement.closest('.chat-message-bubble-wrapper');
                      if (wrapper) {
                        const indicator = wrapper.querySelector('.swipe-reply-indicator') as HTMLElement;
                        if (indicator) {
                          indicator.style.opacity = '0';
                          indicator.style.transition = 'opacity 0.2s';
                        }
                      }

                      const endX = e.changedTouches[0].clientX;
                      const diffX = endX - state.startX;

                      if (!state.isSwipeCancelled && diffX < -50) {
                        setReplyTo(msg);
                        if (navigator.vibrate) navigator.vibrate(30);
                      }

                      const now = Date.now();
                      if (now - state.lastTapTime < 300) {
                        toggleReaction(msg.id, '❤️');
                        if (navigator.vibrate) navigator.vibrate([30, 50]);
                        state.lastTapTime = 0;
                      } else {
                        state.lastTapTime = now;
                      }
                    };

                    return (
                      <div
                        id={`msg-${msg.id}`}
                        key={msg.id}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: isCurrentUser ? 'flex-end' : 'flex-start',
                          width: '100%',
                          marginBottom: '8px'
                        }}
                      >
                        {/* Reply Header Preview if this message is a reply */}
                        {msg.replyTo && (
                          <div
                            onClick={() => {
                              const element = document.getElementById(`msg-${msg.replyTo.messageId}`);
                              if (element) {
                                element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                element.classList.remove('message-flash-active');
                                void element.offsetWidth; // Trigger reflow
                                element.classList.add('message-flash-active');
                                setTimeout(() => {
                                  element.classList.remove('message-flash-active');
                                }, 1000);
                              }
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              background: 'rgba(255, 255, 255, 0.04)',
                              borderLeft: '2px solid #3b82f6',
                              padding: '4px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              color: 'rgba(255, 255, 255, 0.6)',
                              marginBottom: '2px',
                              cursor: 'pointer',
                              alignSelf: isCurrentUser ? 'flex-end' : 'flex-start',
                              maxWidth: '90%',
                              width: 'fit-content',
                              userSelect: 'none'
                            }}
                          >
                            <i className="fa-solid fa-reply" style={{ fontSize: '10px', opacity: 0.7 }}></i>
                            <span style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                              {msg.replyTo.senderName}: {msg.replyTo.text || (msg.replyTo.imageUrl ? '[Изображение]' : msg.replyTo.gifUrl ? '[GIF]' : '')}
                            </span>
                          </div>
                        )}

                        {!isCurrentUser && (
                          <span style={{ fontSize: '11px', color: 'var(--text)', opacity: 0.7, marginBottom: '2px', marginLeft: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            {msg.sender.name}
                            {isMsgHost && <span style={{ color: '#ffd700', fontSize: '10px' }} title="Хост комнаты">👑</span>}
                          </span>
                        )}

                        <div
                          className="chat-message-bubble-wrapper"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            flexDirection: isCurrentUser ? 'row-reverse' : 'row',
                            gap: '8px',
                            width: '100%',
                            position: 'relative'
                          }}
                        >
                          {!isCurrentUser && msg.sender.photoURL && (
                            <img
                              src={msg.sender.photoURL}
                              alt=""
                              style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                            />
                          )}

                          {/* Swipe Reply Indicator (hidden behind the bubble, revealed on swipe left) */}
                          <div
                            style={{
                              position: 'absolute',
                              left: 'auto',
                              right: isCurrentUser ? '16px' : '40px',
                              top: '50%',
                              transform: 'translateY(-50%)',
                              zIndex: 0,
                              color: '#3b82f6',
                              opacity: 0,
                              transition: 'opacity 0.2s',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              pointerEvents: 'none'
                            }}
                            className="swipe-reply-indicator"
                          >
                            <i className="fa-solid fa-reply" style={{ fontSize: '14px' }}></i>
                          </div>

                          {/* Message bubble itself */}
                          <div
                            onDoubleClick={() => toggleReaction(msg.id, '❤️')}
                            onTouchStart={handleTouchStart}
                            onTouchMove={handleTouchMove}
                            onTouchEnd={handleTouchEnd}
                            onContextMenu={(e) => {
                              if (window.innerWidth <= 768) {
                                e.preventDefault();
                              }
                            }}
                            style={{
                              cursor: 'pointer',
                              maxWidth: '85%',
                              touchAction: 'manipulation',
                              userSelect: 'none',
                              WebkitUserSelect: 'none',
                              zIndex: 1
                            }}
                          >
                            {msg.imageUrl ? (
                              <img
                                src={msg.imageUrl}
                                alt="Uploaded Photo"
                                style={{
                                  maxWidth: '100%',
                                  maxHeight: '220px',
                                  borderRadius: '10px',
                                  objectFit: 'contain',
                                  border: '1px solid rgba(255, 255, 255, 0.08)',
                                  display: 'block'
                                }}
                              />
                            ) : msg.gifUrl ? (
                              <img
                                src={msg.gifUrl}
                                alt="GIF"
                                style={{
                                  maxWidth: '100%',
                                  maxHeight: '160px',
                                  borderRadius: '10px',
                                  objectFit: 'contain',
                                  border: '1px solid rgba(255, 255, 255, 0.08)',
                                  display: 'block'
                                }}
                              />
                            ) : (
                              <div style={{
                                background: isCurrentUser ? '#ffffff' : 'rgba(255, 255, 255, 0.05)',
                                color: isCurrentUser ? '#000000' : 'var(--text-h)',
                                border: '1px solid ' + (isCurrentUser ? 'transparent' : 'rgba(255, 255, 255, 0.08)'),
                                borderRadius: isCurrentUser ? '14px 14px 2px 14px' : '14px 14px 14px 2px',
                                padding: '10px 14px',
                                fontSize: '14px',
                                lineHeight: '1.4',
                                wordBreak: 'break-word',
                                boxShadow: isCurrentUser ? '0 4px 12px rgba(255, 255, 255, 0.08)' : 'none'
                              }}>
                                {msg.text}
                              </div>
                            )}
                          </div>

                          <span style={{ fontSize: '9px', color: 'var(--text)', opacity: 0.5, flexShrink: 0, marginBottom: '2px' }}>{timeStr}</span>

                          {/* Actions panel on hover */}
                          <div className={`chat-message-actions ${activeReactionsPopoverId === msg.id ? 'active' : ''}`}>
                            {/* Reply button */}
                            <button
                              type="button"
                              className="chat-action-btn"
                              title="Ответить"
                              onClick={() => setReplyTo(msg)}
                            >
                              <i className="fa-solid fa-reply"></i>
                            </button>

                            {/* Emoji trigger popover */}
                            <div
                              className="emoji-trigger-container"
                              onMouseEnter={(e) => adjustPopoverPosition(e.currentTarget)}
                            >
                              <button
                                type="button"
                                className="chat-action-btn"
                                title="Добавить реакцию"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveReactionsPopoverId(activeReactionsPopoverId === msg.id ? null : msg.id);
                                }}
                              >
                                <i className="fa-regular fa-face-smile"></i>
                              </button>
                              <div className={`emoji-popover ${activeReactionsPopoverId === msg.id ? 'active' : ''}`}>
                                {EMOJIS.map((emoji) => (
                                  <span
                                    key={emoji}
                                    onClick={() => {
                                      toggleReaction(msg.id, emoji);
                                      setActiveReactionsPopoverId(null);
                                    }}
                                  >
                                    {emoji}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Reactions list below bubble */}
                        {msg.reactions && Object.keys(msg.reactions).length > 0 && (
                          <div style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: '4px',
                            marginTop: '4px',
                            marginBottom: '2px',
                            paddingLeft: isCurrentUser ? '0' : (msg.sender.photoURL ? '32px' : '4px'),
                            paddingRight: isCurrentUser ? '4px' : '0',
                            justifyContent: isCurrentUser ? 'flex-end' : 'flex-start',
                            maxWidth: '85%'
                          }}>
                            {Object.entries(msg.reactions).map(([emoji, reactionData]: [string, any]) => {
                              const hasMyReaction = reactionData.userIds.includes(currentUser?.uid || socket?.id);
                              const usersTooltip = reactionData.displayNames.join(', ');
                              return (
                                <div
                                  key={emoji}
                                  onClick={() => toggleReaction(msg.id, emoji)}
                                  title={usersTooltip}
                                  className="reaction-pill"
                                  style={{
                                    background: hasMyReaction ? 'rgba(59, 130, 246, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                                    border: '1px solid ' + (hasMyReaction ? 'rgba(59, 130, 246, 0.3)' : 'rgba(255, 255, 255, 0.08)'),
                                    borderRadius: '10px',
                                    padding: '2px 6px',
                                    fontSize: '11px',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    color: hasMyReaction ? '#3b82f6' : 'rgba(255,255,255,0.7)',
                                    transition: 'all 0.15s ease',
                                    userSelect: 'none'
                                  }}
                                >
                                  <span>{emoji}</span>
                                  <span style={{ fontWeight: 600 }}>{reactionData.userIds.length}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* GIPHY GIF Picker Popover */}
              {showGifPicker && (
                <div className="gif-picker-popover" style={{
                  position: 'absolute',
                  bottom: '60px',
                  left: '10px',
                  right: '10px',
                  background: 'var(--social-bg)',
                  border: '1px solid var(--border)',
                  borderRadius: '14px',
                  boxShadow: 'var(--shadow)',
                  padding: '12px',
                  zIndex: 100,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  animation: 'slideDown 0.2s ease-out'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-h)' }}>⚡ Поиск GIFs от GIPHY</span>
                    <button
                      type="button"
                      onClick={() => setShowGifPicker(false)}
                      style={{ background: 'transparent', border: 'none', color: 'var(--text)', cursor: 'pointer', fontSize: '14px' }}
                    >
                      ✕
                    </button>
                  </div>

                  <input
                    type="text"
                    placeholder="Поиск гифок..."
                    value={gifSearch}
                    onChange={(e) => setGifSearch(e.target.value)}
                    style={{
                      width: '100%',
                      background: 'var(--bg)',
                      border: '1px solid var(--border)',
                      borderRadius: '8px',
                      color: 'var(--text-h)',
                      fontSize: '12px',
                      padding: '6px 10px',
                      outline: 'none',
                      boxSizing: 'border-box'
                    }}
                  />

                  <div className="gif-grid" style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: '6px',
                    maxHeight: '180px',
                    overflowY: 'auto',
                    paddingRight: '4px',
                    minHeight: '100px'
                  }}>
                    {loadingGifs ? (
                      <div style={{ gridColumn: 'span 3', textAlign: 'center', margin: 'auto', fontSize: '12px', opacity: 0.6 }}>
                        Загрузка...
                      </div>
                    ) : gifs.length === 0 ? (
                      <div style={{ gridColumn: 'span 3', textAlign: 'center', margin: 'auto', fontSize: '12px', opacity: 0.6 }}>
                        Ничего не найдено
                      </div>
                    ) : (
                      gifs.map((gif) => (
                        <img
                          key={gif.id}
                          src={gif.previewUrl}
                          alt={gif.title}
                          onClick={() => handleSendGif(gif.url)}
                          style={{
                            width: '100%',
                            height: '60px',
                            objectFit: 'cover',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            transition: 'opacity 0.2s'
                          }}
                          onMouseOver={(e) => (e.currentTarget.style.opacity = '0.8')}
                          onMouseOut={(e) => (e.currentTarget.style.opacity = '1')}
                        />
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Effects Picker Popover */}
              {showEffectsBar && (
                <div className="effects-picker-popover" style={{
                  position: 'absolute',
                  bottom: '60px',
                  right: '10px',
                  left: '10px',
                  background: 'var(--social-bg)',
                  border: '1px solid var(--border)',
                  borderRadius: '14px',
                  boxShadow: 'var(--shadow)',
                  padding: '12px',
                  zIndex: 100,
                  display: 'flex',
                  justifyContent: 'space-around',
                  alignItems: 'center',
                  animation: 'slideDown 0.2s ease-out'
                }}>
                  {['❤️', '😂', '🎉', '🔥', '👏', '😱', '💯'].map((emoji) => (
                    <span
                      key={emoji}
                      onClick={() => sendScreenEffect(emoji)}
                      style={{
                        fontSize: '24px',
                        cursor: 'pointer',
                        transition: 'transform 0.15s ease',
                        userSelect: 'none'
                      }}
                      onMouseOver={(e) => e.currentTarget.style.transform = 'scale(1.35) rotate(5deg)'}
                      onMouseOut={(e) => e.currentTarget.style.transform = 'none'}
                    >
                      {emoji}
                    </span>
                  ))}
                </div>
              )}

              {/* Reply Preview indicator */}
              {replyTo && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  background: 'rgba(59, 130, 246, 0.1)',
                  border: '1px solid rgba(59, 130, 246, 0.2)',
                  borderRadius: '8px',
                  padding: '6px 12px',
                  marginBottom: '8px',
                  fontSize: '12px',
                  color: 'rgba(255, 255, 255, 0.8)',
                  userSelect: 'none'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden' }}>
                    <i className="fa-solid fa-reply" style={{ color: '#3b82f6' }}></i>
                    <span style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      Ответ пользователю <strong>{replyTo.sender.name}</strong>: {replyTo.text || (replyTo.imageUrl ? '[Изображение]' : replyTo.gifUrl ? '[GIF]' : '')}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTo(null)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'rgba(255, 255, 255, 0.5)',
                      cursor: 'pointer',
                      padding: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      transition: 'color 0.2s'
                    }}
                    onMouseOver={(e) => e.currentTarget.style.color = '#ffffff'}
                    onMouseOut={(e) => e.currentTarget.style.color = 'rgba(255, 255, 255, 0.5)'}
                  >
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                </div>
              )}

              {/* Typing Indicator */}
              {typingUsers.length > 0 && (
                <div style={{
                  padding: '6px 12px',
                  fontSize: '11px',
                  color: 'rgba(255, 255, 255, 0.45)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: 'rgba(255, 255, 255, 0.01)',
                  borderTop: '1px solid rgba(255, 255, 255, 0.02)',
                  width: '100%',
                  boxSizing: 'border-box'
                }}>
                  <span style={{ fontWeight: 400 }}>
                    {typingUsers.join(', ')} {typingUsers.length === 1 ? 'печатает' : 'печатают'}
                  </span>
                  <div className="typing-dots" style={{ display: 'flex', gap: '3px', alignItems: 'center' }}>
                    <span className="typing-dot" style={{ width: '4px', height: '4px', background: 'rgba(255,255,255,0.5)', borderRadius: '50%', display: 'inline-block' }}></span>
                    <span className="typing-dot" style={{ width: '4px', height: '4px', background: 'rgba(255,255,255,0.5)', borderRadius: '50%', display: 'inline-block' }}></span>
                    <span className="typing-dot" style={{ width: '4px', height: '4px', background: 'rgba(255,255,255,0.5)', borderRadius: '50%', display: 'inline-block' }}></span>
                  </div>
                </div>
              )}

              {/* Chat Input Form */}
              <form onSubmit={handleSendMessage} style={{ display: 'flex', gap: '6px', background: 'rgba(255, 255, 255, 0.03)', padding: '6px 10px', borderRadius: '10px', border: '1px solid rgba(255, 255, 255, 0.08)', alignItems: 'center', width: '100%', boxSizing: 'border-box' }}>
                <input
                  type="text"
                  placeholder="Напишите сообщение..."
                  value={chatInput}
                  onChange={(e) => handleChatInputChange(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-h)',
                    fontSize: '13px',
                    outline: 'none',
                    padding: '4px 0'
                  }}
                />

                {/* Hidden file input for photo upload */}
                <input
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoUpload}
                  id="chat-photo-input"
                  style={{ display: 'none' }}
                />

                {/* Unified "+" button with dropdown menu */}
                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowGifPicker(false);
                      setShowAttachMenu(!showAttachMenu);
                    }}
                    style={{
                      background: showAttachMenu ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid ' + (showAttachMenu ? 'rgba(255, 255, 255, 0.2)' : 'var(--border)'),
                      color: 'var(--text-h)',
                      width: '32px',
                      height: '32px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      fontWeight: 700,
                      fontSize: '16px',
                      transition: 'all 0.2s ease'
                    }}
                    onMouseOver={(e) => {
                      if (!showAttachMenu) {
                        e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)';
                        e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.2)';
                      }
                    }}
                    onMouseOut={(e) => {
                      if (!showAttachMenu) {
                        e.currentTarget.style.background = 'rgba(255, 255, 255, 0.05)';
                        e.currentTarget.style.borderColor = 'var(--border)';
                      }
                    }}
                    title="Прикрепить"
                  >
                    +
                  </button>

                  {/* Dropdown menu */}
                  {showAttachMenu && (
                    <div style={{
                      position: 'absolute',
                      bottom: '40px',
                      right: '0px',
                      background: 'rgba(15, 15, 15, 0.95)',
                      backdropFilter: 'blur(20px)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: '10px',
                      padding: '6px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                      zIndex: 110,
                      minWidth: '140px',
                      animation: 'slideDown 0.15s ease-out'
                    }}>
                      {/* Photo option */}
                      <button
                        type="button"
                        onClick={() => {
                          document.getElementById('chat-photo-input')?.click();
                          setShowAttachMenu(false);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          padding: '8px 12px',
                          fontSize: '13px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          borderRadius: '6px',
                          transition: 'background 0.15s',
                          textAlign: 'left'
                        }}
                        onMouseOver={(e) => e.currentTarget.style.background = 'rgba(255,255,255,0.08)'}
                        onMouseOut={(e) => e.currentTarget.style.background = 'transparent'}
                      >
                        <i className="fa-solid fa-image" style={{ fontSize: '14px', width: '20px', textAlign: 'center' }}></i>
                        <span>Фотография</span>
                      </button>

                      {/* GIF option */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowGifPicker(true);
                          setShowAttachMenu(false);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          padding: '8px 12px',
                          fontSize: '13px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          borderRadius: '6px',
                          transition: 'background 0.15s',
                          textAlign: 'left'
                        }}
                        onMouseOver={(e) => e.currentTarget.style.background = 'rgba(255,255,255,0.08)'}
                        onMouseOut={(e) => e.currentTarget.style.background = 'transparent'}
                      >
                        <span style={{ fontSize: '16px', width: '20px', textAlign: 'center', fontWeight: 800 }}>GIF</span>
                        <span>Гифка</span>
                      </button>

                      {/* Effects option */}
                      <button
                        type="button"
                        onClick={() => {
                          setShowAttachMenu(false);
                          setShowEffectsBar(true);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ffffff',
                          padding: '8px 12px',
                          fontSize: '13px',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          borderRadius: '6px',
                          transition: 'background 0.15s',
                          textAlign: 'left'
                        }}
                        onMouseOver={(e) => e.currentTarget.style.background = 'rgba(255,255,255,0.08)'}
                        onMouseOut={(e) => e.currentTarget.style.background = 'transparent'}
                      >
                        <i className="fa-solid fa-wand-magic-sparkles" style={{ fontSize: '13px', width: '20px', textAlign: 'center' }}></i>
                        <span>Эффекты</span>
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={!chatInput.trim()}
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: chatInput.trim() ? '#ffffff' : 'rgba(255,255,255,0.05)',
                    color: chatInput.trim() ? '#000000' : 'var(--text)',
                    border: 'none',
                    cursor: chatInput.trim() ? 'pointer' : 'default',
                    flexShrink: 0,
                    transition: 'all 0.2s ease',
                    boxShadow: chatInput.trim() ? '0 4px 10px rgba(255, 255, 255, 0.15)' : 'none'
                  }}
                  onMouseOver={(e) => {
                    if (chatInput.trim()) {
                      e.currentTarget.style.opacity = '0.9';
                      e.currentTarget.style.transform = 'translateY(-1px)';
                    }
                  }}
                  onMouseOut={(e) => {
                    if (chatInput.trim()) {
                      e.currentTarget.style.opacity = '1';
                      e.currentTarget.style.transform = 'none';
                    }
                  }}
                  title="Отправить сообщение"
                >
                  <i className="fa-solid fa-paper-plane" style={{ fontSize: '13px' }}></i>
                </button>
              </form>
            </>
          ) : (
            <>
              {/* Main Video URL Input & Controls */}
              <form onSubmit={handleLoadVideo} style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: 'rgba(255, 255, 255, 0.03)', padding: '12px', borderRadius: '10px', border: '1px solid rgba(255, 255, 255, 0.08)', width: '100%', boxSizing: 'border-box' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text)', letterSpacing: '0.5px', textTransform: 'uppercase' }}>Текущий эфир</span>
                <div style={{ display: 'flex', gap: '6px', width: '100%' }}>
                  <input
                    type="text"
                    placeholder={hasControlPermissions ? "Вставьте ссылку на видео" : "Управление заблокировано хостом"}
                    value={inputUrl}
                    onChange={(e) => setInputUrl(e.target.value)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      background: 'transparent',
                      border: 'none',
                      color: 'var(--text-h)',
                      fontSize: '13px',
                      outline: 'none',
                      padding: '4px 0'
                    }}
                    disabled={!hasControlPermissions}
                  />
                  <button
                    type="submit"
                    disabled={!hasControlPermissions || !inputUrl.trim() || (downloadStatus !== null && downloadStatus !== 'error')}
                    style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: '6px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: (hasControlPermissions && inputUrl.trim()) ? '#ffffff' : 'rgba(255,255,255,0.05)',
                      color: (hasControlPermissions && inputUrl.trim()) ? '#000000' : 'var(--text)',
                      border: 'none',
                      cursor: (hasControlPermissions && inputUrl.trim()) ? 'pointer' : 'default',
                      flexShrink: 0,
                      transition: 'all 0.2s ease'
                    }}
                    title="Загрузить видео"
                  >
                    <i className="fa-solid fa-play" style={{ fontSize: '12px' }}></i>
                  </button>
                </div>

                {/* Control buttons inside Sidebar */}
                {url && (
                  <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
                    <button
                      type="button"
                      disabled={!hasControlPermissions}
                      onClick={handleClearVideo}
                      style={{
                        flex: 1,
                        padding: '8px',
                        fontSize: '11px',
                        borderRadius: '6px',
                        background: 'rgba(255, 255, 255, 0.05)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        color: 'var(--text-h)',
                        cursor: 'pointer',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px'
                      }}
                    >
                      <i className="fa-solid fa-trash-can"></i> Очистить
                    </button>
                  </div>
                )}
              </form>

              <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', margin: '4px 0' }}></div>

              {/* Queue Form & Content */}
              <form onSubmit={handleAddToPlaylist} style={{ display: 'flex', gap: '8px', background: 'rgba(255, 255, 255, 0.03)', padding: '6px 12px', borderRadius: '10px', border: '1px solid rgba(255, 255, 255, 0.08)', width: '100%', boxSizing: 'border-box' }}>
                <input
                  type="text"
                  placeholder="Добавить видео в очередь..."
                  value={playlistInputUrl}
                  onChange={(e) => setPlaylistInputUrl(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-h)',
                    fontSize: '13px',
                    outline: 'none',
                    padding: '6px 0'
                  }}
                />
                <button
                  type="submit"
                  disabled={!playlistInputUrl.trim()}
                  style={{
                    padding: '6px 12px',
                    fontSize: '12px',
                    borderRadius: '6px',
                    fontWeight: 600,
                    background: playlistInputUrl.trim() ? '#ffffff' : 'rgba(255,255,255,0.05)',
                    color: playlistInputUrl.trim() ? '#000000' : 'var(--text)',
                    border: 'none',
                    cursor: playlistInputUrl.trim() ? 'pointer' : 'default',
                    flexShrink: 0
                  }}
                >
                  Добавить
                </button>
              </form>

              {playlist.length > 0 && (
                <button
                  type="button"
                  className="action-btn-secondary"
                  onClick={handlePlayNextVideo}
                  disabled={!hasControlPermissions}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    padding: '10px',
                    fontSize: '13px',
                    borderRadius: '8px',
                    background: 'rgba(255, 255, 255, 0.05)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-h)',
                    cursor: 'pointer',
                    fontWeight: 600,
                    width: '100%'
                  }}
                >
                  <i className="fa-solid fa-forward-step"></i> Включить следующее видео
                </button>
              )}

              {playlist.length === 0 ? (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '16px 0', fontSize: '13px', color: 'var(--text)', opacity: 0.7 }}>
                  Очередь воспроизведения пуста. Добавьте ссылки выше.
                </div>
              ) : (
                <div className="playlist-items-container" style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  overflowY: 'auto',
                  paddingRight: '4px'
                }}>
                  {playlist.map((item, idx) => (
                    <div key={item.id} style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      background: 'rgba(255, 255, 255, 0.02)',
                      border: '1px solid rgba(255, 255, 255, 0.06)',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      gap: '12px'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden', flex: 1 }}>
                        <span style={{ fontSize: '12px', color: 'var(--accent)', fontWeight: 600 }}>#{idx + 1}</span>
                        <span style={{
                          fontSize: '13px',
                          color: 'var(--text-h)',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden'
                        }} title={item.title}>
                          {item.title}
                        </span>
                        <span style={{ fontSize: '10px', color: 'var(--text)', opacity: 0.6, flexShrink: 0 }}>
                          (от {item.addedBy})
                        </span>
                      </div>
                      {hasControlPermissions && (
                        <button
                          type="button"
                          onClick={() => handleRemoveFromPlaylist(item.id)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: '#f44336',
                            cursor: 'pointer',
                            fontSize: '14px',
                            padding: '4px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: '4px',
                            transition: 'background-color 0.2s'
                          }}
                          title="Удалить из очереди"
                          className="playlist-item-delete-btn"
                        >
                          <i className="fa-solid fa-trash-can"></i>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Screen Sharing Settings Modal */}
      {showShareSettingsModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100vw',
          height: '100vh',
          background: 'rgba(0, 0, 0, 0.6)',
          backdropFilter: 'blur(8px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
        }} onClick={() => setShowShareSettingsModal(false)}>
          <div style={{
            background: 'rgba(15, 15, 15, 0.85)',
            backdropFilter: 'blur(20px)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: '16px',
            padding: '24px',
            width: '420px',
            maxWidth: '95%',
            boxShadow: '0 20px 40px rgba(0, 0, 0, 0.6)',
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
            animation: 'slideDown 0.2s ease-out',
            color: '#ffffff',
            boxSizing: 'border-box'
          }} onClick={(e) => e.stopPropagation()}>

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255, 255, 255, 0.06)', paddingBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <i className="fa-solid fa-sliders" style={{ color: '#ffffff' }}></i> Настройки трансляции
              </h3>
              <button
                type="button"
                onClick={() => setShowShareSettingsModal(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'rgba(255, 255, 255, 0.6)',
                  cursor: 'pointer',
                  fontSize: '16px',
                  padding: '4px',
                  transition: 'color 0.2s',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
                onMouseOver={(e) => e.currentTarget.style.color = '#ffffff'}
                onMouseOut={(e) => e.currentTarget.style.color = 'rgba(255, 255, 255, 0.6)'}
              >
                ✕
              </button>
            </div>

            {/* Preset Selector */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px', color: 'rgba(255,255,255,0.5)', fontWeight: 600 }}>Пресет качества</span>
              <select
                value={sharePreset}
                onChange={(e) => setSharePreset(e.target.value as any)}
                className="premium-select"
                style={{ width: '100%', padding: '10px 12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px', color: '#fff', fontSize: '13px', outline: 'none' }}
              >
                <option value="cinema" style={{ background: '#121212' }}>🎬 Кино (1080p, 30 FPS, 2.5 Mbps)</option>
                <option value="gaming" style={{ background: '#121212' }}>🎮 Игры (720p, 60 FPS, 3.0 Mbps)</option>
                <option value="document" style={{ background: '#121212' }}>📄 Текст/Слайды (1080p, 5 FPS, 300 Kbps)</option>
                <option value="poor-internet" style={{ background: '#121212' }}>🌐 Плохой интернет (480p, 15 FPS, 400 Kbps)</option>
                <option value="custom" style={{ background: '#121212' }}>⚙️ Вручную (Свои настройки)</option>
              </select>
            </div>

            {/* Row for Resolution & FPS */}
            <div style={{ display: 'flex', gap: '12px' }}>
              {/* Resolution Selector */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px', opacity: sharePreset === 'custom' ? 1 : 0.4, transition: 'opacity 0.2s' }}>
                <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px', color: 'rgba(255,255,255,0.5)', fontWeight: 600 }}>Разрешение</span>
                <select
                  value={shareResolution}
                  disabled={sharePreset !== 'custom'}
                  onChange={(e) => setShareResolution(e.target.value as any)}
                  className="premium-select"
                  style={{ width: '100%', padding: '10px 12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px', color: '#fff', fontSize: '13px', outline: 'none' }}
                >
                  <option value="1080p" style={{ background: '#121212' }}>1080p (FHD)</option>
                  <option value="720p" style={{ background: '#121212' }}>720p (HD)</option>
                  <option value="480p" style={{ background: '#121212' }}>480p (SD)</option>
                  <option value="360p" style={{ background: '#121212' }}>360p (Low)</option>
                </select>
              </div>

              {/* FPS Selector */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px', opacity: sharePreset === 'custom' ? 1 : 0.4, transition: 'opacity 0.2s' }}>
                <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px', color: 'rgba(255,255,255,0.5)', fontWeight: 600 }}>Кадры (FPS)</span>
                <select
                  value={shareFps}
                  disabled={sharePreset !== 'custom'}
                  onChange={(e) => setShareFps(Number(e.target.value) as any)}
                  className="premium-select"
                  style={{ width: '100%', padding: '10px 12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px', color: '#fff', fontSize: '13px', outline: 'none' }}
                >
                  <option value="60" style={{ background: '#121212' }}>60 FPS</option>
                  <option value="30" style={{ background: '#121212' }}>30 FPS</option>
                  <option value="15" style={{ background: '#121212' }}>15 FPS</option>
                  <option value="5" style={{ background: '#121212' }}>5 FPS</option>
                </select>
              </div>
            </div>

            {/* Bitrate Selector */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', opacity: sharePreset === 'custom' ? 1 : 0.4, transition: 'opacity 0.2s' }}>
              <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px', color: 'rgba(255,255,255,0.5)', fontWeight: 600 }}>Макс. Битрейт</span>
              <select
                value={shareBitrate}
                disabled={sharePreset !== 'custom'}
                onChange={(e) => {
                  const val = e.target.value;
                  setShareBitrate(val === 'unlimited' ? 'unlimited' : Number(val));
                }}
                className="premium-select"
                style={{ width: '100%', padding: '10px 12px', background: 'rgba(255, 255, 255, 0.04)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: '8px', color: '#fff', fontSize: '13px', outline: 'none' }}
              >
                <option value="unlimited" style={{ background: '#121212' }}>Без ограничений</option>
                <option value="3000000" style={{ background: '#121212' }}>3.0 Mbps (Быстрый)</option>
                <option value="2500000" style={{ background: '#121212' }}>2.5 Mbps (Хороший)</option>
                <option value="1000000" style={{ background: '#121212' }}>1.0 Mbps (Средний)</option>
                <option value="400000" style={{ background: '#121212' }}>400 Kbps (Плохой инет)</option>
                <option value="300000" style={{ background: '#121212' }}>300 Kbps (Крайне плохой)</option>
              </select>
            </div>

            {/* Active Mode Info */}
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              background: 'rgba(255, 255, 255, 0.02)',
              border: '1px solid rgba(255, 255, 255, 0.05)',
              padding: '12px 14px',
              borderRadius: '8px',
              fontSize: '12px'
            }}>
              <span style={{ fontWeight: 600, color: 'rgba(255, 255, 255, 0.4)', textTransform: 'uppercase', letterSpacing: '0.5px', fontSize: '10px' }}>Активный режим трансляции:</span>
              <span style={{ color: '#ffffff', fontWeight: 500, fontSize: '13px' }}>
                {shareResolution} @ {shareFps} FPS {shareBitrate === 'unlimited' ? '(Без лимита битрейта)' : `(Лимит: ${(Number(shareBitrate) / 1000000).toFixed(1)} Mbps)`}
              </span>
            </div>

            {/* Close/Apply button */}
            <button
              type="button"
              onClick={() => setShowShareSettingsModal(false)}
              style={{
                width: '100%',
                padding: '12px',
                background: '#ffffff',
                color: '#000000',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '13px',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(255, 255, 255, 0.15)',
                transition: 'all 0.2s ease',
              }}
              onMouseOver={(e) => {
                e.currentTarget.style.opacity = '0.9';
                e.currentTarget.style.transform = 'translateY(-1px)';
              }}
              onMouseOut={(e) => {
                e.currentTarget.style.opacity = '1';
                e.currentTarget.style.transform = 'none';
              }}
            >
              Применить настройки
            </button>

          </div>
        </div>
      )}
    </div>
  );
};
