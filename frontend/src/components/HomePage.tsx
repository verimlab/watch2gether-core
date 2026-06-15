/**
 * Copyright (c) 2026 Team Lumino
 * Licensed under the Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)
 * For details, see the LICENSE file in the root of this repository or visit:
 * https://creativecommons.org/licenses/by-nc/4.0/
 */

import React, { useState, useEffect, useRef } from 'react';
import { signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { io, Socket } from 'socket.io-client';
import { RoomPage } from './RoomPage';
import logoSvg from '../assets/logo.svg';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  arrayUnion,
  arrayRemove,
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
  deleteDoc
} from 'firebase/firestore';
import { db } from '../firebase';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || `http://${window.location.hostname}:3001`;

interface HomePageProps {
  user: User;
}

export const HomePage: React.FC<HomePageProps> = ({ user }) => {
  // Room State
  const [inRoom, setInRoom] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [roomVisibility, setRoomVisibility] = useState<'public' | 'friends' | 'private'>('private');
  const [publicRooms, setPublicRooms] = useState<any[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  // Firestore Profile & Friends States
  const [myProfile, setMyProfile] = useState<any>(null);
  const [friendsList, setFriendsList] = useState<any[]>([]);
  const [pendingRequests, setPendingRequests] = useState<any[]>([]);
  const [friendCodeInput, setFriendCodeInput] = useState('');
  const [friendError, setFriendError] = useState<string | null>(null);
  const [friendSuccess, setFriendSuccess] = useState<string | null>(null);
  const [showAddFriendStatus, setShowAddFriendStatus] = useState(false);
  const [copiedFriendCode, setCopiedFriendCode] = useState(false);
    const [lastRoomCode, setLastRoomCode] = useState<string | null>(localStorage.getItem('lastRoomCode'));
  const [lastRoomActive, setLastRoomActive] = useState(false);

  // Poll status of the last room the user was in
  useEffect(() => {
    if (inRoom) {
      setLastRoomActive(false);
      return;
    }

    if (!lastRoomCode) {
      setLastRoomActive(false);
      return;
    }

    const checkRoomStatus = () => {
      fetch(`${BACKEND_URL}/api/room/${lastRoomCode}/status`)
        .then(res => res.json())
        .then(data => {
          if (data && data.active) {
            setLastRoomActive(true);
          } else {
            setLastRoomActive(false);
            localStorage.removeItem('lastRoomCode');
            setLastRoomCode(null);
          }
        })
        .catch(err => {
          console.warn('[RoomStatus]: Failed to check room status:', err);
        });
    };

    checkRoomStatus();
    const interval = setInterval(checkRoomStatus, 5000);
    return () => clearInterval(interval);
  }, [lastRoomCode, inRoom]);

  // 1. Initialize user profile in Firestore

  useEffect(() => {
    if (!user?.uid) return;

    const initProfile = async () => {
      try {
        const userRef = doc(db, 'users', user.uid);
        const userSnap = await getDoc(userRef);

        if (!userSnap.exists()) {
          // Generate a unique friend code
          let isUnique = false;
          let code = '';
          while (!isUnique) {
            const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
            let tempCode = '';
            for (let i = 0; i < 6; i++) {
              tempCode += chars.charAt(Math.floor(Math.random() * chars.length));
            }
            code = `W2G-${tempCode}`;

            // Check uniqueness
            const q = query(collection(db, 'users'), where('friendCode', '==', code));
            const snapshot = await getDocs(q);
            if (snapshot.empty) {
              isUnique = true;
            }
          }

          const newProfile = {
            uid: user.uid,
            displayName: user.displayName || 'Anonymous',
            photoURL: user.photoURL || `https://api.dicebear.com/7.x/adventurer/svg?seed=${user.uid}`,
            friendCode: code,
            friends: [],
            status: 'online',
            activeRoomCode: null
          };

          await setDoc(userRef, newProfile);
          console.log('[Firestore]: Created user profile with code:', code);
        } else {
          const data = userSnap.data();
          let code = data?.friendCode;
          if (!code) {
            let isUnique = false;
            while (!isUnique) {
              const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
              let tempCode = '';
              for (let i = 0; i < 6; i++) {
                tempCode += chars.charAt(Math.floor(Math.random() * chars.length));
              }
              code = `W2G-${tempCode}`;

              // Check uniqueness
              const q = query(collection(db, 'users'), where('friendCode', '==', code));
              const snapshot = await getDocs(q);
              if (snapshot.empty) {
                isUnique = true;
              }
            }
          }

          // Update profile with online status, name, photo and friendCode if missing
          await updateDoc(userRef, {
            uid: user.uid,
            displayName: user.displayName || 'Anonymous',
            photoURL: user.photoURL || data?.photoURL || `https://api.dicebear.com/7.x/adventurer/svg?seed=${user.uid}`,
            status: 'online',
            ...(!data?.friendCode ? { friendCode: code } : {})
          });
          console.log('[Firestore]: Updated existing user profile status to online', !data?.friendCode ? 'and assigned code: ' + code : '');
        }
      } catch (err) {
        console.error('[Firestore]: Profile initialization failed:', err);
      }
    };

    initProfile();
  }, [user]);

  // Sync active room code to Firestore
  useEffect(() => {
    if (!user?.uid || !myProfile) return;
    const userRef = doc(db, 'users', user.uid);
    const expectedStatus = inRoom && roomCode ? 'in-room' : 'online';
    const expectedRoomCode = inRoom && roomCode ? roomCode : null;
    const expectedRoomVisibility = inRoom && roomCode ? roomVisibility : null;

    if (
      myProfile.status !== expectedStatus ||
      myProfile.activeRoomCode !== expectedRoomCode ||
      myProfile.roomVisibility !== expectedRoomVisibility
    ) {
      updateDoc(userRef, {
        status: expectedStatus,
        activeRoomCode: expectedRoomCode,
        roomVisibility: expectedRoomVisibility
      }).catch(err => console.error('[Firestore]: Failed to sync status:', err));
    }
  }, [inRoom, roomCode, user?.uid, myProfile, roomVisibility]);

  // 2. Listen to current user's profile document dynamically
  useEffect(() => {
    if (!user?.uid) return;
    const userRef = doc(db, 'users', user.uid);
    const unsubscribe = onSnapshot(userRef, (snapshot) => {
      if (snapshot.exists()) {
        setMyProfile(snapshot.data());
      }
    }, (err) => {
      console.error('[Firestore]: Failed to listen to user profile:', err);
    });
    return () => unsubscribe();
  }, [user?.uid]);

  // 3. Listen to incoming requests where receiverUid == currentUser.uid and status == 'pending'
  useEffect(() => {
    if (!user?.uid) return;
    const q = query(
      collection(db, 'friendRequests'),
      where('receiverUid', '==', user.uid),
      where('status', '==', 'pending')
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setPendingRequests(list);
    }, (err) => {
      console.error('[Firestore]: Failed to listen to friend requests:', err);
    });
    return () => unsubscribe();
  }, [user?.uid]);

  // 4. Listen to profiles of friends
  const friendsSerialized = JSON.stringify(myProfile?.friends || []);
  useEffect(() => {
    const friends = myProfile?.friends || [];
    if (friends.length === 0) {
      setFriendsList([]);
      return;
    }

    const q = query(
      collection(db, 'users'),
      where('uid', 'in', friends)
    );
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list = snapshot.docs.map(doc => doc.data());
      setFriendsList(list);
    }, (err) => {
      console.error('[Firestore]: Failed to listen to friends profiles:', err);
    });
    return () => unsubscribe();
  }, [friendsSerialized]);

  const acceptFriendRequest = async (request: any) => {
    if (!user?.uid) return;
    try {
      const myUserRef = doc(db, 'users', user.uid);
      const otherUserRef = doc(db, 'users', request.senderUid);

      await Promise.all([
        updateDoc(myUserRef, {
          friends: arrayUnion(request.senderUid)
        }),
        updateDoc(otherUserRef, {
          friends: arrayUnion(user.uid)
        }),
        deleteDoc(doc(db, 'friendRequests', request.id))
      ]);
    } catch (err) {
      console.error('[Firestore]: Error accepting friend request:', err);
      alert('Не удалось принять запрос.');
    }
  };

  const declineFriendRequest = async (requestId: string) => {
    try {
      await deleteDoc(doc(db, 'friendRequests', requestId));
    } catch (err) {
      console.error('[Firestore]: Error declining friend request:', err);
      alert('Не удалось отклонить запрос.');
    }
  };

  const removeFriend = async (friendUid: string) => {
    if (!user?.uid || !window.confirm('Вы уверены, что хотите удалить этого пользователя из друзей?')) return;
    try {
      const myUserRef = doc(db, 'users', user.uid);
      const otherUserRef = doc(db, 'users', friendUid);

      await Promise.all([
        updateDoc(myUserRef, {
          friends: arrayRemove(friendUid)
        }),
        updateDoc(otherUserRef, {
          friends: arrayRemove(user.uid)
        })
      ]);
    } catch (err) {
      console.error('[Firestore]: Error removing friend:', err);
      alert('Не удалось удалить из друзей.');
    }
  };

  const sendFriendRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setFriendError(null);
    setFriendSuccess(null);
    setShowAddFriendStatus(true);

    let inputCode = friendCodeInput.trim().toUpperCase();
    if (!inputCode) return;

    // Auto-prepend W2G- prefix if the user only entered the 6-character identifier
    if (inputCode.length === 6 && !inputCode.includes('-')) {
      inputCode = `W2G-${inputCode}`;
    }

    if (myProfile && inputCode === myProfile.friendCode) {
      setFriendError('Вы не можете добавить себя в друзья.');
      return;
    }

    try {
      const q = query(collection(db, 'users'), where('friendCode', '==', inputCode));
      const snapshot = await getDocs(q);

      if (snapshot.empty) {
        setFriendError('Пользователь с таким ID не найден.');
        return;
      }

      const targetUser = snapshot.docs[0].data();
      const targetUid = targetUser.uid || snapshot.docs[0].id;

      const myFriends = myProfile?.friends || [];
      if (myFriends.includes(targetUid)) {
        setFriendError('Этот пользователь уже у вас в друзьях.');
        return;
      }

      const reqId = `${user.uid}_${targetUid}`;
      const reverseReqId = `${targetUid}_${user.uid}`;

      const reqRef = doc(db, 'friendRequests', reqId);
      const reverseReqRef = doc(db, 'friendRequests', reverseReqId);

      const [reqSnap, reverseReqSnap] = await Promise.all([
        getDoc(reqRef),
        getDoc(reverseReqRef)
      ]);

      if (reqSnap.exists() && reqSnap.data().status === 'pending') {
        setFriendError('Запрос на добавление уже отправлен этому пользователю.');
        return;
      }

      if (reverseReqSnap.exists() && reverseReqSnap.data().status === 'pending') {
        await acceptFriendRequest({ id: reverseReqId, senderUid: targetUid });
        setFriendSuccess('Вы приняли запрос и стали друзьями!');
        setFriendCodeInput('');
        return;
      }

      await setDoc(reqRef, {
        senderUid: user.uid,
        senderName: myProfile?.displayName || user.displayName || 'Anonymous',
        senderPhoto: myProfile?.photoURL || user.photoURL || '',
        receiverUid: targetUid,
        status: 'pending',
        timestamp: Date.now()
      });

      setFriendSuccess('Запрос на добавление успешно отправлен!');
      setFriendCodeInput('');
    } catch (err) {
      console.error('[Firestore]: Error sending friend request:', err);
      setFriendError('Ошибка при отправке запроса.');
    }
  };

  const handleCopyFriendCode = () => {
    if (!myProfile?.friendCode) return;
    navigator.clipboard.writeText(myProfile.friendCode);
    setCopiedFriendCode(true);
    setTimeout(() => setCopiedFriendCode(false), 2000);
  };

  const handleCopyCode = () => {
    navigator.clipboard.writeText(roomCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleCopyLink = () => {
    const inviteLink = `${window.location.origin}/?room=${roomCode}`;
    navigator.clipboard.writeText(inviteLink);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleChangeRoomVisibility = (visibility: 'public' | 'friends' | 'private') => {
    if (hostId !== user.uid) {
      alert('Только создатель комнаты (хост) может менять её видимость.');
      return;
    }
    if (socketRef.current) {
      socketRef.current.emit('change-room-visibility', { visibility });
    }
  };

  const handleChangeControlMode = (mode: 'all' | 'host') => {
    if (hostId !== user.uid) {
      alert('Только создатель комнаты (хост) может менять права управления.');
      return;
    }
    if (socketRef.current) {
      socketRef.current.emit('change-control-mode', { mode });
    }
  };

  const [initialVideoState, setInitialVideoState] = useState<{
    url: string | null;
    isPlaying: boolean;
    currentTime: number;
    isCaching?: boolean;
  } | null>(null);
  const [participants, setParticipants] = useState<any[]>([]);
  const [initialScreenShareHost, setInitialScreenShareHost] = useState<string | null>(null);
  const [inputCode, setInputCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);

  const [hostId, setHostId] = useState<string | null>(null);
  const [controlMode, setControlMode] = useState<'all' | 'host'>('all');
  const [playlist, setPlaylist] = useState<any[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

  // Close Settings Dropdown on Click Outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        showSettings &&
        settingsRef.current &&
        !settingsRef.current.contains(event.target as Node) &&
        !(event.target as Element).closest('.header-settings-btn')
      ) {
        setShowSettings(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showSettings]);

  // Parallax Effect for Background Spheres
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const { clientX, clientY } = e;
      const { innerWidth, innerHeight } = window;

      const moveX = (clientX / innerWidth - 0.5) * 45;
      const moveY = (clientY / innerHeight - 0.5) * 45;

      containerRef.current.style.setProperty('--mouse-x', `${moveX}px`);
      containerRef.current.style.setProperty('--mouse-y', `${moveY}px`);
    };

    window.addEventListener('mousemove', handleMouseMove);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
    };
  }, []);

  // 1. Initialize WebSockets on Mount
  useEffect(() => {
    // Connect to Node.js backend socket server
    const socket = io(BACKEND_URL, {
      auth: {
        uid: user.uid
      }
    });
    socketRef.current = socket;

    // Listeners
    socket.on('connect', () => {
      console.log('[socket]: Connected to server');

      // Auto-join pending room if guest joined via invite link
      const pendingRoom = sessionStorage.getItem('pendingRoomCode');
      if (pendingRoom) {
        socket.emit('join-room', {
          roomCode: pendingRoom,
          user: {
            uid: user.uid,
            displayName: user.displayName,
            photoURL: user.photoURL
          }
        });
        sessionStorage.removeItem('pendingRoomCode');
      }
    });

    socket.on('room-created', ({ roomCode, videoState, participants, hostId, controlMode, playlist, visibility }) => {
      setRoomCode(roomCode);
      setInitialVideoState(videoState);
      setParticipants(participants || []);
      setInitialScreenShareHost(null);
      setInRoom(true);
      setJoinError(null);
      setHostId(hostId || null);
      setControlMode(controlMode || 'all');
      setPlaylist(playlist || []);
      setRoomVisibility(visibility || 'private');
    });

    socket.on('room-joined', ({ roomCode, videoState, participants, screenShareHost, hostId, controlMode, playlist, visibility }) => {
      setRoomCode(roomCode);
      setInitialVideoState(videoState);
      setParticipants(participants || []);
      setInitialScreenShareHost(screenShareHost || null);
      setInRoom(true);
      setJoinError(null);
      setHostId(hostId || null);
      setControlMode(controlMode || 'all');
      setPlaylist(playlist || []);
      setRoomVisibility(visibility || 'private');
    });

    socket.on('room-update', ({ participants }) => {
      setParticipants(participants || []);
    });

    socket.on('control-mode-updated', ({ controlMode }) => {
      setControlMode(controlMode);
    });

    socket.on('room-visibility-updated', ({ visibility }) => {
      setRoomVisibility(visibility);
    });

    socket.on('public-rooms-list', (roomsList: any[]) => {
      setPublicRooms(roomsList || []);
    });

    socket.on('join-error', ({ message }) => {
      setJoinError(message);
      setInRoom(false);
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  // 3. User Actions
  const handleCreateRoom = () => {
    if (!socketRef.current) return;
    setJoinError(null);
    socketRef.current.emit('create-room', {
      user: {
        uid: user.uid,
        displayName: user.displayName,
        photoURL: user.photoURL
      }
    });
  };

  const joinRoomByCode = (code: string) => {
    if (!socketRef.current || !code.trim()) return;
    setJoinError(null);

    socketRef.current.emit('join-room', {
      roomCode: code.trim().toUpperCase(),
      user: {
        uid: user.uid,
        displayName: user.displayName,
        photoURL: user.photoURL
      }
    });
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    joinRoomByCode(inputCode);
  };

  const handleLeaveRoom = () => {
    if (!socketRef.current) return;
    // Check if there was someone else left in the room
    const otherParticipants = participants.filter(p => p.userId !== user.uid);
    if (otherParticipants.length > 0) {
      localStorage.setItem('lastRoomCode', roomCode);
      setLastRoomCode(roomCode);
    } else {
      localStorage.removeItem('lastRoomCode');
      setLastRoomCode(null);
    }
    socketRef.current.emit('leave-room');
    setInRoom(false);
    setRoomCode('');
    setInputCode('');
    setJoinError(null);
    setInitialVideoState(null);
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
    } catch (err) {
      console.error('Error signing out:', err);
    }
  };

  const handleAddFriend = () => {
    setShowAddForm(!showAddForm);
    setFriendError(null);
    setFriendSuccess(null);
    setShowAddFriendStatus(false);
  };

  // If in active room, show RoomPage dashboard
  if (inRoom) {
    return (
      <div className="home-container room-active" ref={containerRef}>
        <div className="bg-glow-wrapper" style={{ '--factor': -1.4 } as React.CSSProperties}>
          <div className="bg-glow bg-glow-1"></div>
        </div>
        <div className="bg-glow-wrapper" style={{ '--factor': 1.1 } as React.CSSProperties}>
          <div className="bg-glow bg-glow-2"></div>
        </div>
        <div className="bg-glow-wrapper" style={{ '--factor': -0.7 } as React.CSSProperties}>
          <div className="bg-glow bg-glow-3"></div>
        </div>
        <div className="bg-glow-wrapper" style={{ '--factor': 1.5 } as React.CSSProperties}>
          <div className="bg-glow bg-glow-4"></div>
        </div>
        <div className="bg-glow-wrapper" style={{ '--factor': -1.2 } as React.CSSProperties}>
          <div className="bg-glow bg-glow-5"></div>
        </div>
        <div className="bg-glow-wrapper" style={{ '--factor': 0.8 } as React.CSSProperties}>
          <div className="bg-glow bg-glow-6"></div>
        </div>

        <header className="dashboard-header">
          <div className="header-brand">
            <div className="brand-logo">
              <img src={logoSvg} alt="Watch2Gether Logo" className="brand-logo-svg" />
            </div>
            <h2>
              <span className="brand-text-desktop">Watch2Gether</span>
              <span className="brand-text-mobile">W2G</span>
            </h2>
          </div>

          <div className="header-room-info">
            <div className={`header-code-box ${copiedCode ? 'copied' : ''}`} onClick={handleCopyCode} title="Кликните для копирования кода комнаты">
              <span className={`info-label ${copiedCode ? 'success' : ''}`}>{copiedCode ? 'СКОПИРОВАНО!' : 'КОД КОМНАТЫ:'}</span>
              <span className="info-value">{roomCode}</span>
              <i className={`fa-regular ${copiedCode ? 'fa-solid fa-circle-check' : 'fa-regular fa-copy'} copy-icon ${copiedCode ? 'success' : ''}`}></i>
            </div>
            <div className={`header-link-box ${copiedLink ? 'copied' : ''}`} onClick={handleCopyLink} title="Кликните для копирования ссылки-приглашения">
              <span className={`info-label ${copiedLink ? 'success' : ''}`}>{copiedLink ? 'СКОПИРОВАНО!' : 'ССЫЛКА:'}</span>
              <span className="info-value">{window.location.hostname}/?room={roomCode}</span>
              <i className={`fa-regular ${copiedLink ? 'fa-solid fa-circle-check' : 'fa-regular fa-copy'} copy-icon ${copiedLink ? 'success' : ''}`}></i>
            </div>
          </div>

          <div className="user-profile-menu" style={{ position: 'relative' }}>
            <div className="avatar-stack">
              {/* Current User */}
              <div className="avatar-wrapper current-user" title={`${user.displayName || 'Anonymous'} (Вы)`}>
                {user.photoURL ? (
                  <img src={user.photoURL} alt={user.displayName || 'User'} className="user-avatar" />
                ) : (
                  <div className="user-avatar-placeholder">{(user.displayName || 'U').charAt(0)}</div>
                )}
              </div>

              {/* Other Participants */}
              {participants.filter(p => p.userId !== user.uid).slice(0, 3).map(p => (
                <div key={p.socketId} className="avatar-wrapper" title={p.name}>
                  {p.photoURL ? (
                    <img src={p.photoURL} alt={p.name} className="user-avatar" />
                  ) : (
                    <div className="user-avatar-placeholder">{p.name.charAt(0)}</div>
                  )}
                </div>
              ))}

              {/* Extra count badge */}
              {participants.filter(p => p.userId !== user.uid).length > 3 && (
                <div className="avatar-wrapper avatar-more" title={`И ещё ${participants.filter(p => p.userId !== user.uid).length - 3} участников`}>
                  +{participants.filter(p => p.userId !== user.uid).length - 3}
                </div>
              )}
            </div>

            {/* Settings button */}
            <button
              type="button"
              className={`header-settings-btn ${showSettings ? 'active' : ''}`}
              onClick={() => setShowSettings(!showSettings)}
              title="Настройки комнаты"
            >
              <i className="fa-solid fa-gear"></i>
            </button>

            <button type="button" className="header-leave-btn" onClick={handleLeaveRoom} title="Выйти из комнаты">
              <i className="fa-solid fa-arrow-right-from-bracket"></i>
            </button>

            {/* Settings Dropdown Popover */}
            {showSettings && (
              <div className="header-settings-popover" ref={settingsRef}>
                <div className="popover-title">
                  <i className="fa-solid fa-sliders title-icon"></i> Настройки комнаты
                </div>

                <div className="setting-item">
                  <label>Доступ к управлению плеером:</label>
                  {hostId === user.uid ? (
                    <div className="select-wrapper">
                      <i className={`fa-solid ${controlMode === 'host' ? 'fa-lock' : 'fa-lock-open'} select-icon`}></i>
                      <select
                        value={controlMode}
                        onChange={(e) => handleChangeControlMode(e.target.value as 'all' | 'host')}
                        className="premium-select"
                      >
                        <option value="all">Все участники</option>
                        <option value="host">Только хост</option>
                      </select>
                    </div>
                  ) : (
                    <div className="setting-readonly-value">
                      <i className={`fa-solid ${controlMode === 'host' ? 'fa-lock' : 'fa-lock-open'} inline-icon`}></i>
                      {controlMode === 'host' ? 'Только хост' : 'Все участники'}
                    </div>
                  )}
                </div>

                <div className="setting-item">
                  <label>Видимость комнаты:</label>
                  {hostId === user.uid ? (
                    <div className="select-wrapper">
                      <i className={`fa-solid ${roomVisibility === 'private' ? 'fa-lock' :
                        roomVisibility === 'friends' ? 'fa-user-group' : 'fa-earth-americas'
                        } select-icon`}></i>
                      <select
                        value={roomVisibility}
                        onChange={(e) => handleChangeRoomVisibility(e.target.value as 'public' | 'friends' | 'private')}
                        className="premium-select"
                      >
                        <option value="private">Закрытая (по коду)</option>
                        <option value="friends">Для друзей</option>
                        <option value="public">Публичная (в списке)</option>
                      </select>
                    </div>
                  ) : (
                    <div className="setting-readonly-value">
                      <i className={`fa-solid ${roomVisibility === 'private' ? 'fa-lock' :
                        roomVisibility === 'friends' ? 'fa-user-group' : 'fa-earth-americas'
                        } inline-icon`}></i>
                      {roomVisibility === 'private' && 'Закрытая'}
                      {roomVisibility === 'friends' && 'Для друзей'}
                      {roomVisibility === 'public' && 'Публичная'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </header>
        <RoomPage
          roomCode={roomCode}
          socket={socketRef.current}
          initialVideoState={initialVideoState}
          initialParticipants={participants}
          initialScreenShareHost={initialScreenShareHost}
          initialHostId={hostId}
          initialControlMode={controlMode}
          initialPlaylist={playlist}
          currentUser={user}
        />
      </div>
    );
  }

  // Otherwise, show main Join/Create Lobby dashboard
  return (
    <div className="home-container" ref={containerRef}>
      <div className="bg-glow-wrapper" style={{ '--factor': -1.4 } as React.CSSProperties}>
        <div className="bg-glow bg-glow-1"></div>
      </div>
      <div className="bg-glow-wrapper" style={{ '--factor': 1.1 } as React.CSSProperties}>
        <div className="bg-glow bg-glow-2"></div>
      </div>
      <div className="bg-glow-wrapper" style={{ '--factor': -0.7 } as React.CSSProperties}>
        <div className="bg-glow bg-glow-3"></div>
      </div>
      <div className="bg-glow-wrapper" style={{ '--factor': 1.5 } as React.CSSProperties}>
        <div className="bg-glow bg-glow-4"></div>
      </div>
      <div className="bg-glow-wrapper" style={{ '--factor': -1.2 } as React.CSSProperties}>
        <div className="bg-glow bg-glow-5"></div>
      </div>
      <div className="bg-glow-wrapper" style={{ '--factor': 0.8 } as React.CSSProperties}>
        <div className="bg-glow bg-glow-6"></div>
      </div>

      {/* Premium Dashboard Header */}
      <header className="dashboard-header">
        <div className="header-brand">
          <div className="brand-logo">
            <img src={logoSvg} alt="Watch2Gether Logo" className="brand-logo-svg" />
          </div>
          <h2>
            <span className="brand-text-desktop">Watch2Gether</span>
            <span className="brand-text-mobile">W2G</span>
          </h2>
        </div>

        <div className="user-profile-menu">
          {user.photoURL && (
            <img
              src={user.photoURL}
              alt={user.displayName || 'User Avatar'}
              className="user-avatar"
            />
          )}
          <div className="user-details" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <span className="user-name">{user.displayName || 'Anonymous User'}</span>
            {myProfile?.friendCode ? (
              <div
                onClick={handleCopyFriendCode}
                title="Скопировать ваш ID"
                style={{
                  background: 'rgba(255, 255, 255, 0.05)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: '12px',
                  padding: '3px 8px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  fontSize: '11px',
                  color: copiedFriendCode ? '#4caf50' : 'rgba(255, 255, 255, 0.7)',
                  transition: 'all 0.2s ease',
                  userSelect: 'none',
                  width: 'fit-content'
                }}
                onMouseOver={(e) => {
                  e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)';
                  e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.15)';
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.background = 'rgba(255, 255, 255, 0.05)';
                  e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.08)';
                }}
              >
                <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{myProfile.friendCode}</span>
                <i className={`fa-regular ${copiedFriendCode ? 'fa-solid fa-circle-check' : 'fa-copy'}`} style={{ fontSize: '10px' }}></i>
              </div>
            ) : (
              <span className="user-email" style={{ fontSize: '11px', opacity: 0.6 }}>W2G-******</span>
            )}
          </div>
          <button type="button" className="signout-btn" onClick={handleSignOut}>
            <i className="fa-solid fa-right-from-bracket"></i>
            <span className="signout-text">Выйти</span>
          </button>
        </div>
      </header>



      {/* Main Dashboard Body */}
      <main className="dashboard-body" style={{ paddingTop: '20px' }}>
        <div className="lobby-grid">
          {/* Unified Rooms Block (Left) */}
          <div className="lobby-card main-lobby-card" style={{ display: 'flex', flexDirection: 'column', gap: '20px', textAlign: 'center', alignSelf: 'flex-start' }}>
            <h2><i className="fa-solid fa-door-open" style={{ marginRight: '10px', color: 'rgba(255,255,255,0.7)' }}></i>Комнаты</h2>
            <p style={{ marginBottom: '10px' }}>Создайте новую комнату для совместного просмотра или подключитесь к уже существующей.</p>
            <button type="button" className="action-btn-primary" onClick={handleCreateRoom} style={{ width: '100%' }}>
              <i className="fa-solid fa-plus" style={{ marginRight: '8px' }}></i>Создать комнату
            </button>

            {lastRoomActive && lastRoomCode && (
              <button
                type="button"
                className="action-btn-primary"
                onClick={() => joinRoomByCode(lastRoomCode)}
                style={{
                  width: '100%',
                  background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                  color: '#ffffff',
                  border: '1px solid #10b981',
                  boxShadow: '0 10px 25px rgba(16, 185, 129, 0.25)',
                  marginTop: '10px'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'transparent';
                  e.currentTarget.style.color = '#10b981';
                  e.currentTarget.style.borderColor = '#10b981';
                  e.currentTarget.style.boxShadow = '0 12px 30px rgba(16, 185, 129, 0.35)';
                  e.currentTarget.style.transform = 'translateY(-2px)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
                  e.currentTarget.style.color = '#ffffff';
                  e.currentTarget.style.borderColor = '#10b981';
                  e.currentTarget.style.boxShadow = '0 10px 25px rgba(16, 185, 129, 0.25)';
                  e.currentTarget.style.transform = 'translateY(0)';
                }}
              >
                <i className="fa-solid fa-arrow-rotate-left" style={{ marginRight: '8px' }}></i>Вернуться в комнату ({lastRoomCode})
              </button>
            )}

            <div style={{ margin: '15px 0', borderTop: '1px solid rgba(255,255,255,0.06)' }}></div>

            <h3 style={{ color: '#ffffff', fontSize: '18px', margin: '0 0 10px 0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <i className="fa-solid fa-key" style={{ color: 'rgba(255,255,255,0.6)', fontSize: '16px' }}></i>Войти в комнату
            </h3>
            <form onSubmit={handleJoinRoom} className="join-form" style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
              <input
                type="text"
                maxLength={30}
                placeholder="ВВЕДИТЕ КОД"
                value={inputCode}
                onChange={(e) => setInputCode(e.target.value.toUpperCase())}
                className="join-input"
                style={{ textAlign: 'center' }}
              />
              <button type="submit" className="action-btn-secondary" disabled={!inputCode.trim()} style={{ width: '100%' }}>
                <i className="fa-solid fa-right-to-bracket" style={{ marginRight: '8px' }}></i>Войти по коду
              </button>
            </form>
            {joinError && <div className="join-error-text" style={{ color: '#f87171', marginTop: '12px', fontSize: '14px' }}>⚠️ {joinError}</div>}
          </div>

          {/* Right Column (Friends & Socials) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '30px' }}>
            {/* Friends Block (Right) */}
            <div className="lobby-card friends-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px', fontSize: '20px' }}>
                  <i className="fa-solid fa-users" style={{ color: 'rgba(255,255,255,0.7)' }}></i>Друзья
                </h2>
                <button
                  type="button"
                  onClick={handleAddFriend}
                  title="Добавить друга"
                  className={`add-friend-header-btn ${showAddForm ? 'active' : ''}`}
                  style={{
                    background: showAddForm ? 'rgba(255, 255, 255, 0.15)' : 'rgba(255, 255, 255, 0.05)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    width: '32px',
                    height: '32px',
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#ffffff',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                    padding: 0
                  }}
                >
                  <i className="fa-solid fa-user-plus" style={{ fontSize: '12px' }}></i>
                </button>
              </div>

              {/* Current User's Friend Code Box */}
              {myProfile?.friendCode && (
                <div
                  className="my-friend-code-box"
                  onClick={handleCopyFriendCode}
                  title="Нажмите, чтобы скопировать ваш ID"
                  style={{
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontSize: '12px',
                    color: 'rgba(255, 255, 255, 0.7)',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <span>Ваш ID для друзей: <strong style={{ color: '#ffffff', marginLeft: '4px', fontFamily: 'monospace', fontSize: '13px' }}>{myProfile.friendCode}</strong></span>
                  <i className={`fa-regular ${copiedFriendCode ? 'fa-solid fa-circle-check success-text' : 'fa-copy'}`} style={{ color: copiedFriendCode ? '#4caf50' : 'inherit' }}></i>
                </div>
              )}

              {/* Inline Add Friend Form */}
              {showAddForm && (
                <form
                  onSubmit={sendFriendRequest}
                  className="add-friend-form"
                  style={{
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(255, 255, 255, 0.05)',
                    borderRadius: '10px',
                    padding: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px'
                  }}
                >
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="text"
                      maxLength={50}
                      placeholder="ВВЕДИТЕ ID ДРУГА (W2G-...)"
                      value={friendCodeInput}
                      onChange={(e) => setFriendCodeInput(e.target.value.toUpperCase())}
                      style={{
                        flex: 1,
                        background: 'rgba(0, 0, 0, 0.25)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        borderRadius: '6px',
                        padding: '8px 12px',
                        color: '#ffffff',
                        fontSize: '12px',
                        outline: 'none',
                        fontFamily: 'monospace'
                      }}
                    />
                    <button
                      type="submit"
                      className="action-btn-primary"
                      disabled={!friendCodeInput.trim()}
                      style={{
                        padding: '8px 12px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer'
                      }}
                    >
                      Добавить
                    </button>
                  </div>
                  {showAddFriendStatus && (friendError || friendSuccess) && (
                    <div style={{
                      fontSize: '11px',
                      marginTop: '2px',
                      color: friendError ? '#f87171' : '#4caf50',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}>
                      <span>{friendError ? `⚠️ ${friendError}` : `✓ ${friendSuccess}`}</span>
                    </div>
                  )}
                </form>
              )}

              {/* Incoming Requests Section */}
              {pendingRequests.length > 0 && (
                <div className="pending-requests-section" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <h4 style={{ margin: '0 0 4px 0', fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.5px', color: 'rgba(255, 255, 255, 0.4)' }}>
                    Запросы в друзья ({pendingRequests.length})
                  </h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {pendingRequests.map((req) => (
                      <div
                        key={req.id}
                        className="request-item"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          background: 'rgba(255, 255, 255, 0.03)',
                          border: '1px solid rgba(255, 255, 255, 0.05)',
                          borderRadius: '8px',
                          padding: '6px 10px'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          {req.senderPhoto ? (
                            <img src={req.senderPhoto} alt="" style={{ width: '24px', height: '24px', borderRadius: '50%' }} />
                          ) : (
                            <div style={{ width: '24px', height: '24px', borderRadius: '50%', background: 'rgba(255, 255, 255, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px' }}>
                              {req.senderName.charAt(0)}
                            </div>
                          )}
                          <span style={{ fontSize: '12px', fontWeight: 500, color: '#ffffff' }}>{req.senderName}</span>
                        </div>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          <button
                            type="button"
                            onClick={() => acceptFriendRequest(req)}
                            title="Принять"
                            style={{
                              background: '#4caf50',
                              border: 'none',
                              color: '#ffffff',
                              padding: '4px 8px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '4px',
                              cursor: 'pointer'
                            }}
                          >
                            Принять
                          </button>
                          <button
                            type="button"
                            onClick={() => declineFriendRequest(req.id)}
                            title="Отклонить"
                            style={{
                              background: 'rgba(244, 63, 94, 0.2)',
                              border: '1px solid rgba(244, 63, 94, 0.3)',
                              color: '#f43f5e',
                              padding: '4px 8px',
                              fontSize: '10px',
                              fontWeight: 600,
                              borderRadius: '4px',
                              cursor: 'pointer'
                            }}
                          >
                            Отклонить
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Friends List Container */}
              <div className="friends-list" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {friendsList.length > 0 ? (
                  friendsList.map((friend) => (
                    <div
                      key={friend.uid}
                      className="friend-item"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        background: 'rgba(255, 255, 255, 0.02)',
                        border: '1px solid rgba(255, 255, 255, 0.04)',
                        borderRadius: '10px',
                        padding: '8px 12px',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      <div className="friend-info" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div className="friend-avatar-wrapper" style={{ position: 'relative', width: '32px', height: '32px' }}>
                          {friend.photoURL ? (
                            <img src={friend.photoURL} alt="" className="friend-avatar" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} />
                          ) : (
                            <div style={{ width: '100%', height: '100%', borderRadius: '50%', background: 'rgba(255, 255, 255, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', color: '#ffffff' }}>
                              {friend.displayName.charAt(0)}
                            </div>
                          )}
                          <span
                            className={`status-dot ${friend.status}`}
                            style={{
                              position: 'absolute',
                              bottom: 0,
                              right: 0,
                              width: '8px',
                              height: '8px',
                              borderRadius: '50%',
                              border: '1.5px solid #101115',
                              background: friend.status === 'online' ? '#4caf50' : friend.status === 'in-room' ? '#3b82f6' : '#9ca3af',
                              boxShadow: friend.status === 'online' ? '0 0 6px #4caf50' : friend.status === 'in-room' ? '0 0 6px #3b82f6' : 'none'
                            }}
                          />
                        </div>
                        <div className="friend-details" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                          <span className="friend-name" style={{ fontSize: '13px', fontWeight: 600, color: '#ffffff' }}>{friend.displayName}</span>
                          <span className="friend-activity" style={{ fontSize: '11px', color: 'rgba(255, 255, 255, 0.4)' }}>
                            {friend.status === 'in-room' ? (
                              friend.roomVisibility === 'private'
                                ? 'В приватной комнате'
                                : `В комнате (${friend.activeRoomCode})`
                            ) : friend.status === 'online' ? 'В сети' : 'Не в сети'}
                          </span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {friend.status === 'in-room' && friend.activeRoomCode && friend.roomVisibility !== 'private' && (
                          <button
                            type="button"
                            className="friend-join-btn"
                            onClick={() => joinRoomByCode(friend.activeRoomCode!)}
                            style={{
                              background: '#ffffff',
                              border: 'none',
                              color: '#000000',
                              padding: '4px 10px',
                              fontSize: '11px',
                              fontWeight: 700,
                              borderRadius: '6px',
                              cursor: 'pointer',
                              transition: 'all 0.2s ease'
                            }}
                          >
                            Войти
                          </button>
                        )}

                        {/* Remove friend button */}
                        <button
                          type="button"
                          onClick={() => removeFriend(friend.uid)}
                          title="Удалить из друзей"
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'rgba(255, 255, 255, 0.25)',
                            cursor: 'pointer',
                            padding: '4px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: '4px',
                            transition: 'color 0.2s'
                          }}
                          onMouseOver={(e) => e.currentTarget.style.color = '#ef4444'}
                          onMouseOut={(e) => e.currentTarget.style.color = 'rgba(255, 255, 255, 0.25)'}
                        >
                          <i className="fa-solid fa-trash-can" style={{ fontSize: '11px' }}></i>
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="empty-placeholder" style={{ padding: '24px 10px', color: 'rgba(255, 255, 255, 0.3)', fontSize: '13px', textAlign: 'center', lineHeight: '1.6', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
                    <i className="fa-solid fa-user-group" style={{ fontSize: '28px', color: 'rgba(255, 255, 255, 0.12)', marginBottom: '2px' }}></i>
                    <span>У вас пока нет друзей.<br />Добавьте друзей, чтобы видеть их статус и активность.</span>
                    {!showAddForm && (
                      <button
                        type="button"
                        className="action-btn-primary"
                        style={{ padding: '6px 12px', fontSize: '12px', borderRadius: '6px' }}
                        onClick={handleAddFriend}
                      >
                        <i className="fa-solid fa-user-plus" style={{ marginRight: '6px' }}></i>Добавить друга
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Social Block (Right - Bottom) */}
            <div className="lobby-card social-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '10px', fontSize: '20px' }}>
                <i className="fa-solid fa-share-nodes" style={{ color: 'rgba(255,255,255,0.7)' }}></i>Наши соцсети
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '12px', marginTop: '4px' }}>
                {/* Telegram */}
                <a
                  href="https://t.me/teamlumino"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '12px',
                    padding: '12px',
                    color: 'rgba(255, 255, 255, 0.8)',
                    textDecoration: 'none',
                    fontSize: '14px',
                    fontWeight: 600,
                    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                    boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)'
                  }}
                  onMouseOver={(e) => {
                    e.currentTarget.style.background = 'rgba(0, 136, 204, 0.08)';
                    e.currentTarget.style.borderColor = 'rgba(0, 136, 204, 0.3)';
                    e.currentTarget.style.color = '#38bdf8';
                    e.currentTarget.style.transform = 'translateY(-2px)';
                    e.currentTarget.style.boxShadow = '0 6px 12px rgba(0, 136, 204, 0.15)';
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.background = 'rgba(255, 255, 255, 0.02)';
                    e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.06)';
                    e.currentTarget.style.color = 'rgba(255, 255, 255, 0.8)';
                    e.currentTarget.style.transform = 'none';
                    e.currentTarget.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)';
                  }}
                >
                  <i className="fa-brands fa-telegram" style={{ fontSize: '18px' }}></i>
                  <span>Telegram</span>
                </a>

                {/* TikTok */}
                <a
                  href="https://www.tiktok.com/@team.lumino"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '12px',
                    padding: '12px',
                    color: 'rgba(255, 255, 255, 0.8)',
                    textDecoration: 'none',
                    fontSize: '14px',
                    fontWeight: 600,
                    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                    boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)'
                  }}
                  onMouseOver={(e) => {
                    e.currentTarget.style.background = 'rgba(254, 44, 85, 0.08)';
                    e.currentTarget.style.borderColor = 'rgba(254, 44, 85, 0.3)';
                    e.currentTarget.style.color = '#ff4b72';
                    e.currentTarget.style.transform = 'translateY(-2px)';
                    e.currentTarget.style.boxShadow = '0 6px 12px rgba(254, 44, 85, 0.15)';
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.background = 'rgba(255, 255, 255, 0.02)';
                    e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.06)';
                    e.currentTarget.style.color = 'rgba(255, 255, 255, 0.8)';
                    e.currentTarget.style.transform = 'none';
                    e.currentTarget.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)';
                  }}
                >
                  <i className="fa-brands fa-tiktok" style={{ fontSize: '18px' }}></i>
                  <span>TikTok</span>
                </a>

                {/* YouTube */}
                <a
                  href="https://www.youtube.com/@TeamLumino"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '12px',
                    padding: '12px',
                    color: 'rgba(255, 255, 255, 0.8)',
                    textDecoration: 'none',
                    fontSize: '14px',
                    fontWeight: 600,
                    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                    boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)'
                  }}
                  onMouseOver={(e) => {
                    e.currentTarget.style.background = 'rgba(255, 0, 0, 0.06)';
                    e.currentTarget.style.borderColor = 'rgba(255, 0, 0, 0.25)';
                    e.currentTarget.style.color = '#ff4e4e';
                    e.currentTarget.style.transform = 'translateY(-2px)';
                    e.currentTarget.style.boxShadow = '0 6px 12px rgba(255, 0, 0, 0.15)';
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.background = 'rgba(255, 255, 255, 0.02)';
                    e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.06)';
                    e.currentTarget.style.color = 'rgba(255, 255, 255, 0.8)';
                    e.currentTarget.style.transform = 'none';
                    e.currentTarget.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)';
                  }}
                >
                  <i className="fa-brands fa-youtube" style={{ fontSize: '18px' }}></i>
                  <span>YouTube</span>
                </a>

                {/* Boosty */}
                <a
                  href="https://boosty.to/teamlumino"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    borderRadius: '12px',
                    padding: '12px',
                    color: 'rgba(255, 255, 255, 0.8)',
                    textDecoration: 'none',
                    fontSize: '14px',
                    fontWeight: 600,
                    transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                    boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)'
                  }}
                  onMouseOver={(e) => {
                    e.currentTarget.style.background = 'rgba(241, 95, 34, 0.08)';
                    e.currentTarget.style.borderColor = 'rgba(241, 95, 34, 0.3)';
                    e.currentTarget.style.color = '#fb923c';
                    e.currentTarget.style.transform = 'translateY(-2px)';
                    e.currentTarget.style.boxShadow = '0 6px 12px rgba(241, 95, 34, 0.15)';
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.background = 'rgba(255, 255, 255, 0.02)';
                    e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.06)';
                    e.currentTarget.style.color = 'rgba(255, 255, 255, 0.8)';
                    e.currentTarget.style.transform = 'none';
                    e.currentTarget.style.boxShadow = '0 4px 6px rgba(0, 0, 0, 0.1)';
                  }}
                >
                  <svg
                    viewBox="0 0 235.6 292.2"
                    style={{
                      width: '22px',
                      height: '22px',
                      fill: 'currentColor',
                      transition: 'fill 0.25s cubic-bezier(0.4, 0, 0.2, 1)'
                    }}
                  >
                    <g id="b_1_">
                      <path d="M44.3,164.5L76.9,51.6H127l-10.1,35c-0.1,0.2-0.2,0.4-0.3,0.6L90,179.6h24.8c-10.4,25.9-18.5,46.2-24.3,60.9c-45.8-0.5-58.6-33.3-47.4-72.1 M90.7,240.6l60.4-86.9h-25.6l22.3-55.7c38.2,4,56.2,34.1,45.6,70.5c-11.3,39.1-57.1,72.1-101.7,72.1C91.3,240.6,91,240.6,90.7,240.6z" />
                    </g>
                  </svg>
                  <span>Boosty</span>
                </a>
              </div>
            </div>
          </div>



          {/* Public Rooms Block (Bottom) */}
          <div className="public-rooms-container">
            <h2 style={{ fontSize: '24px', color: '#ffffff', marginBottom: '20px', borderLeft: '3px solid #ffffff', paddingLeft: '12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <i className="fa-solid fa-globe" style={{ color: 'rgba(255,255,255,0.8)' }}></i>Публичные комнаты
            </h2>
            {publicRooms.length > 0 ? (
              <div className="public-rooms-grid">
                {publicRooms.map((room) => (
                  <div key={room.code} className="public-room-card">
                    <div className="public-room-header">
                      <h3 className="public-room-title">{room.title}</h3>
                      <span className="public-room-badge">{room.participants} / {room.maxParticipants}</span>
                    </div>
                    <div className="public-room-info">
                      <span className="public-room-playing-label">Сейчас играет</span>
                      <span className="public-room-video">{room.currentVideo}</span>
                    </div>
                    <button
                      type="button"
                      className="action-btn-primary"
                      style={{ width: '100%', padding: '10px 20px', fontSize: '14px', borderRadius: '10px' }}
                      onClick={() => joinRoomByCode(room.code)}
                    >
                      Присоединиться ({room.code})
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-placeholder" style={{
                padding: '48px 24px',
                color: 'rgba(255, 255, 255, 0.3)',
                fontSize: '15px',
                textAlign: 'center',
                border: '1px dashed rgba(255, 255, 255, 0.08)',
                borderRadius: '24px',
                background: 'rgba(255, 255, 255, 0.01)',
                lineHeight: '1.6',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px'
              }}>
                <i className="fa-solid fa-tv" style={{ fontSize: '40px', color: 'rgba(255, 255, 255, 0.12)', marginBottom: '4px' }}></i>
                <span>Нет активных публичных комнат.<br />Создайте новую комнату и поделитесь кодом подключения с друзьями!</span>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
