/**
 * video-watcher.js — 视频监听层
 * 职责：定位页面主视频、自动起播、判定「播放完成」、向控制器回调。
 * 设计要点：
 *   1. 按页面顺序选取第一个未完成视频；跨 frame 由 PlaybackOrder 协调；
 *   2. 完成判定走 ended 事件 + 进度阈值双通道，防止某些播放器不派发 ended；
 *   3. 尊重用户手动暂停，不强行抢播。
 */
(function () {
  'use strict';
  if (globalThis.CAuto?.SiteScope && !globalThis.CAuto.SiteScope.eligible) return;

  const NS = globalThis.CAuto;
  const U = NS.utils;
  if (NS.VideoWatcher) return;

  const watcher = {
    video: null,
    hasPlayed: false,
    userPaused: false,
    finishedFired: false,
    lastScanAt: 0,
    onFinish: null,
    onVideoChange: null,
    _bound: null,
    _gestureBound: false,
    _completed: new WeakMap(),
    _source: '',
    _automatedPauses: new WeakMap(),
    _pauseIntents: new WeakMap(),
    _pausedBeforeDisable: new WeakMap(),
    _pauseIntentBound: false,
    _mutedMedia: new Map(),
    lastPause: null,
    foregroundPolicy: { required: false, active: true },
    _foregroundHint: { at: 0, value: false },

    requiresForeground() {
      const now = Date.now();
      if (now - this._foregroundHint.at < 1000) return this._foregroundHint.value;
      const value = Array.from(document.querySelectorAll('span,p,div')).slice(0,2500).some(el => {
        const text = U.rawText(el);
        return text.length < 260 && /观看时不(?:可|能)(?:离开|切换|最小化)/.test(text) && U.isVisible(el);
      });
      this._foregroundHint = { at: now, value };
      return value;
    },

    foregroundBlocked() {
      return this.foregroundPolicy.required && (!this.foregroundPolicy.active || document.hidden);
    },

    /** 主入口：按需重新选取视频，返回当前主视频 */
    scan(force) {
      if (NS.config.autoPlay === false) return null;
      const now = Date.now();
      if (!force && now - this.lastScanAt < 1200) return this.video;
      this.lastScanAt = now;

      const current = this.video;
      const alive = current && current.isConnected && this.isUsable(current);

      if (alive && this._source !== this.sourceOf(current)) this.attach(current);
      // 单视频保留结束状态供控制器补判，多视频始终从第一个未完成项开始。
      if (alive && this.listVideos().length === 1) return current;

      const picked = this.pickVideo();
      if (picked && picked !== current) {
        this.attach(picked);
      } else if (!picked) {
        if (alive && this.finishedFired) return current;
        this.detach();
        this.video = null;
      }
      return this.video;
    },

    isUsable(v) {
      if (!v || !v.isConnected) return false;
      if (document.hidden && this.video === v && this.hasPlayed && !v.ended && !this.isCompleted(v)) return true;
      const rect = v.getBoundingClientRect();
      // A running player may shrink below the initial candidate size in a small window.
      if (this.video === v && this.hasPlayed && !v.ended && !this.isCompleted(v) &&
          (document.pictureInPictureElement === v || rect.width > 0 && rect.height > 0 && U.isVisible(v))) return true;
      return rect.width >= 160 && rect.height >= 90 && U.isVisible(v);
    },

    sourceOf(v) { return v.currentSrc || v.src || ''; },
    isCompleted(v) { return this._completed.get(v) === this.sourceOf(v); },
    listVideos() {
      return U.deepQueryAll('video', 30000).filter((v) => this.isUsable(v));
    },
    hasPending() { return this.listVideos().some((v) => !this.isCompleted(v)); },

    /** 选取主视频：面积为主权重，正在播放的视频获得压倒性加成 */
    pickVideo() {
      return this.listVideos().find((v) => !this.isCompleted(v)) || null;
    },

    /** 绑定事件并尝试起播 */
    attach(v) {
      this.detach();
      this.video = v;
      this.trackPauseIntent();
      this._pauseIntents.delete(v);
      if (!v.paused) this._automatedPauses.delete(v);
      this._source = this.sourceOf(v);
      this.hasPlayed = !v.paused || v.currentTime > 0.5;
      this.userPaused = v.paused && this._pausedBeforeDisable.get(v) === this._source;
      this._pausedBeforeDisable.delete(v);
      this.finishedFired = this.isCompleted(v);

      const onPlay = () => {
        this.hasPlayed = true;
        this.userPaused = false;
        this._pauseIntents.delete(v);
        this._automatedPauses.delete(v);
        this.applyMute(v); // 播放器常在 play 事件里把 muted 改回 false
      };

      const onVolumeChange = () => {
        if (!NS.config.mute) return;
        // 被外部改回有声时立刻纠正；自身设置后会再次触发，但此时条件已不成立
        if (!v.muted || v.volume !== 0) this.applyMute(v);
      };

      const onPause = () => {
        if (!v.paused || v.ended) { this._automatedPauses.delete(v); return; }
        if (this._automatedPauses.has(v)) {
          const reason = this._automatedPauses.get(v);
          this._automatedPauses.delete(v);
          this.lastPause = { reason, at: Date.now() };
          this.userPaused = false;
          return;
        }
        const intent = this._pauseIntents.get(v);
        this._pauseIntents.delete(v);
        const manual = intent !== undefined && Date.now() - intent < 2000;
        // A platform pause can happen while visible or focused, too. Visibility is not user intent.
        this.lastPause = { reason: manual || this.userPaused ? 'user' : this.foregroundBlocked() ? 'foreground-required' : 'external', at: Date.now() };
        if (manual) this.userPaused = true;
        else if (!this.userPaused) setTimeout(() => {
          if (this.video === v) this.ensurePlaying(v);
        }, 150);
      };

      const onEnded = () => this.checkFinish(true);
      const onTime = () => this.checkFinish(false);

      const onRateChange = () => {
        const target = Number(NS.config.rate) || 1;
        if (target === 1) return;
        if (Math.abs(v.playbackRate - target) > 0.01) {
          try {
            v.playbackRate = target;
          } catch (e) {
            /* 平台锁定倍速时忽略 */
          }
        }
      };

      v.addEventListener('play', onPlay);
      v.addEventListener('playing', onPlay);
      v.addEventListener('pause', onPause);
      v.addEventListener('ended', onEnded);
      v.addEventListener('timeupdate', onTime);
      v.addEventListener('ratechange', onRateChange);
      v.addEventListener('volumechange', onVolumeChange);

      this._bound = { v, onPlay, onPause, onEnded, onTime, onRateChange, onVolumeChange };

      this.applyMute(v); // 视频已在播放时 ensurePlaying 会提前返回，这里单独兜底
      if (typeof this.onVideoChange === 'function') this.onVideoChange(v);
      this.ensurePlaying(v);
    },

    trackPauseIntent() {
      if (this._pauseIntentBound) return;
      this._pauseIntentBound = true;
      const remember = (event) => {
        if (!event.isTrusted || !this.video) return;
        const v = this.video, target = event.target;
        if (event.type === 'keydown') {
          if (![' ', 'k', 'K', 'MediaPause', 'MediaPlayPause'].includes(event.key)) return;
          if (target && target.closest && target.closest('input,textarea,[contenteditable="true"]')) return;
        } else {
          const host = v.closest('.video-js,[class*="player"],[class*="Player"]') || v.parentElement;
          if (!host || !host.contains(target)) return;
          const button = target.closest && target.closest('button,[role="button"],.vjs-play-control');
          const label = button ? [button.className, button.getAttribute('aria-label'), button.getAttribute('title'), button.textContent].join(' ') : '';
          if (target !== v && !/pause|play|暂停|播放/i.test(label)) return;
        }
        if (v.paused) { this.userPaused = false; this._pauseIntents.delete(v); }
        else this._pauseIntents.set(v, Date.now());
      };
      document.addEventListener('pointerdown', remember, true);
      document.addEventListener('keydown', remember, true);
    },

    pauseForAutomation(v, reason) {
      if (NS.SiteScope && !NS.SiteScope.active) return;
      if (!v || v.paused || v.ended) return;
      this._automatedPauses.set(v, reason || 'queue');
      try { v.pause(); } catch (_) { this._automatedPauses.delete(v); }
    },

    playbackBlocked() {
      if (this.foregroundBlocked()) return true;
      const state = NS.controller && NS.controller.state;
      if (state && (state.quizTrying || state.hwBusy || state.phase === 'QUIZ')) return true;
      return !!(NS.QuizGuard && NS.QuizGuard.detect());
    },

    detach() {
      const b = this._bound;
      if (!b) return;
      const v = b.v;
      if (!NS.playbackEnabled() && this.userPaused && v.paused) this._pausedBeforeDisable.set(v, this._source);
      try {
        v.removeEventListener('play', b.onPlay);
        v.removeEventListener('playing', b.onPlay);
        v.removeEventListener('pause', b.onPause);
        v.removeEventListener('ended', b.onEnded);
        v.removeEventListener('timeupdate', b.onTime);
        v.removeEventListener('ratechange', b.onRateChange);
        v.removeEventListener('volumechange', b.onVolumeChange);
      } catch (e) {
        /* 节点已销毁时忽略 */
      }
      this._bound = null;
    },

    /**
     * 强制静音。
     * 播放器（video.js / 超星自研等）会在 play 或片头结束后重置 muted，
     * 所以要在 attach、play、volumechange 三处反复兜底。
     */
    applyMute(v) {
      if (NS.SiteScope && !NS.SiteScope.active) return;
      if (!NS.playbackEnabled() || !NS.config.mute) return;
      const target = v || this.video;
      if (!target) return;
      if (!this._mutedMedia.has(target)) this._mutedMedia.set(target, { muted: target.muted, volume: target.volume });
      try {
        if (!target.muted) target.muted = true;
        if (target.volume !== 0) target.volume = 0;
      } catch (e) {
        /* 只读属性时忽略 */
      }
    },

    /**
     * 全局静音：压掉页面上所有 video/audio。
     * 声音未必来自主视频 —— 超星等播放器常有独立的 audio 背景音乐、
     * 清晰度切换时残留的旧 video 元素，只 mute 主视频压不住它们。
     * 由控制器定期调用（仅在有主视频的页面）。
     */
    muteAll() {
      if (NS.SiteScope && !NS.SiteScope.active) return;
      if (!NS.playbackEnabled() || !NS.config.mute) return;
      const list = U.deepQueryAll('video,audio', 6000);
      for (const media of list) this.applyMute(media);
    },

    restoreMute() {
      const entries = Array.from(this._mutedMedia); this._mutedMedia.clear();
      for (const [media, previous] of entries) {
        try {
          if (media.muted) media.muted = previous.muted;
          if (media.volume === 0) media.volume = previous.volume;
        } catch (_) {}
      }
    },

    /** 尝试自动起播；被浏览器策略拦截时挂一次性手势监听 */
    ensurePlaying(v) {
      if (NS.SiteScope && !NS.SiteScope.active) return;
      const target = v || this.video;
      if (!target || !target.isConnected) return;
      if (!NS.playbackEnabled() || (NS.PlaybackOrder && !NS.PlaybackOrder.canPlay(target))) return;
      if (this.isCompleted(target)) return;
      if (!target.paused || target.ended || this.userPaused || this.playbackBlocked()) return;
      const pauseIntent = this._pauseIntents.get(target);
      if (pauseIntent !== undefined && Date.now() - pauseIntent < 2000) { this.userPaused = true; return; }

      this.applyMute(target);
      const rate = Number(NS.config.rate) || 1;
      if (rate !== 1 && Math.abs(target.playbackRate - rate) > 0.01) {
        try {
          target.playbackRate = rate;
        } catch (e) {
          /* 忽略 */
        }
      }

      let result;
      try {
        result = target.play();
      } catch (e) {
        this.waitUserGesture(target);
        return;
      }
      if (result && typeof result.catch === 'function') {
        result.catch(() => this.waitUserGesture(target));
      }
    },

    /** 自动播放被拦截：等待用户任意一次点击后重试 */
    waitUserGesture(v) {
      if (this._gestureBound) return;
      this._gestureBound = true;
      if (NS.ui && typeof NS.ui.notify === 'function') {
        NS.ui.notify('浏览器拦截了自动播放，点一下页面任意位置即可继续');
      }
      const handler = () => {
        document.removeEventListener('click', handler, true);
        this._gestureBound = false;
        if (v && v === this.video && v.isConnected && v.paused && !this.userPaused &&
            NS.playbackEnabled() && (!NS.PlaybackOrder || NS.PlaybackOrder.canPlay(v))) {
          this.applyMute(v);
          const p = v.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      };
      document.addEventListener('click', handler, true);
    },

    /** 完成判定：ended 事件无条件采信，进度阈值作为备用通道 */
    checkFinish(fromEnded) {
      const v = this.video;
      if (!v || this.finishedFired || !this.hasPlayed) return;

      if (fromEnded) {
        this.fireFinish(v, true);
        return;
      }

      const dur = v.duration;
      // 流媒体/直播的 duration 可能是 Infinity 或 NaN，此时只认 ended 事件
      if (!dur || !isFinite(dur) || dur < 5) return;

      const rest = dur - v.currentTime;
      const threshold = Number(NS.config.finishThreshold) || 1.2;
      // 进度比例通道：达到比例即提前判完（超星的任务点完成常早于 ended 事件）
      const ratioLimit = Math.max(0, Math.min(1, Number(NS.config.completeRatio) || 0.99));
      if (ratioLimit >= 1 ? v.currentTime < dur : (rest > threshold && v.currentTime / dur < ratioLimit)) return;

      this.fireFinish(v, false);
    },

    completeTaskPoint(v) {
      if (!v || this.isCompleted(v) || !NS.playbackEnabled() || !NS.config.jumpOnTaskDone) return false;
      const state = NS.controller && NS.controller.state;
      if (state && (state.busy || state.hwBusy || state.quizTrying)) return false;
      if (NS.QuizSolver && NS.QuizSolver.capture().length || NS.QuizGuard && NS.QuizGuard.detect()) return false;
      if (this.video !== v) this.attach(v);
      this.fireFinish(v, false, 'task-done');
      this.pauseForAutomation(v, 'task-done');
      this.userPaused = false;
      return true;
    },

    fireFinish(v, ended, reason) {
      if (NS.SiteScope && !NS.SiteScope.active) return;
      this.finishedFired = true;
      this._completed.set(v, this.sourceOf(v));
      if (typeof this.onFinish === 'function') {
        this.onFinish({
          src: v.currentSrc || v.src || '',
          duration: isFinite(v.duration) ? v.duration : 0,
          ended: !!ended,
          reason: reason || (ended ? 'ended' : 'progress'),
        });
      }
    },

    /** 供 UI 展示的进度信息 */
    progressInfo() {
      const v = this.video;
      if (!v || !v.isConnected) {
        return { hasVideo: false, ratio: 0, current: 0, duration: 0, paused: true };
      }
      const dur = v.duration;
      const cur = v.currentTime || 0;
      const ratio = dur && isFinite(dur) && dur > 0 ? Math.min(1, cur / dur) : 0;
      return {
        hasVideo: true,
        ratio,
        current: cur,
        duration: dur,
        paused: v.paused,
        hasPlayed: this.hasPlayed,
      };
    },

    /** 完成标记复位，准备迎接下一段视频 */
    reset() {
      this.finishedFired = !!this.video && this.isCompleted(this.video);
      this.userPaused = false;
    },
  };

  NS.VideoWatcher = watcher;
})();
