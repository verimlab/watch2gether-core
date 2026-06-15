/**
 * Copyright (c) 2026 Team Lumino
 * Licensed under the Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)
 * For details, see the LICENSE file in the root of this repository or visit:
 * https://creativecommons.org/licenses/by-nc/4.0/
 */

import React, { useState, useEffect, useRef } from 'react';
import { signInWithPopup, GoogleAuthProvider } from 'firebase/auth';
import { auth } from '../firebase';
import { TelegramLoginButton } from './TelegramLoginButton';
import type { TelegramUser } from './TelegramLoginButton';
import logoSvg from '../assets/logo.svg';

interface LoginPageProps {
  error?: string | null;
  clearError?: () => void;
  onTelegramSignIn: (user: TelegramUser) => void;
  loadingExternal?: boolean;
  onDevLogin?: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ 
  error: externalError, 
  clearError,
  onTelegramSignIn,
  loadingExternal = false,
  onDevLogin
}) => {
  const [localError, setLocalError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Add scroll lock class to body on mount
    document.body.classList.add('login-page-active');

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const { clientX, clientY } = e;
      const { innerWidth, innerHeight } = window;
      
      const moveX = (clientX / innerWidth - 0.5) * 45; // Max 45px movement
      const moveY = (clientY / innerHeight - 0.5) * 45;
      
      containerRef.current.style.setProperty('--mouse-x', `${moveX}px`);
      containerRef.current.style.setProperty('--mouse-y', `${moveY}px`);
    };

    window.addEventListener('mousemove', handleMouseMove);
    return () => {
      // Clean up body class and event listener on unmount
      document.body.classList.remove('login-page-active');
      window.removeEventListener('mousemove', handleMouseMove);
    };
  }, []);

  const error = externalError || localError;
  const setError = (msg: string | null) => {
    if (msg === null && clearError) clearError();
    setLocalError(msg);
  };

  const isInteractionDisabled = loading || loadingExternal;

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (err: any) {
      console.error(err);
      if (err.code !== 'auth/popup-closed-by-user') {
        setError(err.message || 'Не удалось войти через Google');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDiscordSignIn = () => {
    const clientId = import.meta.env.VITE_DISCORD_CLIENT_ID;
    if (!clientId || clientId === 'PLACEHOLDER_DISCORD_CLIENT_ID') {
      setError('Пожалуйста, настройте VITE_DISCORD_CLIENT_ID в файле frontend/.env');
      return;
    }
    setError(null);
    setLoading(true);
    sessionStorage.setItem('auth_provider', 'discord');
    const redirectUri = encodeURIComponent(window.location.origin + '/');
    const discordUrl = `https://discord.com/oauth2/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&response_type=code&scope=identify+email`;
    window.location.href = discordUrl;
  };

  const handleYandexSignIn = () => {
    const clientId = import.meta.env.VITE_YANDEX_CLIENT_ID;
    if (!clientId) {
      setError('Пожалуйста, настройте VITE_YANDEX_CLIENT_ID в файле frontend/.env');
      return;
    }
    setError(null);
    setLoading(true);
    sessionStorage.setItem('auth_provider', 'yandex');
    const yandexUrl = `https://oauth.yandex.ru/authorize?response_type=code&client_id=${clientId}`;
    window.location.href = yandexUrl;
  };

  const telegramBotName = import.meta.env.VITE_TELEGRAM_BOT_NAME;
  const isTelegramConfigured = telegramBotName && telegramBotName !== 'PLACEHOLDER_BOT_NAME';

  return (
    <div className="login-container" ref={containerRef}>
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
      <div className="login-scroll-container">
        <div className="login-card">
          <div className="logo-section">
            <div className="app-logo">
              <img src={logoSvg} alt="Watch2Gether Logo" className="logo-svg" />
            </div>
            <h1>Watch2Gether</h1>
            <p className="subtitle">Совместный просмотр видео в реальном времени</p>
          </div>

          <div className="action-section">
            {error && <div className="auth-error">{error}</div>}
            
            <div className="auth-buttons-group">
              {/* Google Sign-in */}
              <button 
                type="button" 
                className="social-login-btn google-btn" 
                onClick={handleGoogleSignIn} 
                disabled={isInteractionDisabled}
              >
                <svg className="social-icon google-icon" viewBox="0 0 24 24" width="20" height="20">
                  <path
                    fill="#EA4335"
                    d="M12 5.04c1.67 0 3.2.58 4.38 1.71l3.27-3.27C17.67 1.54 14.98 1 12 1 7.35 1 3.37 3.67 1.39 7.56l3.87 3C6.18 7.56 8.87 5.04 12 5.04z"
                  />
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.81-.07-1.59-.2-2.36H12v4.51h6.46c-.28 1.48-1.12 2.73-2.38 3.58l3.7 2.87c2.16-1.99 3.41-4.92 3.41-8.6z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.26 14.44a7.19 7.19 0 0 1 0-4.88l-3.87-3a11.96 11.96 0 0 0 0 10.88l3.87-3z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c3.24 0 5.97-1.07 7.96-2.91l-3.7-2.87c-1.03.69-2.34 1.1-3.7 1.1-3.13 0-5.82-2.52-6.74-5.52L1.39 15.8C3.37 19.69 7.35 23 12 23z"
                  />
                </svg>
                <span>Войти через Google</span>
              </button>

              {/* Discord Sign-in */}
              <button 
                type="button" 
                className="social-login-btn discord-btn" 
                onClick={handleDiscordSignIn} 
                disabled={isInteractionDisabled}
              >
                <svg className="social-icon discord-icon" viewBox="0 0 127.14 96.36" width="20" height="20" fill="currentColor">
                  <path d="M107.7,8.07A105.15,105.15,0,0,0,77.26,0a77.19,77.19,0,0,0-3.3,6.83A96.67,96.67,0,0,0,53.22,6.83,77.19,77.19,0,0,0,49.88,0,105.15,105.15,0,0,0,19.44,8.07C3.66,31.58-1.86,54.65,1,77.53A105.73,105.73,0,0,0,32,96.36a77.7,77.7,0,0,0,6.63-10.85,68.43,68.43,0,0,1-10.5-5c.88-.65,1.72-1.34,2.51-2a75.58,75.58,0,0,0,73,0c.79.71,1.63,1.4,2.52,2a68.43,68.43,0,0,1-10.5,5,77.7,77.7,0,0,0,6.63,10.85,105.73,105.73,0,0,0,31-18.83C129.87,50.12,123.6,27.31,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53S36.18,40.36,42.45,40.36,53.83,46,53.83,53,48.72,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.24,60,73.24,53S78.41,40.36,84.69,40.36,96.07,46,96.07,53,91,65.69,84.69,65.69Z" />
                </svg>
                <span>Войти через Discord</span>
              </button>

              {/* Yandex Sign-in */}
              <button 
                type="button" 
                className="social-login-btn yandex-btn" 
                onClick={handleYandexSignIn} 
                disabled={isInteractionDisabled}
              >
                <svg className="social-icon yandex-icon" viewBox="0 0 32 32" width="20" height="20" fill="currentColor">
                  <path d="M18.896 0h5.668L14.52 19.381V32h-4.992V19.381L0 0h5.728l6.296 14.281z" />
                </svg>
                <span>Войти через Яндекс</span>
              </button>
            </div>

            {/* Telegram Sign-in Widget */}
            <div className="telegram-widget-wrapper">
              <span className="telegram-widget-title">Или войти через Telegram:</span>
              {isTelegramConfigured ? (
                <TelegramLoginButton 
                  botName={telegramBotName} 
                  onAuth={onTelegramSignIn}
                />
              ) : (
                <div className="status-badge loading" style={{ fontSize: '12px', padding: '8px' }}>
                  Telegram-бот не настроен в файле frontend/.env
                </div>
              )}
            </div>

            {/* Dev Bypass Login */}
            {(window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') && onDevLogin && (
              <button 
                type="button" 
                className="dev-login-btn" 
                onClick={onDevLogin}
                disabled={isInteractionDisabled}
              >
                🛠️ Быстрый вход (Dev Bypass)
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
