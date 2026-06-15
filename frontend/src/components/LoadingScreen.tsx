import React from 'react';
import tuntuntunVideo from '../assets/tuntuntun.mp4';

interface LoadingScreenProps {
  message?: string;
}

export const LoadingScreen: React.FC<LoadingScreenProps> = ({ message = 'Securing connection...' }) => {
  return (
    <div className="loading-screen">
      <div className="spinner-container">
        <video
          src={tuntuntunVideo}
          autoPlay
          loop
          muted
          playsInline
          style={{
            width: '100px',
            height: '100px',
            borderRadius: '50%',
            objectFit: 'cover',
            marginBottom: '24px',
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.5)',
            border: '2px solid rgba(255, 255, 255, 0.1)'
          }}
        />
        <h2>Watch2Gether</h2>
        <p>{message}</p>
      </div>
    </div>
  );
};
