# Watch2Gether Core 🎬

Watch2Gether Core is a high-performance, real-time synchronized video sharing platform. It allows users to create virtual rooms, watch videos together in perfect synchronization, chat, manage friend lists, and easily share content.

The project is structured as a monorepo containing a **React (TypeScript + Vite)** frontend and a **Node.js (Express + Socket.io)** backend.

---

## ✨ Key Features

- **Frame-Accurate Synchronization:** Real-time synchronized playback (play, pause, seek) for all room participants powered by WebSockets (Socket.io).
- **Control Modes:** Room hosts can lock controls to themselves or allow any participant to control the player.
- **Custom Video Extractors:** Built-in scrapers and decryptors for popular streaming platforms (Kodik, AnimeGO, YummyAnime) to resolve direct video links and translations.
- **Universal Player (yt-dlp):** Integrated parser using `yt-dlp` to extract direct links from YouTube and hundreds of other video hosting websites.
- **CORS & IP-Unlock Proxy:** A backend streaming proxy that bypasses CORS headers and geo-blocks, serving media smoothly and securely.
- **Social Features:** Built-in real-time text chat, user typing indicators, custom profiles (avatars, status indicators), and a friend request/management system.
- **Multi-Provider Authentication:** Pre-configured support for Google Login (Firebase Auth), Telegram Widget login, Discord OAuth2, and Yandex OAuth2.
- **Premium User Interface:** A modern, clean UI with glassmorphism effects, fluid animations, custom HSL color palettes, and responsive grids.

---

## 🛠️ Tech Stack

### Frontend
- **Framework:** React 19 + TypeScript + Vite
- **Authentication:** Firebase Client SDK
- **Real-Time Communication:** Socket.io-client
- **Player Interface:** ReactPlayer (customized)
- **Styling:** Vanilla CSS (curated design tokens, glassmorphism)

### Backend
- **Platform:** Node.js + Express
- **Real-Time Communication:** Socket.io (WebSocket server)
- **Authentication & Database:** Firebase Admin SDK & Firestore
- **Scraper & Media Handler:** Axios, custom parsers, and `yt-dlp` integration

---

## 📂 Project Structure

```text
├── backend/
│   ├── src/
│   │   ├── extractor.ts     # Custom stream decryptors and balancers
│   │   └── server.ts        # Express API, REST auth handlers, and Socket.io controls
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/
│   │   ├── assets/          # Static media, icons, and logo assets
│   │   ├── components/      # UI components (LoginPage, HomePage, RoomPage)
│   │   ├── firebase.ts      # Client Firebase initialization
│   │   ├── App.tsx          # Client auth router
│   │   └── index.css        # Core styling & custom themes
│   ├── public/              # Icons and public assets
│   ├── package.json
│   └── tsconfig.json
├── LICENSE                  # CC BY-NC 4.0 License text
└── README.md                # Project documentation
```

---

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) (v18 or higher recommended)
- A [Firebase Project](https://console.firebase.google.com/) configured with Firestore and Authentication.

### Setup Instructions

#### 1. Clone the repository
```bash
git clone https://github.com/your-username/watch2gether-core.git
cd watch2gether-core
```

#### 2. Configure the Backend
1. Navigate to the backend folder:
   ```bash
   cd backend
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and fill in your values (Discord/Yandex app credentials, Telegram bot token, etc.):
   ```bash
   cp .env.example .env
   ```
4. Generate a Service Account Key from your Firebase Console (Project Settings > Service Accounts), name it `firebase-service-account.json`, and place it inside the `backend/` directory.

#### 3. Configure the Frontend
1. Navigate to the frontend folder:
   ```bash
   cd ../frontend
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and configure your Firebase project credentials:
   ```bash
   cp .env.example .env
   ```

---

## 💻 Running the App

To run both services locally in development mode:

### Start the Backend Server (from `backend/` folder)
```bash
npm run dev
# The backend will start on http://localhost:3001
```

### Start the Frontend Web Server (from `frontend/` folder)
```bash
npm run dev
# The frontend will start on http://localhost:5173 (or next available port)
```

---

## 📄 License

This repository is licensed under the **Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)**. 

Under this license, you are free to share and adapt the material for **non-commercial** purposes only, provided you give appropriate credit and attribution to the original author. For full terms, please refer to the [LICENSE](./LICENSE) file.
