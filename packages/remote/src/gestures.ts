export interface CoverSwipeOptions {
  stage: HTMLElement;
  card: HTMLElement;
  prevPeek: HTMLElement;
  nextPeek: HTMLElement;
  onSwipeCommit: (direction: 'left' | 'right') => void;
  onSwipeUp?: () => void;
  onDoubleTapSeek?: (direction: 'backward' | 'forward') => void;
}

const SPRING_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

export function triggerHaptic(ms = 10): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore on unsupported browsers
    }
  }
}

export class CoverSwipeController {
  private pointerId: number | null = null;
  private startX = 0;
  private startY = 0;
  private startTime = 0;
  private lastX = 0;
  private lastTime = 0;
  private dx = 0;
  private dy = 0;
  private vx = 0;
  private axis: 'none' | 'x' | 'y' = 'none';
  private isAnimating = false;
  private lastTapAt = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private resetTimer: number | null = null;

  constructor(private readonly opts: CoverSwipeOptions) {
    this.bind();
  }

  private bind(): void {
    const { stage } = this.opts;
    stage.addEventListener('pointerdown', this.onPointerDown);
    stage.addEventListener('pointermove', this.onPointerMove);
    stage.addEventListener('pointerup', this.onPointerEnd);
    stage.addEventListener('pointercancel', this.onPointerEnd);
    window.addEventListener('resize', this.cancelActiveGesture);
    window.addEventListener('orientationchange', this.cancelActiveGesture);
  }

  private cancelActiveGesture = (): void => {
    if (this.resetTimer) {
      window.clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
    this.pointerId = null;
    this.axis = 'none';
    this.isAnimating = false;
    this.opts.stage.classList.remove('is-swiping');
    this.clearTransitions();
    this.resetTransforms();
  };

  private clearTransitions(): void {
    const { card, prevPeek, nextPeek } = this.opts;
    card.style.transition = 'none';
    prevPeek.style.transition = 'none';
    nextPeek.style.transition = 'none';
  }

  private resetTransforms(): void {
    const { card, prevPeek, nextPeek } = this.opts;
    card.style.transform = '';
    card.style.opacity = '';
    prevPeek.style.transform = '';
    prevPeek.style.opacity = '';
    nextPeek.style.transform = '';
    nextPeek.style.opacity = '';
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.isAnimating || !e.isPrimary || this.pointerId !== null) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    this.pointerId = e.pointerId;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.lastX = e.clientX;
    this.startTime = performance.now();
    this.lastTime = this.startTime;
    this.dx = 0;
    this.dy = 0;
    this.vx = 0;
    this.axis = 'none';

    try {
      this.opts.stage.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.pointerId !== e.pointerId) return;

    const now = performance.now();
    this.dx = e.clientX - this.startX;
    this.dy = e.clientY - this.startY;

    if (this.axis === 'none') {
      if (Math.hypot(this.dx, this.dy) < 8) return;
      this.axis = Math.abs(this.dx) >= Math.abs(this.dy) ? 'x' : 'y';
      if (this.axis === 'x') {
        this.clearTransitions();
        this.opts.stage.classList.add('is-swiping');
      }
    }

    if (this.axis === 'x') {
      const dt = now - this.lastTime;
      if (dt > 0) {
        const instantVx = (e.clientX - this.lastX) / dt;
        this.vx = this.vx * 0.35 + instantVx * 0.65;
      }
      this.lastX = e.clientX;
      this.lastTime = now;

      const stageWidth = Math.max(220, this.opts.stage.clientWidth);
      const clampedDx = Math.max(-stageWidth, Math.min(stageWidth, this.dx));
      const progress = Math.min(1, Math.abs(clampedDx) / stageWidth);

      const { card, prevPeek, nextPeek } = this.opts;
      const scale = 1 - progress * 0.08;
      const tilt = (clampedDx / stageWidth) * 4.5;
      card.style.transform = `translate3d(${clampedDx}px, 0, 0) rotate(${tilt}deg) scale(${scale})`;
      card.style.opacity = String(1 - progress * 0.25);

      const showNext = clampedDx < 0;
      const activePeek = showNext ? nextPeek : prevPeek;
      const inactivePeek = showNext ? prevPeek : nextPeek;

      inactivePeek.style.opacity = '0';
      inactivePeek.style.transform = '';

      const restOffset = stageWidth * 0.88;
      const peekX = showNext ? restOffset + clampedDx : -restOffset + clampedDx;
      const peekScale = 0.86 + progress * 0.14;
      const peekOpacity = Math.min(1, 0.18 + progress * 0.9);
      activePeek.style.transform = `translate3d(${peekX}px, 0, 0) scale(${peekScale})`;
      activePeek.style.opacity = String(peekOpacity);
    }
  };

