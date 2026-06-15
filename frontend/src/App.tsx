import { useState, useEffect } from 'react';
import { onAuthStateChanged, signInWithCustomToken } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth } from './firebase';
import { LoadingScreen } from './components/LoadingScreen';
import { LoginPage } from './components/LoginPage';
import { HomePage } from './components/HomePage';
import type { TelegramUser } from './components/TelegramLoginButton';
import './App.css';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || `http://${window.location.hostname}:3001`;

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [mockUser, setMockUser] = useState<any | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [authLoadingText, setAuthLoadingText] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Check for OAuth callback code on initial load
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const code = urlParams.get('code');

    if (code) {
      const provider = sessionStorage.getItem('auth_provider') || 'discord';
      sessionStorage.removeItem('auth_provider');

      const isYandex = provider === 'yandex';
      setAuthLoadingText(isYandex ? 'Authenticating with Yandex...' : 'Authenticating with Discord...');

      // Clear code from URL immediately so history is clean
      window.history.replaceState({}, document.title, window.location.pathname);

      const endpoint = isYandex ? '/api/auth/yandex' : '/api/auth/discord';

      // Exchange code for Custom Token at the Node.js backend
      fetch(`${BACKEND_URL}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          code, 
          redirectUri: window.location.origin + '/' 
        }),
      })
        .then(async (res) => {
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error || `Failed to exchange ${provider} code`);
          }
          return res.json();
        })
        .then(async (data) => {
          setAuthLoadingText('Signing into Firebase...');
          await signInWithCustomToken(auth, data.customToken);
        })
        .catch((err) => {
          console.error(`${provider} Auth Error:`, err);
          setAuthError(err.message || `${provider} authentication failed`);
        })
        .finally(() => {
          setAuthLoadingText(null);
        });
    }
  }, []);

  // Check for room invitation link on initial load
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const room = urlParams.get('room');

    if (room) {
      sessionStorage.setItem('pendingRoomCode', room.toUpperCase());

      // Clean room parameter from URL immediately
      urlParams.delete('room');
      const newSearch = urlParams.toString();
      const newUrl = window.location.pathname + (newSearch ? `?${newSearch}` : '');
      window.history.replaceState({}, document.title, newUrl);
    }
  }, []);

  // Telegram auth handler
  const handleTelegramSignIn = async (telegramUser: TelegramUser) => {
    setAuthLoadingText('Authenticating with Telegram...');
    setAuthError(null);

    try {
      const res = await fetch(`${BACKEND_URL}/api/auth/telegram`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(telegramUser),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to authenticate with Telegram');
      }

      const data = await res.json();
      setAuthLoadingText('Signing into Firebase...');
      await signInWithCustomToken(auth, data.customToken);
    } catch (err: any) {
      console.error('Telegram Auth Error:', err);
      setAuthError(err.message || 'Telegram authentication failed');
    } finally {
      setAuthLoadingText(null);
    }
  };

  useEffect(() => {
    // Listen to Firebase Auth state changes
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setLoadingAuth(false);
    });

    // Cleanup subscription on unmount
    return () => unsubscribe();
  }, []);

  if (loadingAuth || authLoadingText) {
    return <LoadingScreen message={authLoadingText || undefined} />;
  }

  if (!user && !mockUser) {
    return (
      <LoginPage
        error={authError}
        clearError={() => setAuthError(null)}
        onTelegramSignIn={handleTelegramSignIn}
        loadingExternal={authLoadingText !== null}
        onDevLogin={() => {
          setMockUser({
            uid: 'dev-user-id',
            displayName: 'Dev Tester',
            email: 'dev@example.com',
            photoURL: 'https://api.dicebear.com/7.x/bottts/svg?seed=dev'
          });
        }}
      />
    );
  }

  return <HomePage user={user || mockUser} />;
}

export default App;
