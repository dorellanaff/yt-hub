import type { CommandAction, PlayerState } from '@yt-hub/shared';

type NavigatorWithAudioSession = Navigator & {
  audioSession?: { type: string };
};

export class IOSMediaSessionBridge {
  private audio: HTMLAudioElement | null = null;
  private enabled = false;
  private activating = false;
  private announcedReady = false;
  private lastMetaKey = '';
  private suppressingPauseSync = false;
  private graceUntil = 0;

  constructor(
    private readonly onCommand: (action: CommandAction, value?: number) => void,
    private readonly onNotice?: (message: string) => void
  ) {}

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && window.isSecureContext && 'mediaSession' in navigator;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  notifyGesture(): void {
    this.graceUntil = Date.now() + 2500;
  }

  private ensureAudioElement(): HTMLAudioElement {
    if (this.audio) return this.audio;
    const audio = document.createElement('audio');
    audio.src = '/silence.wav';
    audio.loop = true;
    audio.preload = 'auto';
    audio.muted = false;
    audio.volume = 1;
    audio.setAttribute('playsinline', '');
    audio.style.display = 'none';
    document.body.appendChild(audio);
    this.audio = audio;
    return audio;
  }

  /**
   * Must be invoked synchronously inside a user gesture (click / touchend / submit)
   * so iOS Safari grants an active Now Playing audio session.
   */
  ensureEnabledOnGesture(player: PlayerState | null): void {
    if (!this.isSupported() || this.activating) return;

    const needsRestart = this.enabled && Boolean(player?.isPlaying) && Boolean(this.audio?.paused);
    if (this.enabled && !needsRestart) return;

    this.notifyGesture();
    const nav = navigator as NavigatorWithAudioSession;
    if (nav.audioSession) {
      try {
        nav.audioSession.type = 'playback';
      } catch {
        // Ignore on unsupported browsers
      }
    }

    const audio = this.ensureAudioElement();
    this.activating = true;

    audio
      .play()
      .then(() => {
        this.activating = false;
        this.enabled = true;
        this.registerHandlers();
        this.sync(player);
        if (!this.announcedReady) {
          this.announcedReady = true;
          this.onNotice?.('Pantalla bloqueada lista');
        }
      })
      .catch(() => {
        this.activating = false;
      });
  }

  disable(): void {
    this.enabled = false;
    this.activating = false;
    this.lastMetaKey = '';
    if (this.audio) {
      this.suppressingPauseSync = true;
      this.audio.pause();
      this.audio.currentTime = 0;
      this.suppressingPauseSync = false;
    }
    if (this.isSupported()) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    }
  }

  sync(player: PlayerState | null): void {
    if (!this.enabled || !this.isSupported()) return;

    if (!player) {
      navigator.mediaSession.playbackState = 'none';
      return;
    }

    const fallbackArt = `${location.origin}/icon-192.png`;
    const artSrc = player.thumbnail && player.thumbnail.startsWith('https://') ? player.thumbnail : fallbackArt;
    const metaKey = `${player.title}|${player.artist}|${artSrc}`;
    if (metaKey !== this.lastMetaKey) {
      this.lastMetaKey = metaKey;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: player.title || 'YT Hub',
        artist: player.artist || (player.site === 'ytmusic' ? 'YouTube Music' : 'YouTube'),
        album: player.album || (player.site === 'ytmusic' ? 'YouTube Music' : 'YouTube'),
        artwork: [
          { src: artSrc, sizes: '512x512' },
          { src: artSrc, sizes: '192x192' }
        ]
      });
    }

    navigator.mediaSession.playbackState = player.isPlaying ? 'playing' : 'paused';

    if (this.audio) {
      if (player.isPlaying && this.audio.paused) {
        this.audio.play().catch(() => {
          // iOS may require a tap if another app took audio focus
        });
      } else if (!player.isPlaying && !this.audio.paused && Date.now() > this.graceUntil) {
        this.suppressingPauseSync = true;
        this.audio.pause();
        this.suppressingPauseSync = false;
      }
    }

    if (typeof navigator.mediaSession.setPositionState === 'function' && player.duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: player.duration,
          playbackRate: player.isPlaying ? 1 : 0,
          position: Math.max(0, Math.min(player.duration, player.currentTime))
        });
      } catch {
        // Ignore transient position state errors
      }
    }
  }

  private registerHandlers(): void {
    if (!this.isSupported()) return;
    const ms = navigator.mediaSession;

    const safeSet = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Action not supported
      }
    };

    safeSet('play', () => {
      this.notifyGesture();
      this.audio?.play().catch(() => {});
      this.onCommand('play');
    });

    safeSet('pause', () => {
      if (!this.suppressingPauseSync && this.audio && !this.audio.paused) {
        this.suppressingPauseSync = true;
        this.audio.pause();
        this.suppressingPauseSync = false;
      }
      this.onCommand('pause');
    });

    safeSet('previoustrack', () => {
      this.notifyGesture();
      this.onCommand('previous');
    });
    safeSet('nexttrack', () => {
      this.notifyGesture();
      this.onCommand('next');
    });
    safeSet('seekto', (details) => {
      if (typeof details.seekTime === 'number') {
        this.onCommand('seek', details.seekTime);
      }
    });
  }

  destroy(): void {
    this.disable();
    this.audio?.remove();
    this.audio = null;
  }
}