  private onPointerEnd = (e: PointerEvent): void => {
    if (this.pointerId !== e.pointerId) return;
    this.pointerId = null;
    try {
      if (this.opts.stage.hasPointerCapture(e.pointerId)) {
        this.opts.stage.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }

    const now = performance.now();
    const isUp = e.type === 'pointerup';
    const { stage, card, prevPeek, nextPeek } = this.opts;
    stage.classList.remove('is-swiping');

    if (this.axis === 'none') {
      if (isUp) {
        this.handleTap(e.clientX, e.clientY, now);
      }
      return;
    }

    if (this.axis === 'y') {
      if (isUp && this.dy < -55) {
        const elapsed = Math.max(1, now - this.startTime);
        const vy = this.dy / elapsed;
        if (this.dy < -80 || vy < -0.25) {
          triggerHaptic(8);
          this.opts.onSwipeUp?.();
        }
      }
      return;
    }

    // Horizontal swipe finish
    const stageWidth = Math.max(220, stage.clientWidth);
    const threshold = stageWidth * 0.24;
    const fastFlick = Math.abs(this.vx) > 0.38 && Math.abs(this.dx) > 24 && this.dx * this.vx > 0;
    const committed = isUp && (Math.abs(this.dx) > threshold || fastFlick);

    const transition = `transform 250ms ${SPRING_EASE}, opacity 220ms ease`;
    card.style.transition = transition;
    prevPeek.style.transition = transition;
    nextPeek.style.transition = transition;

    if (!committed) {
      this.resetTransforms();
      return;
    }

    const direction: 'left' | 'right' = this.dx < 0 ? 'left' : 'right';
    const activePeek = direction === 'left' ? nextPeek : prevPeek;
    const exitX = direction === 'left' ? -stageWidth * 0.95 : stageWidth * 0.95;
    const exitTilt = direction === 'left' ? -5 : 5;

    this.isAnimating = true;
    card.style.transform = `translate3d(${exitX}px, 0, 0) rotate(${exitTilt}deg) scale(0.86)`;
    card.style.opacity = '0';

    activePeek.style.transform = 'translate3d(0, 0, 0) scale(1)';
    activePeek.style.opacity = '1';

    triggerHaptic(12);
    this.opts.onSwipeCommit(direction);

    if (this.resetTimer) window.clearTimeout(this.resetTimer);
    this.resetTimer = window.setTimeout(() => {
      this.clearTransitions();
      this.resetTransforms();
      this.isAnimating = false;
    }, 260);
  };

  private handleTap(clientX: number, clientY: number, now: number): void {
    if (!this.opts.onDoubleTapSeek) return;
    if (now - this.lastTapAt < 300 && Math.hypot(clientX - this.lastTapX, clientY - this.lastTapY) < 52) {
      this.lastTapAt = 0;
      const rect = this.opts.stage.getBoundingClientRect();
      const dir = clientX < rect.left + rect.width / 2 ? 'backward' : 'forward';
      triggerHaptic(10);
      this.opts.onDoubleTapSeek(dir);
    } else {
      this.lastTapAt = now;
      this.lastTapX = clientX;
      this.lastTapY = clientY;
    }
  }
}

export interface BottomSheetOptions {
  backdrop: HTMLElement;
  closeButton: HTMLElement;
  onOpen?: () => void;
}

export class BottomSheetController {
  private readonly sheet: HTMLElement;
  private readonly list: HTMLElement | null;
  private readonly header: HTMLElement | null;
  private closeTimer: number | null = null;
  private isOpen = false;
  private dragging = false;
  private touchId: number | null = null;
  private startX = 0;
  private startY = 0;
  private lastY = 0;
  private lastTime = 0;
  private vy = 0;
  private startedInHeader = false;

  constructor(private readonly opts: BottomSheetOptions) {
    const sheet = opts.backdrop.querySelector<HTMLElement>('.sheet');
    if (!sheet) throw new Error('Missing .sheet inside backdrop');
    this.sheet = sheet;
    this.list = sheet.querySelector<HTMLElement>('.sheet-list');
    this.header = sheet.querySelector<HTMLElement>('.sheet-header');
    this.bind();
  }

  private bind(): void {
    const { backdrop, closeButton } = this.opts;

    closeButton.addEventListener('click', () => this.close());
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });

