class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientStarted = false;
  public muted = false;

  public unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.42;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.ambientStarted) {
      this.startAmbient();
    }
  }

  public setMuted(m: boolean) {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.42, this.ctx.currentTime, 0.08);
    }
  }

  private startAmbient() {
    if (!this.ctx || !this.masterGain) return;
    this.ambientStarted = true;
    const now = this.ctx.currentTime;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(55, now); // Low A1 atmospheric drone
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(82.41, now); // E2 fifth

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(190, now);

    gain.gain.setValueAtTime(0.08, now);

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    osc1.start();
    osc2.start();
  }

  private tone(freq: number, endFreq: number, dur: number, type: OscillatorType, vol: number) {
    if (this.muted || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + dur);

    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur);
  }

  public playSwing(heavy = false) {
    this.tone(heavy ? 180 : 280, heavy ? 55 : 95, heavy ? 0.28 : 0.16, 'sawtooth', heavy ? 0.22 : 0.14);
  }

  public playCast() {
    this.tone(420, 880, 0.28, 'sine', 0.18);
    this.tone(630, 1260, 0.22, 'triangle', 0.1);
  }

  public playHit(crit = false) {
    this.tone(crit ? 220 : 140, 45, crit ? 0.35 : 0.18, 'square', crit ? 0.3 : 0.18);
    if (crit) {
      this.tone(520, 260, 0.4, 'triangle', 0.2);
    }
  }

  public playParry() {
    this.tone(920, 640, 0.22, 'triangle', 0.28);
    this.tone(1480, 1100, 0.18, 'sine', 0.2);
  }

  public playDodge() {
    this.tone(210, 85, 0.18, 'sine', 0.12);
  }

  public playShrine() {
    const notes = [293.66, 440, 587.33, 880];
    notes.forEach((n, i) => {
      setTimeout(() => this.tone(n, n * 1.01, 0.7, 'sine', 0.15), i * 85);
    });
  }

  public playEternalBond() {
    const notes = [329.63, 493.88, 659.25, 987.77];
    notes.forEach((n, i) => {
      setTimeout(() => this.tone(n, n * 1.02, 0.9, 'triangle', 0.16), i * 70);
    });
  }

  public playBossIntro() {
    this.tone(73.42, 55, 1.4, 'sawtooth', 0.28);
    this.tone(110, 82.41, 1.4, 'triangle', 0.2);
  }

  public playBossVictory() {
    const chord = [261.63, 329.63, 392.0, 523.25, 659.25];
    chord.forEach((n, i) => {
      setTimeout(() => this.tone(n, n, 1.3, 'triangle', 0.18), i * 110);
    });
  }
}

export const soundEngine = new SoundEngine();
