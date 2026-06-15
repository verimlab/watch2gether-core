import React, { useEffect, useRef } from 'react';

export interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
  hash: string;
}

interface TelegramLoginButtonProps {
  botName: string;
  onAuth: (user: TelegramUser) => void;
  size?: 'small' | 'medium' | 'large';
  cornerRadius?: number;
  requestAccess?: string;
}

export const TelegramLoginButton: React.FC<TelegramLoginButtonProps> = ({
  botName,
  onAuth,
  size = 'large',
  cornerRadius = 10,
  requestAccess = 'write',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    // Define the global callback function that Telegram calls upon login
    const callbackName = 'onTelegramAuth';
    (window as any)[callbackName] = (user: TelegramUser) => {
      onAuth(user);
    };

    // Create script element to load Telegram widget
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.setAttribute('data-telegram-login', botName);
    script.setAttribute('data-size', size);
    script.setAttribute('data-radius', cornerRadius.toString());
    script.setAttribute('data-request-access', requestAccess);
    script.setAttribute('data-userpic', 'false');
    script.setAttribute('data-onauth', `${callbackName}(user)`);
    script.async = true;

    // Append script to target container
    containerRef.current.appendChild(script);

    // Clean up script and global variables on component unmount
    return () => {
      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
      delete (window as any)[callbackName];
    };
  }, [botName, onAuth, size, cornerRadius, requestAccess]);

  return <div ref={containerRef} className="telegram-login-button-container" style={{ display: 'flex', justifyContent: 'center', width: '100%', margin: '8px 0' }} />;
};