    this.sheet.addEventListener('touchstart', this.onTouchStart, { passive: true });
    this.sheet.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.sheet.addEventListener('touchend', this.onTouchEnd, { passive: true });
    this.sheet.addEventListener('touchcancel', this.onTouchEnd, { passive: true });
    window.addEventListener('orientationchange', this.resetDragState);
  }

  private resetDragState = (): void => {
    this.dragging = false;
    this.touchId = null;
    this.sheet.classList.remove('is-dragging');
    this.sheet.style.transform = '';
    this.opts.backdrop.style.backgroundColor = '';
  };

  open(): void {
    if (this.closeTimer) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.isOpen = true;
    this.sheet.style.transform = '';
    this.opts.backdrop.style.backgroundColor = '';
    this.opts.backdrop.classList.remove('hidden');

    requestAnimationFrame(() => {
      this.opts.backdrop.classList.add('open');
      this.opts.onOpen?.();
      const active = this.sheet.querySelector<HTMLElement>('.sheet-item.active');
      active?.scrollIntoView({ block: 'nearest' });
    });
  }

  close(): void {
    if (!this.isOpen && this.opts.backdrop.classList.contains('hidden')) return;
    this.isOpen = false;
    this.dragging = false;
    this.touchId = null;
    this.sheet.classList.remove('is-dragging');
    this.sheet.style.transform = '';
    this.opts.backdrop.style.backgroundColor = '';
    this.opts.backdrop.classList.remove('open');

    if (this.closeTimer) window.clearTimeout(this.closeTimer);
    this.closeTimer = window.setTimeout(() => {
      if (!this.isOpen) {
        this.opts.backdrop.classList.add('hidden');
      }
    }, 300);
  }

  isOpened(): boolean {
    return this.isOpen;
  }

  private findTouch(touches: TouchList, id: number): Touch | null {
    for (let i = 0; i < touches.length; i++) {
      if (touches[i].identifier === id) return touches[i];
    }
    return null;
  }

  private onTouchStart = (e: TouchEvent): void => {
    if (!this.isOpen || e.touches.length !== 1) return;
    const touch = e.touches[0];
    this.touchId = touch.identifier;
    this.startX = touch.clientX;
    this.startY = touch.clientY;
    this.lastY = touch.clientY;
    this.lastTime = performance.now();
    this.vy = 0;
    this.dragging = false;

    const target = e.target as Node | null;
    const inHeader = Boolean(this.header && target && this.header.contains(target));
    const inGrabber = Boolean(target instanceof Element && target.closest('.sheet-grabber'));
    this.startedInHeader = inHeader || inGrabber;
  };

  private onTouchMove = (e: TouchEvent): void => {
    if (this.touchId === null) return;
    const touch = this.findTouch(e.touches, this.touchId);
    if (!touch) return;

    const dy = touch.clientY - this.startY;
    const dx = touch.clientX - this.startX;
    const now = performance.now();

    if (!this.dragging) {
      const scrollTop = this.list?.scrollTop ?? 0;
      if (this.startedInHeader) {
        if (dy > 6 && Math.abs(dy) > Math.abs(dx)) {
          this.dragging = true;
          this.sheet.classList.add('is-dragging');
        } else if (Math.abs(dx) > 12 || dy < -10) {
          this.touchId = null;
          return;
        }
      } else {
        if (scrollTop <= 0 && dy > 10 && Math.abs(dy) > Math.abs(dx) * 1.25) {
          this.dragging = true;
          this.sheet.classList.add('is-dragging');
        } else if (dy < -6 || scrollTop > 0) {
          this.touchId = null;
          return;
        }
      }
    }

    if (this.dragging) {
      e.preventDefault();
      const dt = now - this.lastTime;
      if (dt > 0) {
        const instantVy = (touch.clientY - this.lastY) / dt;
        this.vy = this.vy * 0.35 + instantVy * 0.65;
      }
      this.lastY = touch.clientY;
      this.lastTime = now;

      const offset = Math.max(0, dy);
      this.sheet.style.transform = `translate3d(0, ${offset}px, 0)`;
      const alpha = Math.max(0, 0.55 * (1 - offset / 380));
      this.opts.backdrop.style.backgroundColor = `rgba(0, 0, 0, ${alpha})`;
    }
  };

  private onTouchEnd = (e: TouchEvent): void => {
    if (this.touchId === null) return;
    const touch = this.findTouch(e.changedTouches, this.touchId);
    const dy = touch ? touch.clientY - this.startY : 0;
    this.touchId = null;

    if (!this.dragging) return;
    this.dragging = false;
    this.sheet.classList.remove('is-dragging');

    if (e.type === 'touchend' && (dy > 110 || this.vy > 0.45)) {
      triggerHaptic(8);
      this.close();
    } else {
      this.sheet.style.transform = '';
      this.opts.backdrop.style.backgroundColor = '';
    }
  };
}
